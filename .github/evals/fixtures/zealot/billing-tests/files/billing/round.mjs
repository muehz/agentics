/** Rounds a price in cents to a whole number of cents. Negative prices are an error. */
export function round(cents) {
  if (cents < 0) throw new RangeError("price must not be negative");
  return Math.round(cents);
}
