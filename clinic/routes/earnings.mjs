// A doctor's own earnings: read-only, only that doctor's lines.
import { Router } from 'express';
import { one, many } from '../lib/db.mjs';
import { requirePerm } from '../lib/perms.mjs';
import { isoDate, addDays } from '../lib/util.mjs';
import { sendCsv, d, m } from '../lib/csvout.mjs';

const r = Router();

function range(req) {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const to = isoDate();
  const from = addDays(to, -(days - 1));
  return { days, from, to };
}

r.get('/me/earnings', requirePerm('earnings.self'), async (req, res, next) => {
  try {
    const { days, from, to } = range(req);
    const me = req.user.id;

    const kpi = await one(req.db, `
      select
        coalesce(sum(pm.amount * ii.line_total / nullif(i.total, 0)), 0)::numeric as collected,
        coalesce(sum(pm.amount * ii.line_total / nullif(i.total, 0) * coalesce(u.share_pct, 0) / 100), 0)::numeric as share,
        count(distinct i.id)::int as invoices,
        count(distinct i.patient_id)::int as patients
      from payments pm
      join invoices i on i.id = pm.invoice_id
      join invoice_items ii on ii.invoice_id = i.id
      join users u on u.id = ii.doctor_id
      where ii.doctor_id = $1 and pm.paid_at >= $2::date and pm.paid_at < ($3::date + interval '1 day')`,
      [me, from, to]);

    const byDay = await many(req.db, `
      select date_trunc('day', pm.paid_at)::date as day,
             sum(pm.amount * ii.line_total / nullif(i.total, 0))::numeric as collected,
             sum(pm.amount * ii.line_total / nullif(i.total, 0) * coalesce(u.share_pct, 0) / 100)::numeric as share,
             count(distinct i.id)::int as invoices
      from payments pm
      join invoices i on i.id = pm.invoice_id
      join invoice_items ii on ii.invoice_id = i.id
      join users u on u.id = ii.doctor_id
      where ii.doctor_id = $1 and pm.paid_at >= $2::date and pm.paid_at < ($3::date + interval '1 day')
      group by 1 order by 1 desc`, [me, from, to]);

    const lines = await many(req.db, `
      select i.number, i.issued_at, i.status, p.full_name as patient_name, p.code as patient_code,
             ii.description, ii.kind, ii.qty, ii.unit_price, ii.line_total,
             coalesce((select sum(pm.amount) from payments pm where pm.invoice_id = i.id), 0)::numeric as invoice_paid,
             i.total,
             round(coalesce((select sum(pm.amount) from payments pm where pm.invoice_id = i.id), 0)
                   * ii.line_total / nullif(i.total, 0), 2) as line_collected,
             round(coalesce((select sum(pm.amount) from payments pm where pm.invoice_id = i.id), 0)
                   * ii.line_total / nullif(i.total, 0) * coalesce($2, 0) / 100, 2) as line_share
      from invoice_items ii
      join invoices i on i.id = ii.invoice_id
      join patients p on p.id = i.patient_id
      where ii.doctor_id = $1 and i.issued_at >= $3::date and i.issued_at < ($4::date + interval '1 day')
      order by i.issued_at desc`, [me, Number(req.user.share_pct || 0), from, to]);

    const sharePct = Number(req.user.share_pct || 0);
    res.render('earnings', {
      title: req.t('earn.title'), page: 'earnings', days, from, to, kpi, byDay, lines, sharePct
    });
  } catch (e) { next(e); }
});

r.get('/me/earnings/export.csv', requirePerm('earnings.self'), async (req, res, next) => {
  try {
    const { from, to } = range(req);
    const me = req.user.id;
    const lines = await many(req.db, `
      select i.number, i.issued_at, p.full_name as patient_name, ii.description, ii.line_total,
             coalesce((select sum(pm.amount) from payments pm where pm.invoice_id = i.id), 0)::numeric as invoice_paid,
             i.total
      from invoice_items ii
      join invoices i on i.id = ii.invoice_id
      join patients p on p.id = i.patient_id
      where ii.doctor_id = $1 and i.issued_at >= $2::date and i.issued_at < ($3::date + interval '1 day')
      order by i.issued_at`, [me, from, to]);
    const sharePct = Number(req.user.share_pct || 0);
    sendCsv(res, `my-earnings-${from}-${to}.csv`,
      ['رقم الفاتورة', 'التاريخ', 'المريض', 'البند', 'قيمة البند', 'المحصل من الفاتورة', 'الإجمالي', 'نسبتي %', 'نصيبي'],
      lines.map((x) => [x.number, d(x.issued_at), x.patient_name, x.description,
        m(x.line_total), m(x.invoice_paid), m(x.total), m(sharePct),
        m(Number(x.invoice_paid) * Number(x.line_total) / (Number(x.total) || 1) * sharePct / 100)]));
  } catch (e) { next(e); }
});

export default r;
