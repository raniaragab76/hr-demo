import { Router } from 'express';
import { one, many } from '../lib/db.mjs';
import { requirePerm } from '../lib/perms.mjs';
import { audit, ok, fail, doctorsOf, nextQueueNo } from '../lib/helpers.mjs';
import { isoDate, weekdayOf, hhmm, minutesOf, toHHMM } from '../lib/util.mjs';

const r = Router();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function gcd(a, b) { return b ? gcd(b, a % b) : a; }

function buildSlots(startMin, endMin, step) {
  const out = [];
  for (let m = startMin; m + step <= endMin; m += step) out.push(m);
  return out;
}

// Working slots for one doctor on one date, honouring shifts and time off.
export async function slotsFor(client, doctorId, date) {
  const wd = weekdayOf(date);
  const shifts = await many(client,
    `select * from doctor_schedules where doctor_id = $1 and weekday = $2 and is_active order by start_time`,
    [doctorId, wd]);
  const ex = await one(client,
    `select * from schedule_exceptions where doctor_id = $1 and on_date = $2`, [doctorId, date]);

  if (ex && ex.is_closed) return { slots: [], step: 20, closed: true, note: ex.note };

  let windows = shifts.map((s) => ({
    start: minutesOf(hhmm(s.start_time)),
    end: minutesOf(hhmm(s.end_time)),
    step: s.slot_minutes
  }));

  if (ex && ex.start_time && ex.end_time) {
    const step = windows[0] ? windows[0].step : 20;
    windows = [{ start: minutesOf(hhmm(ex.start_time)), end: minutesOf(hhmm(ex.end_time)), step }];
  }

  const slots = [];
  let step = 20;
  for (const w of windows) {
    step = step || w.step;
    slots.push(...buildSlots(w.start, w.end, w.step));
  }
  return { slots: [...new Set(slots)].sort((a, b) => a - b), step, closed: false };
}

async function loadDay(client, date) {
  const doctors = await doctorsOf(client);
  const cols = [];
  for (const d of doctors) {
    const { slots, step, closed, note } = await slotsFor(client, d.id, date);
    const appts = await many(client, `
      select a.*, p.full_name as patient_name, p.code as patient_code, p.phone as patient_phone
      from appointments a join patients p on p.id = a.patient_id
      where a.doctor_id = $1 and a.appt_date = $2 and a.status <> 'cancelled'
      order by a.start_time`, [d.id, date]);
    if (!slots.length && !appts.length) continue;
    cols.push({ doctor: d, slots, step, closed, note, appts });
  }
  return cols;
}

function buildGrid(cols) {
  if (!cols.length) return { rows: [], startMin: 0, step: 20 };

  let step = 0;
  const marks = [];
  for (const c of cols) {
    if (c.step) step = step ? gcd(step, c.step) : c.step;
    for (const s of c.slots) marks.push(s);
    for (const a of c.appts) {
      marks.push(minutesOf(hhmm(a.start_time)));
      marks.push(minutesOf(hhmm(a.end_time)));
    }
  }
  for (const m of marks) step = step ? gcd(step, m) : m;
  step = Math.min(Math.max(step || 20, 5), 60);

  const allStarts = cols.flatMap((c) => [...c.slots, ...c.appts.map((a) => minutesOf(hhmm(a.start_time)))]);
  const allEnds = cols.flatMap((c) => [...c.slots.map((s) => s + c.step), ...c.appts.map((a) => minutesOf(hhmm(a.end_time)))]);
  const startMin = Math.floor(Math.min(...allStarts) / step) * step;
  const endMin = Math.ceil(Math.max(...allEnds) / step) * step;

  const prep = cols.map((c) => {
    const slotSet = new Set(c.slots);
    const apptAt = new Map();
    const occupied = new Set();
    for (const a of c.appts) {
      const s = minutesOf(hhmm(a.start_time));
      const e = minutesOf(hhmm(a.end_time));
      apptAt.set(s, a);
      for (let m = s; m < e; m += step) occupied.add(m);
    }
    return { ...c, slotSet, apptAt, occupied };
  });

  const rows = [];
  for (let t = startMin; t < endMin; t += step) {
    const cells = prep.map((c) => {
      const a = c.apptAt.get(t);
      if (a) {
        const dur = minutesOf(hhmm(a.end_time)) - minutesOf(hhmm(a.start_time));
        return { type: 'appt', appt: a, rowspan: Math.max(1, Math.round(dur / step)) };
      }
      if (c.occupied.has(t)) return { type: 'span' };
      if (c.slotSet.has(t)) return { type: 'free', time: toHHMM(t) };
      return { type: 'off' };
    });
    rows.push({ time: toHHMM(t), cells });
  }
  return { rows, startMin, step };
}

