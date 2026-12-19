import { send } from "../lib/http.mjs";

export function handleGetRefund(req) {
  return send(200, { id: req.params.id });
}
