import assert from "node:assert/strict";
import test from "node:test";
import { escapeCsv } from "./util.mjs";

test("escapeCsv quotes commas and doubles quotes", () => {
  assert.equal(escapeCsv("a,b"), '"a,b"');
  assert.equal(escapeCsv('say "hi"'), '"say ""hi"""');
  assert.equal(escapeCsv("plain"), "plain");
});
