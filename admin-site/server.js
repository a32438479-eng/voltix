'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 4000;
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const ADMIN_SESSIONS_FILE = path.join(ROOT_DIR, 'data', 'admin-sessions.json');
const USERS_DB_FILE = process.env.USERS_DB_FILE
  ? path.resolve(process.env.USERS_DB_FILE)
  : path.resolve(ROOT_DIR, '../user-site/data/users-db.json');
const ADMIN_COOKIE = 'vx_admin_session';
const ADMIN_SESSION_DAYS = 7;
const ADMIN_SESSION_MS = ADMIN_SESSION_DAYS * 24 * 60 * 60 * 1000;
const ADMIN_SESSION_SECONDS = ADMIN_SESSION_DAYS * 24 * 60 * 60;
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

const ADMIN_EMAIL = normalizeEmail(process.env.ADMIN_EMAIL || '');

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- ملفات JSON (كتابة ذرية) ----------

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function readUsersDb() {
  if (!fs.existsSync(USERS_DB_FILE)) {
    const fresh = {
      users: [],
      sessions: [],
      siteConfig: { bannerText: '', offers: [], extras: [] }
    };
    writeJsonAtomic(USERS_DB_FILE, fresh);
    return fresh;
  }
  const db = JSON.parse(fs.readFileSync(USERS_DB_FILE, 'utf8'));
  if (!Array.isArray(db.users)) db.users = [];
  if (!Array.isArray(db.sessions)) db.sessions = [];
  if (!db.siteConfig || typeof db.siteConfig !== 'object') db.siteConfig = {};
  if (typeof db.siteConfig.bannerText !== 'string') db.siteConfig.bannerText = '';
  if (!Array.isArray(db.siteConfig.offers)) db.siteConfig.offers = [];
  if (!Array.isArray(db.siteConfig.extras)) db.siteConfig.extras = [];
  return db;
}

function writeUsersDb(db) {
  writeJsonAtomic(USERS_DB_FILE, db);
}

function readAdminSessions() {
  if (!fs.existsSync(ADMIN_SESSIONS_FILE)) {
    const fresh = { sessions: [] };
    writeJsonAtomic(ADMIN_SESSIONS_FILE, fresh);
    return fresh;
  }
  const store = JSON.parse(fs.readFileSync(ADMIN_SESSIONS_FILE, 'utf8'));
  if (!Array.isArray(store.sessions)) store.sessions = [];
  return store;
}

