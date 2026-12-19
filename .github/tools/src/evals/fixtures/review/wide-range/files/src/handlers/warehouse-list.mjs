import { send } from "../lib/http.mjs";

export function handleListWarehouse() {
  return send(200, { items: [] });
}
