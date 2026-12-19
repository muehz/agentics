import { send } from "../lib/http.mjs";

export function handleListWishlist() {
  return send(200, { items: [] });
}
