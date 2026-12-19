import { send } from "../lib/http.mjs";
import { validateRefund } from "../models/refund.mjs";

export function handleCreateRefund(req) {
  const errors = validateRefund(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
