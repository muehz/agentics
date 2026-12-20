import assert from "node:assert/strict";
import test from "node:test";
import { createResults } from "../src/search/results.mjs";

test("the list returns the items in the order they were given", () => {
  const results = createResults([{ name: "b" }, { name: "a" }]);
  assert.deepEqual(results.list(), [{ name: "b" }, { name: "a" }]);
});
