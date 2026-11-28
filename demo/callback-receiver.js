import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '..', '.env') });

const PORT = Number.parseInt(process.env.DEMO_RECEIVER_PORT || '3100', 10);
const SECRET = process.env.WEBHOOK_SECRET || '';
const DATA_FILE = path.join(here, 'received.jsonl');
const MAX_EVENTS = 60;
const MAX_BODY = 1024 * 1024;

if (!SECRET) {
  console.error('缺少 WEBHOOK_SECRET，无法验签。请先在 .env 中配置。');
  process.exit(1);
}

const events = [];
const seenIds = new Set();

function loadExisting() {
  if (!fs.existsSync(DATA_FILE)) return;
  const lines = fs.readFileSync(DATA_FILE, 'utf8').split('\n').filter(Boolean).slice(-MAX_EVENTS);
  for (const line of lines) {
    try {
      const event = JSON.parse(line);
      events.unshift(event);
      if (event.id) seenIds.add(event.id);
    } catch { /* ignore malformed line */ }
  }
  events.splice(MAX_EVENTS);
}
loadExisting();

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function verifySignature(headers, rawBody) {
  const signature = String(headers['x-webhook-signature'] || '');
  const timestamp = String(headers['x-webhook-timestamp'] || '');
  if (!signature.startsWith('sha256=') || !timestamp) {
    return { valid: false, reason: '缺少签名或时间戳请求头' };
  }
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  const expected = createHmac('sha256', SECRET).update(`${timestamp}.${rawBody}`).digest('hex');
  const actual = signature.slice('sha256='.length);
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  const equal = a.length === b.length && timingSafeEqual(a, b);
  if (!equal) return { valid: false, reason: 'HMAC 签名不匹配' };
  if (!Number.isFinite(age) || age > 600) return { valid: false, reason: '时间戳超出 10 分钟窗口' };
  return { valid: true, reason: '签名有效' };
}

function persist(event) {
  fs.appendFileSync(DATA_FILE, `${JSON.stringify(event)}\n`, 'utf8');
}

