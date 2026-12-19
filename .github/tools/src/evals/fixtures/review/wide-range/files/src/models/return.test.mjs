import assert from "node:assert/strict";
import test from "node:test";
import { validateReturn } from "./return.mjs";

test("return accepts a complete record", () => {
  assert.deepEqual(validateReturn({ id: "1", name: "x" }), []);
});

test("return requires a name", () => {
  assert.deepEqual(validateReturn({ id: "1" }), ["name is required"]);
});
