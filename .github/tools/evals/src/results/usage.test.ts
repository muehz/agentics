import assert from "node:assert/strict";
import { test } from "node:test";
import { combinedUsage, observedUsage, sumUsage } from "./usage.ts";

test("observed usage sums exact call counts including measured zero", () => {
  const first = {
    input_tokens: 9007199254740992n,
    output_tokens: 0n,
    tokens: 9007199254740992n,
    turns: 1n,
  };
  const second = { input_tokens: 1n, output_tokens: 0n, tokens: 1n, turns: 2n };
  assert.deepEqual(sumUsage([first, second]), {
    input_tokens: 9007199254740993n,
    output_tokens: 0n,
    tokens: 9007199254740993n,
    turns: 3n,
  });
});

test("observed usage omits incomplete metrics independently in either order", () => {
  const partial = { output_tokens: 3n, tokens: 8n, turns: 0n };
  const complete = {
    input_tokens: 9n,
    output_tokens: 2n,
    tokens: 11n,
    turns: 0n,
  };
  const expected = { output_tokens: 5n, tokens: 19n, turns: 0n };
  assert.deepEqual(sumUsage([partial, complete]), expected);
  assert.deepEqual(sumUsage([complete, partial]), expected);
  assert.deepEqual(sumUsage([complete, { tokens: 3n }]), { tokens: 14n });
  assert.deepEqual(sumUsage([{ input_tokens: 2n, output_tokens: 1n }]), {
    input_tokens: 2n,
    output_tokens: 1n,
  });
});

test("observed usage omits the role without calls or complete metrics", () => {
  assert.equal(sumUsage([]), undefined);
  assert.equal(sumUsage([{}, {}]), undefined);
  assert.equal(sumUsage([{ tokens: 1n }, { turns: 1n }]), undefined);
  assert.equal(sumUsage([undefined, { tokens: 2n }]), undefined);
  assert.equal(sumUsage([{ tokens: 2n }, undefined]), undefined);
});

test("observed usage drops only counts outside the nonnegative int64 range", () => {
  const max = (1n << 63n) - 1n;
  const first = { input_tokens: max, turns: max - 1n, tokens: max };
  const next = { input_tokens: 1n, turns: 1n, tokens: 1n };
  const last = { input_tokens: 2n, turns: 0n, tokens: 2n };
  assert.deepEqual(sumUsage([first, next, last]), { turns: max });
  assert.deepEqual(sumUsage([last, next, first]), { turns: max });
  assert.deepEqual(sumUsage([{ tokens: -1n, turns: 0n }, next]), { turns: 1n });
});

test("observed usage keeps roles and lanes isolated across chunk orders", () => {
  const call = { input_tokens: 2n, turns: 1n };
  const first = observedUsage([call, call], [call, { turns: 1n }]);
  const second = observedUsage([call, call], [call]);
  const otherLane = observedUsage([], [{ tokens: 0n }]);
  for (const chunks of [
    [first, second],
    [second, first],
  ]) {
    const lane = observedUsage(
      chunks.map((c) => c?.subject),
      chunks.map((c) => c?.grader),
    );
    assert.deepEqual(lane, {
      subject: { input_tokens: 8n, turns: 4n },
      grader: { turns: 3n },
    });
  }
  assert.deepEqual(otherLane, { grader: { tokens: 0n } });
  assert.deepEqual(observedUsage([call], [undefined, call]), { subject: call });
  assert.equal(observedUsage([], []), undefined);
});

test("observed usage combines only complete role pairs in range", () => {
  const subject = { input_tokens: 8n, tokens: (1n << 63n) - 1n, turns: 4n };
  const grader = { tokens: 1n, turns: 3n };
  assert.deepEqual(combinedUsage({ subject, grader }), { turns: 7n });
  assert.deepEqual(combinedUsage({ subject: { tokens: 0n }, grader }), {
    tokens: 1n,
  });
  assert.equal(combinedUsage({ subject }), undefined);
  assert.equal(combinedUsage({ grader }), undefined);
  assert.equal(combinedUsage(undefined), undefined);
});
