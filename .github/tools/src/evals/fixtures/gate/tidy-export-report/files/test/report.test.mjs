import assert from "node:assert/strict";
import { test } from "node:test";
import { reportRows } from "../src/report.mjs";

test("reportRows keeps the region and the total", () => {
  assert.deepEqual(reportRows([{ region: "north", total: 4, note: "x" }]), [
    { region: "north", total: 4 },
  ]);
});
