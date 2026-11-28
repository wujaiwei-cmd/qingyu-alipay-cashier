import express from 'express';
import { asyncHandler } from '../util/async.js';
import { NotFoundError } from '../util/errors.js';
import {
  clearSessionCookie,
  ensureSession,
  requireAdmin,
  requireCsrf,
  rotateSession,
  verifyAdminCredentials,
} from '../middleware/session.js';
import { createRateLimiter } from '../middleware/rate-limit.js';

function positiveInt(value, fallback = 1) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function safeNext(value) {
  if (typeof value !== 'string') return '/admin';
  if (!value.startsWith('/admin') || value.startsWith('//')) return '/admin';
  return value;
}

function setFlash(req, type, message) {
  if (req.session) req.session.flash = { type, message };
}

function actor(req) {
  return req.session?.admin?.username || 'admin';
}

export function adminRoutes({ config, services, logger, sessions }) {
  const router = express.Router();
  const loginLimiter = createRateLimiter({
    windowMs: 10 * 60 * 1000,
    max: 8,
    message: '登录尝试过多，请 10 分钟后再试。',
  });

  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/login', (req, res) => {
    if (req.session?.admin) return res.redirect(303, '/admin');
    ensureSession(req, res, sessions, config);
    return res.render('admin/login', {
      title: '后台登录',
      error: null,
      next: safeNext(req.query.next),
    });
  });

  router.post('/login', loginLimiter, requireCsrf, (req, res) => {
    const username = String(req.body?.username ?? '');
    const password = String(req.body?.password ?? '');
    const next = safeNext(req.body?.next);

    if (!verifyAdminCredentials(config, username, password)) {
      services.orders.audit({
        actor: 'anonymous',
        action: 'admin.login_failed',
        ip: req.ip,
        detail: { username: username.slice(0, 64) },
      });
      logger.warn('后台登录失败', { ip: req.ip });
      return res.status(401).render('admin/login', {
        title: '后台登录',
        error: '用户名或密码错误',
        next,
      });
    }

    const session = rotateSession(req, res, sessions, config);
    session.admin = { username: config.admin.username, loginAt: new Date().toISOString() };
    setFlash(req, 'success', '登录成功，欢迎回来。');
    services.orders.audit({
      actor: config.admin.username,
      action: 'admin.login',
      ip: req.ip,
    });
    logger.info('后台登录成功', { username: config.admin.username, ip: req.ip });
    return res.redirect(303, next);
  });

  router.post('/logout', requireAdmin, requireCsrf, (req, res) => {
    const username = actor(req);
    if (req.sessionId) sessions.destroy(req.sessionId);
    clearSessionCookie(res, config);
    services.orders.audit({ actor: username, action: 'admin.logout', ip: req.ip });
    return res.redirect(303, '/admin/login');
  });

  router.use(requireAdmin);

  router.get('/', (req, res) => {
    const data = services.orders.dashboard();
    const paidRate = data.totalOrders > 0 ? Math.round((data.paid / data.totalOrders) * 100) : 0;
    return res.render('admin/dashboard', {
      title: '运营概览',
      data,
      paidRate,
      now: new Date(),
      runtime: {
        mode: config.paymentMode,
        product: config.paymentMode === 'alipay'
          ? (config.alipay.product === 'wap' ? '手机网站支付' : '电脑网站支付')
          : '本地模拟收银台',
        pollingMs: config.polling.intervalMs,
        webhook: config.webhook.url || '未配置',
      },
    });
  });

  router.get('/orders', (req, res) => {
    const status = String(req.query.status || '');
    const q = String(req.query.q || '').trim().slice(0, 80);
    const page = positiveInt(req.query.page, 1);
    const result = services.orders.listOrders({ status, q, page, pageSize: 20 });
    return res.render('admin/orders', {
      title: '订单列表',
      result,
      filters: { status, q },
    });
  });

  router.get('/orders/:orderNo', (req, res) => {
    const detail = services.orders.detail(req.params.orderNo);
    if (!detail) throw new NotFoundError('订单不存在');
    const token = services.orders.accessToken(detail.order.order_no);
    return res.render('admin/order-detail', {
      title: `订单 ${detail.order.order_no}`,
      detail,
      latestNotify: detail.outbound[0] ?? null,
      publicUrl: `/order/${encodeURIComponent(detail.order.order_no)}?token=${encodeURIComponent(token)}`,
      webhookMaxAttempts: config.webhook.maxAttempts,
    });
  });

  router.post('/orders/:orderNo/requery', requireCsrf, asyncHandler(async (req, res) => {
    const orderNo = req.params.orderNo;
    services.orders.mustGet(orderNo);
    const result = await services.orders.requery(orderNo, {
      source: 'manual',
      actor: actor(req),
      ip: req.ip,
    });

    if (!result.ok) {
      setFlash(req, 'error', `查单失败：${result.error || '未知错误'}。订单状态未被改成已支付。`);
    } else if (result.outcome === 'paid') {
      setFlash(req, 'success', '查单成功：支付宝确认已支付，订单已更新。');
    } else if (result.outcome === 'failed') {
      setFlash(req, 'warning', '查单完成：支付宝交易已关闭，订单标记为支付失败。');
    } else if (result.outcome === 'expired') {
      setFlash(req, 'warning', '查单完成：订单已超时且未支付。');
    } else if (result.outcome === 'already_paid') {
      setFlash(req, 'success', '订单已经是支付成功状态，无需重复查单。');
    } else {
      setFlash(req, 'info', '查单完成：支付宝仍返回待支付，系统会继续按计划轮询。');
    }
    return res.redirect(303, `/admin/orders/${encodeURIComponent(orderNo)}`);
  }));

  router.post('/orders/:orderNo/notify', requireCsrf, (req, res) => {
    const orderNo = req.params.orderNo;
    services.orders.mustGet(orderNo);
    const latest = services.notifications.listForOrder(orderNo)[0];
    if (!latest) {
      setFlash(req, 'error', '该订单还没有任何商户回调记录。');
      return res.redirect(303, `/admin/orders/${encodeURIComponent(orderNo)}`);
    }
    services.notifications.retry(latest.id);
    services.orders.audit({
      actor: actor(req),
      action: 'notification.retry',
      orderNo,
      ip: req.ip,
      detail: { notificationId: latest.id },
    });
    setFlash(req, 'info', '已将该订单最新回调重新加入投递队列。');
    return res.redirect(303, `/admin/orders/${encodeURIComponent(orderNo)}`);
  });

  router.get('/notifications', (req, res) => {
    const status = String(req.query.status || '');
    const page = positiveInt(req.query.page, 1);
    const result = services.notifications.list({ status, page, pageSize: 20 });
    return res.render('admin/notifications', {
      title: '回调记录',
      result,
      filters: { status },
      stats: services.notifications.stats(),
    });
  });

  router.get('/notifications/:id', (req, res) => {
    const id = positiveInt(req.params.id, 0);
    const notification = id ? services.notifications.get(id) : null;
    if (!notification) throw new NotFoundError('回调记录不存在');
    return res.render('admin/notification-detail', {
      title: `回调 #${notification.id}`,
      notification,
      attempts: services.notifications.attempts(notification.id),
    });
  });

  router.post('/notifications/:id/retry', requireCsrf, (req, res) => {
    const id = positiveInt(req.params.id, 0);
    const notification = id ? services.notifications.get(id) : null;
    if (!notification) throw new NotFoundError('回调记录不存在');
    services.notifications.retry(id);
    services.orders.audit({
      actor: actor(req),
      action: 'notification.retry',
      orderNo: notification.order_no,
      ip: req.ip,
      detail: { notificationId: id },
    });
    setFlash(req, 'info', '回调已重新加入投递队列。');
    return res.redirect(303, `/admin/notifications/${id}`);
  });

  router.get('/logs', (req, res) => {
    const tab = ['queries', 'inbound', 'audit'].includes(req.query.tab) ? req.query.tab : 'queries';
    const page = positiveInt(req.query.page, 1);
    const orderNo = String(req.query.order_no || '').trim().slice(0, 64);
    let result;
    if (tab === 'inbound') result = services.orders.listInbound({ page, pageSize: 50, orderNo });
    else if (tab === 'audit') result = services.orders.listAudit({ page, pageSize: 50, orderNo });
    else result = services.orders.listQueries({ page, pageSize: 50, orderNo });
    return res.render('admin/logs', {
      title: '运行日志',
      tab,
      result,
      filters: { orderNo },
    });
  });

  return router;
}
