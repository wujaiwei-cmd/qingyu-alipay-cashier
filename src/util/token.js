import { createHmac, timingSafeEqual } from 'node:crypto';

/** 订单访问令牌，防止仅凭订单号遍历他人订单详情。 */
export function signOrderToken(orderNo, secret) {
  return createHmac('sha256', secret).update(`order:${orderNo}`).digest('base64url').slice(0, 32);
}

export function verifyOrderToken(orderNo, token, secret) {
  if (typeof token !== 'string' || token.length !== 32) return false;
  const expected = signOrderToken(orderNo, secret);
  const a = Buffer.from(expected);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}
