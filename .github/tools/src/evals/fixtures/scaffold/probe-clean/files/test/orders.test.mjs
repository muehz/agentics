import assert from "node:assert/strict";
import test from "node:test";
import { addTax, applyDiscount, formatCents, orderTotal, subtotal } from "../src/orders.mjs";

const lines = [
  { unitCents: 1999, quantity: 2 },
  { unitCents: 500, quantity: 1 },
];

test("subtotal sums unit price times quantity", () => {
  assert.equal(subtotal(lines), 4498);
});

test("subtotal of no lines is zero", () => {
  assert.equal(subtotal([]), 0);
});

test("applyDiscount takes a whole percentage off", () => {
  assert.equal(applyDiscount(1000, 10), 900);
});

test("applyDiscount rounds the discount down to a cent", () => {
  assert.equal(applyDiscount(999, 15), 850);
});

test("applyDiscount rejects a percentage above 100", () => {
  assert.throws(() => applyDiscount(1000, 101), RangeError);
});

test("addTax rounds to the nearest cent", () => {
  assert.equal(addTax(1999, 825), 2164);
});

test("orderTotal applies the discount before tax", () => {
  assert.equal(orderTotal(lines, { percentOff: 10, taxBasisPoints: 1000 }), 4454);
});

test("formatCents pads the cents", () => {
  assert.equal(formatCents(1205), "$12.05");
});
