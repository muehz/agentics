import { send } from "../lib/http.mjs";

export function handleGetSubscription(req) {
  return send(200, { id: req.params.id });
}
