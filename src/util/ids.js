import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { shanghaiStamp } from './time.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomCode(length) {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return out;
}

/** 支付宝 out_trade_no：仅字母数字，长度 22，满足 <= 64 的要求。 */
export function newOrderNo(date = new Date()) {
  return `QY${shanghaiStamp(date)}${randomCode(6)}`;
}

export function newEventId() {
  return `evt_${randomUUID().replaceAll('-', '')}`;
}

export function newMockTradeNo() {
  return `MOCK${Date.now()}${randomCode(6)}`;
}

export function newRequestId() {
  return randomUUID().replaceAll('-', '');
}

export function shortHash(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 12);
}
