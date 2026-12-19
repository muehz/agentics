import { send } from "../lib/http.mjs";

export function handleListRefund() {
  return send(200, { items: [] });
}
