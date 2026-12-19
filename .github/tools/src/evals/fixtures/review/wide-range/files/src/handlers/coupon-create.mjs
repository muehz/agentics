import { send } from "../lib/http.mjs";
import { validateCoupon } from "../models/coupon.mjs";

export function handleCreateCoupon(req) {
  const errors = validateCoupon(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
