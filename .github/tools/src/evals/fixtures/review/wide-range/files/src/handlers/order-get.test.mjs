import assert from "node:assert/strict";
import test from "node:test";
import { handleGetOrder } from "./order-get.mjs";

test("get order answers 200", () => {
  const res = handleGetOrder({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
