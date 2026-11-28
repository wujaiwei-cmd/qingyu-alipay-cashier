import express from 'express';
import { asyncHandler } from '../util/async.js';
import { amountStringToCents } from '../util/money.js';
import { createRateLimiter } from '../middleware/rate-limit.js';

function toIso(value) {
  if (!value) return null;
  const date = new Date(`${String(value).replace(' ', 'T')}+08:00`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function truncate(value, max) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max)}…[truncated]` : text;
}

/**
 * 支付宝异步通知入口。
 *
 * 安全顺序：验签 -> 校验 app_id / seller_id -> 校验订单与金额 -> 幂等推进状态 -> 返回 success。
 * 只有在订单状态和回调 outbox 都提交后才回复 success；否则支付宝会重试。
 */
export function alipayRoutes({ config, services, logger }) {
  const router = express.Router();
  const limiter = createRateLimiter({ windowMs: 60_000, max: 300, message: 'failure' });

  router.post('/api/alipay/notify', limiter, asyncHandler(async (req, res) => {
    res.type('text/plain; charset=utf-8');
    if (config.paymentMode !== 'alipay') {
      return res.status(404).send('failure');
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const orderNo = typeof body.out_trade_no === 'string' ? body.out_trade_no : null;
    const tradeStatus = typeof body.trade_status === 'string' ? body.trade_status : null;
    const appId = typeof body.app_id === 'string' ? body.app_id : null;
    const rawBody = truncate(JSON.stringify(body), 12000);

    const record = (verified, processingResult, reason) => {
      try {
        services.orders.logInboundNotification({
          orderNo,
          verified,
          appId,
          tradeStatus,
          result: processingResult,
          reason,
          ip: req.ip,
          rawBody,
        });
      } catch (error) {
        logger.error('写入异步通知日志失败', { error, orderNo });
      }
    };

    let verified = false;
    try {
      verified = services.provider.verifyNotify(body) === true;
    } catch (error) {
      logger.warn('异步通知验签异常', { error, orderNo });
    }
    if (!verified) {
      record(false, 'rejected', 'RSA2 验签失败');
      logger.warn('拒绝验签失败的支付宝通知', { orderNo, ip: req.ip });
      return res.status(200).send('failure');
    }

    if (!appId || appId !== config.alipay.appId) {
      record(true, 'rejected', 'app_id 不匹配');
      return res.status(200).send('failure');
    }
    if (config.alipay.sellerId && body.seller_id !== config.alipay.sellerId) {
      record(true, 'rejected', 'seller_id 不匹配');
      return res.status(200).send('failure');
    }

    const order = orderNo ? services.orders.getByNo(orderNo) : null;
    if (!order) {
      record(true, 'rejected', '订单不存在');
      return res.status(200).send('failure');
    }

    const paidCents = amountStringToCents(body.total_amount);
    if (paidCents === null || paidCents !== order.amount_cents) {
      record(true, 'rejected', `金额不一致：通知 ${body.total_amount}，订单 ${(order.amount_cents / 100).toFixed(2)}`);
      logger.error('支付宝通知金额不一致', { orderNo, notified: body.total_amount, expected: order.amount_cents });
      return res.status(200).send('failure');
    }

    try {
      if (tradeStatus === 'TRADE_SUCCESS' || tradeStatus === 'TRADE_FINISHED') {
        const result = services.orders.completePaid(orderNo, {
          tradeNo: body.trade_no ? String(body.trade_no) : null,
          buyerId: body.buyer_id ? String(body.buyer_id) : null,
          paidAt: toIso(body.gmt_payment),
          source: 'notify',
        });
        record(true, result.changed ? 'paid' : 'duplicate', result.changed ? '支付成功' : '重复通知，订单已支付');
        services.orders.audit({
          actor: 'alipay',
          action: 'alipay.notify.paid',
          orderNo,
          ip: req.ip,
          detail: { tradeNo: body.trade_no, changed: result.changed },
        });
        return res.status(200).send('success');
      }

      if (tradeStatus === 'TRADE_CLOSED') {
        const result = services.orders.completeFailed(orderNo, {
          status: 'failed',
          reason: '支付宝交易已关闭',
          source: 'notify',
        });
        record(true, result.changed ? 'failed' : 'duplicate', result.changed ? '交易关闭' : '重复通知，订单已处理');
        services.orders.audit({
          actor: 'alipay',
          action: 'alipay.notify.closed',
          orderNo,
          ip: req.ip,
          detail: { tradeStatus, changed: result.changed },
        });
        return res.status(200).send('success');
      }

      record(true, 'ignored', `未处理的 trade_status: ${tradeStatus || 'empty'}`);
      return res.status(200).send('success');
    } catch (error) {
      logger.error('处理支付宝异步通知失败', { error, orderNo, tradeStatus });
      record(true, 'error', truncate(error.message, 300));
      return res.status(200).send('failure');
    }
  }));

  return router;
}
