import assert from "node:assert/strict";
import test from "node:test";
import { handleGetTicket } from "./ticket-get.mjs";

test("get ticket answers 200", () => {
  const res = handleGetTicket({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
