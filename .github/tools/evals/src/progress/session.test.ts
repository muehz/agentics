import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

import { laneEnd, runEnd, runStart, type ProgressEvent } from "./events.ts";
import { startProgressSession } from "./session.ts";
import type { ProgressSink } from "./sink.ts";

function capture() {
  const chunks: string[] = [];
  return {
    chunks,
    write(chunk: string | Uint8Array) {
      chunks.push(String(chunk));
    },
  };
}

const start = { scenarios: ["s"], configurations: ["c"], lanes: [] };

// One log shared by the sink, `open` and the clock, so the tests see the order
// in which the session touches each of them.
function harness(
  options: {
    clock?: readonly number[];
    throwingClock?: readonly boolean[];
    throwingSink?: boolean;
  } = {},
) {
  const log: string[] = [];
  const events: ProgressEvent[] = [];
  const opened: string[] = [];
  const readings = [...(options.clock ?? [])];
  const throws = [...(options.throwingClock ?? [])];
  const sink: ProgressSink = {
    emit(event) {
      log.push(`emit ${event.event}`);
      events.push(event);
      if (options.throwingSink) throw new Error("emit failed");
    },
    close() {
      log.push("close");
      if (options.throwingSink) throw new Error("close failed");
    },
  };
  const now = (): number => {
    log.push("now");
    if (throws.shift()) throw new Error("clock failed");
    const reading = readings.shift();
    if (reading === undefined) throw new Error("clock read too often");
    return reading;
  };
  const open = (target: string | undefined): ProgressSink => {
    log.push("open");
    opened.push(target ?? "<undefined>");
    return sink;
  };
  const stderr = capture();
  return { log, events, opened, now, open, stderr };
}

function begin(
  h: ReturnType<typeof harness>,
  extra: { target?: string; directories?: string[]; startedAt?: number } = {},
) {
  return startProgressSession({
    target: extra.target ?? "progress.jsonl",
    context: { verb: "run", cwd: path.resolve("w"), stderr: h.stderr },
    directories: extra.directories ?? [],
    start,
    open: h.open,
    now: h.now,
    ...(extra.startedAt === undefined ? {} : { startedAt: extra.startedAt }),
  });
}

test("a session emits run.start on start and run.end then close on end", () => {
  const h = harness({ clock: [0, 5] });
  const session = begin(h);
  assert.deepEqual(h.log, ["open", "now", "emit run.start"]);
  assert.deepEqual(h.events, [runStart(start)]);
  session.end({ outcome: "process", exit: 1, failureKind: "spawn" });
  assert.deepEqual(h.log, [
    "open",
    "now",
    "emit run.start",
    "now",
    "emit run.end",
    "close",
  ]);
  assert.deepEqual(
    h.events[1],
    runEnd({
      outcome: "process",
      durationMs: 5,
      exit: 1,
      failureKind: "spawn",
    }),
  );
  assert.deepEqual(h.opened, ["progress.jsonl"]);
});

test("durationMs is the clock difference between start and end", () => {
  const h = harness({ clock: [10, 47.9] });
  begin(h).end({ outcome: "ok", exit: 0 });
  assert.deepEqual(
    h.events[1],
    runEnd({ outcome: "ok", durationMs: 37, exit: 0 }),
  );
  assert.equal((h.events[1] as { durationMs: number }).durationMs, 37);
});

test("a second end emits nothing and closes nothing", () => {
  const h = harness({ clock: [0, 1] });
  const session = begin(h);
  session.end({ outcome: "ok", exit: 0 });
  const before = [...h.log];
  session.end({ outcome: "grader", exit: 2 });
  assert.deepEqual(h.log, before);
});

test("streaming is true for any non-empty target, even an overlapping one", () => {
  const plain = harness({ clock: [0] });
  assert.equal(begin(plain).streaming, true);
  const dash = harness({ clock: [0] });
  assert.equal(begin(dash, { target: "-" }).streaming, true);

  const h = harness({ clock: [0, 1] });
  const out = path.join(path.resolve("w"), "out");
  const session = begin(h, {
    target: path.join(out, "progress.jsonl"),
    directories: [out],
  });
  assert.equal(session.streaming, true);
  assert.deepEqual(h.opened, []);
  assert.deepEqual(h.stderr.chunks, [
    "evals run: progress: file is one of the run's directories, inside one, or above one\n",
  ]);
  session.end({ outcome: "ok", exit: 0 });
  assert.deepEqual(h.events, []);
});

