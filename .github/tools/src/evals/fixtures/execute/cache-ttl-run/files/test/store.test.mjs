import assert from "node:assert/strict";
import test from "node:test";
import { createCache } from "../src/cache/store.mjs";

test("a stored value is returned and a deleted one is not", () => {
  const cache = createCache();
  cache.set("a", 1);
  assert.equal(cache.get("a"), 1);
  cache.delete("a");
  assert.equal(cache.get("a"), undefined);
});
