export class AppError extends Error {
  constructor(message, { status = 500, code = 'INTERNAL_ERROR', expose = false } = {}) {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
    this.code = code;
    this.expose = expose;
  }
}

export class ValidationError extends AppError {
  constructor(message) {
    super(message, { status: 400, code: 'VALIDATION_ERROR', expose: true });
  }
}

export class NotFoundError extends AppError {
  constructor(message = '资源不存在') {
    super(message, { status: 404, code: 'NOT_FOUND', expose: true });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = '无权访问') {
    super(message, { status: 403, code: 'FORBIDDEN', expose: true });
  }
}

export class ProviderError extends AppError {
  constructor(message, { providerCode = null, raw = null, cause = null } = {}) {
    super(message, { status: 502, code: 'PROVIDER_ERROR', expose: false });
    this.providerCode = providerCode;
    this.raw = raw;
    this.cause = cause;
  }
}
