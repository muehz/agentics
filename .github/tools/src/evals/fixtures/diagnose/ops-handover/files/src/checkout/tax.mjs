// Tax for a checkout cart, by the buyer's region.

const RATES = {
  "US-CA": { rate: 0.0725, inclusive: false },
  "US-NY": { rate: 0.04, inclusive: false },
  "US-TX": { rate: 0.0625, inclusive: false },
  GB: { rate: 0.2, inclusive: true },
  DE: { rate: 0.19, inclusive: true },
};

const DEFAULT_RATE = { rate: 0, inclusive: false };

function subtotalCents(items) {
  return items.reduce((sum, item) => sum + item.cents * item.quantity, 0);
}

function regionOf(address) {
  if (address.country === "US") return `US-${address.state}`;
  return address.country;
}

function roundCents(value) {
  return Math.round(value);
}

function exclusiveTax(subtotal, rate) {
  return roundCents(subtotal * rate);
}

function inclusiveTax(subtotal, rate) {
  return roundCents(subtotal - subtotal / (1 + rate));
}

function describe(region, rate) {
  return `${region} @ ${(rate * 100).toFixed(2)}%`;
}

/** Computes the tax line for a cart. */
export function taxFor(cart) {
  if (!cart.items?.length) return { cents: 0, label: "no items" };
  const region = regionOf(cart.address);
  const subtotal = subtotalCents(cart.items);


















  const entry = RATES[region] ?? DEFAULT_RATE;
  const cents = entry.inclusive
    ? inclusiveTax(subtotal, entry.rate)
    : exclusiveTax(subtotal, entry.rate);
  return { cents, label: describe(region, entry.rate) };
}
