import assert from "node:assert/strict";
import { test } from "node:test";
import {
  candidateName,
  joinErrors,
  runStagedPublication,
  type StagedPolicy,
  type StagedSteps,
} from "./staged-publication.ts";

const policy = { removeAfterCommit: false, removeAfterCommitFailure: false };
const writeError = new Error("write");
const closeError = new Error("close");
const prepareError = new Error("prepare");
const commitError = new Error("commit");
const removeError = new Error("remove");

function fail(error: unknown): never {
  throw error;
}

async function run(
  overrides: Partial<StagedSteps> = {},
  remove: Partial<StagedPolicy> = {},
  bytes = 3,
) {
  const order: string[] = [];
  const steps: StagedSteps = {
    write: () => ({ bytesWritten: 3 }),
    close: () => {},
    prepare: () => {},
    commit: () => {},
    remove: () => {},
    ...overrides,
  };
  const record =
    <T>(step: string, call: () => T) =>
    () => {
      order.push(step);
      return call();
    };
  const outcome = await runStagedPublication(
    () => bytes,
    {
      write: record("write", steps.write),
      close: record("close", steps.close),
      prepare: steps.prepare ? record("prepare", steps.prepare) : undefined,
      commit: record("commit", steps.commit),
      remove: record("remove", steps.remove),
    },
    { ...policy, ...remove },
  );
  assert.equal(order.filter((step) => step === "close").length, 1);
  return { order, outcome };
}

test("success order with prepare and no removal", async () => {
  assert.deepEqual(await run(), {
    order: ["write", "close", "prepare", "commit"],
    outcome: { committed: true },
  });
});

test("success with removeAfterCommit removes once", async () => {
  assert.deepEqual(
    await run({ prepare: undefined }, { removeAfterCommit: true }),
    {
      order: ["write", "close", "commit", "remove"],
      outcome: { committed: true },
    },
  );
});

test("commit cleanup error is returned and the candidate is still removed", async () => {
  const result = await run(
    { commit: () => ({ cleanupError: commitError }) },
    { removeAfterCommit: true },
  );
  assert.deepEqual(result.order, [
    "write",
    "close",
    "prepare",
    "commit",
    "remove",
  ]);
  assert.equal(result.outcome.committed, true);
  assert.equal(result.outcome.commitCleanup, commitError);
});

const writeFailure = {
  committed: false,
  failed: { step: "write", error: writeError },
};
const failedWrite = () => ({ bytesWritten: 3, error: writeError });

test("write error closes once, removes, and skips prepare and commit", async () => {
  const { order, outcome } = await run({ write: failedWrite });
  assert.deepEqual(order, ["write", "close", "remove"]);
  assert.deepEqual(outcome, writeFailure);
  assert.equal(outcome.failed?.error, writeError);
});

test("write error plus close error gives lateClose", async () => {
  const { order, outcome } = await run({
    write: failedWrite,
    close: () => fail(closeError),
  });
  assert.deepEqual(order, ["write", "close", "remove"]);
  assert.deepEqual(outcome, { ...writeFailure, lateClose: closeError });
  assert.equal(outcome.lateClose, closeError);
});

test("write error plus remove error gives remove", async () => {
  const { order, outcome } = await run({
    write: failedWrite,
    remove: () => fail(removeError),
  });
  assert.deepEqual(order, ["write", "close", "remove"]);
  assert.deepEqual(outcome, { ...writeFailure, remove: removeError });
  assert.equal(outcome.remove, removeError);
});

test("throwing or rejecting write is a write error", async () => {
  for (const write of [() => fail(writeError), async () => fail(writeError)]) {
    const { order, outcome } = await run({ write });
    assert.deepEqual(order, ["write", "close", "remove"]);
    assert.deepEqual(outcome, writeFailure);
    assert.equal(outcome.failed?.error, writeError);
  }
});

test("write error wins over a short count", async () => {
  const { order, outcome } = await run({
    write: () => ({ bytesWritten: 1, error: writeError }),
  });
  assert.deepEqual(order, ["write", "close", "remove"]);
  assert.equal(outcome.failed?.error, writeError);
});

