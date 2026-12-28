import { Router } from 'express';
import { one, many } from '../lib/db.mjs';
import { requirePerm } from '../lib/perms.mjs';
import { isoDate, addDays } from '../lib/util.mjs';
import { sendCsv, d, m } from '../lib/csvout.mjs';

const r = Router();

r.get('/reports', requirePerm('reports.view'), async (req, res, next) => {
  try {
    const days = Number(req.query.days) === 30 ? 30 : 7;
    const to = isoDate();
    const from = addDays(to, -(days - 1));

    const kpi = await one(req.db, `
      select
        (select coalesce(sum(amount), 0) from payments
          where paid_at >= $1::date and paid_at < ($2::date + interval '1 day'))::numeric as collected,
        (select coalesce(sum(amount), 0) from expenses
          where spent_at >= $1::date and spent_at < ($2::date + interval '1 day'))::numeric as expenses,
        (select coalesce(sum(i.total - coalesce((select sum(p.amount) from payments p where p.invoice_id = i.id), 0)), 0)
          from invoices i where i.status in ('unpaid','partial'))::numeric as outstanding,
        (select count(*) from appointments where appt_date between $1::date and $2::date)::int as appts,
        (select count(*) from appointments where appt_date between $1::date and $2::date and status = 'no_show')::int as noshows,
        (select count(*) from patients where created_at::date between $1::date and $2::date)::int as new_patients,
        (select count(*) from visits where visit_date::date between $1::date and $2::date)::int as visits`,
      [from, to]);

    const byDoctor = await many(req.db, `
      select u.full_name_ar as doctor_name, u.share_pct,
             date_trunc('day', pm.paid_at)::date as day,
             sum(pm.amount * ii.line_total / nullif(i.total, 0))::numeric as collected,
             sum(pm.amount * ii.line_total / nullif(i.total, 0) * coalesce(u.share_pct, 0) / 100)::numeric as share
      from payments pm
      join invoices i on i.id = pm.invoice_id
      join invoice_items ii on ii.invoice_id = i.id
      join users u on u.id = ii.doctor_id
      where pm.paid_at >= $1::date and pm.paid_at < ($2::date + interval '1 day')
      group by 1, 2, 3
      order by 3 desc, 4 desc`, [from, to]);

    const noShows = await many(req.db, `
      select appt_date as day,
             count(*) filter (where status = 'no_show')::int as noshows,
             count(*)::int as total
      from appointments
      where appt_date between $1::date and $2::date
      group by 1 order by 1 desc`, [from, to]);

    const daily = await many(req.db, `
      select d::date as day,
             (select coalesce(sum(amount), 0) from payments p
               where p.paid_at >= d::date and p.paid_at < (d::date + interval '1 day'))::numeric as collected,
             (select count(*) from patients pt where pt.created_at::date = d::date)::int as new_patients,
             (select count(*) from visits v where v.visit_date::date = d::date)::int as visits,
             (select count(*) from appointments a where a.appt_date = d::date)::int as appts,
             (select count(*) from appointments a where a.appt_date = d::date and a.status = 'no_show')::int as noshows
      from generate_series($1::date, $2::date, interval '1 day') d
      order by 1 desc`, [from, to]);

    const methods = await many(req.db, `
      select method, coalesce(sum(amount), 0)::numeric as amount
      from payments where paid_at >= $1::date and paid_at < ($2::date + interval '1 day')
      group by 1 order by 2 desc`, [from, to]);

    const maxDay = Math.max(1, ...daily.map((d) => Number(d.collected)));
    const bars = [...daily].reverse().map((d) => ({
      day: d.day, collected: Number(d.collected),
      pct: Math.round((Number(d.collected) / maxDay) * 100)
    }));

    res.render('reports', {
      title: req.t('rep.title'), page: 'reports', days, from, to,
      kpi, byDoctor, noShows, daily, methods, bars
    });
  } catch (e) { next(e); }
});

// ---------- exports ----------
function reportRange(req) {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
  const to = isoDate();
  const from = addDays(to, -(days - 1));
  return { days, from, to };
}

r.get('/reports/export.csv', requirePerm('reports.view'), async (req, res, next) => {
  try {
    const { from, to } = reportRange(req);
    const daily = await many(req.db, `
      select d::date as day,
             (select coalesce(sum(amount), 0) from payments p
               where p.paid_at >= d::date and p.paid_at < (d::date + interval '1 day'))::numeric as collected,
             (select coalesce(sum(amount), 0) from expenses e
               where e.spent_at >= d::date and e.spent_at < (d::date + interval '1 day'))::numeric as expenses,
             (select count(*) from patients pt where pt.created_at::date = d::date)::int as new_patients,
             (select count(*) from visits v where v.visit_date::date = d::date)::int as visits,
             (select count(*) from appointments a where a.appt_date = d::date)::int as appts,
             (select count(*) from appointments a where a.appt_date = d::date and a.status = 'no_show')::int as noshows
      from generate_series($1::date, $2::date, interval '1 day') d
      order by 1 desc`, [from, to]);
    sendCsv(res, `reports-daily-${from}-${to}.csv`,
      ['التاريخ', 'المحصل', 'المصروفات', 'مرضى جدد', 'زيارات', 'مواعيد', 'عدم حضور'],
      daily.map((r) => [d(r.day), m(r.collected), m(r.expenses), r.new_patients,
        r.visits, r.appts, r.noshows]));
  } catch (e) { next(e); }
});

r.get('/reports/export-doctors.csv', requirePerm('reports.view'), async (req, res, next) => {
  try {
    const { from, to } = reportRange(req);
    const rows = await many(req.db, `
      select u.full_name_ar as doctor_name, u.share_pct,
             date_trunc('day', pm.paid_at)::date as day,
             sum(pm.amount * ii.line_total / nullif(i.total, 0))::numeric as collected,
             sum(pm.amount * ii.line_total / nullif(i.total, 0) * coalesce(u.share_pct, 0) / 100)::numeric as share
      from payments pm
      join invoices i on i.id = pm.invoice_id
      join invoice_items ii on ii.invoice_id = i.id
      join users u on u.id = ii.doctor_id
      where pm.paid_at >= $1::date and pm.paid_at < ($2::date + interval '1 day')
      group by 1, 2, 3 order by 3 desc, 4 desc`, [from, to]);
    sendCsv(res, `reports-doctors-${from}-${to}.csv`,
      ['التاريخ', 'الطبيب', 'نسبة الطبيب %', 'المحصل', 'نصيب الطبيب'],
      rows.map((x) => [d(x.day), x.doctor_name, m(x.share_pct), m(x.collected), m(x.share)]));
  } catch (e) { next(e); }
});

export default r;
