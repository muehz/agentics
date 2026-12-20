import assert from "node:assert/strict";
import test from "node:test";
import { handleGetCart } from "./cart-get.mjs";

test("get cart answers 200", () => {
  const res = handleGetCart({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
