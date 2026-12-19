import { send } from "../lib/http.mjs";

export function handleGetProduct(req) {
  return send(200, { id: req.params.id });
}
