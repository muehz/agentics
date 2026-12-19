import { send } from "../lib/http.mjs";

export function handleGetCustomer(req) {
  return send(200, { id: req.params.id });
}
