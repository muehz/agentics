import assert from "node:assert/strict";
import test from "node:test";
import { validateCategory } from "./category.mjs";

test("category accepts a complete record", () => {
  assert.deepEqual(validateCategory({ id: "1", name: "x" }), []);
});

test("category requires a name", () => {
  assert.deepEqual(validateCategory({ id: "1" }), ["name is required"]);
});
