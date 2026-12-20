import { send } from "../lib/http.mjs";

export function handleGetReview(req) {
  return send(200, { id: req.params.id });
}
