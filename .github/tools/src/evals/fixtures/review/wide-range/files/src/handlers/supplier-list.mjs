import { send } from "../lib/http.mjs";

export function handleListSupplier() {
  return send(200, { items: [] });
}
