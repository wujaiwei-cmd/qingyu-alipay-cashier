import { randomBytes, timingSafeEqual } from 'node:crypto';

const COOKIE_NAME_RE = /^[A-Za-z0-9_-]+$/;

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!key) continue;
    try { out[key] = decodeURIComponent(value); } catch { out[key] = value; }
  }
  return out;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

/** 内存会话：单实例部署足够；多实例请换 Redis 并保持同样的接口。 */
export class SessionStore {
  constructor({ ttlMs }) {
    this.ttlMs = ttlMs;
    this.sessions = new Map();
    this.sweeper = setInterval(() => this.sweep(), Math.min(ttlMs, 10 * 60 * 1000));
    this.sweeper.unref?.();
  }

  sweep() {
    const now = Date.now();
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= now) this.sessions.delete(id);
    }
  }

  create(data = {}) {
    const id = randomBytes(32).toString('base64url');
    const session = {
      ...data,
      csrf: randomBytes(24).toString('base64url'),
      createdAt: Date.now(),
      expiresAt: Date.now() + this.ttlMs,
    };
    this.sessions.set(id, session);
    return { id, session };
  }

  get(id) {
    if (!id) return null;
    const session = this.sessions.get(id);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(id);
      return null;
    }
    return session;
  }

  destroy(id) {
    if (id) this.sessions.delete(id);
  }

  close() {
    clearInterval(this.sweeper);
  }
}

export function sessionMiddleware({ store, config }) {
  return function attachSession(req, res, next) {
    const name = COOKIE_NAME_RE.test(config.session.cookieName) ? config.session.cookieName : 'qy_admin_sid';
    const cookies = parseCookies(req.headers.cookie);
    const sid = cookies[name];
    const session = store.get(sid);
    if (session) {
      req.session = session;
      req.sessionId = sid;
      res.locals.csrfToken = session.csrf;
    }
    next();
  };
}

export function setSessionCookie(res, config, id) {
  res.cookie(config.session.cookieName, id, {
    httpOnly: true,
    sameSite: config.session.sameSite,
    secure: config.session.secure,
    maxAge: config.session.ttlMs,
    path: '/',
  });
}

export function clearSessionCookie(res, config) {
  res.clearCookie(config.session.cookieName, { path: '/', httpOnly: true, sameSite: config.session.sameSite, secure: config.session.secure });
}

export function ensureSession(req, res, store, config) {
  if (req.session) return req.session;
  const { id, session } = store.create({ admin: null, flash: null });
  req.session = session;
  req.sessionId = id;
  res.locals.csrfToken = session.csrf;
  setSessionCookie(res, config, id);
  return session;
}

export function rotateSession(req, res, store, config) {
  if (req.sessionId) store.destroy(req.sessionId);
  const { id, session } = store.create({ admin: null, flash: null });
  req.session = session;
  req.sessionId = id;
  res.locals.csrfToken = session.csrf;
  setSessionCookie(res, config, id);
  return session;
}

export function requireCsrf(req, res, next) {
  const token = req.body?._csrf || req.get('x-csrf-token') || '';
  if (!req.session || !safeEqual(token, req.session.csrf)) {
    return res.status(403).send('CSRF 校验失败，请返回上一页刷新后重试。');
  }
  return next();
}

export function requireAdmin(req, res, next) {
  if (req.session?.admin) {
    res.locals.admin = req.session.admin;
    return next();
  }
  const nextPath = encodeURIComponent(req.originalUrl || '/admin');
  return res.redirect(303, `/admin/login?next=${nextPath}`);
}

export function verifyAdminCredentials(config, username, password) {
  return safeEqual(username, config.admin.username) && safeEqual(password, config.admin.password);
}
