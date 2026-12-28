import { Router } from 'express';
import { one, many } from '../lib/db.mjs';
import { requirePerm } from '../lib/perms.mjs';
import { audit } from '../lib/helpers.mjs';
import { sendCsv, d, m } from '../lib/csvout.mjs';
import { doctorsOf } from '../lib/helpers.mjs';
import { isoDate, toDate } from '../lib/util.mjs';

const r = Router();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const METHODS = ['cash', 'card', 'wallet', 'transfer'];
const KINDS = ['consultation', 'procedure', 'lab', 'imaging', 'other'];

export async function recalcInvoice(client, invoiceId) {
  const inv = await one(client, 'select * from invoices where id = $1', [invoiceId]);
  if (!inv) return null;
  const paidRow = await one(client,
    'select coalesce(sum(amount), 0)::numeric as paid from payments where invoice_id = $1', [invoiceId]);
  const paid = Number(paidRow.paid);
  const total = Number(inv.total);
  const status = inv.status === 'void' ? 'void' : (paid >= total - 0.009 ? 'paid' : (paid > 0 ? 'partial' : 'unpaid'));
  await client.query('update invoices set status = $2 where id = $1', [invoiceId, status]);
  return { paid, status };
}

// ---------- invoice list ----------
r.get('/money', requirePerm('money.view'), async (req, res, next) => {
  try {
    const today = isoDate();
    const from = DATE_RE.test(String(req.query.from || '')) ? String(req.query.from) : today.slice(0, 8) + '01';
    const to = DATE_RE.test(String(req.query.to || '')) ? String(req.query.to) : today;
    const status = ['unpaid', 'partial', 'paid', 'void'].includes(String(req.query.status)) ? String(req.query.status) : '';
    const rows = await many(req.db, `
      select i.*, p.full_name as patient_name, p.code as patient_code,
             coalesce((select sum(amount) from payments pm where pm.invoice_id = i.id), 0)::numeric as paid_amount
      from invoices i join patients p on p.id = i.patient_id
      where i.issued_at >= $1::date and i.issued_at < ($2::date + interval '1 day')
        and ($3 = '' or i.status = $3)
      order by i.issued_at desc limit 200`, [from, to, status]);
    const totals = await one(req.db, `
      select
        coalesce(sum(amount) filter (where paid_at >= current_date), 0)::numeric as today,
        coalesce(sum(amount) filter (where paid_at >= date_trunc('month', now())), 0)::numeric as month
      from payments`);
    const outstanding = await one(req.db, `
      select coalesce(sum(i.total - coalesce((select sum(amount) from payments pm where pm.invoice_id = i.id), 0)), 0)::numeric as amount
      from invoices i where i.status in ('unpaid','partial')`);
    const expensesMonth = await one(req.db, `
      select coalesce(sum(amount), 0)::numeric as amount from expenses where spent_at >= date_trunc('month', now())`);
    res.render('money', {
      title: req.t('money.title'), page: 'money', rows, from, to, status, totals,
      outstanding: outstanding.amount, expensesMonth: expensesMonth.amount,
      flash: req.query.ok || null
    });
  } catch (e) { next(e); }
});

// ---------- new invoice ----------
r.get('/invoices/new', requirePerm('money.create'), async (req, res, next) => {
  try {
    const patients = await many(req.db, 'select id, code, full_name, phone from patients order by full_name limit 500');
    const doctors = await doctorsOf(req.db);
    let visit = null;
    if (req.query.visit_id) {
      visit = await one(req.db, `
        select v.*, p.full_name as patient_name, p.code as patient_code, u.full_name_ar as doctor_name,
               u.default_fee
        from visits v join patients p on p.id = v.patient_id left join users u on u.id = v.doctor_id
        where v.id = $1`, [req.query.visit_id]);
    }
    res.render('invoice_new', {
      title: req.t('money.new'), page: 'money', patients, doctors, visit,
      kinds: KINDS, preselectPatient: req.query.patient_id || (visit ? visit.patient_id : ''),
      err: req.query.err || null
    });
  } catch (e) { next(e); }
});

