import assert from "node:assert/strict";
import test from "node:test";
import { handleGetReturn } from "./return-get.mjs";

test("get return answers 200", () => {
  const res = handleGetReturn({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