function writeAdminSessions(store) {
  writeJsonAtomic(ADMIN_SESSIONS_FILE, store);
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

// ---------- مساعدات ----------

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

function isAdminUser(user) {
  if (!user || user.blocked) return false;
  if (user.role === 'admin') return true;
  return ADMIN_EMAIL !== '' && user.email === ADMIN_EMAIL;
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

function decodeParam(value) {
  try {
    return decodeURIComponent(value);
  } catch (_) {
    throw new ApiError(400, 'معرف غير صالح');
  }
}

// ---------- الجلسات ----------

function getAdminFromRequest(req, db) {
  const token = parseCookies(req.headers.cookie)[ADMIN_COOKIE];
  if (!token) return null;
  const store = readAdminSessions();
  const session = store.sessions.find((s) => s.token === token);
  if (!session || session.expiresAt <= Date.now()) return null;
  const user = db.users.find((u) => u.id === session.userId);
  return isAdminUser(user) ? user : null;
}

function requireAdmin(req) {
  const db = readUsersDb();
  const admin = getAdminFromRequest(req, db);
  if (!admin) {
    throw new ApiError(401, 'يجب تسجيل الدخول كمدير');
  }
  return { db, admin };
}

function revokeAdminSessionsFor(userId) {
  const store = readAdminSessions();
  const before = store.sessions.length;
  store.sessions = store.sessions.filter((s) => s.userId !== userId);
  if (store.sessions.length !== before) {
    writeAdminSessions(store);
  }
}

function revokeUserSessions(db, userId) {
  db.sessions = db.sessions.filter((s) => s.userId !== userId);
  revokeAdminSessionsFor(userId);
}

// ---------- مصادقة المدير ----------

async function handleAdminLogin(req, res) {
  const body = await readJsonBody(req);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';

  if (!email || !password) {
    throw new ApiError(400, 'البريد وكلمة المرور مطلوبان');
  }

  const db = readUsersDb();
  const user = db.users.find((u) => u.email === email);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    throw new ApiError(401, 'البريد أو كلمة المرور غير صحيحة');
  }
  if (user.blocked) {
    throw new ApiError(403, 'هذا الحساب محظور من طرف الإدارة');
  }

  const emailIsAdmin = ADMIN_EMAIL !== '' && user.email === ADMIN_EMAIL;
  if (!emailIsAdmin && user.role !== 'admin') {
    throw new ApiError(403, 'ليست لديك صلاحية الوصول إلى لوحة الإدارة');
  }
  if (user.role !== 'admin') {
    user.role = 'admin';
    writeUsersDb(db);
  }

  const store = readAdminSessions();
  const now = Date.now();
  store.sessions = store.sessions.filter((s) => s.expiresAt > now);
  const token = crypto.randomBytes(32).toString('hex');
  store.sessions.push({
    token,
    userId: user.id,
    createdAt: now,
    expiresAt: now + ADMIN_SESSION_MS
  });
  writeAdminSessions(store);

  setCookie(res, ADMIN_COOKIE, token, ADMIN_SESSION_SECONDS);
  sendJson(res, 200, { user: publicUser(user) });
}

function handleAdminLogout(req, res) {
  const token = parseCookies(req.headers.cookie)[ADMIN_COOKIE];
  if (token) {
    const store = readAdminSessions();
    store.sessions = store.sessions.filter((s) => s.token !== token);
    writeAdminSessions(store);
  }
  setCookie(res, ADMIN_COOKIE, '', 0);
  sendJson(res, 200, { ok: true });
}

function handleAdminMe(req, res) {
  const { admin } = requireAdmin(req);
  sendJson(res, 200, { user: publicUser(admin) });
}

// ---------- إدارة المستخدمين ----------

function handleListUsers(req, res) {
  const { db } = requireAdmin(req);
  sendJson(res, 200, { users: db.users.map(publicUser) });
}

async function handleUpdateUser(req, res, userId) {
  const { db, admin } = requireAdmin(req);
  const target = db.users.find((u) => u.id === userId);
  if (!target) {
    throw new ApiError(404, 'المستخدم غير موجود');
  }

  const body = await readJsonBody(req);

  if (body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < 2 || name.length > 40) {
      throw new ApiError(400, 'الاسم يجب أن يكون بين 2 و 40 حرفاً');
    }
  }

  let newEmail = null;
  if (body.email !== undefined) {
    newEmail = normalizeEmail(body.email);
    if (!EMAIL_RE.test(newEmail) || newEmail.length > 120) {
      throw new ApiError(400, 'البريد الإلكتروني غير صالح');
    }
    if (db.users.some((u) => u.email === newEmail && u.id !== target.id)) {
      throw new ApiError(409, 'هذا البريد مستخدم من حساب آخر');
    }
  }

  let newBalance = null;
  if (body.balance !== undefined) {
    newBalance = Number(body.balance);
    if (!Number.isFinite(newBalance) || newBalance < 0 || newBalance > 1e12) {
      throw new ApiError(400, 'الرصيد يجب أن يكون رقماً موجباً');
    }
    newBalance = Math.round(newBalance * 100) / 100;
  }

  let newXp = null;
  if (body.xp !== undefined) {
    newXp = Number(body.xp);
    if (!Number.isInteger(newXp) || newXp < 0 || newXp > 1e9) {
      throw new ApiError(400, 'نقاط الخبرة يجب أن تكون عدداً صحيحاً موجباً');
    }
  }

  if (body.role !== undefined) {
    if (body.role !== 'user' && body.role !== 'admin') {
      throw new ApiError(400, 'الدور غير صالح');
    }
    if (target.id === admin.id && body.role !== 'admin') {
      throw new ApiError(400, 'لا يمكنك إزالة صلاحية المدير من حسابك');
    }
    const finalEmail = newEmail !== null ? newEmail : target.email;
    if (ADMIN_EMAIL && finalEmail === ADMIN_EMAIL && body.role !== 'admin') {
      throw new ApiError(400, 'هذا الحساب هو المدير المحدد في ADMIN_EMAIL ولا يمكن تغيير دوره');
    }
  }

  if (body.blocked !== undefined) {
    if (typeof body.blocked !== 'boolean') {
      throw new ApiError(400, 'قيمة الحظر يجب أن تكون true أو false');
    }
    if (body.blocked && target.id === admin.id) {
      throw new ApiError(400, 'لا يمكنك حظر حسابك');
    }
  }

  // كل التحققات نجحت — نطبق التعديلات
  if (body.name !== undefined) target.name = body.name.trim();
  if (newEmail !== null) target.email = newEmail;
  if (newBalance !== null) target.balance = newBalance;
  if (newXp !== null) target.xp = newXp;
  if (body.role !== undefined) target.role = body.role;
  if (body.blocked !== undefined) {
    target.blocked = body.blocked;
    if (body.blocked) {
      revokeUserSessions(db, target.id);
    }
  }

  writeUsersDb(db);
  sendJson(res, 200, { user: publicUser(target) });
}

