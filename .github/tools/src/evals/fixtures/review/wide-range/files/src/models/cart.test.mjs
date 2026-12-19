import assert from "node:assert/strict";
import test from "node:test";
import { validateCart } from "./cart.mjs";

test("cart accepts a complete record", () => {
  assert.deepEqual(validateCart({ id: "1", name: "x" }), []);
});

test("cart requires a name", () => {
  assert.deepEqual(validateCart({ id: "1" }), ["name is required"]);
});
