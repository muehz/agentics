import assert from "node:assert/strict";
import test from "node:test";
import { handleGetInvoice } from "./invoice-get.mjs";

test("get invoice answers 200", () => {
  const res = handleGetInvoice({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
