import { send } from "../lib/http.mjs";

export function handleGetSupplier(req) {
  return send(200, { id: req.params.id });
}
