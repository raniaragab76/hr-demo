// Platform administration: the operator side that onboards new clinics.
// Runs on the admin pool because a clinic does not exist yet when it starts.
import { Router } from 'express';
import { adminPool, one, many } from '../lib/db.mjs';
import { requirePerm } from '../lib/perms.mjs';
import { hashPassword } from '../lib/auth.mjs';

const r = Router();

async function platformAudit(req, tenantId, action, detail) {
  try {
    await adminPool.query(
      `insert into audit_log (tenant_id, actor_id, actor_name, action, entity, entity_id, detail, ip)
       values ($1, $2, $3, $4, 'tenant', $5, $6, $7)`,
      [tenantId, req.user ? req.user.id : null, req.user ? req.user.name : 'system', action,
       String(tenantId), detail ? JSON.stringify(detail) : null, req.ip || null]);
  } catch (e) { console.error('platform audit failed', e.message); }
}

async function tenantRows() {
  return many(adminPool, `
    select t.id, t.slug, t.name_ar, t.name_en, t.plan, t.is_active, t.created_at,
           (t.settings->>'color') as color,
           (select count(*) from users u where u.tenant_id = t.id)::int as users,
           (select count(*) from patients p where p.tenant_id = t.id)::int as patients,
           (select count(*) from appointments a where a.tenant_id = t.id)::int as appointments
    from tenants t order by t.created_at`);
}

r.get('/platform', requirePerm('platform.manage'), async (req, res, next) => {
  try {
    const tenants = await tenantRows();
    const totals = tenants.reduce((acc, t) => ({
      clinics: acc.clinics + 1,
      users: acc.users + t.users,
      patients: acc.patients + t.patients
    }), { clinics: 0, users: 0, patients: 0 });
    res.render('platform', {
      title: req.t('plat.title'), page: 'platform', tenants, totals,
      flash: req.query.ok || null, err: req.query.err || null
    });
  } catch (e) { next(e); }
});

r.get('/platform/new', requirePerm('platform.manage'), async (req, res, next) => {
  try {
    res.render('platform_new', {
      title: req.t('plat.new'), page: 'platform',
      err: req.query.err || null, form: {}
    });
  } catch (e) { next(e); }
});

r.post('/platform', requirePerm('platform.manage'), async (req, res, next) => {
  try {
    const slug = String(req.body.slug || '').trim().toLowerCase();
    const nameAr = String(req.body.name_ar || '').trim();
    const nameEn = String(req.body.name_en || '').trim() || nameAr;
    const ownerName = String(req.body.owner_name || '').trim();
    const ownerEmail = String(req.body.owner_email || '').trim().toLowerCase();
    const ownerPassword = String(req.body.owner_password || '');
    const form = { slug, name_ar: nameAr, name_en: nameEn, owner_name: ownerName, owner_email: ownerEmail,
      plan: String(req.body.plan || 'clinic'), color: String(req.body.color || '#0f766e'),
      phone: String(req.body.phone || ''), address: String(req.body.address || '') };

    if (!slug || !nameAr || !ownerName || !ownerEmail || ownerPassword.length < 6) {
      return res.status(400).render('platform_new', { title: req.t('plat.new'), page: 'platform', err: 'required', form });
    }
    if (!/^[a-z0-9]([a-z0-9-]{0,30})$/.test(slug)) {
      return res.status(400).render('platform_new', { title: req.t('plat.new'), page: 'platform', err: 'slugform', form });
    }
    const taken = await one(adminPool, 'select 1 from tenants where slug = $1', [slug]);
    if (taken) {
      return res.status(400).render('platform_new', { title: req.t('plat.new'), page: 'platform', err: 'slug', form });
    }

    const settings = { color: form.color, phone: form.phone, address: form.address, slogan_ar: '' };
    const client = await adminPool.connect();
    let tenantId;
    try {
      await client.query('begin');
      const t = await client.query(
        `insert into tenants (slug, name_ar, name_en, settings, plan)
         values ($1, $2, $3, $4, $5) returning id`,
        [slug, nameAr, nameEn, JSON.stringify(settings), form.plan]);
      tenantId = t.rows[0].id;
      await client.query(
        `insert into branches (tenant_id, name_ar, name_en, address_ar, phone, is_default)
         values ($1, $2, $3, $4, $5, true)`,
        [tenantId, nameAr + ' - الفرع الرئيسي', nameEn + ' - Main', form.address || null, form.phone || null]);
      await client.query(
        `insert into users (tenant_id, email, password_hash, full_name_ar, role, is_platform_admin)
         values ($1, $2, $3, $4, 'owner', false)`,
        [tenantId, ownerEmail, hashPassword(ownerPassword), ownerName]);
      await client.query('commit');
    } catch (e) {
      try { await client.query('rollback'); } catch {}
      throw e;
    } finally {
      client.release();
    }

    await platformAudit(req, tenantId, 'tenant_created', { slug, plan: form.plan, owner: ownerEmail });
    res.redirect(`/platform/${tenantId}?ok=created`);
  } catch (e) { next(e); }
});

