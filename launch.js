'use strict';
/* يشغّل البرنامج على جهازك: قاعدة البيانات المحلية + الخادم + الواجهة. */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = __dirname;
const dataDir = path.join(root, 'data', 'pg');
const API_PORT = 3001;
const WEB_PORT = 3000;

const nodeMajor = Number(process.versions.node.split('.')[0]);
if (nodeMajor < 18) {
  console.error('\n  تحتاج Node.js إصدار 18 أو أحدث. الإصدار عندك: ' + process.versions.node + '\n');
  process.exit(1);
}

if (!fs.existsSync(path.join(dataDir, 'PG_VERSION'))) {
  console.log('  تجهيز قاعدة البيانات لأول مرة...');
  fs.mkdirSync(path.dirname(dataDir), { recursive: true });
  fs.cpSync(path.join(root, 'seed', 'pg'), dataDir, { recursive: true });
  console.log('  تم.');
}

const children = [];
function stopAll() {
  for (const c of children) { try { c.kill(); } catch {} }
}
process.on('SIGINT', () => { stopAll(); process.exit(0); });
process.on('SIGTERM', () => { stopAll(); process.exit(0); });
process.on('exit', stopAll);

const env = { ...process.env, API_PORT: String(API_PORT), HR_DATA_DIR: dataDir };
const api = spawn(process.execPath, [path.join(root, 'app', 'api', 'dist', 'src', 'api', 'main.js')], { env, stdio: 'inherit' });
children.push(api);
api.on('exit', (code) => {
  if (code) { console.error('\n  توقف الخادم (كود ' + code + '). أغلق النافذة وحاول مرة أخرى.\n'); stopAll(); process.exit(code || 1); }
});

function ping(url) {
  return new Promise((resolve) => {
    const req = require('node:http').get(url, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.setTimeout(1500, () => { req.destroy(); resolve(false); });
  });
}

async function waitFor(url, tries, label) {
  for (let i = 0; i < tries; i++) {
    if (await ping(url)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  console.error('\n  لم يستجب ' + label + ' على ' + url + '\n');
  stopAll();
  process.exit(1);
}

function openBrowser(url) {
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]]
    : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).unref(); } catch {}
}

(async () => {
  await waitFor('http://127.0.0.1:' + API_PORT + '/api/health', 120, 'الخادم');
  const web = spawn(process.execPath, [path.join(root, 'app', 'web', 'server.js')], {
    env: { ...process.env, PORT: String(WEB_PORT), HOSTNAME: '127.0.0.1', NODE_ENV: 'production' },
    stdio: 'inherit',
  });
  children.push(web);
  await waitFor('http://127.0.0.1:' + WEB_PORT + '/login', 120, 'الواجهة');
  const url = 'http://localhost:' + WEB_PORT;
  console.log('\n  ────────────────────────────────────────────');
  console.log('   البرنامج يعمل الآن:  ' + url);
  console.log('   دخول المدير العام:   admin  /  demo1234');
  console.log('   دخول الشركة التجريبية: demo.hr  /  demo1234');
  console.log('   دخول الموظف التجريبي: demo.emp  /  demo1234');
  console.log('  ────────────────────────────────────────────');
  console.log('   لإيقاف البرنامج: اضغط Ctrl+C أو أغلق النافذة.\n');
  openBrowser(url);
})();