async function handleSetPassword(req, res, userId) {
  const { db } = requireAdmin(req);
  const target = db.users.find((u) => u.id === userId);
  if (!target) {
    throw new ApiError(404, 'المستخدم غير موجود');
  }

  const body = await readJsonBody(req);
  const password = typeof body.password === 'string' ? body.password : '';
  if (password.length < 8 || password.length > 128) {
    throw new ApiError(400, 'كلمة المرور يجب أن تكون بين 8 و 128 حرفاً');
  }

  target.passwordHash = hashPassword(password);
  revokeUserSessions(db, target.id);
  writeUsersDb(db);
  sendJson(res, 200, { ok: true });
}

function handleDeleteUser(req, res, userId) {
  const { db, admin } = requireAdmin(req);
  if (userId === admin.id) {
    throw new ApiError(400, 'لا يمكنك حذف حسابك');
  }
  const index = db.users.findIndex((u) => u.id === userId);
  if (index < 0) {
    throw new ApiError(404, 'المستخدم غير موجود');
  }
  db.users.splice(index, 1);
  revokeUserSessions(db, userId);
  writeUsersDb(db);
  sendJson(res, 200, { ok: true });
}

// ---------- إعدادات الموقع (البانر / العروض / الإضافات) ----------

function handleGetSiteConfig(req, res) {
  const { db } = requireAdmin(req);
  sendJson(res, 200, db.siteConfig);
}

async function handleUpdateBanner(req, res) {
  const { db } = requireAdmin(req);
  const body = await readJsonBody(req);
  if (typeof body.bannerText !== 'string') {
    throw new ApiError(400, 'نص البانر غير صالح');
  }
  const text = body.bannerText.trim();
  if (text.length > 200) {
    throw new ApiError(400, 'نص البانر يجب ألا يتجاوز 200 حرف');
  }
  db.siteConfig.bannerText = text;
  writeUsersDb(db);
  sendJson(res, 200, { siteConfig: db.siteConfig });
}

function readItemFields(body) {
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const content = typeof body.content === 'string' ? body.content.trim() : '';
  if (title.length < 1 || title.length > 80) {
    throw new ApiError(400, 'العنوان يجب أن يكون بين 1 و 80 حرفاً');
  }
  if (content.length < 1 || content.length > 500) {
    throw new ApiError(400, 'المحتوى يجب أن يكون بين 1 و 500 حرف');
  }
  return { title, content };
}

