import assert from "node:assert/strict";
import test from "node:test";
import { validateCoupon } from "./coupon.mjs";

test("coupon accepts a complete record", () => {
  assert.deepEqual(validateCoupon({ id: "1", name: "x" }), []);
});

test("coupon requires a name", () => {
  assert.deepEqual(validateCoupon({ id: "1" }), ["name is required"]);
});
