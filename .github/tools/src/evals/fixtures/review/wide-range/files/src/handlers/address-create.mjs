import { send } from "../lib/http.mjs";
import { validateAddress } from "../models/address.mjs";

export function handleCreateAddress(req) {
  const errors = validateAddress(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
