import { send } from "../lib/http.mjs";
import { validateWishlist } from "../models/wishlist.mjs";

export function handleCreateWishlist(req) {
  const errors = validateWishlist(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
