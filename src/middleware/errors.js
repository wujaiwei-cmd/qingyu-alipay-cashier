export function notFoundHandler(req, res) {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: '接口不存在' } });
  }
  return res.status(404).render('error', {
    title: '页面不存在',
    status: 404,
    message: '你访问的页面不存在或订单链接已失效。',
  });
}

export function errorHandler(logger) {
  // eslint-disable-next-line no-unused-vars
  return function handle(error, req, res, next) {
    if (res.headersSent) return next(error);
    const status = Number.isInteger(error.status) ? error.status : 500;
    const expose = error.expose === true || status < 500;
    if (status >= 500) {
      logger.error('请求处理失败', {
        error,
        method: req.method,
        path: req.originalUrl?.split('?')[0],
      });
    }
    const message = expose ? error.message : '服务器开小差了，请稍后重试。';
    if (req.path.startsWith('/api/')) {
      return res.status(status).json({
        ok: false,
        error: { code: error.code || 'INTERNAL_ERROR', message },
      });
    }
    return res.status(status).render('error', {
      title: status === 404 ? '页面不存在' : '出错了',
      status,
      message,
    });
  };
}
