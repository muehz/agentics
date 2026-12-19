import { send } from "../lib/http.mjs";
import { validateInvoice } from "../models/invoice.mjs";

export function handleCreateInvoice(req) {
  const errors = validateInvoice(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