r.get('/appointments', requirePerm('appointments.view'), async (req, res, next) => {
  try {
    const date = DATE_RE.test(String(req.query.date || '')) ? String(req.query.date) : isoDate();
    const cols = await loadDay(req.db, date);
    const { rows, step } = buildGrid(cols);
    const patients = await many(req.db, `select id, code, full_name, phone from patients order by full_name limit 500`);
    const doctors = await doctorsOf(req.db);
    res.render('appointments', {
      title: req.t('appt.title'), page: 'appointments', date, cols, rows, step,
      patients, doctors, today: isoDate(), flash: req.query.ok || null, err: req.query.err || null
    });
  } catch (e) { next(e); }
});

r.get('/appointments/new', requirePerm('appointments.create'), async (req, res, next) => {
  try {
    const date = DATE_RE.test(String(req.query.date || '')) ? String(req.query.date) : isoDate();
    const doctors = await doctorsOf(req.db);
    const patients = await many(req.db, `select id, code, full_name, phone from patients order by full_name limit 500`);
    const doctorId = req.query.doctor_id || (doctors[0] && doctors[0].id);
    let slots = [];
    if (doctorId) {
      const s = await slotsFor(req.db, doctorId, date);
      const taken = await many(req.db,
        `select start_time from appointments where doctor_id = $1 and appt_date = $2 and status in ('booked','arrived','in_progress','done')`,
        [doctorId, date]);
      const takenSet = new Set(taken.map((t) => hhmm(t.start_time)));
      slots = s.slots.map((m) => ({ time: toHHMM(m), free: !takenSet.has(toHHMM(m)) }));
    }
    res.render('appointment_new', {
      title: req.t('appt.book'), page: 'appointments', date, doctors, patients, doctorId,
      slots, walkin: req.query.walkin === '1', preselect: req.query.time || '',
      err: req.query.err || null
    });
  } catch (e) { next(e); }
});

r.post('/appointments', requirePerm('appointments.create'), async (req, res, next) => {
  try {
    const date = String(req.body.date || isoDate());
    const doctorId = String(req.body.doctor_id || '');
    const patientId = String(req.body.patient_id || '');
    const walkin = req.body.walkin === '1';
    if (!doctorId || !patientId || !DATE_RE.test(date)) {
      return res.redirect(`/appointments/new?err=1&date=${date}`);
    }
    const { slots, step } = await slotsFor(req.db, doctorId, date);
    let startMin;
    if (walkin) {
      const now = new Date();
      startMin = Math.round((now.getHours() * 60 + now.getMinutes()) / step) * step;
      if (slots.length) startMin = Math.max(startMin, slots[0]);
    } else {
      const t = String(req.body.start_time || '');
      if (!TIME_RE.test(t)) return res.redirect(`/appointments/new?err=1&date=${date}&doctor_id=${doctorId}`);
      startMin = minutesOf(t);
    }
    if (slots.length && !slots.includes(startMin)) {
      return res.redirect(`/appointments?date=${date}&err=off_hours`);
    }
    const start = toHHMM(startMin);
    const end = toHHMM(startMin + step);
    const status = walkin ? 'arrived' : 'booked';
    const queueNo = walkin ? await nextQueueNo(req.db, date) : null;
    const row = await one(req.db, `
      insert into appointments (tenant_id, branch_id, patient_id, doctor_id, appt_date, start_time, end_time,
                                status, source, queue_no, notes, created_by)
      values (current_setting('app.tenant_id')::uuid,
              (select id from branches where is_default order by created_at limit 1),
              $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      returning id`, [patientId, doctorId, date, start, end, status, walkin ? 'walkin' : 'booking', queueNo,
      String(req.body.notes || '') || null, req.user.id]);
    await audit(req, walkin ? 'walkin_created' : 'appointment_created', 'appointment', row.id,
      { date, start, doctor_id: doctorId, patient_id: patientId });
    res.redirect(`/appointments?date=${date}&ok=${walkin ? 'walkin' : 'booked'}`);
  } catch (e) {
    if (e.code === '23505') return res.redirect(`/appointments?date=${req.body.date || isoDate()}&err=conflict`);
    next(e);
  }
});

