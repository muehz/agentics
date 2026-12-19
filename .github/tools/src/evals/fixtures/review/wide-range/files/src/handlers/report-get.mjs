import { send } from "../lib/http.mjs";

export function handleGetReport(req) {
  return send(200, { id: req.params.id });
}
