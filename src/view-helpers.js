import { formatDateTime, formatDate } from './util/time.js';
import { formatCents } from './util/money.js';

const STATUS_LABELS = {
  pending: '待支付',
  paid: '已支付',
  failed: '支付失败',
  expired: '已超时',
  closed: '已关闭',
};

const NOTIFY_LABELS = {
  pending: '待投递',
  delivering: '投递中',
  success: '已送达',
  failed: '投递失败',
  skipped: '未配置',
};

const SOURCE_LABELS = {
  create: '创建订单',
  scheduler: '定时轮询',
  scheduler_final: '超时终检',
  manual: '后台重查',
  return: '同步返回',
  notify: '异步通知',
};

const EVENT_LABELS = {
  'payment.succeeded': '支付成功',
  'payment.failed': '支付失败',
};

export function registerViewHelpers(app, config) {
  app.locals.appName = '青屿收银台';
  app.locals.companyName = '青屿工作室';
  app.locals.demoMode = config.paymentMode === 'mock';
  app.locals.paymentMode = config.paymentMode;
  app.locals.currentYear = new Date().getFullYear();
  app.locals.formatMoney = (cents) => formatCents(cents);
  app.locals.formatDateTime = (value) => formatDateTime(value);
  app.locals.formatDate = (value) => formatDate(value);
  app.locals.statusLabel = (status) => STATUS_LABELS[status] || status || '未知';
  app.locals.notifyStatusLabel = (status) => NOTIFY_LABELS[status] || status || '—';
  app.locals.sourceLabel = (source) => SOURCE_LABELS[source] || source || '—';
  app.locals.eventLabel = (event) => EVENT_LABELS[event] || event || '—';
  app.locals.statusClass = (status) => `status-${status || 'unknown'}`;
  app.locals.notifyStatusClass = (status) => `notify-${status || 'unknown'}`;
  app.locals.jsonPretty = (value) => {
    if (!value) return '';
    try { return JSON.stringify(JSON.parse(value), null, 2); } catch { return String(value); }
  };
  app.locals.buildUrl = (base, params = {}) => {
    const url = new URL(base, 'http://local');
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === '') continue;
      url.searchParams.set(key, String(value));
    }
    return `${url.pathname}${url.search}`;
  };
  app.locals.truncate = (value, max = 60) => {
    const text = String(value ?? '');
    return text.length > max ? `${text.slice(0, max)}…` : text;
  };
}
