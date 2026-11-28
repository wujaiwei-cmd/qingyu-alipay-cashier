import express from 'express';
import { asyncHandler } from '../util/async.js';
import { parseAmountToCents } from '../util/money.js';
import { AppError, NotFoundError, ValidationError } from '../util/errors.js';
import { createRateLimiter } from '../middleware/rate-limit.js';

const DEFAULT_SUBJECT = '青屿会员 · 月度';
const DEFAULT_AMOUNT = '9.90';

function renderHome(res, config, { status = 200, error = null, subject = DEFAULT_SUBJECT, amount = DEFAULT_AMOUNT } = {}) {
  return res.status(status).render('home', {
    title: '安全收款',
    error,
    subject,
    amount,
    maxAmount: (config.limits.maxAmountCents / 100).toFixed(2),
  });
}

export function publicRoutes({ config, services, logger }) {
  const router = express.Router();
  const checkoutLimiter = createRateLimiter({
    windowMs: 60_000,
    max: config.limits.checkoutPerMinute,
    message: '下单过于频繁，请稍后再试。',
  });
  const statusLimiter = createRateLimiter({
    windowMs: 60_000,
    max: config.limits.statusPerMinute,
    message: '查询过于频繁，请稍后再试。',
  });

  router.get('/', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    return renderHome(res, config);
  });

  router.post('/checkout', checkoutLimiter, asyncHandler(async (req, res) => {
    const subject = String(req.body?.subject ?? '').trim();
    const amount = String(req.body?.amount ?? '').trim();
    let amountCents;
    try {
      amountCents = parseAmountToCents(amount, {
        min: config.limits.minAmountCents,
        max: config.limits.maxAmountCents,
      });
    } catch (error) {
      return renderHome(res, config, { status: 400, error: error.message, subject, amount });
    }

    try {
      const { redirectUrl } = await services.orders.createOrder({
        subject,
        amountCents,
        ip: req.ip,
      });
      res.setHeader('Cache-Control', 'no-store');
      return res.redirect(303, redirectUrl);
    } catch (error) {
      if (error instanceof AppError && (error.expose || error.status < 500)) {
        return renderHome(res, config, {
          status: error.status || 400,
          error: error.message,
          subject,
          amount,
        });
      }
      logger.error('创建订单异常', { error, ip: req.ip });
      return renderHome(res, config, {
        status: 500,
        error: '暂时无法创建支付，请稍后重试。',
        subject,
        amount,
      });
    }
  }));

  router.get('/order/:orderNo', (req, res) => {
    const orderNo = String(req.params.orderNo || '');
    const token = String(req.query.token || '');
    if (!services.orders.verifyAccess(orderNo, token)) throw new NotFoundError('订单链接无效');
    const order = services.orders.getByNo(orderNo);
    if (!order) throw new NotFoundError('订单不存在');

    const notifications = services.notifications.listForOrder(orderNo);
    const latestNotify = notifications[0] ?? null;
    res.setHeader('Cache-Control', 'no-store');
    return res.render('order-status', {
      title: `订单 ${order.order_no}`,
      order,
      token,
      latestNotify,
      payError: req.query.pay_error === '1',
      isMock: config.paymentMode === 'mock',
      canPay: order.status === 'pending' && new Date(order.expires_at).getTime() > Date.now(),
    });
  });

  router.get('/order/:orderNo/pay', asyncHandler(async (req, res) => {
    const orderNo = String(req.params.orderNo || '');
    const token = String(req.query.token || '');
    if (!services.orders.verifyAccess(orderNo, token)) throw new NotFoundError('订单链接无效');
    const order = services.orders.getByNo(orderNo);
    if (!order) throw new NotFoundError('订单不存在');

    const statusUrl = `/order/${encodeURIComponent(orderNo)}?token=${encodeURIComponent(token)}`;
    if (order.status !== 'pending') return res.redirect(303, statusUrl);
    if (new Date(order.expires_at).getTime() <= Date.now()) {
      services.orders.requestImmediateQuery(orderNo);
      return res.redirect(303, `${statusUrl}&pay_error=1`);
    }

    try {
      const { redirectUrl } = await services.provider.createCheckout(order, {
        baseUrl: config.baseUrl,
        accessToken: token,
      });
      return res.redirect(303, redirectUrl);
    } catch (error) {
      logger.warn('重新打开发起支付失败', { orderNo, error });
      return res.redirect(303, `${statusUrl}&pay_error=1`);
    }
  }));

  router.get('/payment/return', statusLimiter, (req, res) => {
    const orderNo = String(req.query.out_trade_no || '');
    if (!orderNo) return res.redirect(303, '/');
    const order = services.orders.getByNo(orderNo);
    if (!order) throw new NotFoundError('订单不存在');

    let verified = false;
    try {
      verified = services.provider.verifyNotify(req.query) === true;
    } catch (error) {
      logger.warn('同步返回验签异常', { orderNo, error });
    }

    services.orders.audit({
      actor: 'customer',
      action: 'order.return',
      orderNo,
      ip: req.ip,
      detail: { verified },
    });

    // return_url 只用于提升体验，绝不在这里把订单置为已支付。
    // 若返回参数验签失败，不签发访问令牌，避免仅凭已知订单号查看订单。
    if (!verified) {
      logger.warn('同步返回验签失败，不跳转订单详情', { orderNo, ip: req.ip });
      return res.status(400).render('error', {
        title: '支付返回校验失败',
        status: 400,
        message: '无法确认本次支付返回的来源。请回到原订单状态页查看结果，或联系商家。',
      });
    }

    services.orders.requestImmediateQuery(orderNo);
    const token = services.orders.accessToken(orderNo);
    return res.redirect(303, `/order/${encodeURIComponent(orderNo)}?token=${encodeURIComponent(token)}&returned=1`);
  });

  router.get('/api/orders/:orderNo/status', statusLimiter, (req, res) => {
    const orderNo = String(req.params.orderNo || '');
    const token = String(req.query.token || '');
    if (!services.orders.verifyAccess(orderNo, token)) {
      return res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: '订单不存在' } });
    }
    const order = services.orders.getByNo(orderNo);
    if (!order) {
      return res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: '订单不存在' } });
    }
    const latestNotify = services.notifications.listForOrder(orderNo)[0] ?? null;
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      ok: true,
      server_time: new Date().toISOString(),
      order: {
        order_no: order.order_no,
        subject: order.subject,
        amount: (order.amount_cents / 100).toFixed(2),
        currency: order.currency,
        status: order.status,
        provider_trade_no: order.provider_trade_no,
        paid_at: order.paid_at,
        expires_at: order.expires_at,
        query_attempts: order.query_attempts,
        last_query_at: order.last_query_at,
        can_pay: order.status === 'pending' && new Date(order.expires_at).getTime() > Date.now(),
      },
      notification: latestNotify ? {
        status: latestNotify.status,
        event: latestNotify.event_type,
        delivered_at: latestNotify.delivered_at,
      } : null,
    });
  });

  return router;
}
