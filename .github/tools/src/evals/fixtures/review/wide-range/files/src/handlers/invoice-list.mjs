import { send } from "../lib/http.mjs";

export function handleListInvoice() {
  return send(200, { items: [] });
}
