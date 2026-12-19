import assert from "node:assert/strict";
import test from "node:test";
import { validateShipment } from "./shipment.mjs";

test("shipment accepts a complete record", () => {
  assert.deepEqual(validateShipment({ id: "1", name: "x" }), []);
});

test("shipment requires a name", () => {
  assert.deepEqual(validateShipment({ id: "1" }), ["name is required"]);
});
