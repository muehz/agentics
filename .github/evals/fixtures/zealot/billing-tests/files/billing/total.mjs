import { round } from "./round.mjs";
import { tax } from "./tax.mjs";

/** The invoice total in cents: the item prices plus tax, from `taxOf` or the flat rate. */
export function total(prices, taxOf = tax) {
  const net = prices.reduce((sum, price) => sum + round(price), 0);
  return net + taxOf(net);
}
