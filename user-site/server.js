'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DB_FILE = path.join(DATA_DIR, 'users-db.json');
const COOKIE_NAME = 'vx_session';
const SESSION_DAYS = 14;
const SESSION_SECONDS = SESSION_DAYS * 24 * 60 * 60;
const USE_SECURE_COOKIE = process.env.HTTPS === '1';
const MAX_BODY_BYTES = 64 * 1024;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8'
};

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- قاعدة البيانات ----------

function defaultDb() {
  return {
    users: [],
    sessions: [],
    siteConfig: { bannerText: '', offers: [], extras: [] }
  };
}

function writeDbAtomic(db) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmpFile = DB_FILE + '.tmp';
  fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpFile, DB_FILE);
}

function readDb() {
  if (!fs.existsSync(DB_FILE)) {
    const fresh = defaultDb();
    writeDbAtomic(fresh);
    return fresh;
  }
  const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  if (!Array.isArray(db.users)) db.users = [];
  if (!Array.isArray(db.sessions)) db.sessions = [];
  if (!db.siteConfig || typeof db.siteConfig !== 'object') db.siteConfig = {};
  if (typeof db.siteConfig.bannerText !== 'string') db.siteConfig.bannerText = '';
  if (!Array.isArray(db.siteConfig.offers)) db.siteConfig.offers = [];
  if (!Array.isArray(db.siteConfig.extras)) db.siteConfig.extras = [];
  return db;
}

// ---------- كلمات المرور ----------

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return salt + ':' + hash;
}

function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const salt = parts[0];
  const expected = Buffer.from(parts[1], 'hex');
  if (!salt || expected.length === 0) return false;
  const actual = crypto.scryptSync(password, salt, expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

// ---------- الجلسات والكوكيز ----------

function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  db.sessions.push({
    token,
    userId,
    createdAt: now,
    expiresAt: now + SESSION_SECONDS * 1000
  });
  return token;
}

function pruneSessions(db) {
  const now = Date.now();
  db.sessions = db.sessions.filter((s) => s.expiresAt > now);
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const raw = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(raw);
    } catch (_) {
      out[key] = raw;
    }
  }
  return out;
}

function setCookie(res, name, value, maxAgeSeconds) {
  const parts = [
    name + '=' + encodeURIComponent(value),
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=' + maxAgeSeconds
  ];
  if (USE_SECURE_COOKIE) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function getUserFromRequest(req, db) {
  const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
  if (!token) return null;
  const now = Date.now();
  const session = db.sessions.find((s) => s.token === token);
  if (!session || session.expiresAt <= now) return null;
  const user = db.users.find((u) => u.id === session.userId);
  if (!user || user.blocked) return null;
  return user;
}

// ---------- مساعدات HTTP ----------

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    blocked: user.blocked,
    balance: user.balance,
    xp: user.xp,
    createdAt: user.createdAt
  };
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let aborted = false;
    req.on('data', (chunk) => {
      if (aborted) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        aborted = true;
        reject(new ApiError(413, 'حجم الطلب كبير جداً'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      if (chunks.length === 0) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('invalid');
        }
        resolve(parsed);
      } catch (_) {
        reject(new ApiError(400, 'بيانات JSON غير صالحة'));
      }
    });
    req.on('error', reject);
  });
}

// ---------- الملفات الثابتة (مع حماية Path Traversal) ----------

function serveStatic(res, pathname) {
  let requested;
  try {
    requested = decodeURIComponent(pathname);
  } catch (_) {
    return sendJson(res, 400, { error: 'مسار غير صالح' });
  }
  if (requested === '/') requested = '/index.html';
  if (requested.includes('\0')) {
    return sendJson(res, 400, { error: 'مسار غير صالح' });
  }
  const filePath = path.resolve(PUBLIC_DIR, '.' + requested);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    return sendJson(res, 403, { error: 'ممنوع' });
  }
  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      return sendJson(res, 404, { error: 'الصفحة غير موجودة' });
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': stats.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

