import assert from "node:assert/strict";
import test from "node:test";
import { handleGetWishlist } from "./wishlist-get.mjs";

test("get wishlist answers 200", () => {
  const res = handleGetWishlist({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
