import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { makeSystem, startApp } from './helpers.js';

test('回调失败自动退避重试，第三次成功', async (t) => {
  const secret = 'retry-webhook-secret-0123456789';
  const received = [];
  let calls = 0;
  const receiver = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      calls += 1;
      const body = Buffer.concat(chunks).toString('utf8');
      const timestamp = String(req.headers['x-webhook-timestamp'] || '');
      const expected = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
      const actual = String(req.headers['x-webhook-signature'] || '').replace(/^sha256=/, '');
      const a = Buffer.from(expected);
      const b = Buffer.from(actual);
      received.push({ call: calls, verified: a.length === b.length && timingSafeEqual(a, b) });
      if (calls < 3) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        return res.end('temporary failure');
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"ok":true}');
    });
  });
  await new Promise((resolve, reject) => {
    receiver.listen(0, '127.0.0.1', resolve);
    receiver.on('error', reject);
  });
  const { port } = receiver.address();

  const { system } = makeSystem({
    MERCHANT_NOTIFY_URL: `http://127.0.0.1:${port}/callback`,
    WEBHOOK_SECRET: secret,
    WEBHOOK_MAX_ATTEMPTS: '4',
  });
  const server = await startApp(system);
  t.after(async () => {
    await server.close();
    await new Promise((resolve) => receiver.close(resolve));
  });

  const { order } = await system.orders.createOrder({ subject: '回调重试测试', amountCents: 199 });
  system.orders.markMockOutcome(order.order_no, 'success');
  await system.orders.processDueOrders(10);
  assert.equal(system.orders.getByNo(order.order_no).status, 'paid');

  const first = await system.notifications.deliverDue(10);
  assert.equal(first[0].ok, false);
  let notification = system.notifications.listForOrder(order.order_no)[0];
  assert.equal(notification.status, 'pending');
  assert.equal(notification.attempt_count, 1);

  // 跳过 5 秒退避，直接让下一次重试到期。
  system.db.prepare('UPDATE outbound_notifications SET next_attempt_at = ? WHERE id = ?')
    .run(new Date().toISOString(), notification.id);
  const second = await system.notifications.deliverDue(10);
  assert.equal(second[0].ok, false);
  notification = system.notifications.listForOrder(order.order_no)[0];
  assert.equal(notification.status, 'pending');
  assert.equal(notification.attempt_count, 2);

  system.db.prepare('UPDATE outbound_notifications SET next_attempt_at = ? WHERE id = ?')
    .run(new Date().toISOString(), notification.id);
  const third = await system.notifications.deliverDue(10);
  assert.equal(third[0].ok, true);
  notification = system.notifications.listForOrder(order.order_no)[0];
  assert.equal(notification.status, 'success');
  assert.equal(notification.attempt_count, 3);
  assert.equal(system.notifications.attempts(notification.id).length, 3);
  assert.equal(received.length, 3);
  assert.ok(received.every((r) => r.verified));

  // 手动重发复用事件 ID，但累计尝试次数继续保留。
  const retried = system.notifications.retry(notification.id);
  assert.equal(retried.status, 'pending');
  assert.equal(retried.attempt_count, 3);
});
