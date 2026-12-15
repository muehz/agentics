import assert from "node:assert/strict";
import test from "node:test";
import { parseRetryAfterSeconds } from "../src/retry.mjs";

test("parseRetryAfterSeconds parses non-negative integers", () => {
  assert.equal(parseRetryAfterSeconds("120"), 120);
  assert.equal(parseRetryAfterSeconds("invalid"), null);
});
