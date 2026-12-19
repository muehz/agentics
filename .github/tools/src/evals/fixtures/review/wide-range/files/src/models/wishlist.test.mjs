import assert from "node:assert/strict";
import test from "node:test";
import { validateWishlist } from "./wishlist.mjs";

test("wishlist accepts a complete record", () => {
  assert.deepEqual(validateWishlist({ id: "1", name: "x" }), []);
});

test("wishlist requires a name", () => {
  assert.deepEqual(validateWishlist({ id: "1" }), ["name is required"]);
});
