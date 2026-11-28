import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function text(value, fallback = '') {
  if (value === undefined || value === null) return fallback;
  const out = String(value).trim();
  return out || fallback;
}

function integer(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function boolean(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function normalizePem(value, kind) {
  let pem = text(value).replace(/\\n/g, '\n');
  if (!pem) return '';
  if (pem.includes('-----BEGIN')) return pem;

  const label = kind === 'private' ? 'PRIVATE KEY' : 'PUBLIC KEY';
  const body = pem.replace(/\s+/g, '').match(/.{1,64}/g)?.join('\n') ?? pem;
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
}

function readKey(env, inlineName, pathName, kind) {
  const filePath = text(env[pathName]);
  if (filePath) {
    const absolute = path.isAbsolute(filePath) ? filePath : path.join(ROOT_DIR, filePath);
    return normalizePem(fs.readFileSync(absolute, 'utf8'), kind);
  }
  return normalizePem(env[inlineName], kind);
}

/**
 * 读取并校验运行配置。配置错误在进程启动阶段暴露，避免带病接单。
 * @param {Record<string, string | undefined>} env
 */
export function loadConfig(env = process.env) {
  const nodeEnv = text(env.NODE_ENV, 'development');
  const port = integer(env.PORT, 3000);
  const paymentMode = text(env.PAYMENT_MODE, 'mock').toLowerCase();
  if (!['mock', 'alipay'].includes(paymentMode)) {
    throw new Error('PAYMENT_MODE 只能是 mock 或 alipay');
  }

  const baseUrl = text(env.APP_BASE_URL, `http://127.0.0.1:${port}`).replace(/\/+$/, '');
  const sandbox = boolean(env.ALIPAY_SANDBOX, false);
  const gateway = text(
    env.ALIPAY_GATEWAY,
    sandbox
      ? 'https://openapi-sandbox.dl.alipaydev.com/gateway.do'
      : 'https://openapi.alipay.com/gateway.do',
  );
  const product = text(env.ALIPAY_PRODUCT, 'page').toLowerCase();
  if (!['page', 'wap'].includes(product)) {
    throw new Error('ALIPAY_PRODUCT 只能是 page（电脑网站支付）或 wap（手机网站支付）');
  }

  const sessionSecret = text(env.SESSION_SECRET, 'dev-only-session-secret-change-before-production-32chars');
  const webhookSecret = text(env.WEBHOOK_SECRET, 'dev-only-webhook-secret-change-before-production');
  const adminPassword = text(env.ADMIN_PASSWORD, 'Admin@123456');
  const notifyUrl = text(env.MERCHANT_NOTIFY_URL, paymentMode === 'mock' ? 'http://127.0.0.1:3100/callback' : '');

  const config = {
    nodeEnv,
    isProduction: nodeEnv === 'production',
    port,
    baseUrl,
    paymentMode,
    timezone: 'Asia/Shanghai',
    trustProxy: boolean(env.TRUST_PROXY, false),
    dbPath: text(env.DB_PATH, path.join('data', 'cashier.db')),
    logDir: path.isAbsolute(text(env.LOG_DIR, 'logs')) ? text(env.LOG_DIR, 'logs') : path.join(ROOT_DIR, text(env.LOG_DIR, 'logs')),
    viewsDir: path.join(ROOT_DIR, 'views'),
    publicDir: path.join(ROOT_DIR, 'public'),
    schemaPath: path.join(ROOT_DIR, 'sql', 'schema.sql'),
    admin: {
      username: text(env.ADMIN_USERNAME, 'admin'),
      password: adminPassword,
    },
    session: {
      secret: sessionSecret,
      cookieName: text(env.SESSION_COOKIE_NAME, 'qy_admin_sid'),
      ttlMs: integer(env.SESSION_TTL_MS, 8 * 60 * 60 * 1000),
      secure: boolean(env.SESSION_COOKIE_SECURE, nodeEnv === 'production'),
      sameSite: 'lax',
    },
    webhook: {
      url: notifyUrl,
      secret: webhookSecret,
      timeoutMs: integer(env.WEBHOOK_TIMEOUT_MS, 10000),
      maxAttempts: integer(env.WEBHOOK_MAX_ATTEMPTS, 6),
      retryDelaysMs: [5000, 15000, 60000, 300000, 900000],
    },
    polling: {
      intervalMs: integer(env.POLL_INTERVAL_MS, 3000),
      initialDelayMs: integer(env.POLL_INITIAL_DELAY_MS, 3000),
      maxDelayMs: integer(env.POLL_MAX_DELAY_MS, 60000),
      maxPerTick: integer(env.POLL_MAX_PER_TICK, 20),
      orderTtlMs: integer(env.ORDER_TTL_MS, 30 * 60 * 1000),
    },
    limits: {
      minAmountCents: 1,
      maxAmountCents: integer(env.MAX_AMOUNT_CENTS, 5000000),
      checkoutPerMinute: integer(env.CHECKOUT_RATE_LIMIT, 10),
      statusPerMinute: integer(env.STATUS_RATE_LIMIT, 120),
    },
    security: {
      orderTokenSecret: text(env.ORDER_TOKEN_SECRET, `${sessionSecret}:order-token`),
    },
    alipay: {
      appId: text(env.ALIPAY_APP_ID),
      privateKey: readKey(env, 'ALIPAY_PRIVATE_KEY', 'ALIPAY_PRIVATE_KEY_PATH', 'private'),
      publicKey: readKey(env, 'ALIPAY_PUBLIC_KEY', 'ALIPAY_PUBLIC_KEY_PATH', 'public'),
      gateway,
      sandbox,
      product,
      sellerId: text(env.ALIPAY_SELLER_ID),
      timeoutMs: integer(env.ALIPAY_TIMEOUT_MS, 10000),
    },
  };

  try {
    const parsed = new URL(config.baseUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol');
  } catch {
    throw new Error('APP_BASE_URL 必须是完整的 http(s) URL，例如 https://pay.example.com');
  }
  if (config.webhook.url) {
    try {
      const parsed = new URL(config.webhook.url);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol');
    } catch {
      throw new Error('MERCHANT_NOTIFY_URL 必须是完整的 http(s) URL');
    }
  }

  const warnings = [];
  if (config.isProduction && [sessionSecret, webhookSecret, adminPassword].some((v) => v.includes('请替换'))) {
    throw new Error('检测到 .env.example 中的占位符，请先设置真实的 ADMIN_PASSWORD、SESSION_SECRET、WEBHOOK_SECRET');
  }
  if (sessionSecret.length < 32) warnings.push('SESSION_SECRET 长度不足 32 字节，生产环境必须更换。');
  if (webhookSecret.length < 32) warnings.push('WEBHOOK_SECRET 长度不足 32 字节，生产环境必须更换。');
  if (config.isProduction && sessionSecret.startsWith('dev-only')) {
    warnings.push('生产环境仍在使用默认 SESSION_SECRET，请立即更换为至少 32 字节的随机值。');
  }
  if (config.isProduction && webhookSecret.startsWith('dev-only')) {
    warnings.push('生产环境仍在使用默认 WEBHOOK_SECRET，请立即更换。');
  }
  if (config.isProduction && adminPassword === 'Admin@123456') {
    warnings.push('生产环境仍在使用默认管理员密码，请立即更换。');
  }
  if (config.isProduction && config.baseUrl.startsWith('http://')) {
    warnings.push('生产环境 APP_BASE_URL 不是 HTTPS，支付宝回调可能被拒绝或存在明文风险。');
  }
  if (config.isProduction && config.webhook.url.startsWith('http://')) {
    warnings.push('生产环境 MERCHANT_NOTIFY_URL 不是 HTTPS，回调载荷可能被窃听或篡改。');
  }
  if (config.isProduction && !config.session.secure) {
    warnings.push('生产环境 SESSION_COOKIE_SECURE=false，后台会话 Cookie 可能通过明文连接传输。');
  }
  if (!config.webhook.url) {
    warnings.push('未配置 MERCHANT_NOTIFY_URL，付款结果将只写入数据库，不会发送商户回调。');
  }
  if (paymentMode === 'alipay') {
    if (!config.alipay.appId) throw new Error('真实模式必须配置 ALIPAY_APP_ID');
    if (!config.alipay.privateKey) throw new Error('真实模式必须配置 ALIPAY_PRIVATE_KEY 或 ALIPAY_PRIVATE_KEY_PATH');
    if (!config.alipay.publicKey) throw new Error('真实模式必须配置 ALIPAY_PUBLIC_KEY 或 ALIPAY_PUBLIC_KEY_PATH（用于响应和异步通知验签）');
  }
  if (config.isProduction && config.alipay.sandbox) {
    warnings.push('ALIPAY_SANDBOX=true：当前连接的是支付宝沙箱，不会产生真实资金。');
  }

  config.warnings = warnings;
  return config;
}

export function resolveFromRoot(p) {
  return path.isAbsolute(p) ? p : path.join(ROOT_DIR, p);
}
