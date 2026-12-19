import { send } from "../lib/http.mjs";

export function handleMetrics() {
  return send(200, { ok: true });
}
