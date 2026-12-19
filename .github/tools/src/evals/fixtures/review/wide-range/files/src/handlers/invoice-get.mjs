import { send } from "../lib/http.mjs";

export function handleGetInvoice(req) {
  return send(200, { id: req.params.id });
}
