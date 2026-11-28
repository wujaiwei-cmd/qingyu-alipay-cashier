export function securityHeaders({ isProduction = false } = {}) {
  return function headers(req, res, next) {
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'",
      "base-uri 'none'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "img-src 'self' data:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self'",
      "connect-src 'self'",
      "font-src 'self'",
    ].join('; '));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}

export function requestLogger(logger) {
  return function logRequest(req, res, next) {
    const started = Date.now();
    res.on('finish', () => {
      const meta = {
        method: req.method,
        path: req.originalUrl?.split('?')[0],
        status: res.statusCode,
        durationMs: Date.now() - started,
        ip: req.ip,
      };
      if (res.statusCode >= 500) logger.error('HTTP 请求', meta);
      else if (res.statusCode >= 400) logger.warn('HTTP 请求', meta);
      else logger.debug('HTTP 请求', meta);
    });
    next();
  };
}
