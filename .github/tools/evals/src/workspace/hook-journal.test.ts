import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  createHookJournal,
  faultHookJournal,
  hookJournalFaulted,
  readHookJournal,
  reserveHookEvent,
  settleHookEvent,
  type HookJournal,
} from "./hook-journal.ts";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "hook-journal-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  return root;
}

test("only an intact private journal proves no calls even with fake repository evidence", (t) => {
  const root = fixture(t);
  const repo = join(root, "repo");
  mkdirSync(repo);
  writeFileSync(
    join(repo, "completed-1"),
    JSON.stringify({ turn: 1, sequence: 1, outcome: "deny" }),
  );
  const journal = createHookJournal(join(root, "attempt"));
  assert.deepEqual(readHookJournal(journal, 1), {
    version: 1,
    status: "unobserved",
    events: [],
  });
  rmSync(journal.directory, { recursive: true, force: true });
  assert.deepEqual(readHookJournal(journal, 1), {
    version: 1,
    status: "error",
    events: [],
  });
});

function writer(t: TestContext, journal: HookJournal) {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { once } from "node:events";
    import { reserveHookEvent, settleHookEvent } from "${new URL("./hook-journal.ts", import.meta.url).href}";
    const journal=JSON.parse(process.argv[1]);
    const start=once(process,"message");
    process.send("ready");
    await start;
    const reservation=reserveHookEvent(journal,1);
    const settle=once(process,"message");
    process.send(reservation.sequence);
    const [outcome]=await settle;
    await settleHookEvent(journal,reservation,outcome);
    process.disconnect();
  `,
      JSON.stringify(journal),
    ],
    { stdio: ["ignore", "ignore", "inherit", "ipc"], windowsHide: true },
  );
  const exit = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit;
  });
  const message = async () =>
    (await Promise.race([once(child, "message"), exit]))[0];
  return {
    ready: message(),
    start() {
      const sequence = message();
      child.send("start");
      return sequence;
    },
    async settle(outcome: string) {
      child.send(outcome);
      assert.deepEqual(await exit, [0, null]);
    },
  };
}

test("independent writers reserve contiguous slots and settle in reverse across turns", async (t) => {
  const root = fixture(t);
  const journal = createHookJournal(join(root, "attempt"));
  const retry = createHookJournal(join(root, "retry"));
  const children = [writer(t, journal), writer(t, journal)];
  assert.deepEqual(await Promise.all(children.map((c) => c.ready)), [
    "ready",
    "ready",
  ]);
  const sequences = await Promise.all(children.map((c) => c.start()));
  assert.deepEqual([...sequences].sort(), [1, 2]);
  const third = reserveHookEvent(journal, 2);
  await settleHookEvent(journal, third, "deny");
  await children[sequences.indexOf(2)]!.settle("no_objection");
  await children[sequences.indexOf(1)]!.settle("deny");
  assert.deepEqual(readHookJournal(journal, 2), {
    version: 1,
    status: "observed",
    events: [
      { turn: 1, sequence: 1, outcome: "deny" },
      { turn: 1, sequence: 2, outcome: "no_objection" },
      { turn: 2, sequence: 3, outcome: "deny" },
    ],
  });
  assert.deepEqual(readHookJournal(retry, 1), {
    version: 1,
    status: "unobserved",
    events: [],
  });
});

async function completedAttempt(t: TestContext, turns: number[]) {
  const journal = createHookJournal(join(fixture(t), "journal"));
  for (const turn of turns)
    await settleHookEvent(journal, reserveHookEvent(journal, turn), "deny");
  return journal;
}

test("losing a completion or even both records for a sole or last event preserves only verified pairs", async (t) => {
  for (const turns of [[1], [1, 2], [1, 2, 2]]) {
    const journal = await completedAttempt(t, turns);
    const lostSequence = Math.min(2, turns.length);
    const events = turns.flatMap((turn, i) =>
      i + 1 === lostSequence
        ? []
        : [{ turn, sequence: i + 1, outcome: "deny" }],
    );
    for (const kind of ["completed", "reserved"]) {
      unlinkSync(join(journal.directory, kind + "-" + lostSequence));
      assert.deepEqual(readHookJournal(journal, 2), {
        version: 1,
        status: "error",
        events,
      });
    }
  }
});

test("the live fault marker ignores in-flight reservations and latches terminal errors", async (t) => {
  const journal = await completedAttempt(t, [1]);
  const next = reserveHookEvent(journal, 2);
  assert.equal(hookJournalFaulted(journal), false);
  await settleHookEvent(journal, next, "error");
  assert.equal(hookJournalFaulted(journal), true);
  assert.deepEqual(readHookJournal(journal, 2), {
    version: 1,
    status: "error",
    events: [
      { turn: 1, sequence: 1, outcome: "deny" },
      { turn: 2, sequence: 2, outcome: "error" },
    ],
  });
  assert.throws(() => reserveHookEvent(journal, 2), /workspace hook journal/);
  const other = await completedAttempt(t, []);
  faultHookJournal(other);
  assert.equal(hookJournalFaulted(other), true);
  assert.deepEqual(readHookJournal(other, 1), {
    version: 1,
    status: "error",
    events: [],
  });
});

test("a duplicate completion keeps the first and latches failure without exposing paths", async (t) => {
  const journal = await completedAttempt(t, []);
  const reservation = reserveHookEvent(journal, 1);
  await settleHookEvent(journal, reservation, "deny");
  await assert.rejects(settleHookEvent(journal, reservation, "no_objection"), {
    message: "workspace hook journal failure",
  });
  assert.equal(hookJournalFaulted(journal), true);
  assert.deepEqual(readHookJournal(journal, 1), {
    version: 1,
    status: "error",
    events: [{ turn: 1, sequence: 1, outcome: "deny" }],
  });
});

test("256 invocations fit and refusal of 257 leaves durable evidence", async (t) => {
  const journal = await completedAttempt(t, Array(256).fill(1));
  const events = Array.from({ length: 256 }, (_, i) => ({
    turn: 1,
    sequence: i + 1,
    outcome: "deny",
  }));
  assert.deepEqual(readHookJournal(journal, 1), {
    version: 1,
    status: "observed",
    events,
  });
  assert.throws(() => reserveHookEvent(journal, 1), /workspace hook journal/);
  assert.equal(hookJournalFaulted({ ...journal }), true);
  assert.deepEqual(readHookJournal({ ...journal }, 1), {
    version: 1,
    status: "error",
    events,
  });
});

test("reconciliation excludes damaged, foreign or mismatched records and retains good neighbors", async (t) => {
  const journal = await completedAttempt(t, [1, 1, 2, 2, 2, 3, 3, 3, 3]);
  const other = await completedAttempt(t, [1, 1, 2, 2]);
  const path = (name: string) => join(journal.directory, name);
  copyFileSync(path("completed-1"), path("completed-2"));
  writeFileSync(path("reserved-3"), "corrupt");
  copyFileSync(join(other.directory, "completed-4"), path("completed-4"));
  writeFileSync(path("issued-5"), "corrupt");
  writeFileSync(
    path("completed-6"),
    JSON.stringify({
      turn: 3,
      sequence: 6,
      outcome: "deny",
      secret: "SENTINEL",
    }),
  );
  writeFileSync(path("completed-7"), Buffer.alloc(1024 * 1024));
  mkdirSync(path("extra"));
  unlinkSync(path("issued-8"));
  assert.deepEqual(readHookJournal(journal, 3), {
    version: 1,
    status: "error",
    events: [
      { turn: 1, sequence: 1, outcome: "deny" },
      { turn: 3, sequence: 9, outcome: "deny" },
    ],
  });
});

test("only one-based turns in order and within the started turns are accepted", async (t) => {
  const journal = await completedAttempt(t, [1, 3, 2, 4]);
  assert.deepEqual(readHookJournal(journal, 3), {
    version: 1,
    status: "error",
    events: [
      { turn: 1, sequence: 1, outcome: "deny" },
      { turn: 3, sequence: 2, outcome: "deny" },
    ],
  });
  for (const value of [0, -1, 1.5, NaN, Infinity]) {
    const invalid = await completedAttempt(t, []);
    assert.throws(
      () => reserveHookEvent(invalid, value),
      /workspace hook journal/,
    );
    assert.equal(hookJournalFaulted(invalid), true);
  }
});

test("failed creation or reservation never reuses the private directory or leaks paths", async (t) => {
  const journal = await completedAttempt(t, []);
  const failure = { message: "workspace hook journal failure" };
  assert.throws(() => createHookJournal(journal.directory), failure);
  mkdirSync(join(journal.directory, "reserved-1"));
  assert.throws(() => reserveHookEvent(journal, 1), failure);
  assert.equal(hookJournalFaulted(journal), true);
  assert.deepEqual(readHookJournal(journal, 1), {
    version: 1,
    status: "error",
    events: [],
  });
});

test("a replaced directory cannot redirect observations or the fault marker", async (t) => {
  const journal = await completedAttempt(t, [1]);
  const directory = journal.directory + "-original";
  renameSync(journal.directory, directory);
  symlinkSync(
    directory,
    journal.directory,
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.equal(hookJournalFaulted(journal), true);
  assert.throws(() => reserveHookEvent(journal, 1), /workspace hook journal/);
  assert.deepEqual(readHookJournal(journal, 1), {
    version: 1,
    status: "error",
    events: [],
  });
  assert.equal(hookJournalFaulted({ ...journal, directory }), false);
});

test("a reservation cannot complete another attempt's matching slot", async (t) => {
  const first = await completedAttempt(t, []);
  const second = await completedAttempt(t, []);
  const slot = reserveHookEvent(first, 1);
  reserveHookEvent(second, 1);
  await assert.rejects(settleHookEvent(second, slot, "deny"), {
    message: "workspace hook journal failure",
  });
  assert.equal(hookJournalFaulted(second), true);
  assert.deepEqual(readHookJournal(second, 1), {
    version: 1,
    status: "error",
    events: [],
  });
  await settleHookEvent(first, slot, "no_objection");
  assert.equal(readHookJournal(first, 1).status, "observed");
});

test("a verified error is terminal even if a healthy marker reappears", async (t) => {
  const journal = await completedAttempt(t, []);
  await settleHookEvent(journal, reserveHookEvent(journal, 1), "error");
  writeFileSync(join(journal.directory, "healthy"), journal.id);
  assert.deepEqual(readHookJournal(journal, 1), {
    version: 1,
    status: "error",
    events: [{ turn: 1, sequence: 1, outcome: "error" }],
  });
});

test("an unexpected entry or a full gap invalidates otherwise clean evidence", async (t) => {
  const journal = await completedAttempt(t, [1, 1]);
  const extra = join(journal.directory, "completed-01");
  writeFileSync(extra, "");
  assert.equal(readHookJournal(journal, 1).status, "error");
  unlinkSync(extra);
  for (const kind of ["issued", "reserved", "completed"])
    unlinkSync(join(journal.directory, kind + "-1"));
  assert.deepEqual(readHookJournal(journal, 1), {
    version: 1,
    status: "error",
    events: [{ turn: 1, sequence: 2, outcome: "deny" }],
  });
});

test("a stale attempt cannot consume the replacement journal's healthy marker", async (t) => {
  const journal = await completedAttempt(t, []);
  renameSync(journal.directory, journal.directory + "-old");
  const next = createHookJournal(journal.directory);
  assert.equal(hookJournalFaulted(journal), true);
  assert.throws(() => faultHookJournal(journal), /workspace hook journal/);
  assert.equal(hookJournalFaulted(next), false);
});

test("a lost sole or final triple cannot look clean or release an issued number", async (t) => {
  for (const turns of [[1], [1, 2]]) {
    const journal = await completedAttempt(t, turns);
    for (const kind of ["issued", "reserved", "completed"])
      unlinkSync(join(journal.directory, kind + "-" + turns.length));
    const expected = {
      version: 1,
      status: "error",
      events:
        turns.length === 1 ? [] : [{ turn: 1, sequence: 1, outcome: "deny" }],
    };
    assert.deepEqual(readHookJournal(journal, 2), expected);
    assert.throws(
      () => reserveHookEvent({ ...journal }, 2),
      /workspace hook journal/,
    );
    assert.equal(hookJournalFaulted(journal), true);
    assert.equal(
      existsSync(join(journal.directory, "issued-" + turns.length)),
      false,
    );
    assert.deepEqual(readHookJournal(journal, 2), expected);
  }
});

test("directory entries beyond the 3 * 256 + 2 scan cap mark the journal faulty", async (t) => {
  const journal = await completedAttempt(t, []);
  for (let i = 0; i < 3 * 256 + 4; i++)
    writeFileSync(join(journal.directory, `extra-${i}`), "");
  assert.equal(readHookJournal(journal, 1).status, "error");
});
