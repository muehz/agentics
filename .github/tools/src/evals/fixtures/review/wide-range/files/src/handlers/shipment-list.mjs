import { send } from "../lib/http.mjs";

export function handleListShipment() {
  return send(200, { items: [] });
}
