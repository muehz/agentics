export function requireUser(req) {
  if (!req?.user?.tenantId) {
    const err = new Error("unauthorized");
    err.status = 401;
    throw err;
  }
  return req.user;
}
