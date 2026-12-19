import { send } from "../lib/http.mjs";
import { validateReview } from "../models/review.mjs";

export function handleCreateReview(req) {
  const errors = validateReview(req.body);
  if (errors.length > 0) return send(422, { errors });
  return send(201, req.body);
}
