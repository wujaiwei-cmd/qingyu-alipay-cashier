import test from 'node:test';
import assert from 'node:assert/strict';
import { createSign, createVerify, generateKeyPairSync } from 'node:crypto';
import { makeSystem, startApp, postForm } from './helpers.js';

function makeKeys() {
  const app = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const alipay = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { app, alipay };
}

function signParams(params, privateKey) {
  const content = Object.keys(params).filter((k) => k !== 'sign').sort()
    .map((key) => `${key}=${params[key]}`).join('&');
  const sign = createSign('RSA-SHA256').update(content).sign(privateKey, 'base64');
  return { ...params, sign };
}

function makeNotify({ appId, outTradeNo, totalAmount = '9.90', sellerId, alipayPrivateKey, override = {} }) {
  return signParams({
    app_id: appId,
    out_trade_no: outTradeNo,
    trade_no: `202611282200${Math.floor(Math.random() * 1e9)}`,
    trade_status: 'TRADE_SUCCESS',
    total_amount: totalAmount,
    seller_id: sellerId,
    buyer_id: '2088000000000001',
    gmt_payment: '2026-11-28 11:35:00',
    notify_time: '2026-11-28 11:35:01',
    notify_type: 'trade_status_sync',
    charset: 'utf-8',
    version: '1.0',
    sign_type: 'RSA2',
    ...override,
  }, alipayPrivateKey);
}

test('支付宝官网收银台链接可生成且 RSA2 签名有效', async () => {
  const keys = makeKeys();
  const { system } = makeSystem({
    PAYMENT_MODE: 'alipay',
    ALIPAY_APP_ID: '2021000000000000',
    ALIPAY_PRIVATE_KEY: keys.app.privateKey,
    ALIPAY_PUBLIC_KEY: keys.alipay.publicKey,
    ALIPAY_SELLER_ID: '2088000000000000',
  });
  const { order, redirectUrl } = await system.orders.createOrder({ subject: '签名测试', amountCents: 990 });
  assert.match(redirectUrl, /openapi\.alipay\.com\/gateway\.do/);
  assert.match(redirectUrl, /alipay\.trade\.page\.pay/);
  const url = new URL(redirectUrl);
  const params = Object.fromEntries(url.searchParams);
  const { sign, ...rest } = params;
  assert.ok(sign);
  const content = Object.keys(rest).sort().map((key) => `${key}=${rest[key]}`).join('&');
  const verifier = createVerify('RSA-SHA256');
  verifier.update(content);
  assert.equal(verifier.verify(keys.app.publicKey, sign, 'base64'), true);
  assert.equal(params.notify_url, 'http://127.0.0.1:3999/api/alipay/notify');
  assert.equal(params.return_url, 'http://127.0.0.1:3999/payment/return');
  assert.equal(system.orders.getByNo(order.order_no).status, 'pending');
  system.close();
});

test('异步通知：验签、金额校验、幂等与非法签名拒绝', async (t) => {
  const keys = makeKeys();
  const appId = '2021000000000000';
  const sellerId = '2088000000000000';
  const { system } = makeSystem({
    PAYMENT_MODE: 'alipay',
    ALIPAY_APP_ID: appId,
    ALIPAY_PRIVATE_KEY: keys.app.privateKey,
    ALIPAY_PUBLIC_KEY: keys.alipay.publicKey,
    ALIPAY_SELLER_ID: sellerId,
    MERCHANT_NOTIFY_URL: 'http://127.0.0.1:3998/callback',
  });
  const server = await startApp(system);
  t.after(async () => { await server.close(); });

  // 1) 正常通知
  const first = await system.orders.createOrder({ subject: '通知测试', amountCents: 990 });
  const notify = makeNotify({
    appId,
    outTradeNo: first.order.order_no,
    sellerId,
    alipayPrivateKey: keys.alipay.privateKey,
  });
  const ok = await postForm(`${server.baseUrl}/api/alipay/notify`, notify);
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), 'success');
  const paid = system.orders.getByNo(first.order.order_no);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.provider_trade_no, notify.trade_no);
  assert.equal(system.notifications.listForOrder(first.order.order_no).length, 1);

  // 重复通知：仍然 success，但不产生第二条回调记录。
  const duplicate = await postForm(`${server.baseUrl}/api/alipay/notify`, notify);
  assert.equal(await duplicate.text(), 'success');
  assert.equal(system.notifications.listForOrder(first.order.order_no).length, 1);
  const inbound = system.orders.detail(first.order.order_no).inbound;
  assert.ok(inbound.some((n) => n.processing_result === 'duplicate'));

  // 同步返回：验签成功才签发订单访问令牌；伪造 sign 返回 400。
  const returnParams = signParams({
    app_id: appId,
    out_trade_no: first.order.order_no,
    trade_no: notify.trade_no,
    total_amount: '9.90',
    sign_type: 'RSA2',
  }, keys.alipay.privateKey);
  const returnRes = await fetch(
    `${server.baseUrl}/payment/return?${new URLSearchParams(returnParams)}`,
    { redirect: 'manual' },
  );
  assert.equal(returnRes.status, 303);
  assert.match(returnRes.headers.get('location'), /^\/order\/QY[^?]+\?token=/);

  const forgedReturn = await fetch(
    `${server.baseUrl}/payment/return?${new URLSearchParams({ ...returnParams, sign: 'bad' })}`,
    { redirect: 'manual' },
  );
  assert.equal(forgedReturn.status, 400);

  // 2) 金额不符：拒绝并保持 pending。
  const second = await system.orders.createOrder({ subject: '金额校验', amountCents: 990 });
  const wrongAmount = makeNotify({
    appId,
    outTradeNo: second.order.order_no,
    totalAmount: '1.00',
    sellerId,
    alipayPrivateKey: keys.alipay.privateKey,
  });
  const mismatch = await postForm(`${server.baseUrl}/api/alipay/notify`, wrongAmount);
  assert.equal(await mismatch.text(), 'failure');
  assert.equal(system.orders.getByNo(second.order.order_no).status, 'pending');

  // 3) 伪造签名：拒绝。
  const third = await system.orders.createOrder({ subject: '验签测试', amountCents: 990 });
  const forged = makeNotify({
    appId,
    outTradeNo: third.order.order_no,
    sellerId,
    alipayPrivateKey: keys.alipay.privateKey,
  });
  forged.sign = Buffer.from('not-a-valid-signature').toString('base64');
  const invalid = await postForm(`${server.baseUrl}/api/alipay/notify`, forged);
  assert.equal(await invalid.text(), 'failure');
  assert.equal(system.orders.getByNo(third.order.order_no).status, 'pending');
  const logs = system.orders.detail(third.order.order_no).inbound;
  assert.equal(logs[0].verified, 0);

  // 4) app_id 不匹配：拒绝。
  const fourth = await system.orders.createOrder({ subject: 'appid 校验', amountCents: 990 });
  const wrongApp = makeNotify({
    appId: '2021009999999999',
    outTradeNo: fourth.order.order_no,
    sellerId,
    alipayPrivateKey: keys.alipay.privateKey,
  });
  const appMismatch = await postForm(`${server.baseUrl}/api/alipay/notify`, wrongApp);
  assert.equal(await appMismatch.text(), 'failure');
  assert.equal(system.orders.getByNo(fourth.order.order_no).status, 'pending');
});
