import { send } from "../lib/http.mjs";

export function handleHealth() {
  return send(200, { ok: true });
}
