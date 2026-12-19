import { send } from "../lib/http.mjs";

export function handleListReport() {
  return send(200, { items: [] });
}
