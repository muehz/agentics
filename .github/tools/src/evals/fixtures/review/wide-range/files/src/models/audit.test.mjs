import assert from "node:assert/strict";
import test from "node:test";
import { validateAudit } from "./audit.mjs";

test("audit accepts a complete record", () => {
  assert.deepEqual(validateAudit({ id: "1", name: "x" }), []);
});

test("audit requires a name", () => {
  assert.deepEqual(validateAudit({ id: "1" }), ["name is required"]);
});
