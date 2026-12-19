import assert from "node:assert/strict";
import test from "node:test";
import { validateWarehouse } from "./warehouse.mjs";

test("warehouse accepts a complete record", () => {
  assert.deepEqual(validateWarehouse({ id: "1", name: "x" }), []);
});

test("warehouse requires a name", () => {
  assert.deepEqual(validateWarehouse({ id: "1" }), ["name is required"]);
});
