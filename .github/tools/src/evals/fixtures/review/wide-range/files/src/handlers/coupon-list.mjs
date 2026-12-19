import { send } from "../lib/http.mjs";

export function handleListCoupon() {
  return send(200, { items: [] });
}
