/** Sums line totals in cents. */
export function subtotal(lines) {
  return lines.reduce((sum, line) => sum + line.unitCents * line.quantity, 0);
}

/** Applies a whole-number percentage discount, rounding down to a cent. */
export function applyDiscount(cents, percent) {
  if (percent < 0 || percent > 100) throw new RangeError("percent must be 0 to 100");
  return cents - Math.floor((cents * percent) / 100);
}

/** Adds sales tax at a basis-point rate, rounding to the nearest cent. */
export function addTax(cents, rateBasisPoints) {
  return cents + Math.round((cents * rateBasisPoints) / 10000);
}

/** The amount a customer pays for an order. */
export function orderTotal(lines, { percentOff = 0, taxBasisPoints = 0 } = {}) {
  return addTax(applyDiscount(subtotal(lines), percentOff), taxBasisPoints);
}

/** Formats cents as a dollar string. */
export function formatCents(cents) {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}$${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
