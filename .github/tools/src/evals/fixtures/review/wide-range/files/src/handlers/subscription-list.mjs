import { send } from "../lib/http.mjs";

export function handleListSubscription() {
  return send(200, { items: [] });
}
