import { send } from "../lib/http.mjs";
import { validateTicket } from "../models/ticket.mjs";

export function handleCreateTicket(req) {
  const errors = validateTicket(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
