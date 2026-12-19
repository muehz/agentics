import { send } from "../lib/http.mjs";
import { validateCategory } from "../models/category.mjs";

export function handleCreateCategory(req) {
  const errors = validateCategory(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
