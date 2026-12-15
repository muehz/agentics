import assert from "node:assert/strict";
import test from "node:test";
import { own, put } from "./record.ts";

test("negative: put keeps __proto__ as an own key instead of replacing the prototype", () => {
  const record: Record<string, number> = {};
  put(record, "__proto__", 7);
  assert.deepEqual(Object.keys(record), ["__proto__"]);
  assert.equal(Object.hasOwn(record, "__proto__"), true);
  assert.equal(Object.getPrototypeOf(record), Object.prototype);
  assert.equal(own(record, "__proto__"), 7);
});

test("put defines an enumerable, writable, configurable property that a later put replaces", () => {
  const record: Record<string, string> = {};
  put(record, "a", "first");
  put(record, "a", "second");
  assert.deepEqual(Object.getOwnPropertyDescriptor(record, "a"), {
    value: "second",
    enumerable: true,
    writable: true,
    configurable: true,
  });
});

test("negative: own ignores inherited members and reads own properties", () => {
  const record: Record<string, string> = { constructor: "mine" };
  assert.equal(own({}, "constructor"), undefined);
  assert.equal(own({}, "toString"), undefined);
  assert.equal(own({}, "__proto__"), undefined);
  assert.equal(own(record, "constructor"), "mine");
  assert.equal(own(record, "absent"), undefined);
});
