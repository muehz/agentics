import assert from "node:assert/strict";
import test from "node:test";
import { message } from "./error-message.ts";

test("message renders an Error by its message and anything else by its string form", () => {
  assert.equal(message(new Error("boom")), "boom");
  assert.equal(message(new RangeError("range")), "range");
  assert.equal(message("plain"), "plain");
  assert.equal(message(42), "42");
  assert.equal(message(null), "null");
});

test("negative: message does not read a message property from a non-Error value", () => {
  assert.equal(message({ message: "fake" }), "[object Object]");
});
