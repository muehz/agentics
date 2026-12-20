import { send } from "../lib/http.mjs";

export function handleListCart() {
  return send(200, { items: [] });
}
