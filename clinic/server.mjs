import express from 'express';
import { config } from './lib/config.mjs';
import { appPool, tenantClient, releaseClient, one, many } from './lib/db.mjs';
import { makeT, getLang } from './lib/i18n.mjs';
import { can } from './lib/perms.mjs';
import { verifyPassword, tokenHash, newToken } from './lib/auth.mjs';
import { isoDate, addDays, weekdayOf, fmtDate, fmtDateTime, hhmm, toHHMM, WEEKDAYS_AR, WEEKDAYS_EN, ageFrom, fmtBytes } from './lib/util.mjs';
import { ensurePostgres } from './lib/pg-boot.mjs';
import { audit } from './lib/helpers.mjs';
import schedulingRoutes from './routes/scheduling.mjs';
import patientRoutes from './routes/patients.mjs';
import adminRoutes from './routes/admin.mjs';
import moneyRoutes from './routes/money.mjs';
import reportRoutes from './routes/reports.mjs';
import importRoutes from './routes/import.mjs';
import platformRoutes from './routes/platform.mjs';
import earningsRoutes from './routes/earnings.mjs';

await ensurePostgres();

const ASSET_V = process.env.RENDER_GIT_COMMIT || String(Date.now());

const app = express();
const here = new URL('.', import.meta.url).pathname;
app.set('view engine', 'ejs');
app.set('views', `${here}views`);
app.disable('x-powered-by');
app.use('/public', express.static(`${here}public`, { maxAge: '1h' }));
app.use(express.urlencoded({ extended: true, limit: '4mb' }));
app.use(express.json({ limit: '2mb' }));

// --- cookies (no extra dependency) ---
app.use((req, res, next) => {
  const raw = req.headers.cookie || '';
  const jar = {};
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = decodeURIComponent(part.slice(0, i).trim());
    if (!k) continue;
    jar[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  req.cookies = jar;
  next();
});

// --- tenant resolution + session + request context ---
app.use(async (req, res, next) => {
  try {
    const host = String(req.headers.host || '').split(':')[0];
    const parts = host.split('.');
    let slug = null;
    const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
    const baseDomain = config.baseDomain || 'localhost';
    const subdomainHost = baseDomain !== 'localhost' && host !== baseDomain && host.endsWith('.' + baseDomain);
    if (!isIp && (host === 'localhost' || subdomainHost) && parts.length >= 2 && parts[0] !== 'www' && host !== 'localhost') slug = parts[0];
    if (!slug && req.query.tenant) slug = String(req.query.tenant);
    if (!slug && req.cookies.eyada_tenant) slug = String(req.cookies.eyada_tenant);
    if (req.query.tenant) res.cookie('eyada_tenant', String(req.query.tenant), { maxAge: 7 * 24 * 3600 * 1000, sameSite: 'lax' });

    const lang = getLang(req);
    const t = makeT(lang);
    req.t = t;
    res.locals.lang = lang;
    res.locals.dir = lang === 'ar' ? 'rtl' : 'ltr';
    res.locals.assetV = ASSET_V;
    res.locals.t = t;
    res.locals.weekdays = lang === 'ar' ? WEEKDAYS_AR : WEEKDAYS_EN;
    res.locals.fmtDate = (d) => fmtDate(d, lang);
    res.locals.fmtDateTime = (d) => fmtDateTime(d, lang);
    res.locals.fmtBytes = fmtBytes;
    res.locals.hhmm = hhmm;
    res.locals.ageFrom = ageFrom;
    res.locals.addDays = addDays;
    res.locals.toHHMM = toHHMM;
    res.locals.isoDate = isoDate;
    res.locals.can = (perm) => can(req.user, perm);
    res.locals.user = null;
    res.locals.tenant = null;
    res.locals.query = req.query;
    res.locals.path = req.path;

    if (!slug) {
      if (req.path === '/' || req.path === '') {
        const tenants = await many(appPool, 'select slug, name_ar, name_en, settings from tenants where is_active order by name_ar');
        const hostRaw = String(req.headers.host || 'localhost');
        const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0];
        const useSubdomains = (config.baseDomain || 'localhost') !== 'localhost';
        return res.render('landing', { title: t('landing.title'), tenants, user: null,
          baseHost: hostRaw, origin: `${proto}://${hostRaw}`, useSubdomains });
      }
      return res.status(404).render('error', { title: t('errors.notfound'), message: t('errors.notfound'), user: null, tenant: null });
    }

    const tenant = await one(appPool, 'select * from tenants where slug = $1 and is_active', [slug]);
    if (!tenant) {
      return res.status(404).render('error', { title: t('auth.tenant_missing'), message: t('auth.tenant_missing'), user: null, tenant: null });
    }
    req.tenant = tenant;
    res.locals.tenant = tenant;
    res.locals.brand = (tenant.settings && tenant.settings.color) || '#0f766e';
    res.locals.clinicName = lang === 'ar' ? tenant.name_ar : tenant.name_en;

    // clinic logo is public branding, but only inside a resolved tenant
    if (req.path === '/branding/logo') {
      const ext = tenant.settings && tenant.settings.logoExt;
      if (!ext) return res.status(404).end();
      res.setHeader('Cache-Control', 'no-store');
      return res.sendFile(`${here}data/logos/${tenant.id}.${ext}`, (e) => { if (e) res.status(404).end(); });
    }

    const client = await tenantClient(tenant.id);
    req.db = client;
    let released = false;
    const release = () => { if (released) return; released = true; releaseClient(client); };
    res.on('finish', release);
    res.on('close', release);

    const token = req.cookies.eyada_sid;
    if (token) {
      const row = await one(client, `
        select u.id, u.role, u.full_name_ar, u.full_name_en, u.email, u.specialty_ar, u.specialty_en,
               u.share_pct, u.is_platform_admin, s.id as session_id
        from sessions s join users u on u.id = s.user_id
        where s.token_hash = $1 and s.expires_at > now() and u.is_active`, [tokenHash(token)]);
      if (row) {
        req.user = {
          id: row.id, role: row.role, name: row.full_name_ar, name_en: row.full_name_en,
          email: row.email, specialty: row.specialty_ar, specialty_en: row.specialty_en,
          share_pct: row.share_pct, sessionId: row.session_id,
          is_platform_admin: row.is_platform_admin === true
        };
        res.locals.user = req.user;
      }
    }
    next();
  } catch (err) {
    next(err);
  }
});

