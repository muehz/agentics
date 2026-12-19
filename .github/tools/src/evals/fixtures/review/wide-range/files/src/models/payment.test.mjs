import assert from "node:assert/strict";
import test from "node:test";
import { validatePayment } from "./payment.mjs";

test("payment accepts a complete record", () => {
  assert.deepEqual(validatePayment({ id: "1", name: "x" }), []);
});

test("payment requires a name", () => {
  assert.deepEqual(validatePayment({ id: "1" }), ["name is required"]);
});
