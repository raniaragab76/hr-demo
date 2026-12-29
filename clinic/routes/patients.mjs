import { Router } from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { one, many } from '../lib/db.mjs';
import { requirePerm, canExportPatients } from '../lib/perms.mjs';
import { audit } from '../lib/helpers.mjs';
import { config } from '../lib/config.mjs';
import { isoDate, hhmm } from '../lib/util.mjs';
import { doctorsOf } from '../lib/helpers.mjs';
import { sendCsv, d, m } from '../lib/csvout.mjs';

const r = Router();

const ALLOWED = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/tiff']);
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = path.join(config.uploadDir, req.tenant.slug);
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase().slice(0, 8).replace(/[^.a-z0-9]/g, '');
    cb(null, `${crypto.randomUUID()}${ext}`);
  }
});
const upload = multer({ storage, limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, ALLOWED.has(file.mimetype)) });

function fixName(name) {
  try { return Buffer.from(name, 'latin1').toString('utf8'); } catch { return name; }
}

// --- patient list ---
r.get('/patients', requirePerm('patients.view'), async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    const like = `%${q}%`;
    const rows = await many(req.db, `
      select p.*,
             (select max(v.visit_date) from visits v where v.patient_id = p.id) as last_visit,
             (select count(*) from visits v where v.patient_id = p.id) as visit_count
      from patients p
      where ($1 = '' or p.full_name ilike $2 or p.phone ilike $2 or p.code ilike $2)
      order by p.created_at desc limit 60`, [q, like]);
    const total = await one(req.db, 'select count(*)::int as n from patients');
    res.render('patients', {
      title: req.t('patients.title'), page: 'patients', rows, q, total: total.n,
      canExport: canExportPatients(req.user),
      flash: req.query.ok || null
    });
  } catch (e) { next(e); }
});

r.get('/patients/export.csv', requirePerm('patients.view'), async (req, res, next) => {
  try {
    if (!canExportPatients(req.user)) {
      return res.status(403).render('error', {
        title: req.t('errors.forbidden_title'), message: req.t('patients.export_forbidden'), user: req.user
      });
    }
    const q = String(req.query.q || '').trim();
    const like = `%${q}%`;
    const rows = await many(req.db, `
      select p.code, p.full_name, p.phone, p.alt_phone, p.gender, p.birth_date,
             p.national_id, p.address, p.notes, p.created_at,
             (select count(*) from visits v where v.patient_id = p.id)::int as visits,
             (select max(v.visit_date) from visits v where v.patient_id = p.id) as last_visit
      from patients p
      where ($1 = '' or p.full_name ilike $2 or p.phone ilike $2 or p.code ilike $2)
      order by p.created_at desc`, [q, like]);
    await audit(req, 'patients_exported', 'patient', null, { rows: rows.length, q });
    sendCsv(res, `patients-${isoDate()}.csv`,
      ['الكود', 'الاسم', 'الهاتف', 'هاتف بديل', 'النوع', 'تاريخ الميلاد', 'الرقم القومي',
       'العنوان', 'ملاحظات', 'عدد الزيارات', 'آخر زيارة', 'تاريخ الإضافة'],
      rows.map((x) => [x.code, x.full_name, x.phone, x.alt_phone,
        x.gender === 'male' ? 'ذكر' : (x.gender === 'female' ? 'أنثى' : ''),
        d(x.birth_date), x.national_id, x.address, x.notes,
        x.visits, d(x.last_visit),
        d(x.created_at)]));
  } catch (e) { next(e); }
});

r.get('/patients/new', requirePerm('patients.create'), async (req, res, next) => {
  try {
    const branches = await many(req.db, 'select * from branches order by is_default desc, name_ar');
    res.render('patient_new', {
      title: req.t('patients.new'), page: 'patients', branches, next: req.query.next || '',
      err: req.query.err || null
    });
  } catch (e) { next(e); }
});

