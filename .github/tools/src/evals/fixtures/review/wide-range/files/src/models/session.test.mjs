import assert from "node:assert/strict";
import test from "node:test";
import { validateSession } from "./session.mjs";

test("session accepts a complete record", () => {
  assert.deepEqual(validateSession({ id: "1", name: "x" }), []);
});

test("session requires a name", () => {
  assert.deepEqual(validateSession({ id: "1" }), ["name is required"]);
});
