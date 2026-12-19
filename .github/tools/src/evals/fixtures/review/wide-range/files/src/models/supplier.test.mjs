import assert from "node:assert/strict";
import test from "node:test";
import { validateSupplier } from "./supplier.mjs";

test("supplier accepts a complete record", () => {
  assert.deepEqual(validateSupplier({ id: "1", name: "x" }), []);
});

test("supplier requires a name", () => {
  assert.deepEqual(validateSupplier({ id: "1" }), ["name is required"]);
});
