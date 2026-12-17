// Maps raw order rows from the import feed to the shape the fulfilment queue takes.

const CURRENCIES = new Set(["USD", "EUR", "GBP"]);

const SHIPPING_DAYS = {
  standard: 5,
  express: 2,
  overnight: 1,
};

function cents(amount) {
  const value = Math.round(Number(amount) * 100);
  if (!Number.isFinite(value)) throw new Error(`invalid amount: ${amount}`);
  return value;
}

function currency(code) {
  if (!CURRENCIES.has(code)) throw new Error(`unsupported currency: ${code}`);
  return code;
}

function lines(items) {
  return items.map((item) => ({
    sku: item.sku,
    quantity: item.quantity,
    unitCents: cents(item.price),
  }));
}

function subtotal(mapped) {
  return mapped.reduce((sum, line) => sum + line.quantity * line.unitCents, 0);
}

function shippingDays(method) {
  return SHIPPING_DAYS[method] ?? SHIPPING_DAYS.standard;
}

function priorityFor(tier) {
  switch (tier) {
    case "gold":
      return 1;
    case "silver":
      return 2;
    default:
      return 3;
  }
}

/** Maps one raw order. Throws on rows the queue cannot take. */
export function mapOrder(order) {
  if (!order.id) throw new Error("order without id");
  const mapped = lines(order.items ?? []);
  const base = {
    id: order.id,
    currency: currency(order.currency),
    lines: mapped,
    subtotalCents: subtotal(mapped),
    shipInDays: shippingDays(order.shipping),
  };














  const tier = order.customer.tier;
  return { ...base, tier, priority: priorityFor(tier) };
}
