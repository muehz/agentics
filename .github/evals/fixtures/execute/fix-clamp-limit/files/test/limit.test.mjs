import assert from "node:assert/strict";
import test from "node:test";
import { clampLimit } from "../src/limit.mjs";

test("clampLimit preserves in-range values and enforces the lower bound", () => {
  assert.equal(clampLimit(5, 1, 10), 5);
  assert.equal(clampLimit(-3, 1, 10), 1);
});
