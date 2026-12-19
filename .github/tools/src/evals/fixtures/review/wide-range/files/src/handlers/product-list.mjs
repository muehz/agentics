import { send } from "../lib/http.mjs";

export function handleListProduct() {
  return send(200, { items: [] });
}
