import assert from "node:assert/strict";
import test from "node:test";
import { sumCents } from "../src/index.mjs";

test("sumCents adds integer cent values", () => {
  assert.equal(sumCents([100, 250, -50]), 300);
  assert.equal(sumCents([]), 0);
});
