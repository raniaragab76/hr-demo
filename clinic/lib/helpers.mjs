import { many } from './db.mjs';

export async function audit(req, action, entity, entityId, detail = null) {
  try {
    await req.db.query(
      `insert into audit_log (tenant_id, actor_id, actor_name, action, entity, entity_id, detail, ip)
       values (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, $7)`,
      [req.user ? req.user.id : null, req.user ? req.user.name : 'system', action, entity,
       entityId ? String(entityId) : null, detail ? JSON.stringify(detail) : null,
       (req.ip || '').replace('::ffff:', '') || null]
    );
  } catch (e) { console.error('audit failed', e.message); }
}

export function ok(res, extra = {}) { res.json({ ok: true, ...extra }); }
export function fail(res, message, status = 400) { res.status(status).json({ ok: false, message }); }

export async function doctorsOf(client) {
  return many(client, `select id, full_name_ar, full_name_en, specialty_ar, specialty_en, share_pct
                       from users where role = 'doctor' and is_active order by full_name_ar`);
}

export async function nextQueueNo(client, date) {
  const r = await client.query(
    `select coalesce(max(queue_no), 0) + 1 as n from appointments where appt_date = $1`, [date]);
  return r.rows[0].n;
}
