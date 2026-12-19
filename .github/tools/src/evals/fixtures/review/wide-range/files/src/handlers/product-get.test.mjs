import assert from "node:assert/strict";
import test from "node:test";
import { handleGetProduct } from "./product-get.mjs";

test("get product answers 200", () => {
  const res = handleGetProduct({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
