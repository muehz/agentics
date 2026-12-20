import assert from "node:assert/strict";
import test from "node:test";
import { handleGetCategory } from "./category-get.mjs";

test("get category answers 200", () => {
  const res = handleGetCategory({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
