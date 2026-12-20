import { send } from "../lib/http.mjs";
import { validateCustomer } from "../models/customer.mjs";

export function handleCreateCustomer(req) {
  const errors = validateCustomer(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
