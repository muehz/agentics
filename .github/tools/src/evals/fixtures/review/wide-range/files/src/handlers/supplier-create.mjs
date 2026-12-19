import { send } from "../lib/http.mjs";
import { validateSupplier } from "../models/supplier.mjs";

export function handleCreateSupplier(req) {
  const errors = validateSupplier(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
