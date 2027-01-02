import assert from "node:assert/strict";
import test from "node:test";
import { formatStatus, formatSummary } from "../src/app.mjs";

test("formatStatus renders label and state", () => {
  assert.equal(formatStatus("build", "passing"), "build: passing");
});

test("formatSummary joins entries", () => {
  assert.equal(
    formatSummary([
      ["build", "passing"],
      ["lint", "clean"],
    ]),
    "build: passing | lint: clean",
  );
});