// Drag and drop reschedule (JSON).
r.post('/appointments/:id/move', requirePerm('appointments.move'), async (req, res, next) => {
  try {
    const id = req.params.id;
    const appt = await one(req.db, 'select * from appointments where id = $1', [id]);
    if (!appt) return fail(res, req.t('errors.notfound'), 404);
    const date = String(req.body.date || appt.appt_date);
    const doctorId = String(req.body.doctor_id || appt.doctor_id);
    const time = String(req.body.start_time || '');
    if (!DATE_RE.test(date) || !TIME_RE.test(time)) return fail(res, req.t('flash.required'));

    const { slots, step } = await slotsFor(req.db, doctorId, date);
    const startMin = minutesOf(time);
    if (!slots.includes(startMin)) return fail(res, req.t('appt.off_hours'));
    const dur = minutesOf(hhmm(appt.end_time)) - minutesOf(hhmm(appt.start_time)) || step;
    const end = toHHMM(startMin + dur);
    const clash = await one(req.db, `
      select 1 from appointments
      where doctor_id = $1 and appt_date = $2 and id <> $3
        and status in ('booked','arrived','in_progress','done')
        and start_time < $5::time and end_time > $4::time`, [doctorId, date, id, time, end]);
    if (clash) return fail(res, req.t('appt.conflict'), 409);

    await req.db.query(`
      update appointments set doctor_id = $2, appt_date = $3, start_time = $4, end_time = $5, updated_at = now()
      where id = $1`, [id, doctorId, date, time, end]);
    await audit(req, 'appointment_moved', 'appointment', id,
      { from: { date: appt.appt_date, time: hhmm(appt.start_time), doctor_id: appt.doctor_id },
        to: { date, time, doctor_id: doctorId } });
    return ok(res, { date, start_time: time, end_time: end });
  } catch (e) {
    if (e.code === '23505') return fail(res, req.t('appt.conflict'), 409);
    next(e);
  }
});

r.post('/appointments/:id/status', requirePerm('appointments.status'), async (req, res, next) => {
  try {
    const id = req.params.id;
    const status = String(req.body.status || '');
    const allowed = ['arrived', 'in_progress', 'done', 'no_show', 'cancelled'];
    if (!allowed.includes(status)) return res.redirect('/queue');
    const appt = await one(req.db, 'select * from appointments where id = $1', [id]);
    if (!appt) return res.redirect('/queue');

    let queueNo = appt.queue_no;
    if (status === 'arrived' && !queueNo) queueNo = await nextQueueNo(req.db, appt.appt_date);
    await req.db.query(
      `update appointments set status = $2, queue_no = $3, updated_at = now() where id = $1`,
      [id, status, queueNo]);

    let visitId = null;
    if (status === 'in_progress') {
      const existing = await one(req.db, 'select id from visits where appointment_id = $1 limit 1', [id]);
      if (existing) visitId = existing.id;
      else {
        const v = await one(req.db, `
          insert into visits (tenant_id, patient_id, doctor_id, appointment_id, code, created_by)
          values (current_setting('app.tenant_id')::uuid, $1, $2, $3,
                  'V-' || lpad(nextval('visit_code_seq')::text, 5, '0'), $4)
          returning id`, [appt.patient_id, appt.doctor_id, id, req.user.id]);
        visitId = v.id;
      }
    }
    await audit(req, `appointment_${status}`, 'appointment', id, { queue_no: queueNo });

    if (req.body.redirect === 'visit' && visitId) return res.redirect(`/visits/${visitId}`);
    return res.redirect(req.body.back ? String(req.body.back) : '/queue');
  } catch (e) { next(e); }
});

// --- waiting queue ---
r.get('/queue', requirePerm('queue.view'), async (req, res, next) => {
  try {
    const today = isoDate();
    const rows = await many(req.db, `
      select a.*, p.full_name as patient_name, p.code as patient_code, p.phone as patient_phone,
             u.full_name_ar as doctor_name, u.specialty_ar,
             (select v.id from visits v where v.appointment_id = a.id limit 1) as visit_id
      from appointments a
      join patients p on p.id = a.patient_id
      join users u on u.id = a.doctor_id
      where a.appt_date = $1 and a.status in ('arrived','in_progress')
      order by a.queue_no nulls last, a.start_time`, [today]);
    const done = await many(req.db, `
      select a.*, p.full_name as patient_name, u.full_name_ar as doctor_name
      from appointments a join patients p on p.id = a.patient_id join users u on u.id = a.doctor_id
      where a.appt_date = $1 and a.status = 'done' order by a.updated_at desc limit 8`, [today]);
    const now = Date.now();
    res.render('queue', {
      title: req.t('queue.title'), page: 'queue', rows, done, now, today,
      flash: req.query.ok || null
    });
  } catch (e) { next(e); }
});

