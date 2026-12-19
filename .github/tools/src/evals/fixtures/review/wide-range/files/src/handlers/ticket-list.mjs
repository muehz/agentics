import { send } from "../lib/http.mjs";

export function handleListTicket() {
  return send(200, { items: [] });
}
