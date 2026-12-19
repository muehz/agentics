import { send } from "../lib/http.mjs";
import { validateWarehouse } from "../models/warehouse.mjs";

export function handleCreateWarehouse(req) {
  const errors = validateWarehouse(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
