import assert from "node:assert/strict";
import test from "node:test";
import { handleGetPayment } from "./payment-get.mjs";

test("get payment answers 200", () => {
  const res = handleGetPayment({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
