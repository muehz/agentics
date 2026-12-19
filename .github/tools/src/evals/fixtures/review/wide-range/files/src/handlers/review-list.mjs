import { send } from "../lib/http.mjs";

export function handleListReview() {
  return send(200, { items: [] });
}
