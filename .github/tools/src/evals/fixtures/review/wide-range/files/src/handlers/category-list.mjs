import { send } from "../lib/http.mjs";

export function handleListCategory() {
  return send(200, { items: [] });
}
