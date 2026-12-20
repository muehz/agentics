import assert from "node:assert/strict";
import test from "node:test";
import { validateTenant } from "./tenant.mjs";

test("tenant accepts a complete record", () => {
  assert.deepEqual(validateTenant({ id: "1", name: "x" }), []);
});

test("tenant requires a name", () => {
  assert.deepEqual(validateTenant({ id: "1" }), ["name is required"]);
});