// --- auth gate ---
app.use((req, res, next) => {
  if (req.path === '/health') return res.json({ ok: true });
  if (!req.tenant) return next();
  if (req.user) return next();
  if (req.path === '/login' || req.path === '/lang') return next();
  return res.redirect('/login');
});

// --- language toggle ---
app.get('/lang', (req, res) => {
  const to = req.query.to === 'en' ? 'en' : 'ar';
  res.cookie('lang', to, { maxAge: 365 * 24 * 3600 * 1000, sameSite: 'lax' });
  const back = req.query.back ? String(req.query.back) : '/';
  res.redirect(back);
});

// --- login ---
app.get('/login', async (req, res) => {
  if (req.user) return res.redirect('/dashboard');
  const demo = [
    { email: 'mona@nile.eg', role: 'owner' },
    { email: 'hala@nile.eg', role: 'doctor' },
    { email: 'sara@nile.eg', role: 'reception' }
  ];
  res.render('login', { title: req.t('auth.title'), demo, error: req.query.e === '1' });
});

app.post('/login', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const user = await one(req.db, 'select * from users where lower(email) = $1 and is_active', [email]);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.redirect('/login?e=1');
  }
  const token = newToken();
  await req.db.query(
    `insert into sessions (tenant_id, user_id, token_hash, expires_at, ip)
     values (current_setting('app.tenant_id')::uuid, $1, $2, now() + interval '7 days', $3)`,
    [user.id, tokenHash(token), req.ip]);
  res.cookie('eyada_sid', token, { httpOnly: true, sameSite: 'lax', maxAge: 7 * 24 * 3600 * 1000 });
  req.user = { id: user.id, name: user.full_name_ar, role: user.role };
  await audit(req, 'login', 'user', user.id, { email: user.email });
  res.redirect('/dashboard');
});

