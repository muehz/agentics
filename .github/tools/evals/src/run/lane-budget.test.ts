import assert from "node:assert/strict";
import test from "node:test";
import { startLaneBudget } from "./lane-budget.ts";

test("both launches draw time from the same intake deadline", () => {
  let now = 40;
  const budget = startLaneBudget(
    new AbortController().signal,
    100_000_000n,
    () => now,
  );
  assert.equal(budget.startedAtMs, 40);

  now = 65.25;
  assert.equal(budget.remainingMs(), 74.75);
  now = 115.5;
  assert.equal(budget.remainingMs(), 24.5);
});

test("an expired lane refuses to launch", () => {
  let now = 5;
  const budget = startLaneBudget(
    new AbortController().signal,
    10_000_000n,
    () => now,
  );
  now = 15;
  assert.throws(() => budget.remainingMs(), {
    kind: "timeout",
    message: "timed out after 10ms: context deadline exceeded",
  });
});

test("parent cancellation takes precedence at the deadline", () => {
  const parent = new AbortController();
  let now = 5;
  const budget = startLaneBudget(parent.signal, 10_000_000n, () => now);
  const reason = new Error("cycle cancelled");
  now = 15;
  parent.abort(reason);
  assert.throws(() => budget.remainingMs(), {
    kind: "cancelled",
    cause: reason,
  });
});

for (const timeout of [0n, -1n]) {
  test(`a ${timeout}ns budget only checks parent cancellation`, () => {
    const parent = new AbortController();
    let now = 5;
    const budget = startLaneBudget(parent.signal, timeout, () => now);
    now = 1_000_000;
    assert.equal(budget.remainingMs(), 0);
    parent.abort();
    assert.throws(() => budget.remainingMs(), { kind: "cancelled" });
  });
}

for (const kind of ["timeout", "cancelled"]) {
  test(`publication handoff refuses a ${kind} lane`, () => {
    const parent = new AbortController();
    let now = 5;
    const budget = startLaneBudget(parent.signal, 10_000_000n, () => now);
    if (kind === "cancelled") parent.abort();
    else now = 15;
    assert.throws(() => budget.handoff(() => assert.fail("publisher called")), {
      kind,
    });
  });
}

test("a publication already handed off can finish after cancellation and expiry", async () => {
  const parent = new AbortController();
  let now = 5;
  const budget = startLaneBudget(parent.signal, 10_000_000n, () => now);
  const published = budget.handoff(async () => {
    await Promise.resolve();
    return "published";
  });
  now = 15;
  parent.abort();
  assert.equal(await published, "published");
});