function page() {
  const rows = events.map((e) => `
    <article class="event ${e.verified ? 'ok' : 'bad'}">
      <div class="event-head">
        <span class="dot"></span>
        <strong>${escapeHtml(e.event || 'unknown')}</strong>
        <span class="badge">${e.verified ? '签名通过' : '已拒绝'}</span>
        ${e.duplicate ? '<span class="badge dup">重复事件</span>' : ''}
        <time>${escapeHtml(e.received_at)}</time>
      </div>
      <div class="event-grid">
        <div><span>订单号</span><code>${escapeHtml(e.payload?.data?.order_no || '—')}</code></div>
        <div><span>金额</span><code>¥${escapeHtml(e.payload?.data?.amount || '—')}</code></div>
        <div><span>订单状态</span><code>${escapeHtml(e.payload?.data?.status || '—')}</code></div>
        <div><span>事件 ID</span><code>${escapeHtml(e.id || '—')}</code></div>
        <div><span>验签结果</span><code>${escapeHtml(e.reason || '—')}</code></div>
        <div><span>HTTP</span><code>${escapeHtml(e.response_status || '200')}</code></div>
      </div>
      <details><summary>原始 JSON</summary><pre>${escapeHtml(JSON.stringify(e.payload, null, 2))}</pre></details>
    </article>`).join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="4">
<title>商户回调接收器 · 青屿收银台演示</title>
<style>
  :root{--ink:#0b1b2e;--muted:#66768c;--line:#dfe8f3;--brand:#1466ff;--ok:#0a8f6c;--bad:#c83c4b;--bg:#f3f7fc}
  *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;line-height:1.65}
  .wrap{width:min(1000px,calc(100% - 40px));margin:0 auto;padding:36px 0 60px}
  header{display:flex;justify-content:space-between;align-items:flex-end;gap:20px;margin-bottom:22px;flex-wrap:wrap}
  h1{margin:0 0 4px;font-size:27px;letter-spacing:-1px}p{margin:0;color:var(--muted);font-size:13px}
  .pill{background:#e7f7f0;color:var(--ok);border:1px solid #bce7d8;border-radius:999px;padding:5px 11px;font-size:11px;font-weight:800}
  .card{background:#fff;border:1px solid var(--line);border-radius:16px;box-shadow:0 12px 40px rgba(15,45,80,.07);padding:18px;margin-bottom:14px}
  .event{border-left:4px solid var(--ok)}.event.bad{border-left-color:var(--bad)}
  .event-head{display:flex;align-items:center;gap:9px;flex-wrap:wrap;margin-bottom:12px}
  .dot{width:7px;height:7px;border-radius:50%;background:var(--ok)}.event.bad .dot{background:var(--bad)}
  .badge{font-size:10px;font-weight:800;padding:2px 7px;border-radius:999px;background:#e7f7f0;color:var(--ok);border:1px solid #bce7d8}
  .event.bad .badge{background:#fdeef0;color:var(--bad);border-color:#f1cbd1}.badge.dup{background:#fff6e4;color:#80530d;border-color:#f0dcae}
  .event-head time{margin-left:auto;color:var(--muted);font-size:11px}
  .event-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
  .event-grid div{background:#f8fbff;border:1px solid #eef3f9;border-radius:9px;padding:8px 10px}
  .event-grid span{display:block;color:var(--muted);font-size:10px}.event-grid code{font-size:11px;word-break:break-all}
  details{margin-top:10px}summary{cursor:pointer;color:var(--muted);font-size:11px}
  pre{background:#0b1b2e;color:#cfe0f3;padding:12px;border-radius:9px;overflow:auto;font-size:10px;line-height:1.6;max-height:300px}
  .empty{padding:48px;text-align:center;color:var(--muted)}
  .hint{font-size:11px;color:var(--muted);margin-top:20px}
  @media(max-width:650px){.event-grid{grid-template-columns:1fr 1fr}}
</style>
</head>
<body><div class="wrap">
<header>
  <div><h1>商户回调接收器</h1><p>监听 <code>POST /callback</code> · 校验 HMAC · 每 4 秒自动刷新</p></div>
  <span class="pill">${events.length} 条记录</span>
</header>
${rows || '<div class="card empty">还没有收到回调。完成一笔模拟支付后，几秒内会出现在这里。</div>'}
<p class="hint">数据文件：demo/received.jsonl · 回调地址：http://127.0.0.1:${PORT}/callback · <a href="/events.json">查看 JSON</a></p>
</div></body></html>`;
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, events: events.length }));
  }

  if (req.method === 'GET' && req.url === '/events.json') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ ok: true, events }, null, 2));
  }

  if (req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'))) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(page());
  }

  if (req.method !== 'POST' || !req.url.startsWith('/callback')) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    return res.end('not found');
  }

  const chunks = [];
  let size = 0;
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size > MAX_BODY) {
      res.writeHead(413, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'payload too large' }));
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });

  req.on('end', () => {
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const check = verifySignature(req.headers, rawBody);
    let payload = null;
    try { payload = JSON.parse(rawBody); } catch { /* invalid JSON */ }
    const eventId = payload?.id || req.headers['x-webhook-id'] || null;
    const duplicate = Boolean(eventId && seenIds.has(eventId));
    if (eventId) seenIds.add(eventId);

    const record = {
      id: eventId,
      event: payload?.event || req.headers['x-webhook-event'] || null,
      verified: check.valid,
      reason: check.reason,
      duplicate,
      received_at: new Date().toISOString(),
      remote_ip: req.socket.remoteAddress,
      headers: {
        'x-webhook-id': req.headers['x-webhook-id'] || null,
        'x-webhook-timestamp': req.headers['x-webhook-timestamp'] || null,
        'x-webhook-event': req.headers['x-webhook-event'] || null,
      },
      payload,
    };
    persist(record);
    events.unshift(record);
    events.splice(MAX_EVENTS);

    if (!check.valid) {
      console.warn('[receiver] 拒绝回调:', check.reason);
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: check.reason }));
    }
    if (!payload) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: 'invalid json' }));
    }
    console.log('[receiver] 收到回调:', record.event, payload?.data?.order_no, 'duplicate=' + duplicate);
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, id: eventId, duplicate }));
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[receiver] 商户回调接收器: http://127.0.0.1:${PORT}/`);
  console.log(`[receiver] 回调地址: http://127.0.0.1:${PORT}/callback`);
});
