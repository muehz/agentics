import { send } from "../lib/http.mjs";

export function handleGetReturn(req) {
  return send(200, { id: req.params.id });
}