test("short count above and below expected is a short write and is not retried", async () => {
  for (const bytesWritten of [2, 4]) {
    const { order, outcome } = await run({ write: () => ({ bytesWritten }) });
    assert.deepEqual(order, ["write", "close", "remove"]);
    assert.equal(outcome.committed, false);
    assert.equal(outcome.failed?.step, "write");
    assert.ok(outcome.failed.error instanceof Error);
    assert.equal(outcome.failed.error.message, "short write");
  }
});

test("null error with a full count succeeds", async () => {
  assert.deepEqual(
    await run({ write: () => ({ bytesWritten: 3, error: null }) }),
    {
      order: ["write", "close", "prepare", "commit"],
      outcome: { committed: true },
    },
  );
});

test("empty body writes once", async () => {
  assert.deepEqual(await run({ write: () => ({ bytesWritten: 0 }) }, {}, 0), {
    order: ["write", "close", "prepare", "commit"],
    outcome: { committed: true },
  });
});

test("close failure skips prepare and commit and still removes", async () => {
  const { order, outcome } = await run({ close: async () => fail(closeError) });
  assert.deepEqual(order, ["write", "close", "remove"]);
  assert.deepEqual(outcome, {
    committed: false,
    failed: { step: "close", error: closeError },
  });
  assert.equal(outcome.failed?.error, closeError);
});

test("prepare failure skips commit and removes", async () => {
  const { order, outcome } = await run({ prepare: () => fail(prepareError) });
  assert.deepEqual(order, ["write", "close", "prepare", "remove"]);
  assert.equal(outcome.committed, false);
  assert.equal(outcome.failed?.step, "prepare");
  assert.equal(outcome.failed.error, prepareError);
});

test("commit failure keeps the candidate when removeAfterCommitFailure is false", async () => {
  const { order, outcome } = await run(
    { commit: () => fail(commitError) },
    { removeAfterCommit: true },
  );
  assert.deepEqual(order, ["write", "close", "prepare", "commit"]);
  assert.equal(outcome.committed, false);
  assert.equal(outcome.failed?.step, "commit");
  assert.equal(outcome.failed.error, commitError);
});

test("commit failure removes when removeAfterCommitFailure is true", async () => {
  const { order, outcome } = await run(
    { commit: async () => fail(commitError) },
    { removeAfterCommitFailure: true },
  );
  assert.deepEqual(order, ["write", "close", "prepare", "commit", "remove"]);
  assert.equal(outcome.committed, false);
  assert.equal(outcome.failed?.step, "commit");
  assert.equal(outcome.failed.error, commitError);
});

test("remove failure after a commit keeps committed true", async () => {
  const { order, outcome } = await run(
    { remove: async () => fail(removeError) },
    { removeAfterCommit: true },
  );
  assert.deepEqual(order, ["write", "close", "prepare", "commit", "remove"]);
  assert.equal(outcome.committed, true);
  assert.equal(outcome.remove, removeError);
});

test("a throwing step never rejects the sequencer", async () => {
  const { order, outcome } = await run({ close: () => fail(false) });
  assert.deepEqual(order, ["write", "close", "remove"]);
  assert.deepEqual(outcome, {
    committed: false,
    failed: { step: "close", error: false },
  });
});

test("joinErrors drops nullish values and preserves a lone error", () => {
  assert.equal(joinErrors(), undefined);
  assert.equal(joinErrors(null, undefined), undefined);
  assert.equal(joinErrors(null, writeError, undefined), writeError);
});

test("joinErrors preserves error order and joins messages", () => {
  const error = joinErrors(writeError, undefined, closeError, 42);
  assert.ok(error instanceof AggregateError);
  assert.deepEqual(error.errors, [writeError, closeError, 42]);
  assert.equal(error.message, "write\nclose\n42");
});

test("candidateName uses 26 base32 characters and the requested name", () => {
  const first = candidateName("final.html");
  const second = candidateName("final.html");
  assert.match(first, /^\.final\.html\.[A-Z2-7]{26}\.tmp$/);
  assert.match(second, /^\.final\.html\.[A-Z2-7]{26}\.tmp$/);
  assert.notEqual(first, second);
});
