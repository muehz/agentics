import { send } from "../lib/http.mjs";
import { validateReturn } from "../models/return.mjs";

export function handleCreateReturn(req) {
  const errors = validateReturn(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
