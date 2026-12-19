import { send } from "../lib/http.mjs";

export function handleGetShipment(req) {
  return send(200, { id: req.params.id });
}