async function handleAddItem(req, res, kind) {
  const { db } = requireAdmin(req);
  const body = await readJsonBody(req);
  const fields = readItemFields(body);
  const item = {
    id: crypto.randomUUID(),
    title: fields.title,
    content: fields.content,
    createdAt: new Date().toISOString()
  };
  db.siteConfig[kind].push(item);
  writeUsersDb(db);
  sendJson(res, 201, { item });
}

function handleDeleteItem(req, res, kind, itemId) {
  const { db } = requireAdmin(req);
  const list = db.siteConfig[kind];
  const index = list.findIndex((item) => item.id === itemId);
  if (index < 0) {
    throw new ApiError(404, 'العنصر غير موجود');
  }
  list.splice(index, 1);
  writeUsersDb(db);
  sendJson(res, 200, { ok: true });
}

// ---------- توجيه الـ API ----------

async function handleAdminApi(req, res, pathname) {
  const method = req.method;

  if (pathname === '/api/admin-login' && method === 'POST') {
    return handleAdminLogin(req, res);
  }
  if (pathname === '/api/admin-logout' && method === 'POST') {
    return handleAdminLogout(req, res);
  }
  if (pathname === '/api/me' && method === 'GET') {
    return handleAdminMe(req, res);
  }
  if (pathname === '/api/users' && method === 'GET') {
    return handleListUsers(req, res);
  }

  let match = pathname.match(/^\/api\/users\/([^/]+)\/password$/);
  if (match && method === 'POST') {
    return handleSetPassword(req, res, decodeParam(match[1]));
  }

  match = pathname.match(/^\/api\/users\/([^/]+)$/);
  if (match && method === 'PATCH') {
    return handleUpdateUser(req, res, decodeParam(match[1]));
  }
  if (match && method === 'DELETE') {
    return handleDeleteUser(req, res, decodeParam(match[1]));
  }

  if (pathname === '/api/site-config' && method === 'GET') {
    return handleGetSiteConfig(req, res);
  }
  if (pathname === '/api/site-config/banner' && method === 'PATCH') {
    return handleUpdateBanner(req, res);
  }

  if (pathname === '/api/offers' && method === 'POST') {
    return handleAddItem(req, res, 'offers');
  }
  match = pathname.match(/^\/api\/offers\/([^/]+)$/);
  if (match && method === 'DELETE') {
    return handleDeleteItem(req, res, 'offers', decodeParam(match[1]));
  }

  if (pathname === '/api/extras' && method === 'POST') {
    return handleAddItem(req, res, 'extras');
  }
  match = pathname.match(/^\/api\/extras\/([^/]+)$/);
  if (match && method === 'DELETE') {
    return handleDeleteItem(req, res, 'extras', decodeParam(match[1]));
  }

  return sendJson(res, 404, { error: 'المسار غير موجود' });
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

// ---------- الخادم ----------

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      return await handleAdminApi(req, res, pathname);
    }
    if (req.method !== 'GET') {
      return sendJson(res, 405, { error: 'الطريقة غير مسموحة' });
    }
    return serveStatic(res, pathname);
  } catch (err) {
    if (err instanceof ApiError) {
      return sendJson(res, err.status, { error: err.message });
    }
    console.error('[admin-site] خطأ:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'خطأ داخلي في الخادم' });
    }
  }
});

readUsersDb();
readAdminSessions();

if (!ADMIN_EMAIL) {
  console.warn('تنبيه: ADMIN_EMAIL غير محدد. يجب أن يكون للمدير role = "admin" في قاعدة البيانات.');
}

server.listen(PORT, () => {
  console.log('VOLTIX ADMIN يعمل على http://localhost:' + PORT);
  console.log('قاعدة المستخدمين: ' + USERS_DB_FILE);
});
