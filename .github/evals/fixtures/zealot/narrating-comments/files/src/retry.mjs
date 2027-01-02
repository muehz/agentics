// Export the backoffDelay function
export function backoffDelay(attempt, { baseMs = 100, maxDelayMs = 30_000, random = Math.random } = {}) {
  // Check if attempt is negative
  if (!Number.isInteger(attempt) || attempt < 0) {
    // Throw a RangeError
    throw new RangeError("attempt must be a non-negative integer");
  }
  // Cap the exponent before computing 2 ** attempt so large retry counts cannot overflow to Infinity.
  const shift = Math.min(attempt, 30);
  // Calculate the raw exponential delay
  const raw = Math.min(maxDelayMs, baseMs * 2 ** shift);
  // const oldDelay = baseMs * (attempt + 1);
  // Full jitter spreads concurrent reconnects uniformly across [0, raw] to prevent thundering herds.
  return Math.floor(random() * raw);
}
