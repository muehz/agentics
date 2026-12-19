import { send } from "../lib/http.mjs";
import { validateShipment } from "../models/shipment.mjs";

export function handleCreateShipment(req) {
  const errors = validateShipment(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