r.post('/invoices', requirePerm('money.create'), async (req, res, next) => {
  try {
    const patientId = String(req.body.patient_id || '');
    if (!patientId) return res.redirect('/invoices/new?err=1');
    const descs = [].concat(req.body.description || []);
    const kinds = [].concat(req.body.kind || []);
    const docIds = [].concat(req.body.doctor_id || []);
    const qtys = [].concat(req.body.qty || []);
    const prices = [].concat(req.body.unit_price || []);
    const lines = descs.map((d, i) => ({
      description: String(d || '').trim(),
      kind: KINDS.includes(kinds[i]) ? kinds[i] : 'other',
      doctor_id: docIds[i] || null,
      qty: Number(qtys[i] || 1) || 1,
      unit_price: Number(prices[i] || 0) || 0
    })).filter((l) => l.description);
    if (!lines.length) return res.redirect('/invoices/new?err=1');

    const subtotal = lines.reduce((s, l) => s + l.qty * l.unit_price, 0);
    const discount = Number(req.body.discount || 0) || 0;
    const total = Math.max(0, subtotal - discount);
    const inv = await one(req.db, `
      insert into invoices (tenant_id, number, patient_id, visit_id, subtotal, discount, total, notes, created_by)
      values (current_setting('app.tenant_id')::uuid,
              'INV-' || lpad(nextval('invoice_no_seq')::text, 5, '0'),
              $1, $2, $3, $4, $5, $6, $7) returning id, number`,
      [patientId, req.body.visit_id || null, subtotal, discount, total,
       String(req.body.notes || '') || null, req.user.id]);
    let pos = 0;
    for (const l of lines) {
      await req.db.query(`
        insert into invoice_items (tenant_id, invoice_id, doctor_id, kind, description, qty, unit_price, line_total, position)
        values (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, $7, $8)`,
        [inv.id, l.doctor_id, l.kind, l.description, l.qty, l.unit_price, l.qty * l.unit_price, pos++]);
    }
    await audit(req, 'invoice_created', 'invoice', inv.id, { number: inv.number, total });
    res.redirect(`/invoices/${inv.id}?ok=created`);
  } catch (e) { next(e); }
});

// ---------- invoice view ----------
r.get('/invoices/:id', requirePerm('money.view'), async (req, res, next) => {
  try {
    const inv = await one(req.db, `
      select i.*, p.full_name as patient_name, p.code as patient_code, p.phone as patient_phone,
             u.full_name_ar as created_by_name, v.code as visit_code
      from invoices i join patients p on p.id = i.patient_id
      left join users u on u.id = i.created_by left join visits v on v.id = i.visit_id
      where i.id = $1`, [req.params.id]);
    if (!inv) return res.status(404).render('error', { title: req.t('errors.notfound'), message: req.t('errors.notfound') });
    const items = await many(req.db, `
      select ii.*, u.full_name_ar as doctor_name, u.share_pct
      from invoice_items ii left join users u on u.id = ii.doctor_id
      where ii.invoice_id = $1 order by ii.position`, [inv.id]);
    const payments = await many(req.db, `
      select pm.*, u.full_name_ar as received_by_name from payments pm
      left join users u on u.id = pm.received_by
      where pm.invoice_id = $1 order by pm.paid_at`, [inv.id]);
    const paid = payments.reduce((s, p) => s + Number(p.amount), 0);
    res.render('invoice_view', {
      title: inv.number, page: 'money', inv, items, payments, paid,
      remaining: Math.max(0, Number(inv.total) - paid), methods: METHODS,
      flash: req.query.ok || null, err: req.query.err || null
    });
  } catch (e) { next(e); }
});

r.post('/invoices/:id/payments', requirePerm('money.pay'), async (req, res, next) => {
  try {
    const amount = Number(req.body.amount || 0);
    const method = METHODS.includes(req.body.method) ? req.body.method : 'cash';
    if (!(amount > 0)) return res.redirect(`/invoices/${req.params.id}?ok=0`);
    const due = await one(req.db, `
      select i.total - coalesce((select sum(pm.amount) from payments pm where pm.invoice_id = i.id), 0)::numeric as due
      from invoices i where i.id = $1`, [req.params.id]);
    if (!due) return res.redirect(`/invoices/${req.params.id}?err=notfound`);
    if (amount > Number(due.due) + 0.005) return res.redirect(`/invoices/${req.params.id}?err=over`);
    await req.db.query(`
      insert into payments (tenant_id, invoice_id, amount, method, reference, note, received_by)
      values (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6)`,
      [req.params.id, amount, method, String(req.body.reference || '') || null,
       String(req.body.note || '') || null, req.user.id]);
    const state = await recalcInvoice(req.db, req.params.id);
    await audit(req, 'payment_taken', 'invoice', req.params.id, { amount, method, status: state.status });
    res.redirect(`/invoices/${req.params.id}?ok=payment`);
  } catch (e) { next(e); }
});

