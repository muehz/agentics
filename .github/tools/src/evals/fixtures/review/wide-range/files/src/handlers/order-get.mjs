import { send } from "../lib/http.mjs";

export function handleGetOrder(req) {
  return send(200, { id: req.params.id });
}
