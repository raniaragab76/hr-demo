// Local Postgres for development: a real PostgreSQL cluster on port 55432.
import fs from 'node:fs';
import EmbeddedPostgres from 'embedded-postgres';
import { config } from './lib/config.mjs';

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

if (!fs.existsSync('./data/db/PG_VERSION')) {
  await pg.initialise();
  console.log('cluster initialised (UTF8)');
}
await pg.start();
console.log(`postgres ready on ${config.pgHost}:${config.pgPort}`);

const stop = async () => { try { await pg.stop(); } catch {} process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