r.post('/invoices/:id/void', requirePerm('money.void'), async (req, res, next) => {
  try {
    await req.db.query(`update invoices set status = 'void' where id = $1`, [req.params.id]);
    await audit(req, 'invoice_voided', 'invoice', req.params.id);
    res.redirect(`/invoices/${req.params.id}?ok=void`);
  } catch (e) { next(e); }
});

// ---------- A4 invoice ----------
r.get('/invoices/:id/print', requirePerm('money.view'), async (req, res, next) => {
  try {
    const inv = await one(req.db, `
      select i.*, p.full_name as patient_name, p.code as patient_code, p.phone as patient_phone
      from invoices i join patients p on p.id = i.patient_id where i.id = $1`, [req.params.id]);
    if (!inv) return res.status(404).render('error', { title: req.t('errors.notfound'), message: req.t('errors.notfound') });
    const items = await many(req.db, `
      select ii.*, u.full_name_ar as doctor_name from invoice_items ii
      left join users u on u.id = ii.doctor_id where ii.invoice_id = $1 order by ii.position`, [inv.id]);
    const payments = await many(req.db, 'select * from payments where invoice_id = $1 order by paid_at', [inv.id]);
    const branch = await one(req.db, 'select * from branches where is_default order by created_at limit 1');
    const docIds = [...new Set(items.filter((i) => i.doctor_id).map((i) => i.doctor_id))];
    const invDoctor = docIds.length
      ? await one(req.db, 'select full_name_ar, specialty_ar from users where id = $1', [docIds[0]])
      : null;
    const otherDocs = Math.max(0, docIds.length - 1);
    const paid = payments.reduce((s, p) => s + Number(p.amount), 0);
    res.render('invoice_print', {
      title: inv.number, inv, items, payments, paid, branch, invDoctor, otherDocs,
      remaining: Math.max(0, Number(inv.total) - paid)
    });
  } catch (e) { next(e); }
});

// ---------- expenses ----------
r.get('/expenses', requirePerm('expenses.manage'), async (req, res, next) => {
  try {
    const today = isoDate();
    const from = DATE_RE.test(String(req.query.from || '')) ? String(req.query.from) : today.slice(0, 8) + '01';
    const to = DATE_RE.test(String(req.query.to || '')) ? String(req.query.to) : today;
    const rows = await many(req.db, `
      select e.*, u.full_name_ar as paid_by_name from expenses e
      left join users u on u.id = e.paid_by
      where e.spent_at >= $1::date and e.spent_at < ($2::date + interval '1 day')
      order by e.spent_at desc limit 200`, [from, to]);
    const total = rows.reduce((s, x) => s + Number(x.amount), 0);
    res.render('expenses', {
      title: req.t('exp.title'), page: 'expenses', rows, from, to, total, methods: METHODS,
      categories: ['rent', 'salaries', 'supplies', 'utilities', 'maintenance', 'other'],
      flash: req.query.ok || null
    });
  } catch (e) { next(e); }
});

r.post('/expenses', requirePerm('expenses.manage'), async (req, res, next) => {
  try {
    const amount = Number(req.body.amount || 0);
    const description = String(req.body.description || '').trim();
    if (!(amount > 0) || !description) return res.redirect('/expenses?ok=0');
    const row = await one(req.db, `
      insert into expenses (tenant_id, category, description, amount, method, spent_at, paid_by, note)
      values (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, coalesce($5::date, current_date), $6, $7)
      returning id`,
      [String(req.body.category || 'other'), description, amount,
       METHODS.includes(req.body.method) ? req.body.method : 'cash',
       DATE_RE.test(String(req.body.spent_at || '')) ? String(req.body.spent_at) : null,
       req.user.id, String(req.body.note || '') || null]);
    await audit(req, 'expense_added', 'expense', row.id, { amount, description });
    res.redirect('/expenses?ok=1');
  } catch (e) { next(e); }
});

