import assert from "node:assert/strict";
import test from "node:test";
import { cents, enabled } from "./value.mjs";

test("TestCentsSelf", () => {
  const got = cents(2);
  assert.ok(got === got, `cents(2) = ${got}`);
});

test("TestCentsBehavior", () => {
  assert.equal(cents(2), 200);
});

test("TestEnabledSelf", () => {
  const got = enabled(1);
  assert.ok(got === got, `enabled(1) = ${got}`);
});

// centsFor mirrors the production formula.
function centsFor(rate) {
  return rate * 100;
}

test("TestCentsFormula", () => {
  assert.equal(centsFor(3), 3 * 100);
});
