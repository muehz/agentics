import { send } from "../lib/http.mjs";

export function handleListReturn() {
  return send(200, { items: [] });
}