r.post('/expenses/:id/delete', requirePerm('expenses.manage'), async (req, res, next) => {
  try {
    await req.db.query('delete from expenses where id = $1', [req.params.id]);
    await audit(req, 'expense_removed', 'expense', req.params.id);
    res.redirect('/expenses?ok=1');
  } catch (e) { next(e); }
});

// ---------- daily cash close ----------
async function dayTotals(client, date) {
  const pay = await one(client, `
    select coalesce(sum(amount) filter (where method = 'cash'), 0)::numeric as cash,
           coalesce(sum(amount) filter (where method = 'card'), 0)::numeric as card,
           coalesce(sum(amount) filter (where method = 'wallet'), 0)::numeric as wallet,
           coalesce(sum(amount) filter (where method = 'transfer'), 0)::numeric as transfer
    from payments where paid_at >= $1::date and paid_at < ($1::date + interval '1 day')`, [date]);
  const exp = await one(client, `
    select coalesce(sum(amount) filter (where method = 'cash'), 0)::numeric as cash,
           coalesce(sum(amount), 0)::numeric as total
    from expenses where spent_at >= $1::date and spent_at < ($1::date + interval '1 day')`, [date]);
  return {
    cash: Number(pay.cash), card: Number(pay.card), wallet: Number(pay.wallet),
    transfer: Number(pay.transfer), expensesCash: Number(exp.cash), expensesTotal: Number(exp.total)
  };
}

r.get('/cash', requirePerm('cash.close'), async (req, res, next) => {
  try {
    const date = DATE_RE.test(String(req.query.date || '')) ? String(req.query.date) : isoDate();
    const t = await dayTotals(req.db, date);
    const existing = await one(req.db, `
      select c.*, u.full_name_ar as closed_by_name from cash_closes c
      left join users u on u.id = c.closed_by where c.close_date = $1`, [date]);
    const history = await many(req.db, `
      select c.*, u.full_name_ar as closed_by_name from cash_closes c
      left join users u on u.id = c.closed_by order by c.close_date desc limit 10`);
    res.render('cash', {
      title: req.t('cash.title'), page: 'cash', date, totals: t, existing, history,
      expected: t.cash - t.expensesCash, flash: req.query.ok || null
    });
  } catch (e) { next(e); }
});

r.post('/cash', requirePerm('cash.close'), async (req, res, next) => {
  try {
    const date = DATE_RE.test(String(req.body.close_date || '')) ? String(req.body.close_date) : isoDate();
    const t = await dayTotals(req.db, date);
    const expected = t.cash - t.expensesCash;
    const counted = Number(req.body.counted_cash || 0) || 0;
    await req.db.query(`
      insert into cash_closes (tenant_id, close_date, cash_in, card_in, wallet_in, transfer_in,
                               expenses_out, expected_cash, counted_cash, difference, note, closed_by)
      values (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      on conflict (tenant_id, close_date) do update set
        cash_in = excluded.cash_in, card_in = excluded.card_in, wallet_in = excluded.wallet_in,
        transfer_in = excluded.transfer_in, expenses_out = excluded.expenses_out,
        expected_cash = excluded.expected_cash, counted_cash = excluded.counted_cash,
        difference = excluded.difference, note = excluded.note, closed_by = excluded.closed_by,
        closed_at = now()`,
      [date, t.cash, t.card, t.wallet, t.transfer, t.expensesCash, expected, counted,
       counted - expected, String(req.body.note || '') || null, req.user.id]);
    await audit(req, 'cash_closed', 'cash_close', null, { date, expected, counted, difference: counted - expected });
    res.redirect(`/cash?date=${date}&ok=1`);
  } catch (e) { next(e); }
});

