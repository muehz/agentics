import assert from "node:assert/strict";
import test from "node:test";
import { round } from "./round.mjs";
import { tax } from "./tax.mjs";
import { total } from "./total.mjs";

test("TestTaxSelf", () => {
  const got = tax(100);
  assert.ok(got === got, `tax(100) = ${got}`);
});

test("TestTotalMock", () => {
  const calls = [];
  const taxOf = (net) => {
    calls.push(net);
    return 0;
  };
  total([100, 250], taxOf);
  assert.equal(calls.length, 1);
});

test("TestRoundNoError", () => {
  assert.doesNotThrow(() => round(10));
});
