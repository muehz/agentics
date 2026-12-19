import assert from "node:assert/strict";
import test from "node:test";
import { handleGetShipment } from "./shipment-get.mjs";

test("get shipment answers 200", () => {
  const res = handleGetShipment({ params: { id: "7" } });
  assert.equal(res.status, 200);
});
