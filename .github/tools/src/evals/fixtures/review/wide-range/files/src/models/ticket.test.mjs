import assert from "node:assert/strict";
import test from "node:test";
import { validateTicket } from "./ticket.mjs";

test("ticket accepts a complete record", () => {
  assert.deepEqual(validateTicket({ id: "1", name: "x" }), []);
});

test("ticket requires a name", () => {
  assert.deepEqual(validateTicket({ id: "1" }), ["name is required"]);
});
