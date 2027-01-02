import assert from "node:assert/strict";
import test from "node:test";
import { backoffDelay } from "../src/retry.mjs";

test("backoffDelay scales exponentially, caps at maxDelayMs, and applies full jitter", () => {
  assert.equal(backoffDelay(0, { baseMs: 100, maxDelayMs: 1000, random: () => 0.5 }), 50);
  assert.equal(backoffDelay(2, { baseMs: 100, maxDelayMs: 1000, random: () => 0.5 }), 200);
  assert.equal(backoffDelay(50, { baseMs: 100, maxDelayMs: 1000, random: () => 0.5 }), 500);
  assert.throws(() => backoffDelay(-1), RangeError);
});
