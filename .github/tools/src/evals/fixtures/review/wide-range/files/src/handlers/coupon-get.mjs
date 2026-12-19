import { send } from "../lib/http.mjs";

export function handleGetCoupon(req) {
  return send(200, { id: req.params.id });
}
