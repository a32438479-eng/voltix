'use strict';

// تشغيل المشروع كله بخادم واحد ورابط واحد.
// الموقع:      /
// لوحة المدير: /admin/
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const ROOT = __dirname;
const USER_DIR = path.join(ROOT, 'user-site');
const ADMIN_DIR = path.join(ROOT, 'admin-site');
const USER_DB = path.join(USER_DIR, 'data', 'users-db.json');

const FRONT_PORT = Number(process.env.PORT) || 8080;
const USER_INTERNAL = 3001;
const ADMIN_INTERNAL = 4001;

const children = [];
let stopping = false;
let front = null;

function run(name, cwd, port, extraEnv) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd,
    env: Object.assign({}, process.env, { PORT: String(port) }, extraEnv || {}),
    stdio: 'inherit'
  });
  child.on('exit', (code) => {
    if (!stopping) {
      console.log('[' + name + '] توقف برمز ' + code + '، إيقاف المشروع.');
      shutdown();
    }
  });
  children.push(child);
}

function shutdown() {
  if (stopping) return;
  stopping = true;
  children.forEach((c) => {
    if (c.exitCode === null) c.kill();
  });
  if (front) front.close();
  setTimeout(() => process.exit(0), 300);
}

function proxyTo(port, targetPath, req, res) {
  const proxyReq = http.request(
    { host: '127.0.0.1', port, path: targetPath, method: req.method, headers: req.headers },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    }
  );
  proxyReq.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    res.end('الخدمة غير متاحة مؤقتاً، أعد المحاولة بعد لحظات');
  });
  req.pipe(proxyReq);
}

front = http.createServer((req, res) => {
  const url = req.url || '/';
  if (url === '/admin') {
    res.writeHead(301, { Location: '/admin/' });
    return res.end();
  }
  if (url.startsWith('/admin/')) {
    return proxyTo(ADMIN_INTERNAL, url.slice('/admin'.length), req, res);
  }
  return proxyTo(USER_INTERNAL, url, req, res);
});

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

run('user-site', USER_DIR, USER_INTERNAL);
run('admin-site', ADMIN_DIR, ADMIN_INTERNAL, {
  USERS_DB_FILE: process.env.USERS_DB_FILE || USER_DB
});

front.listen(FRONT_PORT, () => {
  console.log('VOLTIX يعمل الآن');
  console.log('الموقع:      http://localhost:' + FRONT_PORT + '/');
  console.log('لوحة المدير: http://localhost:' + FRONT_PORT + '/admin/');
});
