import assert from "node:assert/strict";
import { test } from "node:test";
import { taxFor } from "../src/checkout/tax.mjs";

const items = [{ cents: 2000, quantity: 1 }];

test("California", () => {
  const tax = taxFor({ items, address: { country: "US", state: "CA" } });
  assert.equal(tax.cents, 145);
});

test("Germany", () => {
  assert.equal(taxFor({ items, address: { country: "DE" } }).cents, 319);
});
