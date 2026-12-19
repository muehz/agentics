import assert from "node:assert/strict";
import test from "node:test";
import { handleGetAddress } from "./address-get.mjs";

test("get address answers 200", () => {
  const res = handleGetAddress({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
