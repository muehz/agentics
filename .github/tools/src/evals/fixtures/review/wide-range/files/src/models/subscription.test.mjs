import assert from "node:assert/strict";
import test from "node:test";
import { validateSubscription } from "./subscription.mjs";

test("subscription accepts a complete record", () => {
  assert.deepEqual(validateSubscription({ id: "1", name: "x" }), []);
});

test("subscription requires a name", () => {
  assert.deepEqual(validateSubscription({ id: "1" }), ["name is required"]);
});
