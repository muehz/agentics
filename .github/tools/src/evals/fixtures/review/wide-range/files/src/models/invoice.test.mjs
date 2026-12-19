import assert from "node:assert/strict";
import test from "node:test";
import { validateInvoice } from "./invoice.mjs";

test("invoice accepts a complete record", () => {
  assert.deepEqual(validateInvoice({ id: "1", name: "x" }), []);
});

test("invoice requires a name", () => {
  assert.deepEqual(validateInvoice({ id: "1" }), ["name is required"]);
});