test("an empty target is not streaming and its sink touches nothing", () => {
  const h = harness({ clock: [0] });
  const session = begin(h, { target: "" });
  assert.equal(session.streaming, false);
  assert.deepEqual(h.opened, [""]);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentics-session-"));
  const stderr = capture();
  const real = startProgressSession({
    target: "",
    context: { verb: "run", cwd: dir, stderr },
    directories: [dir],
    start,
  });
  assert.equal(real.streaming, false);
  real.emit(runEnd({ outcome: "ok", durationMs: 0, exit: 0 }));
  real.end({ outcome: "ok", exit: 0 });
  assert.deepEqual(stderr.chunks, []);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("a sink whose emit and close throw never throws into the caller", () => {
  const h = harness({ clock: [0, 1], throwingSink: true });
  const session = begin(h);
  session.emit(runEnd({ outcome: "ok", durationMs: 0, exit: 0 }));
  session.end({ outcome: "ok", exit: 0 });
  assert.deepEqual(
    h.log.filter((entry) => entry !== "now"),
    ["open", "emit run.start", "emit run.end", "emit run.end", "close"],
  );
});

test("a mid-run emit reaches the sink and never throws", () => {
  const event = laneEnd({
    scenario: "s",
    configuration: "c",
    lane: "claude",
    model: "m",
    outcome: "ok",
    durationMs: 3,
  });
  const h = harness({ clock: [0] });
  const { emit } = begin(h);
  emit(event);
  assert.deepEqual(h.events, [runStart(start), event]);

  const failing = harness({ clock: [0], throwingSink: true });
  const session = begin(failing);
  assert.doesNotThrow(() => session.emit(event));
  assert.deepEqual(failing.events, [runStart(start), event]);
});

test("the clock is read once at start and once at end", () => {
  const h = harness({ clock: [0, 1] });
  const session = begin(h);
  session.emit(runEnd({ outcome: "ok", durationMs: 0, exit: 0 }));
  session.end({ outcome: "ok", exit: 0 });
  session.end({ outcome: "ok", exit: 0 });
  assert.equal(h.log.filter((entry) => entry === "now").length, 2);
});

test("a clock that throws at start propagates and emits nothing", () => {
  const h = harness({ throwingClock: [true] });
  assert.throws(() => begin(h), /clock failed/);
  assert.deepEqual(h.log, ["open", "now"]);
  assert.deepEqual(h.events, []);
});

test("a clock that throws at end propagates before run.end and leaves the sink open", () => {
  const h = harness({ clock: [0], throwingClock: [false, true] });
  const session = begin(h);
  assert.throws(() => session.end({ outcome: "ok", exit: 0 }), /clock failed/);
  assert.deepEqual(h.log, ["open", "now", "emit run.start", "now"]);
  session.end({ outcome: "ok", exit: 0 });
  assert.deepEqual(h.log, ["open", "now", "emit run.start", "now"]);
});

test("a given startedAt replaces the start reading", () => {
  const h = harness({ clock: [50] });
  const session = begin(h, { startedAt: 20 });
  assert.deepEqual(h.log, ["open", "emit run.start"]);
  session.end({ outcome: "ok", exit: 0 });
  assert.deepEqual(
    h.events[1],
    runEnd({ outcome: "ok", durationMs: 30, exit: 0 }),
  );
  assert.equal(h.log.filter((entry) => entry === "now").length, 1);
});

test("without startedAt the start reading is taken when the session opens", () => {
  const h = harness({ clock: [10, 25] });
  const session = begin(h);
  assert.deepEqual(h.log, ["open", "now", "emit run.start"]);
  session.end({ outcome: "ok", exit: 0 });
  assert.deepEqual(
    h.events[1],
    runEnd({ outcome: "ok", durationMs: 15, exit: 0 }),
  );
});
