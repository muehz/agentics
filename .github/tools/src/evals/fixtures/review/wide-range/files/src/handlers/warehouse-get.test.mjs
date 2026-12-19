import assert from "node:assert/strict";
import test from "node:test";
import { handleGetWarehouse } from "./warehouse-get.mjs";

test("get warehouse answers 200", () => {
  const res = handleGetWarehouse({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
