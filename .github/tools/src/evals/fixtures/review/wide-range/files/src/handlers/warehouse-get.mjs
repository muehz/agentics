import { send } from "../lib/http.mjs";

export function handleGetWarehouse(req) {
  return send(200, { id: req.params.id });
}