// ---------- مسارات الـ API ----------

async function handleRegister(req, res) {
  const body = await readJsonBody(req);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';

  if (name.length < 2 || name.length > 40) {
    throw new ApiError(400, 'الاسم يجب أن يكون بين 2 و 40 حرفاً');
  }
  if (!EMAIL_RE.test(email) || email.length > 120) {
    throw new ApiError(400, 'البريد الإلكتروني غير صالح');
  }
  if (password.length < 8 || password.length > 128) {
    throw new ApiError(400, 'كلمة المرور يجب أن تكون بين 8 و 128 حرفاً');
  }

  const db = readDb();
  if (db.users.some((u) => u.email === email)) {
    throw new ApiError(409, 'هذا البريد مسجل بالفعل');
  }

  const user = {
    id: crypto.randomUUID(),
    name,
    email,
    passwordHash: hashPassword(password),
    role: 'user',
    blocked: false,
    balance: 0,
    xp: 0,
    createdAt: new Date().toISOString()
  };
  db.users.push(user);
  pruneSessions(db);
  const token = createSession(db, user.id);
  writeDbAtomic(db);

  setCookie(res, COOKIE_NAME, token, SESSION_SECONDS);
  sendJson(res, 201, { user: publicUser(user) });
}

async function handleLogin(req, res) {
  const body = await readJsonBody(req);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';

  if (!email || !password) {
    throw new ApiError(400, 'البريد وكلمة المرور مطلوبان');
  }

  const db = readDb();
  const user = db.users.find((u) => u.email === email);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    throw new ApiError(401, 'البريد أو كلمة المرور غير صحيحة');
  }
  if (user.blocked) {
    throw new ApiError(403, 'هذا الحساب محظور من طرف الإدارة');
  }

  pruneSessions(db);
  const token = createSession(db, user.id);
  writeDbAtomic(db);

  setCookie(res, COOKIE_NAME, token, SESSION_SECONDS);
  sendJson(res, 200, { user: publicUser(user) });
}

function handleLogout(req, res) {
  const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
  if (token) {
    const db = readDb();
    db.sessions = db.sessions.filter((s) => s.token !== token);
    pruneSessions(db);
    writeDbAtomic(db);
  }
  setCookie(res, COOKIE_NAME, '', 0);
  sendJson(res, 200, { ok: true });
}

function handleMe(req, res) {
  const db = readDb();
  const user = getUserFromRequest(req, db);
  if (!user) {
    return sendJson(res, 401, { error: 'غير مسجل الدخول' });
  }
  sendJson(res, 200, { user: publicUser(user) });
}

function handleSiteConfig(res) {
  const db = readDb();
  sendJson(res, 200, db.siteConfig);
}

async function handleApi(req, res, pathname) {
  const method = req.method;

  if (pathname === '/api/site-config' && method === 'GET') {
    return handleSiteConfig(res);
  }
  if (pathname === '/api/register' && method === 'POST') {
    return handleRegister(req, res);
  }
  if (pathname === '/api/login' && method === 'POST') {
    return handleLogin(req, res);
  }
  if (pathname === '/api/logout' && method === 'POST') {
    return handleLogout(req, res);
  }
  if (pathname === '/api/me' && method === 'GET') {
    return handleMe(req, res);
  }
  return sendJson(res, 404, { error: 'المسار غير موجود' });
}

// ---------- الخادم ----------

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      return await handleApi(req, res, pathname);
    }
    if (req.method !== 'GET') {
      return sendJson(res, 405, { error: 'الطريقة غير مسموحة' });
    }
    return serveStatic(res, pathname);
  } catch (err) {
    if (err instanceof ApiError) {
      return sendJson(res, err.status, { error: err.message });
    }
    console.error('[user-site] خطأ:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'خطأ داخلي في الخادم' });
    }
  }
});

readDb();
server.listen(PORT, () => {
  console.log('VOLTIX TOP-UP يعمل على http://localhost:' + PORT);
});
