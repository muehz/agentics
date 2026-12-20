import { send } from "../lib/http.mjs";
import { validateReport } from "../models/report.mjs";

export function handleCreateReport(req) {
  const errors = validateReport(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