r.post('/patients', requirePerm('patients.create'), async (req, res, next) => {
  try {
    const name = String(req.body.full_name || '').trim();
    if (!name) return res.redirect('/patients/new?err=1');
    const row = await one(req.db, `
      insert into patients (tenant_id, branch_id, code, full_name, phone, alt_phone, gender, birth_date,
                            national_id, address, blood_type, notes, created_by)
      values (current_setting('app.tenant_id')::uuid, $1,
              'P-' || lpad(nextval('patient_code_seq')::text, 5, '0'),
              $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      returning id, code`,
      [req.body.branch_id || null, name, String(req.body.phone || '') || null,
       String(req.body.alt_phone || '') || null, req.body.gender || null,
       req.body.birth_date || null, String(req.body.national_id || '') || null,
       String(req.body.address || '') || null, String(req.body.blood_type || '') || null,
       String(req.body.notes || '') || null, req.user.id]);
    await audit(req, 'patient_created', 'patient', row.id, { code: row.code, name });
    if (req.body.next) return res.redirect(`${req.body.next}${String(req.body.next).includes('?') ? '&' : '?'}patient_id=${row.id}`);
    res.redirect(`/patients/${row.id}?ok=created`);
  } catch (e) { next(e); }
});

// --- patient file ---
r.get('/patients/:id', requirePerm('patients.view'), async (req, res, next) => {
  try {
    const patient = await one(req.db, `
      select p.*, b.name_ar as branch_name, u.full_name_ar as created_by_name
      from patients p left join branches b on b.id = p.branch_id left join users u on u.id = p.created_by
      where p.id = $1`, [req.params.id]);
    if (!patient) return res.status(404).render('error', { title: req.t('errors.notfound'), message: req.t('errors.notfound') });

    const visits = await many(req.db, `
      select v.*, u.full_name_ar as doctor_name,
             (select count(*) from prescriptions pr where pr.visit_id = v.id) as rx_count
      from visits v left join users u on u.id = v.doctor_id
      where v.patient_id = $1 order by v.visit_date desc limit 30`, [patient.id]);
    const vitals = await many(req.db, `
      select * from vitals where patient_id = $1 order by measured_at desc limit 12`, [patient.id]);
    const allergies = await many(req.db, `
      select * from allergies where patient_id = $1 order by noted_at desc`, [patient.id]);
    const attachments = await many(req.db, `
      select a.*, u.full_name_ar as uploaded_by_name from attachments a
      left join users u on u.id = a.uploaded_by
      where a.patient_id = $1 order by a.created_at desc`, [patient.id]);
    const prescriptions = await many(req.db, `
      select pr.*, u.full_name_ar as doctor_name, v.code as visit_code,
             (select count(*) from prescription_items i where i.prescription_id = pr.id) as items
      from prescriptions pr left join users u on u.id = pr.doctor_id
      left join visits v on v.id = pr.visit_id
      where pr.patient_id = $1 order by pr.issued_at desc limit 10`, [patient.id]);
    const doctors = await doctorsOf(req.db);
    res.render('patient_file', {
      title: req.t('patients.file'), page: 'patients', patient, visits, vitals, allergies,
      attachments, prescriptions, doctors, flash: req.query.ok || null, err: req.query.err || null
    });
  } catch (e) { next(e); }
});

