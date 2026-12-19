import assert from "node:assert/strict";
import test from "node:test";
import { validateReview } from "./review.mjs";

test("review accepts a complete record", () => {
  assert.deepEqual(validateReview({ id: "1", name: "x" }), []);
});

test("review requires a name", () => {
  assert.deepEqual(validateReview({ id: "1" }), ["name is required"]);
});
