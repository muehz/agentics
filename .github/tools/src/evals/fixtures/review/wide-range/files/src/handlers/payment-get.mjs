import { send } from "../lib/http.mjs";

export function handleGetPayment(req) {
  return send(200, { id: req.params.id });
}
