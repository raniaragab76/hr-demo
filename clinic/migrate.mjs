import fs from 'node:fs/promises';
import pg from 'pg';
import { config } from './lib/config.mjs';
import { ensurePostgres, stopPostgres } from './lib/pg-boot.mjs';

await ensurePostgres();

if (config.databaseUrl) {
  const db = new pg.Client({ connectionString: config.databaseUrl, ssl: { rejectUnauthorized: false } });
  await db.connect();
  await db.query(`create table if not exists schema_migrations (name text primary key, applied_at timestamptz default now())`);
  const dir = './migrations';
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const done = await db.query('select 1 from schema_migrations where name = $1', [f]);
    if (done.rowCount) { console.log(`skip ${f}`); continue; }
    const sql = await fs.readFile(`${dir}/${f}`, 'utf8');
    await db.query('begin');
    try {
      await db.query(sql);
      await db.query('insert into schema_migrations(name) values ($1)', [f]);
      await db.query('commit');
      console.log(`applied ${f}`);
    } catch (e) {
      await db.query('rollback');
      console.error(`failed ${f}:`, e.message);
      process.exit(1);
    }
  }
  const role = config.appDbUser;
  const grants = [
    `grant usage on schema public to ${role}`,
    `grant select, insert, update, delete on all tables in schema public to ${role}`,
    `grant usage, select on all sequences in schema public to ${role}`,
    `revoke insert, update, delete on tenants from ${role}`,
    `grant select on tenants to ${role}`,
    `grant update (name_ar, name_en, settings) on tenants to ${role}`,
    `revoke insert, update, delete on drugs from ${role}`,
    `grant select on drugs to ${role}`,
    `revoke delete on audit_log from ${role}`
  ];
  for (const g of grants) { try { await db.query(g); } catch (e) { console.log('grant skipped:', g.slice(0, 40), e.message); } }
  await db.end();
  console.log('migrate done (remote database)');
  process.exit(0);
}

const admin = new pg.Client({
  host: config.pgHost, port: config.pgPort, user: config.adminUser,
  password: config.adminPassword, database: 'postgres'
});
await admin.connect();

const exists = await admin.query('select 1 from pg_database where datname = $1', [config.dbName]);
if (!exists.rowCount) {
  await admin.query(`create database ${config.dbName}`);
  console.log(`created database ${config.dbName}`);
}
await admin.query(`do $$ begin
  if not exists (select 1 from pg_roles where rolname = '${config.appDbUser}') then
    create role ${config.appDbUser} login password '${config.appDbPassword}';
  end if;
end $$;`);
await admin.end();

const db = new pg.Client({
  host: config.pgHost, port: config.pgPort, user: config.adminUser,
  password: config.adminPassword, database: config.dbName
});
await db.connect();
await db.query(`create table if not exists schema_migrations (name text primary key, applied_at timestamptz default now())`);

const dir = './migrations';
const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
for (const f of files) {
  const done = await db.query('select 1 from schema_migrations where name = $1', [f]);
  if (done.rowCount) { console.log(`skip ${f}`); continue; }
  const sql = await fs.readFile(`${dir}/${f}`, 'utf8');
  await db.query('begin');
  try {
    await db.query(sql);
    await db.query('insert into schema_migrations(name) values ($1)', [f]);
    await db.query('commit');
    console.log(`applied ${f}`);
  } catch (e) {
    await db.query('rollback');
    console.error(`failed ${f}:`, e.message);
    process.exit(1);
  }
}

await db.query(`grant usage on schema public to ${config.appDbUser}`);
await db.query(`grant select, insert, update, delete on all tables in schema public to ${config.appDbUser}`);
await db.query(`grant usage, select on all sequences in schema public to ${config.appDbUser}`);
await db.query(`revoke insert, update, delete on tenants from ${config.appDbUser}`);
await db.query(`grant select on tenants to ${config.appDbUser}`);
await db.query(`grant update (name_ar, name_en, settings) on tenants to ${config.appDbUser}`);
await db.query(`revoke insert, update, delete on drugs from ${config.appDbUser}`);
await db.query(`grant select on drugs to ${config.appDbUser}`);
await db.query(`revoke delete on audit_log from ${config.appDbUser}`);
console.log('grants applied');
await db.end();
await stopPostgres();
