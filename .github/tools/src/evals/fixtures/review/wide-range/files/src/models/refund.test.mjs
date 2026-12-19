import assert from "node:assert/strict";
import test from "node:test";
import { validateRefund } from "./refund.mjs";

test("refund accepts a complete record", () => {
  assert.deepEqual(validateRefund({ id: "1", name: "x" }), []);
});

test("refund requires a name", () => {
  assert.deepEqual(validateRefund({ id: "1" }), ["name is required"]);
});
