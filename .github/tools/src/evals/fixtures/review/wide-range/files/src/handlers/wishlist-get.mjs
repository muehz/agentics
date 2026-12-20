import { send } from "../lib/http.mjs";

export function handleGetWishlist(req) {
  return send(200, { id: req.params.id });
}
