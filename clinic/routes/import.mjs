// Patient import from a spreadsheet: preview first, then commit.
import { Router } from 'express';
import multer from 'multer';
import { one, many } from '../lib/db.mjs';
import { requirePerm } from '../lib/perms.mjs';
import { audit } from '../lib/helpers.mjs';
import { readSheet, excelDate } from '../lib/sheet.mjs';

const r = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });
const MAX_ROWS = 1000;

const FIELDS = [
  { key: 'full_name', required: true, aliases: ['الاسم', 'اسم المريض', 'الاسم بالكامل', 'name', 'full name', 'full_name', 'patient'] },
  { key: 'phone', aliases: ['الهاتف', 'الموبايل', 'الموبايل/الهاتف', 'التليفون', 'phone', 'mobile', 'phone number'] },
  { key: 'alt_phone', aliases: ['هاتف بديل', 'رقم بديل', 'alt phone', 'alt_phone', 'phone2'] },
  { key: 'gender', aliases: ['النوع', 'الجنس', 'gender', 'sex'] },
  { key: 'birth_date', aliases: ['تاريخ الميلاد', 'الميلاد', 'birth date', 'birth_date', 'dob', 'birthday'] },
  { key: 'national_id', aliases: ['الرقم القومي', 'القومي', 'national id', 'national_id'] },
  { key: 'address', aliases: ['العنوان', 'address'] },
  { key: 'notes', aliases: ['ملاحظات', 'notes', 'note'] }
];

function norm(s) {
  return String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function mapColumns(headers) {
  const map = {};
  const used = new Set();
  for (const f of FIELDS) {
    const idx = headers.findIndex((h, i) => !used.has(i) && f.aliases.includes(norm(h)));
    if (idx >= 0) { map[f.key] = idx; used.add(idx); }
  }
  return map;
}

function parseGender(v) {
  const s = norm(v);
  if (!s) return null;
  if (['ذكر', 'رجل', 'ولد', 'male', 'm', '1'].includes(s)) return 'male';
  if (['أنثى', 'انثى', 'سيدة', 'بنت', 'female', 'f', '2'].includes(s)) return 'female';
  return undefined;
}

function parseDate(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const dmy = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/);
  if (dmy) {
    const d = Number(dmy[1]); const m = Number(dmy[2]); const y = Number(dmy[3]);
    if (d >= 1 && d <= 31 && m >= 1 && m <= 12) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return undefined;
  }
  if (/^\d+(\.\d+)?$/.test(s) && Number(s) > 1000) return excelDate(s) || undefined;
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime()) && parsed.getFullYear() > 1900 && parsed.getFullYear() < 2100) {
    return parsed.toISOString().slice(0, 10);
  }
  return undefined;
}

function parsePhone(v) {
  const s = String(v || '').replace(/[^\d+]/g, '').trim();
  if (!s) return null;
  if (s.replace(/\D/g, '').length < 6 || s.length > 20) return undefined;
  return s;
}

function rowToPatient(cells, map, line) {
  const get = (k) => (map[k] === undefined ? '' : (cells[map[k]] ?? ''));
  const out = { line, raw: cells.join(' | ').slice(0, 200) };
  const name = String(get('full_name')).trim().replace(/\s+/g, ' ');
  if (!name || name.length < 2) { out.error = 'name'; return out; }
  out.full_name = name;

  const phone = parsePhone(get('phone'));
  if (phone === undefined) { out.error = 'phone'; return out; }
  out.phone = phone;

  const alt = parsePhone(get('alt_phone'));
  out.alt_phone = alt === undefined ? null : alt;

  const gender = parseGender(get('gender'));
  if (gender === undefined) { out.error = 'gender'; return out; }
  out.gender = gender;

  const bd = parseDate(get('birth_date'));
  if (bd === undefined) { out.error = 'birth_date'; return out; }
  out.birth_date = bd;

  out.national_id = String(get('national_id')).trim() || null;
  out.address = String(get('address')).trim() || null;
  out.notes = String(get('notes')).trim() || null;
  return out;
}

r.get('/import', requirePerm('import.manage'), async (req, res, next) => {
  try {
    const batches = await many(req.db, `
      select b.*, u.full_name_ar as actor from import_batches b
      left join users u on u.id = b.actor_id
      order by b.at desc limit 8`);
    res.render('import', {
      title: req.t('imp.title'), page: 'import', batches, preview: null, payload: null,
      flash: req.query.ok || null, err: req.query.err || null,
      counts: req.query.c ? { created: Number(req.query.c), skipped: Number(req.query.s), failed: Number(req.query.f) } : null
    });
  } catch (e) { next(e); }
});

