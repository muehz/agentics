import assert from "node:assert/strict";
import test from "node:test";
import { handleGetSubscription } from "./subscription-get.mjs";

test("get subscription answers 200", () => {
  const res = handleGetSubscription({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