r.get('/platform/:id', requirePerm('platform.manage'), async (req, res, next) => {
  try {
    const tenant = await one(adminPool, 'select * from tenants where id = $1', [req.params.id]);
    if (!tenant) return res.status(404).render('error', { title: req.t('errors.notfound'), message: req.t('errors.notfound') });
    const users = await many(adminPool, `
      select id, email, full_name_ar, role, is_active, created_at from users
      where tenant_id = $1 order by created_at`, [tenant.id]);
    const counts = await one(adminPool, `
      select (select count(*) from patients where tenant_id = $1)::int as patients,
             (select count(*) from appointments where tenant_id = $1)::int as appointments,
             (select count(*) from visits where tenant_id = $1)::int as visits,
             (select count(*) from invoices where tenant_id = $1)::int as invoices`, [tenant.id]);
    const auditRows = await many(adminPool, `
      select action, actor_name, at, detail from audit_log where tenant_id = $1 order by at desc limit 8`, [tenant.id]);
    res.render('platform_tenant', {
      title: tenant.name_ar, page: 'platform', tenant, users, counts, auditRows,
      flash: req.query.ok || null
    });
  } catch (e) { next(e); }
});

r.post('/platform/:id', requirePerm('platform.manage'), async (req, res, next) => {
  try {
    const tenant = await one(adminPool, 'select * from tenants where id = $1', [req.params.id]);
    if (!tenant) return res.status(404).render('error', { title: req.t('errors.notfound'), message: req.t('errors.notfound') });
    const settings = { ...(tenant.settings || {}) };
    if (req.body.color) settings.color = String(req.body.color);
    if (req.body.phone !== undefined) settings.phone = String(req.body.phone);
    if (req.body.address !== undefined) settings.address = String(req.body.address);
    await adminPool.query(
      `update tenants set name_ar = $2, name_en = $3, plan = $4, notes = $5, settings = $6 where id = $1`,
      [tenant.id, String(req.body.name_ar || tenant.name_ar), String(req.body.name_en || tenant.name_en),
       String(req.body.plan || tenant.plan), String(req.body.notes || '') || null, JSON.stringify(settings)]);
    await platformAudit(req, tenant.id, 'tenant_updated', { plan: req.body.plan });
    res.redirect(`/platform/${tenant.id}?ok=saved`);
  } catch (e) { next(e); }
});

r.post('/platform/:id/toggle', requirePerm('platform.manage'), async (req, res, next) => {
  try {
    const row = await one(adminPool,
      'update tenants set is_active = not is_active where id = $1 returning id, is_active, slug',
      [req.params.id]);
    if (!row) return res.status(404).render('error', { title: req.t('errors.notfound'), message: req.t('errors.notfound') });
    await platformAudit(req, row.id, row.is_active ? 'tenant_activated' : 'tenant_paused', { slug: row.slug });
    res.redirect(`/platform/${row.id}?ok=saved`);
  } catch (e) { next(e); }
});

export default r;