// --- schedules ---
r.get('/schedule', requirePerm('schedule.view'), async (req, res, next) => {
  try {
    const doctors = await doctorsOf(req.db);
    const shifts = await many(req.db, `
      select s.*, u.full_name_ar as doctor_name from doctor_schedules s
      join users u on u.id = s.doctor_id
      order by u.full_name_ar, s.weekday, s.start_time`);
    const exceptions = await many(req.db, `
      select e.*, u.full_name_ar as doctor_name from schedule_exceptions e
      join users u on u.id = e.doctor_id
      where e.on_date >= current_date order by e.on_date limit 20`);
    res.render('schedule', {
      title: req.t('schedule.title'), page: 'schedule', doctors, shifts, exceptions,
      flash: req.query.ok || null, err: req.query.err || null
    });
  } catch (e) { next(e); }
});

r.post('/schedule', requirePerm('schedule.manage'), async (req, res, next) => {
  try {
    const doctorId = String(req.body.doctor_id || '');
    const weekday = Number(req.body.weekday);
    const from = String(req.body.start_time || '');
    const to = String(req.body.end_time || '');
    const slot = Number(req.body.slot_minutes || 20);
    if (!doctorId || !TIME_RE.test(from) || !TIME_RE.test(to) || minutesOf(to) <= minutesOf(from)) {
      return res.redirect('/schedule?err=1');
    }
    const row = await one(req.db, `
      insert into doctor_schedules (tenant_id, branch_id, doctor_id, weekday, start_time, end_time, slot_minutes)
      values (current_setting('app.tenant_id')::uuid,
              (select id from branches where is_default order by created_at limit 1),
              $1, $2, $3, $4, $5) returning id`,
      [doctorId, weekday, from, to, Math.min(Math.max(slot, 5), 120)]);
    await audit(req, 'shift_added', 'doctor_schedule', row.id, { doctor_id: doctorId, weekday, from, to, slot });
    res.redirect('/schedule?ok=shift');
  } catch (e) { next(e); }
});

r.post('/schedule/:id/delete', requirePerm('schedule.manage'), async (req, res, next) => {
  try {
    await req.db.query('update doctor_schedules set is_active = false where id = $1', [req.params.id]);
    await audit(req, 'shift_removed', 'doctor_schedule', req.params.id);
    res.redirect('/schedule?ok=deleted');
  } catch (e) { next(e); }
});

r.post('/schedule/exceptions', requirePerm('schedule.manage'), async (req, res, next) => {
  try {
    const doctorId = String(req.body.doctor_id || '');
    const onDate = String(req.body.on_date || '');
    if (!doctorId || !DATE_RE.test(onDate)) return res.redirect('/schedule?err=1');
    await req.db.query(`
      insert into schedule_exceptions (tenant_id, doctor_id, on_date, is_closed, start_time, end_time, note)
      values (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6)
      on conflict (tenant_id, doctor_id, on_date) do update
        set is_closed = excluded.is_closed, start_time = excluded.start_time,
            end_time = excluded.end_time, note = excluded.note`,
      [doctorId, onDate, req.body.is_closed !== '0',
       req.body.start_time || null, req.body.end_time || null, String(req.body.note || '') || null]);
    await audit(req, 'schedule_exception_added', 'schedule_exception', null, { doctor_id: doctorId, on_date: onDate });
    res.redirect('/schedule?ok=exception');
  } catch (e) { next(e); }
});

r.post('/schedule/exceptions/:id/delete', requirePerm('schedule.manage'), async (req, res, next) => {
  try {
    await req.db.query('delete from schedule_exceptions where id = $1', [req.params.id]);
    await audit(req, 'schedule_exception_removed', 'schedule_exception', req.params.id);
    res.redirect('/schedule?ok=deleted');
  } catch (e) { next(e); }
});

export default r;
