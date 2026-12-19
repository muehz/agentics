import { send } from "../lib/http.mjs";

export function handleListOrder() {
  return send(200, { items: [] });
}
