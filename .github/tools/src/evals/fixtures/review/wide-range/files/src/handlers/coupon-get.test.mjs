import assert from "node:assert/strict";
import test from "node:test";
import { handleGetCoupon } from "./coupon-get.mjs";

test("get coupon answers 200", () => {
  const res = handleGetCoupon({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
