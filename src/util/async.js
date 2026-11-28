/** Express 4 不会自动捕获 async 路由异常，统一包一层。 */
export function asyncHandler(fn) {
  return function wrapped(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
