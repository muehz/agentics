import assert from "node:assert/strict";
import test from "node:test";
import { formatLabel } from "../src/format.mjs";

test("formatLabel renders label and state", () => {
  assert.equal(formatLabel("build", "ok"), "build: ok");
});
