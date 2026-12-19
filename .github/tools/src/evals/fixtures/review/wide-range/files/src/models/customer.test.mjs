import assert from "node:assert/strict";
import test from "node:test";
import { validateCustomer } from "./customer.mjs";

test("customer accepts a complete record", () => {
  assert.deepEqual(validateCustomer({ id: "1", name: "x" }), []);
});

test("customer requires a name", () => {
  assert.deepEqual(validateCustomer({ id: "1" }), ["name is required"]);
});
