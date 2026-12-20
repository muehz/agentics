import assert from "node:assert/strict";
import test from "node:test";
import { formatRow } from "../src/reports/format.mjs";

test("formatRow joins a label and a value", () => {
  assert.equal(formatRow("total", 3), "total: 3");
});