r.get('/import/template.csv', requirePerm('import.manage'), (req, res) => {
  const rows = [
    'الاسم,الهاتف,النوع,تاريخ الميلاد,الرقم القومي,العنوان,ملاحظات',
    'منى سعيد,01001234567,أنثى,1990-04-12,,مدينة نصر,حساسية بنسلين',
    'أحمد فتحي,01112223333,ذكر,1985-11-03,,المعادي,'
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="eyada-patients-template.csv"');
  res.send('\uFEFF' + rows.join('\n'));
});

r.post('/import', requirePerm('import.manage'), upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file || !req.file.buffer || !req.file.buffer.length) return res.redirect('/import?err=nofile');
    let sheet;
    try {
      sheet = readSheet(req.file.buffer, req.file.originalname);
    } catch (e) {
      return res.redirect('/import?err=parse');
    }
    if (!sheet.headers.length) return res.redirect('/import?err=empty');
    const map = mapColumns(sheet.headers);
    if (map.full_name === undefined) return res.redirect('/import?err=noname');

    const rows = sheet.rows.slice(0, MAX_ROWS).map((cells, i) => rowToPatient(cells, map, i + 2));

    // duplicate check: same phone, or same name with no phone
    const phones = rows.filter((x) => x.phone).map((x) => x.phone);
    const existingPhones = new Set();
    if (phones.length) {
      const found = await many(req.db, `select phone from patients where phone = any($1::text[])`, [phones]);
      found.forEach((f) => existingPhones.add(f.phone));
    }
    const names = rows.filter((x) => !x.phone && !x.error).map((x) => x.full_name);
    const existingNames = new Set();
    if (names.length) {
      const found = await many(req.db, `select full_name from patients where full_name = any($1::text[])`, [names]);
      found.forEach((f) => existingNames.add(f.full_name));
    }

    for (const row of rows) {
      if (row.error) { row.status = 'error'; continue; }
      const dup = row.phone ? existingPhones.has(row.phone) : existingNames.has(row.full_name);
      row.status = dup ? 'dup' : 'new';
      if (!dup && row.phone) existingPhones.add(row.phone);
      if (!dup && !row.phone) existingNames.add(row.full_name);
    }

    const summary = {
      total: rows.length,
      new: rows.filter((x) => x.status === 'new').length,
      dup: rows.filter((x) => x.status === 'dup').length,
      error: rows.filter((x) => x.status === 'error').length,
      headers: sheet.headers,
      mapped: Object.keys(map)
    };
    res.render('import', {
      title: req.t('imp.title'), page: 'import', batches: [],
      preview: rows.slice(0, 300), payload: JSON.stringify(rows.filter((x) => x.status === 'new').map((x) => ({
        full_name: x.full_name, phone: x.phone, alt_phone: x.alt_phone, gender: x.gender,
        birth_date: x.birth_date, national_id: x.national_id, address: x.address, notes: x.notes
      }))),
      summary, filename: req.file.originalname,
      flash: null, err: null, counts: null
    });
  } catch (e) { next(e); }
});

r.post('/import/commit', requirePerm('import.manage'), async (req, res, next) => {
  try {
    let rows = [];
    try { rows = JSON.parse(String(req.body.payload || '[]')); } catch { rows = []; }
    if (!Array.isArray(rows) || !rows.length) return res.redirect('/import?err=empty');
    rows = rows.slice(0, MAX_ROWS);

    let created = 0; let skipped = 0; let failed = 0;
    const branch = await one(req.db, 'select id from branches where is_default order by created_at limit 1');
    for (const row of rows) {
      const name = String(row.full_name || '').trim();
      if (!name) { failed++; continue; }
      const phone = row.phone ? String(row.phone).trim() : null;
      if (phone) {
        const dup = await one(req.db, 'select 1 from patients where phone = $1', [phone]);
        if (dup) { skipped++; continue; }
      }
      try {
        await req.db.query(`
          insert into patients (tenant_id, branch_id, code, full_name, phone, alt_phone, gender, birth_date,
                                national_id, address, notes, created_by)
          values (current_setting('app.tenant_id')::uuid, $1,
                  'P-' || lpad(nextval('patient_code_seq')::text, 5, '0'),
                  $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [branch ? branch.id : null, name, phone, row.alt_phone || null,
           row.gender === 'male' || row.gender === 'female' ? row.gender : null,
           row.birth_date || null, row.national_id || null, row.address || null, row.notes || null,
           req.user.id]);
        created++;
      } catch (e) {
        failed++;
      }
    }

    await req.db.query(`
      insert into import_batches (tenant_id, kind, filename, total, created, skipped, failed, actor_id)
      values (current_setting('app.tenant_id')::uuid, 'patients', $1, $2, $3, $4, $5, $6)`,
      [String(req.body.filename || ''), rows.length, created, skipped, failed, req.user.id]);
    await audit(req, 'patients_imported', 'patient', null, { created, skipped, failed });

    res.redirect(`/import?ok=done&c=${created}&s=${skipped}&f=${failed}`);
  } catch (e) { next(e); }
});

export default r;
