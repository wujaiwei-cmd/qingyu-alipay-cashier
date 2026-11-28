import express from 'express';
import { asyncHandler } from '../util/async.js';
import { NotFoundError, ValidationError } from '../util/errors.js';
import { createRateLimiter } from '../middleware/rate-limit.js';

export function mockRoutes({ config, services, logger }) {
  const router = express.Router();
  const limiter = createRateLimiter({ windowMs: 60_000, max: 30, message: '模拟操作过于频繁。' });

  router.use('/mock', (req, res, next) => {
    if (config.paymentMode !== 'mock') return next();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    return next();
  });

  router.get('/mock/cashier/:orderNo', limiter, (req, res) => {
    if (config.paymentMode !== 'mock') throw new NotFoundError();
    const token = String(req.query.token || '');
    const order = services.orders.getPublicOrder(req.params.orderNo, token);
    if (order.status === 'paid') {
      return res.redirect(303, `/order/${encodeURIComponent(order.order_no)}?token=${encodeURIComponent(token)}`);
    }
    if (order.status !== 'pending') {
      return res.render('mock-cashier', {
        title: '模拟收款台',
        order,
        token,
        closed: true,
      });
    }
    return res.render('mock-cashier', {
      title: '模拟收款台',
      order,
      token,
      closed: false,
    });
  });

  router.post('/mock/cashier/:orderNo/pay', limiter, asyncHandler(async (req, res) => {
    if (config.paymentMode !== 'mock') throw new NotFoundError();
    const token = String(req.body?.token || '');
    const outcome = String(req.body?.outcome || '');
    if (!['success', 'fail'].includes(outcome)) throw new ValidationError('模拟结果参数错误');
    const order = services.orders.getPublicOrder(req.params.orderNo, token);
    if (order.status === 'pending') {
      services.orders.markMockOutcome(order.order_no, outcome, { actor: 'customer', ip: req.ip });
      logger.info('模拟收银台操作', { orderNo: order.order_no, outcome });
    }
    return res.redirect(303, `/order/${encodeURIComponent(order.order_no)}?token=${encodeURIComponent(token)}&simulated=1`);
  }));

  return router;
}
