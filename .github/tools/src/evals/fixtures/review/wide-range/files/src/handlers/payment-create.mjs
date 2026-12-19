import { send } from "../lib/http.mjs";
import { validatePayment } from "../models/payment.mjs";

export function handleCreatePayment(req) {
  const errors = validatePayment(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
