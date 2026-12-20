import assert from "node:assert/strict";
import test from "node:test";
import { handleGetReport } from "./report-get.mjs";

test("get report answers 200", () => {
  const res = handleGetReport({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
