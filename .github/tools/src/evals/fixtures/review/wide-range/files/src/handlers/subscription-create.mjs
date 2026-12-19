import { send } from "../lib/http.mjs";
import { validateSubscription } from "../models/subscription.mjs";

export function handleCreateSubscription(req) {
  const errors = validateSubscription(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
