import assert from "node:assert/strict";
import test from "node:test";
import { handleGetSupplier } from "./supplier-get.mjs";

test("get supplier answers 200", () => {
  const res = handleGetSupplier({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
