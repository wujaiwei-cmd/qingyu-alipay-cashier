import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { createSystem } from '../src/bootstrap.js';
import { silentLogger } from '../src/util/logger.js';

export function makeConfig(overrides = {}) {
  const env = {
    NODE_ENV: 'test',
    PAYMENT_MODE: 'mock',
    APP_BASE_URL: 'http://127.0.0.1:3999',
    DB_PATH: ':memory:',
    LOG_LEVEL: 'error',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'test-password-123',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    SESSION_COOKIE_SECURE: 'false',
    MERCHANT_NOTIFY_URL: 'http://127.0.0.1:3998/callback',
    WEBHOOK_SECRET: 'test-webhook-secret-0123456789',
    WEBHOOK_MAX_ATTEMPTS: '3',
    POLL_INITIAL_DELAY_MS: '0',
    POLL_INTERVAL_MS: '1000',
    ORDER_TTL_MS: '60000',
    ...overrides,
  };
  return loadConfig(env);
}

export async function startApp(system) {
  const server = await new Promise((resolve, reject) => {
    const s = system.app.listen(0, '127.0.0.1', () => resolve(s));
    s.on('error', reject);
  });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      system.close();
    },
  };
}

export function makeSystem(overrides = {}) {
  const config = makeConfig(overrides);
  const system = createSystem({ config, logger: silentLogger });
  return { config, system };
}

/** 本地回调接收器，校验 HMAC 并把事件收集到内存。 */
export async function startCallbackReceiver(secret, { status = 200 } = {}) {
  const events = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const timestamp = String(req.headers['x-webhook-timestamp'] || '');
      const signature = String(req.headers['x-webhook-signature'] || '');
      const expected = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
      const a = Buffer.from(expected);
      const b = Buffer.from(signature.replace(/^sha256=/, ''));
      const verified = a.length === b.length && timingSafeEqual(a, b);
      let payload = null;
      try { payload = JSON.parse(body); } catch { /* ignore */ }
      events.push({ verified, body, payload, headers: req.headers });
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: status >= 200 && status < 300 }));
    });
  });
  await new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', resolve);
    server.on('error', reject);
  });
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/callback`,
    events,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export function getCookie(response) {
  const setCookies = response.headers.getSetCookie?.() || [];
  return setCookies.map((c) => c.split(';')[0]).join('; ');
}

export async function postForm(url, fields, { cookie = '', redirect = 'manual' } = {}) {
  return fetch(url, {
    method: 'POST',
    body: new URLSearchParams(fields),
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      ...(cookie ? { cookie } : {}),
    },
    redirect,
  });
}

export function htmlMatch(html, regex) {
  return html.match(regex)?.[1] ?? null;
}
