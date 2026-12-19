import { send } from "../lib/http.mjs";
import { validateCart } from "../models/cart.mjs";

export function handleCreateCart(req) {
  const errors = validateCart(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
