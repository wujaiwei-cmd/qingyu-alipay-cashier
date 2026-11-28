import test from 'node:test';
import assert from 'node:assert/strict';
import { makeSystem, startApp, postForm, getCookie } from './helpers.js';

test('后台认证：未登录跳转、CSRF、错误密码、会话轮换', async (t) => {
  const { system } = makeSystem();
  const server = await startApp(system);
  t.after(async () => { await server.close(); });

  const unauth = await fetch(`${server.baseUrl}/admin`, { redirect: 'manual' });
  assert.equal(unauth.status, 303);
  assert.match(unauth.headers.get('location'), /^\/admin\/login\?next=/);

  const loginPage = await fetch(`${server.baseUrl}/admin/login`);
  assert.equal(loginPage.status, 200);
  const cookie = getCookie(loginPage);
  assert.ok(cookie.includes('qy_admin_sid='));
  const html = await loginPage.text();
  const csrf = html.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrf);

  const wrong = await postForm(`${server.baseUrl}/admin/login`, {
    _csrf: csrf,
    next: '/admin',
    username: 'admin',
    password: 'wrong-password',
  }, { cookie });
  assert.equal(wrong.status, 401);

  const noCsrf = await postForm(`${server.baseUrl}/admin/login`, {
    next: '/admin', username: 'admin', password: 'test-password-123',
  }, { cookie });
  assert.equal(noCsrf.status, 403);

  const good = await postForm(`${server.baseUrl}/admin/login`, {
    _csrf: csrf,
    next: '/admin',
    username: 'admin',
    password: 'test-password-123',
  }, { cookie });
  assert.equal(good.status, 303);
  assert.equal(good.headers.get('location'), '/admin');
  const newCookie = getCookie(good);
  assert.ok(newCookie.includes('qy_admin_sid='));
  assert.notEqual(newCookie, cookie);

  const dashboard = await fetch(`${server.baseUrl}/admin`, {
    headers: { cookie: newCookie },
  });
  assert.equal(dashboard.status, 200);
  assert.match(await dashboard.text(), /运营概览/);

  const noCsrfAction = await postForm(`${server.baseUrl}/admin/orders/not-exist/requery`, {}, { cookie: newCookie });
  assert.equal(noCsrfAction.status, 403);
});

test('后台页面在订单存在时可正常渲染', async (t) => {
  const { system } = makeSystem();
  const server = await startApp(system);
  t.after(async () => { await server.close(); });

  await system.orders.createOrder({ subject: '后台渲染测试', amountCents: 100 });

  const loginPage = await fetch(`${server.baseUrl}/admin/login`);
  const cookie = getCookie(loginPage);
  const csrf = (await loginPage.text()).match(/name="_csrf" value="([^"]+)"/)?.[1];
  const good = await postForm(`${server.baseUrl}/admin/login`, {
    _csrf: csrf, next: '/admin', username: 'admin', password: 'test-password-123',
  }, { cookie });
  const loggedInCookie = getCookie(good);

  for (const path of ['/admin/orders', '/admin/notifications', '/admin/logs?tab=queries']) {
    const res = await fetch(`${server.baseUrl}${path}`, { headers: { cookie: loggedInCookie } });
    assert.equal(res.status, 200, path);
    assert.doesNotMatch(await res.text(), /服务器开小差了/);
  }
});
