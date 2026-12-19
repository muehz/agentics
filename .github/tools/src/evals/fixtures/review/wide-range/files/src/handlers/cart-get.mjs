import { send } from "../lib/http.mjs";

export function handleGetCart(req) {
  return send(200, { id: req.params.id });
}
