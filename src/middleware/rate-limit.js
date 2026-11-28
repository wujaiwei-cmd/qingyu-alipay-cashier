/**
 * 单进程内存限流。反向代理后需设置 TRUST_PROXY=true 才能拿到真实客户端 IP。
 */
export function createRateLimiter({ windowMs = 60_000, max = 30, message = '请求过于频繁，请稍后再试' } = {}) {
  const buckets = new Map();
  let lastSweep = Date.now();

  function sweep(now) {
    if (now - lastSweep < windowMs) return;
    lastSweep = now;
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
    if (buckets.size > 10000) buckets.clear();
  }

  return function limiter(req, res, next) {
    const now = Date.now();
    sweep(now);
    const key = `${req.ip || 'unknown'}:${req.baseUrl || req.path}`;
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - bucket.count)));
    if (bucket.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
      return res.status(429).send(message);
    }
    return next();
  };
}
