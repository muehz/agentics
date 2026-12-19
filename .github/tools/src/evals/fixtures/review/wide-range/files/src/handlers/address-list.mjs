import { send } from "../lib/http.mjs";

export function handleListAddress() {
  return send(200, { items: [] });
}
