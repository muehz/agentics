import { send } from "../lib/http.mjs";

export function handleGetTicket(req) {
  return send(200, { id: req.params.id });
}
