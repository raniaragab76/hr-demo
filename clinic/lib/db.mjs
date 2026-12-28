import pg from 'pg';
import { config } from './config.mjs';

const { Pool } = pg;

const ssl = { rejectUnauthorized: false };

export const appPool = config.appDatabaseUrl
  ? new Pool({ connectionString: config.appDatabaseUrl, ssl, max: 12 })
  : new Pool({
      host: config.pgHost, port: config.pgPort, database: config.dbName,
      user: config.appDbUser, password: config.appDbPassword, max: 12
    });

export const adminPool = config.databaseUrl
  ? new Pool({ connectionString: config.databaseUrl, ssl, max: 4 })
  : new Pool({
      host: config.pgHost, port: config.pgPort, database: config.dbName,
      user: config.adminUser, password: config.adminPassword, max: 4
    });

export const EMPTY_TENANT = '00000000-0000-0000-0000-000000000000';

// Takes a connection, pins the tenant for the session so RLS filters every query.
export async function tenantClient(tenantId) {
  const client = await appPool.connect();
  await client.query('select set_config($1, $2, false)', ['app.tenant_id', tenantId || EMPTY_TENANT]);
  return client;
}

export async function releaseClient(client) {
  try { await client.query("select set_config('app.tenant_id', '', false)"); } catch {}
  client.release();
}

export async function withTenant(tenantId, fn) {
  const client = await tenantClient(tenantId);
  try { return await fn(client); }
  finally { await releaseClient(client); }
}

export async function one(client, sql, params = []) {
  const r = await client.query(sql, params);
  return r.rows[0] || null;
}
export async function many(client, sql, params = []) {
  const r = await client.query(sql, params);
  return r.rows;
}
