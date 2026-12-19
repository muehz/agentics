import assert from "node:assert/strict";
import test from "node:test";
import { validateAddress } from "./address.mjs";

test("address accepts a complete record", () => {
  assert.deepEqual(validateAddress({ id: "1", name: "x" }), []);
});

test("address requires a name", () => {
  assert.deepEqual(validateAddress({ id: "1" }), ["name is required"]);
});