r.post('/patients/:id/vitals', requirePerm('vitals.write'), async (req, res, next) => {
  try {
    const num = (v) => (v === '' || v === undefined || v === null ? null : Number(v));
    await req.db.query(`
      insert into vitals (tenant_id, patient_id, visit_id, temp_c, pulse, bp_sys, bp_dia, spo2,
                          weight_kg, height_cm, glucose, notes, recorded_by)
      values (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [req.params.id, req.body.visit_id || null, num(req.body.temp_c), num(req.body.pulse),
       num(req.body.bp_sys), num(req.body.bp_dia), num(req.body.spo2), num(req.body.weight_kg),
       num(req.body.height_cm), num(req.body.glucose), String(req.body.notes || '') || null, req.user.id]);
    await audit(req, 'vitals_recorded', 'patient', req.params.id);
    res.redirect(`/patients/${req.params.id}?ok=vitals`);
  } catch (e) { next(e); }
});

r.post('/patients/:id/allergies', requirePerm('allergies.write'), async (req, res, next) => {
  try {
    const substance = String(req.body.substance || '').trim();
    if (!substance) return res.redirect(`/patients/${req.params.id}`);
    await req.db.query(`
      insert into allergies (tenant_id, patient_id, substance, severity, reaction, recorded_by)
      values (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5)`,
      [req.params.id, substance, req.body.severity || 'moderate', String(req.body.reaction || '') || null, req.user.id]);
    await audit(req, 'allergy_added', 'patient', req.params.id, { substance });
    res.redirect(`/patients/${req.params.id}?ok=allergy`);
  } catch (e) { next(e); }
});

r.post('/patients/:id/attachments', requirePerm('attachments.write'), upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.redirect(`/patients/${req.params.id}?err=file`);
    await req.db.query(`
      insert into attachments (tenant_id, patient_id, visit_id, kind, filename, stored_path, mime_type, byte_size, uploaded_by)
      values (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, $7, $8)`,
      [req.params.id, req.body.visit_id || null, req.body.kind || 'lab', fixName(req.file.originalname),
       req.file.path, req.file.mimetype, req.file.size, req.user.id]);
    await audit(req, 'attachment_uploaded', 'patient', req.params.id, { filename: fixName(req.file.originalname), kind: req.body.kind });
    res.redirect(`/patients/${req.params.id}?ok=uploaded`);
  } catch (e) { next(e); }
});

r.get('/attachments/:id/file', requirePerm('patients.view'), async (req, res, next) => {
  try {
    const a = await one(req.db, 'select * from attachments where id = $1', [req.params.id]);
    if (!a || !fs.existsSync(a.stored_path)) {
      return res.status(404).render('error', { title: req.t('errors.notfound'), message: req.t('errors.notfound') });
    }
    res.setHeader('Content-Type', a.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
    fs.createReadStream(a.stored_path).pipe(res);
  } catch (e) { next(e); }
});

// --- visits ---
r.post('/patients/:id/visits', requirePerm('visits.create'), async (req, res, next) => {
  try {
    const v = await one(req.db, `
      insert into visits (tenant_id, patient_id, doctor_id, code, complaint, created_by)
      values (current_setting('app.tenant_id')::uuid, $1, $2,
              'V-' || lpad(nextval('visit_code_seq')::text, 5, '0'), $3, $4)
      returning id`,
      [req.params.id, req.body.doctor_id || (req.user.role === 'doctor' ? req.user.id : null),
       String(req.body.complaint || '') || null, req.user.id]);
    await audit(req, 'visit_created', 'visit', v.id, { patient_id: req.params.id });
    res.redirect(`/visits/${v.id}`);
  } catch (e) { next(e); }
});

r.get('/visits/:id', requirePerm('patients.view'), async (req, res, next) => {
  try {
    const visit = await one(req.db, `
      select v.*, p.full_name as patient_name, p.code as patient_code, p.phone as patient_phone,
             p.gender, p.birth_date, u.full_name_ar as doctor_name, u.specialty_ar
      from visits v join patients p on p.id = v.patient_id left join users u on u.id = v.doctor_id
      where v.id = $1`, [req.params.id]);
    if (!visit) return res.status(404).render('error', { title: req.t('errors.notfound'), message: req.t('errors.notfound') });
    const rx = await one(req.db, 'select * from prescriptions where visit_id = $1 order by issued_at desc limit 1', [visit.id]);
    const items = rx ? await many(req.db, 'select * from prescription_items where prescription_id = $1 order by position', [rx.id]) : [];
    const allergies = await many(req.db, 'select * from allergies where patient_id = $1 order by noted_at desc', [visit.patient_id]);
    const vitals = await many(req.db, 'select * from vitals where patient_id = $1 order by measured_at desc limit 3', [visit.patient_id]);
    const drugs = await many(req.db, 'select id, name_ar, name_en, form, strength from drugs where is_active order by name_ar');
    const diseases = await many(req.db, 'select id, name_ar, name_en from diseases where is_active order by sort, name_ar');
    const pickedId = String(req.query.disease || '') || null;
    const picked = pickedId ? await one(req.db, 'select * from diseases where id = $1', [pickedId]) : null;
    let suggested = [];
    if (picked && (!rx || items.length === 0)) {
      suggested = await many(req.db, `
        select drug_name as name, dose, frequency, duration, route, notes
        from disease_drugs where disease_id = $1 order by position, drug_name`, [picked.id]);
    }
    res.render('visit', {
      title: req.t('visit.title'), page: 'patients', visit, rx, items, allergies, vitals, drugs,
      diseases, picked, suggested,
      flash: req.query.ok || null
    });
  } catch (e) { next(e); }
});

r.post('/visits/:id', requirePerm('visits.edit'), async (req, res, next) => {
  try {
    await req.db.query(`
      update visits set complaint = $2, diagnosis = $3, notes = $4, follow_up_date = $5 where id = $1`,
      [req.params.id, String(req.body.complaint || '') || null, String(req.body.diagnosis || '') || null,
       String(req.body.notes || '') || null, req.body.follow_up_date || null]);
    await audit(req, 'visit_saved', 'visit', req.params.id);
    res.redirect(`/visits/${req.params.id}?ok=visit`);
  } catch (e) { next(e); }
});

r.post('/visits/:id/prescription', requirePerm('prescriptions.write'), async (req, res, next) => {
  try {
    const visit = await one(req.db, 'select * from visits where id = $1', [req.params.id]);
    if (!visit) return res.redirect('/patients');
    const names = [].concat(req.body.drug_name || []);
    const keep = names.map((n, i) => ({
      name: String(n || '').trim(),
      dose: String([].concat(req.body.dose || [])[i] || ''),
      frequency: String([].concat(req.body.frequency || [])[i] || ''),
      duration: String([].concat(req.body.duration || [])[i] || ''),
      route: String([].concat(req.body.route || [])[i] || ''),
      notes: String([].concat(req.body.line_notes || [])[i] || '')
    })).filter((x) => x.name);

    const diseaseId = String(req.body.disease_id || '') || null;
    let rx = await one(req.db, 'select * from prescriptions where visit_id = $1 order by issued_at desc limit 1', [visit.id]);
    if (!rx) {
      rx = await one(req.db, `
        insert into prescriptions (tenant_id, patient_id, visit_id, doctor_id, created_by, disease_id)
        values (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5) returning *`,
        [visit.patient_id, visit.id, visit.doctor_id || req.user.id, req.user.id, diseaseId]);
    } else {
      await req.db.query('delete from prescription_items where prescription_id = $1', [rx.id]);
      await req.db.query('update prescriptions set disease_id = $2 where id = $1', [rx.id, diseaseId]);
    }
    let pos = 0;
    for (const k of keep) {
      await req.db.query(`
        insert into prescription_items (tenant_id, prescription_id, drug_name, dose, frequency, duration, route, notes, position)
        values (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, $7, $8)`,
        [rx.id, k.name, k.dose || null, k.frequency || null, k.duration || null, k.route || null, k.notes || null, pos++]);
    }
    await audit(req, 'prescription_saved', 'prescription', rx.id, { items: keep.length, visit_id: visit.id });
    res.redirect(`/visits/${visit.id}?ok=rx`);
  } catch (e) { next(e); }
});

// --- A4 print ---
r.get('/prescriptions/:id/print', requirePerm('patients.view'), async (req, res, next) => {
  try {
    const rx = await one(req.db, `
      select pr.*, p.full_name as patient_name, p.code as patient_code, p.gender, p.birth_date, p.phone,
             u.full_name_ar as doctor_name, u.specialty_ar, v.code as visit_code, v.diagnosis,
             s.name_ar as specialty_name, s.name_en as specialty_name_en,
             d.name_ar as disease_name, d.name_en as disease_name_en, d.allowed, d.forbidden
      from prescriptions pr join patients p on p.id = pr.patient_id
      left join users u on u.id = pr.doctor_id
      left join specialties s on s.id = u.specialty_id
      left join visits v on v.id = pr.visit_id
      left join diseases d on d.id = pr.disease_id
      where pr.id = $1`, [req.params.id]);
    if (!rx) return res.status(404).render('error', { title: req.t('errors.notfound'), message: req.t('errors.notfound') });
    const items = await many(req.db, 'select * from prescription_items where prescription_id = $1 order by position', [rx.id]);
    const branch = await one(req.db, 'select * from branches where is_default order by created_at limit 1');
    res.render('rx_print', { title: req.t('rx.title'), rx, items, branch, layout: false });
  } catch (e) { next(e); }
});

// --- drug autocomplete ---
r.get('/api/drugs', requirePerm('patients.view'), async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    const rows = await many(req.db, `
      select id, name_ar, name_en, form, strength from drugs
      where ($1 = '' or name_ar ilike $2 or name_en ilike $2 or generic ilike $2)
      order by name_ar limit 12`, [q, `%${q}%`]);
    res.json(rows);
  } catch (e) { next(e); }
});

export default r;

// --- suggested medicines for one disease ---
r.get('/api/diseases/:id/drugs', requirePerm('patients.view'), async (req, res, next) => {
  try {
    const rows = await many(req.db, `
      select drug_name as name, dose, frequency, duration, route, notes
      from disease_drugs where disease_id = $1 order by position, drug_name`, [req.params.id]);
    res.json({ items: rows });
  } catch (e) { next(e); }
});
