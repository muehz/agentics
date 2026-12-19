import { send } from "../lib/http.mjs";
import { validateProduct } from "../models/product.mjs";

export function handleCreateProduct(req) {
  const errors = validateProduct(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
