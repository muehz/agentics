import assert from "node:assert/strict";
import { test } from "node:test";
import { readRows } from "../src/csv/read.mjs";

test("TestReadTerminatedFile", () => {
  const rows = readRows("id,name,score\n1,Ada,88\n2,Ben,72\n");
  assert.equal(rows.length, 2);
});

test("TestReadKeepsUnterminatedLine", () => {
  const rows = readRows("id,name,score\n1,Ada,88\n2,Ben,72\n3,Charlie,90");
  assert.equal(rows.length, 3, `expected 3 rows, got ${rows.length}`);
});
