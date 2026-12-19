import { send } from "../lib/http.mjs";

export function handleListCustomer() {
  return send(200, { items: [] });
}
