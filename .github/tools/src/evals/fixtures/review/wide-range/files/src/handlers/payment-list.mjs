import { send } from "../lib/http.mjs";

export function handleListPayment() {
  return send(200, { items: [] });
}
