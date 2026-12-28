'use strict';
/* Render start: API + built interface in one container.
   The interface proxies /api to http://localhost:3001, which is the API inside this container. */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = __dirname;
const dataDir = path.join(root, 'data', 'pg');

if (!process.env.DATABASE_URL && !fs.existsSync(path.join(dataDir, 'PG_VERSION'))) {
  fs.mkdirSync(path.dirname(dataDir), { recursive: true });
  fs.cpSync(path.join(root, 'seed', 'pg'), dataDir, { recursive: true });
  console.log('seeded the local database folder');
}

const api = spawn(process.execPath, [path.join(root, 'app', 'api', 'dist', 'src', 'api', 'main.js')], {
  env: Object.assign({}, process.env, { API_PORT: '3001', HR_DATA_DIR: dataDir }),
  stdio: 'inherit',
});

const web = spawn(process.execPath, [path.join(root, 'app', 'web', 'server.js')], {
  env: Object.assign({}, process.env, { PORT: process.env.PORT || '10000', HOSTNAME: '0.0.0.0', NODE_ENV: 'production' }),
  stdio: 'inherit',
});

function stop() { try { api.kill(); } catch {} try { web.kill(); } catch {} process.exit(0); }
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
api.on('exit', (c) => { if (c) { console.log('api exited', c); stop(); } });
web.on('exit', (c) => { if (c) { console.log('web exited', c); stop(); } });
