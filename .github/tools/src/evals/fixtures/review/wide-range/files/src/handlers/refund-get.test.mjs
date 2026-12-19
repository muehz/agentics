import assert from "node:assert/strict";
import test from "node:test";
import { handleGetRefund } from "./refund-get.mjs";

test("get refund answers 200", () => {
  const res = handleGetRefund({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
