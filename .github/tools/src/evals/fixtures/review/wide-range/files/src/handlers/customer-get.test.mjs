import assert from "node:assert/strict";
import test from "node:test";
import { handleGetCustomer } from "./customer-get.mjs";

test("get customer answers 200", () => {
  const res = handleGetCustomer({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
