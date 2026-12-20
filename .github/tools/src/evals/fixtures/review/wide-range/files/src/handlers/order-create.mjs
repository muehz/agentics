import { send } from "../lib/http.mjs";
import { validateOrder } from "../models/order.mjs";

export function handleCreateOrder(req) {
  const errors = validateOrder(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