app.post('/logout', async (req, res) => {
  if (req.user) {
    await req.db.query('delete from sessions where id = $1', [req.user.sessionId]);
    await audit(req, 'logout', 'user', req.user.id);
  }
  res.clearCookie('eyada_sid');
  res.redirect('/login');
});

// --- dashboard ---
app.get('/', (req, res) => res.redirect('/dashboard'));

app.get('/dashboard', async (req, res, next) => {
  try {
    const today = isoDate();
    const wd = weekdayOf(today);
    const stats = await one(req.db, `
      select
        count(*) filter (where appt_date = $1) as total,
        count(*) filter (where appt_date = $1 and status = 'arrived') as arrived,
        count(*) filter (where appt_date = $1 and status = 'in_progress') as in_room,
        count(*) filter (where appt_date = $1 and status = 'done') as done,
        count(*) filter (where appt_date = $1 and status = 'booked') as booked,
        count(*) filter (where appt_date = $1 and status = 'no_show') as no_show
      from appointments`, [today]);
    const newPatients = await one(req.db, `
      select count(*)::int as n from patients where created_at >= date_trunc('month', now())`);
    const list = await many(req.db, `
      select a.*, p.full_name as patient_name, p.code as patient_code, u.full_name_ar as doctor_name, u.specialty_ar
      from appointments a
      join patients p on p.id = a.patient_id
      join users u on u.id = a.doctor_id
      where a.appt_date = $1
      order by a.start_time`, [today]);
    const doctors = await many(req.db, `
      select u.id, u.full_name_ar, u.specialty_ar,
             min(s.start_time) as from_time, max(s.end_time) as to_time, count(s.id) as shifts
      from users u
      left join doctor_schedules s on s.doctor_id = u.id and s.weekday = $1 and s.is_active
      where u.role = 'doctor' and u.is_active
      group by u.id, u.full_name_ar, u.specialty_ar
      order by u.full_name_ar`, [wd]);
    res.render('dashboard', {
      title: req.t('dash.title'), page: 'dashboard', today, stats, list, doctors, newPatients: newPatients.n,
      flash: req.query.ok || null
    });
  } catch (e) { next(e); }
});

// --- waiting room screen ---
app.get('/screen', async (req, res, next) => {
  try {
    const today = isoDate();
    const rows = await many(req.db, `
      select a.id, a.queue_no, a.status, a.start_time, a.updated_at,
             p.full_name as patient_name, p.code as patient_code,
             u.full_name_ar as doctor_name, u.specialty_ar
      from appointments a
      join patients p on p.id = a.patient_id
      join users u on u.id = a.doctor_id
      where a.appt_date = $1 and a.status in ('arrived','in_progress')
      order by a.queue_no nulls last, a.start_time`, [today]);
    const byDoctor = new Map();
    for (const r of rows) {
      if (!byDoctor.has(r.doctor_name)) byDoctor.set(r.doctor_name, { doctor: r.doctor_name, specialty: r.specialty_ar, now: null, next: [] });
      const d = byDoctor.get(r.doctor_name);
      if (r.status === 'in_progress' && !d.now) d.now = r;
      else d.next.push(r);
    }
    res.render('screen', { title: req.t('screen.title'), page: 'screen', groups: [...byDoctor.values()], layout: false });
  } catch (e) { next(e); }
});

app.use(schedulingRoutes);
app.use(patientRoutes);
app.use(adminRoutes);
app.use(moneyRoutes);
app.use(reportRoutes);
app.use(importRoutes);
app.use(platformRoutes);
app.use(earningsRoutes);

app.use((req, res) => {
  const t = req.t || makeT('ar');
  res.status(404).render('error', { title: t('errors.notfound'), message: t('errors.notfound') });
});

app.use((err, req, res, next) => {
  console.error(err);
  const t = req.t || makeT('ar');
  res.status(500).render('error', { title: '500', message: t('flash.error') });
});

app.listen(config.port, () => {
  console.log(`eyada listening on http://localhost:${config.port}`);
});
