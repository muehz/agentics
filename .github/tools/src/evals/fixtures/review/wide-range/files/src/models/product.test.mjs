import assert from "node:assert/strict";
import test from "node:test";
import { validateProduct } from "./product.mjs";

test("product accepts a complete record", () => {
  assert.deepEqual(validateProduct({ id: "1", name: "x" }), []);
});

test("product requires a name", () => {
  assert.deepEqual(validateProduct({ id: "1" }), ["name is required"]);
});
