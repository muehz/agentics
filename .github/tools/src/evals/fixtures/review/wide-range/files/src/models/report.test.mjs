import assert from "node:assert/strict";
import test from "node:test";
import { validateReport } from "./report.mjs";

test("report accepts a complete record", () => {
  assert.deepEqual(validateReport({ id: "1", name: "x" }), []);
});

test("report requires a name", () => {
  assert.deepEqual(validateReport({ id: "1" }), ["name is required"]);
});
