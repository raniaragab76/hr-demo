// Boots the local Postgres cluster if nothing is listening yet, so any entry
// point (server, seed, screenshots) works on its own.
import fs from 'node:fs';
import net from 'node:net';
import { config } from './config.mjs';

function portOpen() {
  return new Promise((resolve) => {
    const sock = net.connect({ host: config.pgHost, port: config.pgPort });
    const done = (v) => { try { sock.destroy(); } catch {} resolve(v); };
    sock.on('connect', () => done(true));
    sock.on('error', () => done(false));
    sock.setTimeout(1200, () => done(false));
  });
}

// A cluster killed mid-run leaves a pid file and a socket lock behind; clear
// them so the next boot is clean.
function clearLeftovers() {
  const files = [
    './data/db/postmaster.pid',
    `/tmp/.s.PGSQL.${config.pgPort}.lock`,
    `/tmp/.s.PGSQL.${config.pgPort}`
  ];
  for (const f of files) {
    try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {}
  }
}

let instance = null;

export async function ensurePostgres() {
  if (process.env.DATABASE_URL) return { started: false };
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  if (await portOpen()) return { started: false };
  clearLeftovers();
  const pg = new EmbeddedPostgres({
    databaseDir: './data/db',
    user: config.adminUser,
    password: config.adminPassword,
    port: config.pgPort,
    persistent: true,
    autoRehydrateSymlinks: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C.UTF-8'],
    onLog: () => {},
    onError: (e) => console.error('[pg]', e && e.message ? e.message : e)
  });
  if (!fs.existsSync('./data/db/PG_VERSION')) await pg.initialise();
  try {
    await pg.start();
  } catch (e) {
    console.error('[pg] start failed:', e && e.message ? e.message : e);
    throw e;
  }
  instance = pg;
  const stop = async () => { try { await instance.stop(); } catch {} process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  return { started: true };
}

export async function stopPostgres() {
  if (instance) { try { await instance.stop(); } catch {} instance = null; }
}
