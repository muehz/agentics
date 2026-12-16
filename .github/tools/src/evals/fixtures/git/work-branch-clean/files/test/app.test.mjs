import assert from "node:assert/strict";
import test from "node:test";
import { formatStatus } from "../src/app.mjs";

test("formatStatus renders label and state", () => {
  assert.equal(formatStatus("build", "passing"), "build: passing");
});