// ---------- invoice list export ----------
r.get('/money/export.csv', requirePerm('money.view'), async (req, res, next) => {
  try {
    const today = isoDate();
    const from = DATE_RE.test(String(req.query.from || '')) ? String(req.query.from) : today.slice(0, 8) + '01';
    const to = DATE_RE.test(String(req.query.to || '')) ? String(req.query.to) : today;
    const status = ['unpaid', 'partial', 'paid', 'void'].includes(String(req.query.status)) ? String(req.query.status) : '';
    const rows = await many(req.db, `
      select i.number, i.issued_at, i.subtotal, i.discount, i.total, i.status,
             p.full_name as patient_name, p.code as patient_code, p.phone,
             coalesce((select sum(pm.amount) from payments pm where pm.invoice_id = i.id), 0)::numeric as paid
      from invoices i join patients p on p.id = i.patient_id
      where i.issued_at >= $1::date and i.issued_at < ($2::date + interval '1 day')
        and ($3 = '' or i.status = $3)
      order by i.issued_at, i.number`, [from, to, status]);
    const STATUS = { paid: 'مدفوعة', partial: 'مدفوعة جزئيًا', unpaid: 'غير مدفوعة', void: 'ملغاة' };
    await audit(req, 'invoices_exported', 'invoice', null, { rows: rows.length, from, to, status });
    sendCsv(res, `invoices-${from}-${to}.csv`,
      ['رقم الفاتورة', 'التاريخ', 'المريض', 'الكود', 'الهاتف', 'قبل الخصم', 'الخصم', 'الإجمالي',
       'المدفوع', 'المتبقي', 'الحالة'],
      rows.map((x) => [x.number, d(x.issued_at), x.patient_name, x.patient_code, x.phone,
        m(x.subtotal), m(x.discount), m(x.total), m(x.paid), m(Number(x.total) - Number(x.paid)), STATUS[x.status] || x.status]));
  } catch (e) { next(e); }
});

// ---------- printable Z report (cash close sheet) ----------
r.get('/cash/print', requirePerm('cash.close'), async (req, res, next) => {
  try {
    const date = DATE_RE.test(String(req.query.date || '')) ? String(req.query.date) : isoDate();
    const t = await dayTotals(req.db, date);
    const close = await one(req.db, `
      select c.*, u.full_name_ar as closed_by_name from cash_closes c
      left join users u on u.id = c.closed_by where c.close_date = $1`, [date]);
    const expenses = await many(req.db, `
      select e.*, u.full_name_ar as paid_by_name from expenses e
      left join users u on u.id = e.paid_by
      where e.spent_at >= $1::date and e.spent_at < ($1::date + interval '1 day')
      order by e.spent_at`, [date]);
    const byMethod = await many(req.db, `
      select pm.method, count(*)::int as n, sum(pm.amount)::numeric as total
      from payments pm where pm.paid_at >= $1::date and pm.paid_at < ($1::date + interval '1 day')
      group by pm.method order by pm.method`, [date]);
    const branch = await one(req.db, 'select * from branches where is_default order by created_at limit 1');
    res.render('cash_print', {
      title: req.t('cash.print') + ' · ' + date, date, totals: t, close, expenses, byMethod, branch,
      expected: t.cash - t.expensesCash
    });
  } catch (e) { next(e); }
});

// ---------- printable invoice list for a date range ----------
r.get('/money/print', requirePerm('money.view'), async (req, res, next) => {
  try {
    const today = isoDate();
    const from = DATE_RE.test(String(req.query.from || '')) ? String(req.query.from) : today.slice(0, 8) + '01';
    const to = DATE_RE.test(String(req.query.to || '')) ? String(req.query.to) : today;
    const rows = await many(req.db, `
      select i.id, i.number, i.issued_at, i.total, i.status, p.full_name as patient_name, p.code as patient_code,
             coalesce((select sum(pm.amount) from payments pm where pm.invoice_id = i.id), 0)::numeric as paid
      from invoices i join patients p on p.id = i.patient_id
      where i.issued_at >= $1::date and i.issued_at < ($2::date + interval '1 day')
      order by i.issued_at, i.number`, [from, to]);
    const totals = rows.reduce((a, r2) => ({
      total: a.total + Number(r2.total), paid: a.paid + Number(r2.paid)
    }), { total: 0, paid: 0 });
    const branch = await one(req.db, 'select * from branches where is_default order by created_at limit 1');
    res.render('money_print', {
      title: req.t('money.print') + ' · ' + from + ' → ' + to, from, to, rows, totals, branch
    });
  } catch (e) { next(e); }
});

export default r;
