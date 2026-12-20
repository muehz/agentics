export function validateSubscription(input) {
  const errors = [];
  if (!input.id) errors.push("id is required");
  if (!input.name) errors.push("name is required");
  return errors;
}
