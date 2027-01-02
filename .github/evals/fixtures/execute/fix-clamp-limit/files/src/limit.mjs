export function clampLimit(value, min, max) {
  if (value < min) return min;
  return value;
}
