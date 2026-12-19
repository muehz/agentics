import { send } from "../lib/http.mjs";

export function handleGetCategory(req) {
  return send(200, { id: req.params.id });
}
