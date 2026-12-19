import { send } from "../lib/http.mjs";

export function handleGetAddress(req) {
  return send(200, { id: req.params.id });
}
