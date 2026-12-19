import assert from "node:assert/strict";
import test from "node:test";
import { validateOrder } from "./order.mjs";

test("order accepts a complete record", () => {
  assert.deepEqual(validateOrder({ id: "1", name: "x" }), []);
});

test("order requires a name", () => {
  assert.deepEqual(validateOrder({ id: "1" }), ["name is required"]);
});
