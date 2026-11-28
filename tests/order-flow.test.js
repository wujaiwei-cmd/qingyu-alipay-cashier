import test from 'node:test';
import assert from 'node:assert/strict';
import { makeSystem, startApp, startCallbackReceiver, postForm, htmlMatch } from './helpers.js';

test('完整链路：模拟付款 -> 定时查单 -> 商户回调', async (t) => {
  const receiver = await startCallbackReceiver('test-webhook-secret-0123456789');
  const { system } = makeSystem({ MERCHANT_NOTIFY_URL: receiver.url });
  const server = await startApp(system);
  t.after(async () => { await server.close(); await receiver.close(); });

  for (const asset of ['/assets/styles.css', '/assets/app.js', '/assets/favicon.svg']) {
    const response = await fetch(`${server.baseUrl}${asset}`);
    assert.equal(response.status, 200, asset);
  }

  const checkout = await postForm(`${server.baseUrl}/checkout`, {
    subject: '测试商品 · 完整链路',
    amount: '9.90',
  });
  assert.equal(checkout.status, 303);
  const location = checkout.headers.get('location');
  assert.ok(location.includes('/mock/cashier/'));
  const cashierUrl = new URL(location, server.baseUrl);
  const cashierPath = `${cashierUrl.pathname}${cashierUrl.search}`;
  const orderNo = cashierUrl.pathname.match(/\/mock\/cashier\/([^?]+)/)?.[1];
  assert.ok(orderNo);

  const cashier = await fetch(`${server.baseUrl}${cashierPath}`);
  assert.equal(cashier.status, 200);
  const cashierHtml = await cashier.text();
  const token = htmlMatch(cashierHtml, /name="token" value="([^"]+)"/);
  assert.ok(token && token.length === 32);

  const paid = await postForm(`${server.baseUrl}/mock/cashier/${orderNo}/pay`, {
    token,
    outcome: 'success',
  });
  assert.equal(paid.status, 303);

  // 不依赖 sleep：直接驱动后台查单任务，验证查单状态机。
  const processed = await system.orders.processDueOrders(10);
  assert.equal(processed, 1);
  const order = system.orders.getByNo(orderNo);
  assert.equal(order.status, 'paid');
  assert.ok(order.paid_at);
  assert.equal(order.query_attempts, 1);

  const deliveries = await system.notifications.deliverDue(10);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].ok, true);
  assert.equal(receiver.events.length, 1);
  assert.equal(receiver.events[0].verified, true);
  assert.equal(receiver.events[0].payload.event, 'payment.succeeded');
  assert.equal(receiver.events[0].payload.data.order_no, orderNo);
  assert.equal(receiver.events[0].payload.data.amount, '9.90');

  const status = await fetch(`${server.baseUrl}/api/orders/${orderNo}/status?token=${token}`).then((r) => r.json());
  assert.equal(status.order.status, 'paid');
  assert.equal(status.notification.status, 'success');

  // 幂等：重复查单、重复投递都不会产生第二条成功通知。
  const again = await system.orders.requery(orderNo, { source: 'manual', actor: 'test' });
  assert.equal(again.outcome, 'already_paid');
  assert.equal(system.notifications.listForOrder(orderNo).length, 1);
  assert.equal(await system.notifications.deliverDue(10).then((r) => r.length), 0);

  // 无效 token 不能查看订单。
  const forbidden = await fetch(`${server.baseUrl}/api/orders/${orderNo}/status?token=wrong`);
  assert.equal(forbidden.status, 404);
});

test('模拟支付失败 -> 订单失败 -> 发送失败回调', async (t) => {
  const receiver = await startCallbackReceiver('test-webhook-secret-0123456789');
  const { system } = makeSystem({ MERCHANT_NOTIFY_URL: receiver.url });
  const server = await startApp(system);
  t.after(async () => { await server.close(); await receiver.close(); });

  const { order } = await system.orders.createOrder({ subject: '失败链路测试', amountCents: 100 });
  system.orders.markMockOutcome(order.order_no, 'fail');
  await system.orders.processDueOrders(10);

  const failed = system.orders.getByNo(order.order_no);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.last_error, '模拟支付失败/关闭');

  await system.notifications.deliverDue(10);
  assert.equal(receiver.events.length, 1);
  assert.equal(receiver.events[0].payload.event, 'payment.failed');
  assert.equal(receiver.events[0].payload.data.status, 'failed');
  assert.equal(receiver.events[0].payload.data.failure_reason, '模拟支付失败/关闭');
});

test('订单超时：最终查单未支付则标记 expired 并回调失败', async (t) => {
  const receiver = await startCallbackReceiver('test-webhook-secret-0123456789');
  const { system } = makeSystem({ MERCHANT_NOTIFY_URL: receiver.url, ORDER_TTL_MS: '1' });
  const server = await startApp(system);
  t.after(async () => { await server.close(); await receiver.close(); });

  const { order } = await system.orders.createOrder({ subject: '超时测试', amountCents: 100 });
  await new Promise((r) => setTimeout(r, 10));
  // 直接执行到期后的最终查单。
  const expired = await system.orders.queryOrder(order.order_no, {
    source: 'scheduler_final',
    actor: 'test',
    allowFinal: true,
  });
  assert.equal(expired.outcome, 'expired');
  assert.equal(system.orders.getByNo(order.order_no).status, 'expired');
  await system.notifications.deliverDue(10);
  assert.equal(receiver.events[0].payload.event, 'payment.failed');
});
