import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  publishNoReplaceWithReceipt,
  type PublicationReceipt,
} from "../storage/publication.ts";
import {
  createHookJournal,
  reserveHookEvent,
  settleHookEvent,
} from "../workspace/hook-journal.ts";
import { createHookAttempt } from "./hook-attempt.ts";
import { startLaneBudget } from "./lane-budget.ts";

function fixture(t: TestContext, releaseError?: Error) {
  const directory = mkdtempSync(join(tmpdir(), "hook-attempt-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const journal = createHookJournal(join(directory, "journal"));
  const path = join(directory, "codex.workspace.hooks.json");
  const read = () => JSON.parse(readFileSync(path, "utf8"));
  const released: unknown[] = [];
  const stage = {
    journal,
    async release() {
      released.push(existsSync(path) ? read() : undefined);
      rmSync(journal.directory, { recursive: true });
      if (releaseError) throw releaseError;
    },
  };
  return {
    options: { directory, stage, lane: "codex" as const },
    path,
    read,
    released,
    journal,
  };
}

const publishWithCleanupError: typeof publishNoReplaceWithReceipt = async (
  ...args
) => {
  const receipt = await publishNoReplaceWithReceipt(...args);
  return { ...receipt, cleanupError: new Error("temporary path sentinel") };
};

test("one terminal summary publishes verified observations before releasing the stage", async (t) => {
  const { options, released, journal, read } = fixture(t);
  const attempt = createHookAttempt(options);
  attempt.start(1);
  await settleHookEvent(journal, reserveHookEvent(journal, 1), "deny");
  attempt.start(2);
  await settleHookEvent(journal, reserveHookEvent(journal, 2), "no_objection");
  const expected = {
    version: 1,
    status: "observed",
    events: [
      { turn: 1, sequence: 1, outcome: "deny" },
      { turn: 2, sequence: 2, outcome: "no_objection" },
    ],
  };
  const warnings = await Promise.all([attempt.settle(), attempt.settle()]);
  assert.deepEqual(released, [expected]);
  assert.deepEqual(read(), expected);
  assert.deepEqual(warnings, [[], []]);
});

test("preflight releases without publishing or warning", async (t) => {
  const { options, released, path } = fixture(t);
  const attempt = createHookAttempt(options);
  assert.deepEqual(await attempt.settle(), []);
  assert.deepEqual(released, [undefined]);
  assert.equal(existsSync(path), false);
});

test("healthy empty retry gets the exact warning and never reuses earlier observations", async (t) => {
  const first = fixture(t);
  const next = fixture(t);
  const prior = createHookAttempt(first.options);
  prior.start(1);
  await settleHookEvent(
    first.journal,
    reserveHookEvent(first.journal, 1),
    "deny",
  );
  await prior.settle();
  const retry = createHookAttempt(next.options);
  retry.start(1);
  assert.deepEqual(await retry.settle(), ["No PreToolUse invocation observed"]);
  assert.deepEqual(next.read(), {
    version: 1,
    status: "unobserved",
    events: [],
  });
  assert.equal(first.read().status, "observed");
});

test("damaged journal with unfinished and unstarted turns blocks grading and retains only verified events", async (t) => {
  const { options, journal, released } = fixture(t);
  const attempt = createHookAttempt(options);
  attempt.start(1);
  await settleHookEvent(journal, reserveHookEvent(journal, 1), "deny");
  reserveHookEvent(journal, 1);
  await settleHookEvent(journal, reserveHookEvent(journal, 2), "deny");
  await assert.rejects(attempt.settle(), { kind: "process" });
  assert.deepEqual(released, [
    {
      version: 1,
      status: "error",
      events: [{ turn: 1, sequence: 1, outcome: "deny" }],
    },
  ]);
});

test("later provider failure preserves its identity and marks earlier events as partial", async (t) => {
  const { options, journal, released } = fixture(t);
  const attempt = createHookAttempt(options);
  attempt.start(1);
  await settleHookEvent(journal, reserveHookEvent(journal, 1), "no_objection");
  attempt.start(2);
  const primary = new Error("provider sentinel");
  await assert.rejects(attempt.settle(primary), (e) => e === primary);
  assert.deepEqual(released, [
    {
      version: 1,
      status: "error",
      events: [{ turn: 1, sequence: 1, outcome: "no_objection" }],
    },
  ]);
});

test("collision leaves existing evidence intact, releases the stage and reports only IO", async (t) => {
  const { options, path, released, read } = fixture(t);
  const earlier = { prior: "sentinel" };
  writeFileSync(path, JSON.stringify(earlier));
  const attempt = createHookAttempt(options);
  attempt.start(1);
  await assert.rejects(attempt.settle(new Error("provider")), {
    kind: "io",
    message: "workspace hook publication failed",
  });
  assert.deepEqual(read(), earlier);
  assert.deepEqual(released, [earlier]);
});

test("cancellation and timeout survive simultaneous publication and release failure", async (t) => {
  for (const kind of ["cancelled", "timeout", "io"]) {
    const { options, released } = fixture(t, new Error("release sentinel"));
    const controller = new AbortController();
    let now = 0;
    const budget = startLaneBudget(controller.signal, 1_000_000n, () => now);
    const attempt = createHookAttempt({
      ...options,
      async publish() {
        throw new Error("publication sentinel");
      },
    });
    attempt.start(1);
    if (kind === "cancelled") controller.abort();
    if (kind === "timeout") now = 1;
    let primary: Error | undefined;
    try {
      budget.remainingMs();
    } catch (e) {
      assert.ok(e instanceof Error);
      primary = e;
    }
    const result = attempt.settle(primary);
    await assert.rejects(result, { kind });
    await assert.rejects(attempt.settle(), (e) =>
      primary
        ? e === primary
        : e instanceof Error && !e.message.includes("sentinel"),
    );
    assert.deepEqual(released, [undefined]);
  }
});

test("release failure after publication prevents grading without revealing private diagnostics", async (t) => {
  const { options, released } = fixture(t, new Error("private diagnostic"));
  const attempt = createHookAttempt(options);
  attempt.start(1);
  await assert.rejects(attempt.settle(), {
    kind: "io",
    message: "workspace hook cleanup failed",
  });
  assert.deepEqual(released, [
    { version: 1, status: "unobserved", events: [] },
  ]);
});

test("committed evidence with temp cleanup error warns without retrying or leaking diagnostics", async (t) => {
  const { options, released } = fixture(t);
  const attempt = createHookAttempt({
    ...options,
    publish: publishWithCleanupError,
  });
  attempt.start(1);
  assert.deepEqual(await attempt.settle(), [
    "No PreToolUse invocation observed",
    "workspace hook publication cleanup failed",
  ]);
  assert.deepEqual(released, [
    { version: 1, status: "unobserved", events: [] },
  ]);
});

test("live check tolerates pending events, then stops a faulted bridge and preserves the process failure", async (t) => {
  const { options, journal, released } = fixture(t);
  const attempt = createHookAttempt(options);
  attempt.start(1);
  const reservation = reserveHookEvent(journal, 1);
  assert.equal(attempt.check(), true);
  await settleHookEvent(journal, reservation, "error");
  assert.equal(attempt.check(), false);
  assert.throws(() => attempt.start(2), { kind: "process" });
  await assert.rejects(attempt.settle(), { kind: "process" });
  assert.deepEqual(released, [
    {
      version: 1,
      status: "error",
      events: [{ turn: 1, sequence: 1, outcome: "error" }],
    },
  ]);
});

test("lost marker during execution remains a fault after restoration and overrides transport failure", async (t) => {
  const { options, journal, read } = fixture(t);
  const attempt = createHookAttempt(options);
  attempt.start(1);
  const marker = join(journal.directory, "healthy");
  rmSync(marker);
  assert.equal(attempt.check(), false);
  writeFileSync(marker, journal.id);
  assert.equal(attempt.check(), false);
  await assert.rejects(
    attempt.settle(
      Object.assign(new Error("transport"), { kind: "transport" }),
    ),
    { kind: "process" },
  );
  assert.deepEqual(read(), { version: 1, status: "error", events: [] });
});

test("turn starts cannot skip numbers or reuse a terminal attempt", async (t) => {
  const { options, released } = fixture(t);
  const attempt = createHookAttempt(options);
  assert.throws(() => attempt.start(2), { kind: "process" });
  await attempt.settle();
  assert.deepEqual(released, [undefined]);
  assert.throws(() => attempt.start(1), { kind: "process" });
});

test("secondary cleanup failures stay visible alongside the original provider failure", async (t) => {
  const { options, read } = fixture(t, new Error("private stage"));
  const primary = new Error("provider");
  const attempt = createHookAttempt({
    ...options,
    publish: publishWithCleanupError,
  });
  attempt.start(1);
  await assert.rejects(attempt.settle(primary), (e) => e === primary);
  assert.deepEqual(read(), { version: 1, status: "error", events: [] });
  assert.deepEqual(attempt.cleanupWarnings, [
    "workspace hook publication cleanup failed",
    "workspace hook cleanup failed",
  ]);
});

test("missing publication confirmation fails closed and releases the stage", async (t) => {
  const { options, released } = fixture(t);
  const attempt = createHookAttempt({
    ...options,
    // Simulate an adapter returning without a commit confirmation.
    async publish() {
      return {
        committed: false,
        cleanupError: undefined,
      } as unknown as PublicationReceipt;
    },
  });
  attempt.start(1);
  await assert.rejects(attempt.settle(), { kind: "io" });
  assert.deepEqual(released, [undefined]);
});
