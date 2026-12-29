import { Router } from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { one, many } from '../lib/db.mjs';
import { requirePerm, ROLES, permsOf, PERM_LABELS } from '../lib/perms.mjs';
import { hashPassword } from '../lib/auth.mjs';
import { audit } from '../lib/helpers.mjs';

const r = Router();
const logoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 } });
const LOGO_DIR = path.join(process.cwd(), 'data', 'logos');
const LOGO_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg' };

r.get('/staff', requirePerm('staff.manage'), async (req, res, next) => {
  try {
    const staff = await many(req.db, `
      select id, email, full_name_ar, full_name_en, role, specialty_ar, specialty_en, share_pct, phone, is_active, created_at
      from users order by
        case role when 'owner' then 0 when 'doctor' then 1 when 'reception' then 2 when 'nurse' then 3 else 4 end,
        full_name_ar`);
    const matrix = ROLES.map((role) => ({
      role,
      perms: permsOf(role).map((p) => PERM_LABELS[p] || p)
    }));
    res.render('staff', {
      title: req.t('staff.title'), page: 'staff', staff, roles: ROLES, matrix,
      flash: req.query.ok || null, err: req.query.err || null
    });
  } catch (e) { next(e); }
});

r.post('/staff', requirePerm('staff.manage'), async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const name = String(req.body.full_name_ar || '').trim();
    const role = ROLES.includes(req.body.role) ? req.body.role : 'reception';
    const password = String(req.body.password || '');
    if (!email || !name || password.length < 6) return res.redirect('/staff?err=required');
    const exists = await one(req.db, 'select 1 from users where lower(email) = $1', [email]);
    if (exists) return res.redirect('/staff?err=exists');
    const specId = String(req.body.specialty_id || '') || null;
    const spec = specId ? await one(req.db, 'select * from specialties where id = $1', [specId]) : null;
    const row = await one(req.db, `
      insert into users (tenant_id, email, password_hash, full_name_ar, role, specialty_ar, specialty_en, specialty_id, share_pct, phone)
      values (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
      [email, hashPassword(password), name, role,
       spec ? spec.name_ar : (String(req.body.specialty_ar || '') || null),
       spec ? (spec.name_en || null) : null,
       spec ? spec.id : null,
       Number(req.body.share_pct || 0) || 0,
       String(req.body.phone || '') || null]);
    await audit(req, 'staff_created', 'user', row.id, { email, role });
    res.redirect('/staff?ok=created');
  } catch (e) { next(e); }
});


r.get('/staff/:id', requirePerm('staff.manage'), async (req, res, next) => {
  try {
    const person = await one(req.db, `
      select id, email, full_name_ar, full_name_en, role, specialty_ar, specialty_en, share_pct,
             phone, is_active, created_at
      from users where id = $1`, [req.params.id]);
    if (!person) return res.status(404).render('error', { title: req.t('errors.notfound'), message: req.t('errors.notfound') });
    const owners = await one(req.db, "select count(*)::int as n from users where role = 'owner' and is_active");
    const stats = await one(req.db, `
      select (select count(*) from appointments where doctor_id = $1)::int as appointments,
             (select count(*) from visits where doctor_id = $1)::int as visits,
             (select count(*) from invoices where created_by = $1)::int as invoices`, [person.id]);
    const specialties = await many(req.db, 'select * from specialties where is_active order by sort, name_ar');
    res.render('staff_edit', {
      title: person.full_name_ar, page: 'staff', person, roles: ROLES, owners: owners.n, stats, specialties,
      flash: req.query.ok || null, err: req.query.err || null
    });
  } catch (e) { next(e); }
});

r.post('/staff/:id', requirePerm('staff.manage'), async (req, res, next) => {
  try {
    const person = await one(req.db, 'select * from users where id = $1', [req.params.id]);
    if (!person) return res.status(404).render('error', { title: req.t('errors.notfound'), message: req.t('errors.notfound') });
    const role = ROLES.includes(req.body.role) ? req.body.role : person.role;
    const active = req.body.is_active === '1';
    const owners = await one(req.db, "select count(*)::int as n from users where role = 'owner' and is_active");

    // a clinic must keep one active owner
    if (person.role === 'owner' && owners.n <= 1 && (role !== 'owner' || !active)) {
      return res.redirect(`/staff/${person.id}?err=last_owner`);
    }
    const specId = String(req.body.specialty_id || '') || null;
    const spec = specId ? await one(req.db, 'select * from specialties where id = $1', [specId]) : null;
    await req.db.query(`
      update users set full_name_ar = $2, full_name_en = $3, role = $4, specialty_ar = $5,
             specialty_en = $6, share_pct = $7, phone = $8, is_active = $9, default_fee = $10,
             specialty_id = $11
      where id = $1`,
      [person.id, String(req.body.full_name_ar || person.full_name_ar).trim(),
       String(req.body.full_name_en || '') || null, role,
       spec ? spec.name_ar : (String(req.body.specialty_ar || '') || null),
       spec ? (spec.name_en || null) : (String(req.body.specialty_en || '') || null),
       Number(req.body.share_pct || 0) || 0, String(req.body.phone || '') || null,
       active, Number(req.body.default_fee || 0) || 0, spec ? spec.id : null]);
    await audit(req, 'staff_updated', 'user', person.id, {
      role, active, name: req.body.full_name_ar, from_role: person.role
    });
    res.redirect(`/staff/${person.id}?ok=saved`);
  } catch (e) { next(e); }
});

r.post('/staff/:id/password', requirePerm('staff.manage'), async (req, res, next) => {
  try {
    const password = String(req.body.password || '');
    if (password.length < 6) return res.redirect(`/staff/${req.params.id}?err=pw`);
    await req.db.query('update users set password_hash = $2 where id = $1',
      [req.params.id, hashPassword(password)]);
    await req.db.query('delete from sessions where user_id = $1', [req.params.id]);
    await audit(req, 'staff_password_reset', 'user', req.params.id);
    res.redirect(`/staff/${req.params.id}?ok=pw`);
  } catch (e) { next(e); }
});

r.get('/settings', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    const tenant = await one(req.db, 'select * from tenants where id = current_setting(\'app.tenant_id\')::uuid');
    const branches = await many(req.db, 'select * from branches order by is_default desc, name_ar');
    const counts = await one(req.db, `
      select (select count(*) from patients)::int as patients,
             (select count(*) from appointments)::int as appointments,
             (select count(*) from visits)::int as visits,
             (select count(*) from users)::int as users`);
    const specialties = await many(req.db, 'select * from specialties order by sort, name_ar');
    res.render('settings', {
      title: req.t('settings.title'), page: 'settings', tenant, branches, counts, specialties,
      flash: req.query.ok || null
    });
  } catch (e) { next(e); }
});

r.post('/settings', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    const settings = {
      color: String(req.body.color || '#0f766e'),
      phone: String(req.body.phone || ''),
      address: String(req.body.address || ''),
      slogan_ar: String(req.body.slogan_ar || '')
    };
    await req.db.query(`
      update tenants set name_ar = $2, name_en = $3, settings = $4
      where id = current_setting('app.tenant_id')::uuid`,
      [req.tenant.id, String(req.body.name_ar || req.tenant.name_ar), String(req.body.name_en || req.tenant.name_en), JSON.stringify(settings)]);
    await audit(req, 'settings_saved', 'tenant', req.tenant.id, settings);
    res.redirect('/settings?ok=1');
  } catch (e) { next(e); }
});

r.post('/settings/logo', requirePerm('settings.manage'), logoUpload.single('logo'), async (req, res, next) => {
  try {
    const ext = req.file ? LOGO_TYPES[req.file.mimetype] : null;
    if (!ext) return res.redirect('/settings?err=logo');
    fs.mkdirSync(LOGO_DIR, { recursive: true });
    fs.writeFileSync(path.join(LOGO_DIR, `${req.tenant.id}.${ext}`), req.file.buffer);
    const tenant = await one(req.db, "select settings from tenants where id = current_setting('app.tenant_id')::uuid");
    const settings = { ...(tenant.settings || {}), logoExt: ext, logoAt: Date.now() };
    await req.db.query("update tenants set settings = $1 where id = current_setting('app.tenant_id')::uuid",
      [JSON.stringify(settings)]);
    await audit(req, 'logo_uploaded', 'tenant', req.tenant.id, { type: req.file.mimetype, bytes: req.file.size });
    res.redirect('/settings?ok=logo');
  } catch (e) { next(e); }
});

r.post('/settings/logo/remove', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    const tenant = await one(req.db, "select settings from tenants where id = current_setting('app.tenant_id')::uuid");
    const settings = { ...(tenant.settings || {}) };
    if (settings.logoExt) {
      try { fs.unlinkSync(path.join(LOGO_DIR, `${req.tenant.id}.${settings.logoExt}`)); } catch {}
    }
    delete settings.logoExt; delete settings.logoAt;
    await req.db.query("update tenants set settings = $1 where id = current_setting('app.tenant_id')::uuid",
      [JSON.stringify(settings)]);
    await audit(req, 'logo_removed', 'tenant', req.tenant.id);
    res.redirect('/settings?ok=logo');
  } catch (e) { next(e); }
});

r.get('/audit', requirePerm('audit.view'), async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    const actor = String(req.query.actor || '').trim();
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || '')) ? String(req.query.from) : '';
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || '')) ? String(req.query.to) : '';
    const before = String(req.query.before || '').trim();
    const limit = 80;

    const where = [];
    const params = [];
    if (q) {
      params.push('%' + q.toLowerCase() + '%');
      where.push(`(lower(a.action) like $${params.length} or lower(a.entity) like $${params.length}
                   or lower(coalesce(a.actor_name,'')) like $${params.length}
                   or lower(coalesce(a.detail::text,'')) like $${params.length})`);
    }
    if (actor) { params.push(actor); where.push(`a.actor_id = $${params.length}`); }
    if (from) { params.push(from); where.push(`a.at >= $${params.length}::date`); }
    if (to) { params.push(to); where.push(`a.at < ($${params.length}::date + interval '1 day')`); }
    if (before) { params.push(before); where.push(`a.at < $${params.length}::timestamptz`); }

    params.push(limit + 1);
    const rows = await many(req.db, `
      select a.*, u.full_name_ar as user_name from audit_log a
      left join users u on u.id = a.actor_id
      ${where.length ? 'where ' + where.join(' and ') : ''}
      order by a.at desc limit $${params.length}`, params);
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    const total = await one(req.db, `
      select count(*)::int as n from audit_log a
      ${where.length ? 'where ' + where.join(' and ') : ''}`,
      params.slice(0, params.length - 1));
    const actors = await many(req.db, `
      select distinct a.actor_id, coalesce(u.full_name_ar, a.actor_name) as name
      from audit_log a left join users u on u.id = a.actor_id
      where a.actor_id is not null order by name`);

    res.render('audit', {
      title: req.t('audit.title'), page: 'audit', rows: page, more, actors,
      filters: { q, actor, from, to, before }, total: total ? total.n : page.length
    });
  } catch (e) { next(e); }
});


// ---------- specialties (managed list, shown on every doctor) ----------
r.post('/settings/specialties', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    const nameAr = String(req.body.name_ar || '').trim();
    if (!nameAr) return res.redirect('/settings?ok=spec_err');
    const exists = await one(req.db, 'select 1 from specialties where name_ar = $1', [nameAr]);
    if (!exists) {
      await req.db.query(`
        insert into specialties (tenant_id, name_ar, name_en, sort)
        values (current_setting('app.tenant_id')::uuid, $1, $2, $3)`,
        [nameAr, String(req.body.name_en || '') || null, Number(req.body.sort || 0) || 0]);
      await audit(req, 'specialty_created', 'specialty', null, { name_ar: nameAr });
    }
    res.redirect('/settings?ok=spec');
  } catch (e) { next(e); }
});

r.post('/settings/specialties/:id', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    const spec = await one(req.db, 'select * from specialties where id = $1', [req.params.id]);
    if (!spec) return res.redirect('/settings');
    const nameAr = String(req.body.name_ar || spec.name_ar).trim();
    await req.db.query(`
      update specialties set name_ar = $2, name_en = $3, sort = $4, is_active = $5 where id = $1`,
      [spec.id, nameAr, String(req.body.name_en || '') || null,
       Number(req.body.sort || spec.sort) || 0, req.body.is_active === '1']);
    await req.db.query('update users set specialty_ar = $2 where specialty_id = $1', [spec.id, nameAr]);
    await audit(req, 'specialty_updated', 'specialty', spec.id, { name_ar: nameAr });
    res.redirect('/settings?ok=spec');
  } catch (e) { next(e); }
});

r.post('/settings/specialties/:id/delete', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    const used = await one(req.db, 'select count(*)::int as n from users where specialty_id = $1', [req.params.id]);
    if (used && used.n > 0) return res.redirect('/settings?ok=spec_used');
    await req.db.query('delete from specialties where id = $1', [req.params.id]);
    await audit(req, 'specialty_deleted', 'specialty', req.params.id);
    res.redirect('/settings?ok=spec');
  } catch (e) { next(e); }
});

// ---------- diseases catalogue (drives prescriptions) ----------
r.get('/diseases', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    const diseases = await many(req.db, `
      select d.*, (select count(*) from disease_drugs dd where dd.disease_id = d.id)::int as drugs
      from diseases d order by d.sort, d.name_ar`);
    res.render('diseases', {
      title: req.t('dis.title'), page: 'diseases', diseases,
      flash: req.query.ok || null
    });
  } catch (e) { next(e); }
});

r.post('/diseases', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    const nameAr = String(req.body.name_ar || '').trim();
    if (!nameAr) return res.redirect('/diseases');
    const exists = await one(req.db, 'select 1 from diseases where name_ar = $1', [nameAr]);
    if (exists) return res.redirect('/diseases?ok=exists');
    const row = await one(req.db, `
      insert into diseases (tenant_id, name_ar, name_en, allowed, forbidden, sort)
      values (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5) returning id`,
      [nameAr, String(req.body.name_en || '') || null, String(req.body.allowed || '') || null,
       String(req.body.forbidden || '') || null, Number(req.body.sort || 0) || 0]);
    await audit(req, 'disease_created', 'disease', row.id, { name_ar: nameAr });
    res.redirect(`/diseases/${row.id}?ok=1`);
  } catch (e) { next(e); }
});

r.get('/diseases/:id', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    const disease = await one(req.db, 'select * from diseases where id = $1', [req.params.id]);
    if (!disease) return res.status(404).render('error', { title: req.t('errors.notfound'), message: req.t('errors.notfound') });
    const items = await many(req.db, 'select * from disease_drugs where disease_id = $1 order by position, drug_name', [disease.id]);
    const drugs = await many(req.db, 'select id, name_ar, name_en, form, strength from drugs where is_active order by name_ar');
    res.render('disease_edit', {
      title: disease.name_ar, page: 'diseases', disease, items, drugs,
      flash: req.query.ok || null
    });
  } catch (e) { next(e); }
});

r.post('/diseases/:id', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    const disease = await one(req.db, 'select * from diseases where id = $1', [req.params.id]);
    if (!disease) return res.redirect('/diseases');
    await req.db.query(`
      update diseases set name_ar = $2, name_en = $3, allowed = $4, forbidden = $5, sort = $6, is_active = $7
      where id = $1`,
      [disease.id, String(req.body.name_ar || disease.name_ar).trim(), String(req.body.name_en || '') || null,
       String(req.body.allowed || '') || null, String(req.body.forbidden || '') || null,
       Number(req.body.sort || disease.sort) || 0, req.body.is_active === '1']);
    await audit(req, 'disease_updated', 'disease', disease.id, { name_ar: req.body.name_ar });
    res.redirect(`/diseases/${disease.id}?ok=1`);
  } catch (e) { next(e); }
});

r.post('/diseases/:id/delete', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    await req.db.query('delete from diseases where id = $1', [req.params.id]);
    await audit(req, 'disease_deleted', 'disease', req.params.id);
    res.redirect('/diseases?ok=1');
  } catch (e) { next(e); }
});

r.post('/diseases/:id/drugs', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    const disease = await one(req.db, 'select * from diseases where id = $1', [req.params.id]);
    if (!disease) return res.redirect('/diseases');
    const drugId = String(req.body.drug_id || '') || null;
    let name = String(req.body.drug_name || '').trim();
    let drug = null;
    if (drugId) {
      drug = await one(req.db, 'select * from drugs where id = $1', [drugId]);
      if (drug && !name) name = drug.name_ar;
    }
    if (!name) return res.redirect(`/diseases/${disease.id}`);
    const pos = await one(req.db, 'select coalesce(max(position), 0) + 1 as p from disease_drugs where disease_id = $1', [disease.id]);
    await req.db.query(`
      insert into disease_drugs (tenant_id, disease_id, drug_id, drug_name, dose, frequency, duration, route, notes, position)
      values (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [disease.id, drug ? drug.id : null, name, String(req.body.dose || '') || null,
       String(req.body.frequency || '') || null, String(req.body.duration || '') || null,
       String(req.body.route || '') || null, String(req.body.notes || '') || null, Number(pos.p) || 1]);
    await audit(req, 'disease_drug_added', 'disease', disease.id, { drug: name });
    res.redirect(`/diseases/${disease.id}?ok=1`);
  } catch (e) { next(e); }
});

r.post('/diseases/:id/drugs/:did/delete', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    await req.db.query('delete from disease_drugs where id = $1 and disease_id = $2', [req.params.did, req.params.id]);
    res.redirect(`/diseases/${req.params.id}?ok=1`);
  } catch (e) { next(e); }
});

export default r;
