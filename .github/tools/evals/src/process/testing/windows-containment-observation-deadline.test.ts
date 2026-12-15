import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { compileFunction } from "node:vm";
import { deflateRawSync } from "node:zlib";
import { types } from "node:util";
import { escapeWindowsArg } from "../resolve.ts";
import {
  ContainmentFrameError,
  ContainmentFrames,
} from "./windows-containment-framing.ts";
import {
  parseContainmentJson,
  serializeOwnJson,
  validateInboundFrame,
} from "./windows-containment-json.ts";
import type {
  WindowsContainmentControl,
  WindowsContainmentResult,
  WindowsContainmentSpec,
} from "./windows-containment.ts";

// Only imports and the module URL are rebound. The function body, guards, queues,
// framing and JSON validation execute verbatim from the candidate on disk.
const sourceUrl = new URL("./windows-containment.ts", import.meta.url);
const body = stripTypeScriptTypes(readFileSync(sourceUrl, "utf8"), {
  mode: "strip",
})
  .replace(/^import\s[\s\S]*?;\s*$/gm, "")
  .replace("export async function", "async function")
  .replaceAll("import.meta.url", JSON.stringify(sourceUrl.href));
type Spec = WindowsContainmentSpec & { observationTimeoutMs?: number };
type Row = { at: number; op: string; waitMs?: number };
type Settings = {
  readyAt?: number;
  configAt?: number;
  snapshotAt?: number;
  cleanupDelay?: number;
  noCleanup?: boolean;
  noClose?: boolean;
  pendingWrite?: boolean;
};

function harness(settings: Settings = {}) {
  let now = 0,
    allocated = 0,
    sequence = 0;
  const trace: Row[] = [];
  const timers = new Map<number, { at: number; run(): void }>();
  const schedule = (run: () => void, delay = 0) => {
    const id = ++sequence;
    timers.set(id, { at: now + delay, run });
    return id;
  };
  const stdout = new EventEmitter();
  const stdin = Object.assign(new EventEmitter(), {
    writable: true,
    write(text: string, done: (error?: Error) => void) {
      const frame = JSON.parse(text);
      const payload = frame.payload;
      const op = payload?.op ?? "config";
      trace.push({
        at: now,
        op,
        ...(op === "stop" ? { waitMs: payload.waitMs } : {}),
      });
      if (op === "config") {
        schedule(done, settings.configAt ?? 0);
        schedule(
          () => emit({ kind: "ready", version: 1 }),
          settings.readyAt ?? 0,
        );
      } else if (op === "snapshot") {
        queueMicrotask(done);
        schedule(
          () =>
            emit({
              kind: "data",
              payload: {
                op: "snapshot-result",
                id: payload.id,
                members: [{ pid: 42, creationTime: "123" }],
              },
            }),
          Math.max(0, (settings.snapshotAt ?? now) - now),
        );
      } else if (op === "write") {
        if (!settings.pendingWrite) {
          queueMicrotask(done);
          queueMicrotask(() =>
            emit({
              kind: "data",
              payload: { op: "write-result", id: payload.id, ok: true },
            }),
          );
        }
      } else if (op === "stop") {
        queueMicrotask(done);
        if (!settings.noCleanup)
          schedule(
            () =>
              emit({ kind: "data", payload: { op: "cleanup", empty: true } }),
            settings.cleanupDelay ?? 0,
          );
      }
      return true;
    },
  });
  const child = Object.assign(new EventEmitter(), {
    stdout,
    stdin,
    stderr: { resume() {} },
    exitCode: null,
    signalCode: null,
    kill() {
      trace.push({ at: now, op: "kill-helper" });
      if (!settings.noClose) queueMicrotask(() => child.emit("close"));
      return true;
    },
  });
  const emit = (frame: unknown) =>
    stdout.emit("data", Buffer.from(JSON.stringify(frame) + "\n"));
  const run = compileFunction(body + "\nreturn withWindowsContainment;", [
    "spawn",
    "readFileSync",
    "performance",
    "deflateRawSync",
    "types",
    "escapeWindowsArg",
    "ContainmentFrameError",
    "ContainmentFrames",
    "parseContainmentJson",
    "serializeOwnJson",
    "validateInboundFrame",
    "process",
    "setTimeout",
    "clearTimeout",
  ])(
    () => {
      allocated++;
      return child;
    },
    () => Buffer.from("fixed native substitute"),
    { now: () => now },
    deflateRawSync,
    types,
    escapeWindowsArg,
    ContainmentFrameError,
    ContainmentFrames,
    parseContainmentJson,
    serializeOwnJson,
    validateInboundFrame,
    { platform: "win32", env: {} },
    schedule,
    (id: number) => timers.delete(id),
  ) as (
    s: Spec,
    observe: (c: WindowsContainmentControl) => string | Promise<string>,
  ) => Promise<WindowsContainmentResult>;
  return {
    trace,
    get now() {
      return now;
    },
    get allocated() {
      return allocated;
    },
    jump(value: number) {
      now = value;
    },
    worker(payload: unknown) {
      emit({
        kind: "data",
        payload: {
          op: "bytes",
          value: Buffer.from(
            JSON.stringify({ kind: "data", payload }) + "\n",
          ).toString("base64"),
        },
      });
    },
    async execute(
      observe: (c: WindowsContainmentControl) => string | Promise<string>,
      option: number | null = 1000,
      timeoutMs = 5000,
    ) {
      let settled = false;
      const promise = run(
        {
          command: "fixed.exe",
          args: [],
          cwd: "C:\\fixed",
          env: {},
          timeoutMs,
          ...(option === null ? {} : { observationTimeoutMs: option }),
        },
        observe,
      );
      void promise.then(() => {
        settled = true;
      });
      for (let steps = 0; steps < 100 && !settled; steps++) {
        for (let micro = 0; micro < 60; micro++) await Promise.resolve();
        if (settled) break;
        const next = [...timers].sort(
          (a, b) => a[1].at - b[1].at || a[0] - b[0],
        )[0];
        assert.ok(next, "actual function stranded without a bounded wait");
        timers.delete(next[0]);
        now = Math.max(now, next[1].at);
        next[1].run();
      }
      assert.equal(settled, true, "no second unbounded wait");
      console.info(JSON.stringify({ trace, end: now, result: await promise }));
      return promise;
    },
  };
}
const deadline = (value: { code: string } | undefined) =>
  assert.equal(value?.code, "DEADLINE_EXCEEDED");
function stopAt(h: ReturnType<typeof harness>, at: number) {
  const stop = h.trace.find((row) => row.op === "stop");
  assert.deepEqual(stop, { at, op: "stop", waitMs: 5000 - at });
  assert.equal(h.trace.filter((row) => row.op === "stop").length, 1);
  assert.ok(
    h.trace
      .filter((row) => row.op !== "stop" && row.op !== "kill-helper")
      .every((row) => row.at < 1000),
  );
}

test("omitted option preserves legacy success and validation", async () => {
  const h = harness({ readyAt: 1400 });
  const result = await h.execute(() => '{"prior":true}', null);
  assert.deepEqual(result.observation, { prior: true });
  assert.equal(result.survivors?.[0]?.creationTime, "123");
  assert.equal(result.cleanup.confirmedEmpty, true);
  assert.deepEqual(
    h.trace.map((row) => row.op),
    ["config", "snapshot", "stop", "kill-helper"],
  );
  const invalid = harness();
  assert.equal(
    (await invalid.execute(() => "{}", null, 0)).startupError?.code,
    "INVALID_SPEC",
  );
  assert.equal(invalid.allocated, 0);
});
for (const value of [NaN, Infinity, -Infinity, 0, -1, 5000, 5001]) {
  test(`invalid observationTimeoutMs ${String(value)} rejects before allocation`, async () => {
    const h = harness();
    const result = await h.execute(() => "{}", value);
    assert.equal(result.startupError?.code, "INVALID_SPEC");
    assert.equal(h.allocated, 0);
    assert.deepEqual(h.trace, []);
    assert.equal(result.cleanup.confirmedEmpty, true);
  });
}
test("configuration write obeys observation cutoff", async () => {
  const h = harness({ configAt: 1500 });
  let invoked = false;
  const result = await h.execute(() => {
    invoked = true;
    return "{}";
  });
  deadline(result.startupError);
  assert.equal(invoked, false);
  stopAt(h, 1000);
});
test("delayed startup uses entry clock and never invokes observer", async () => {
  const h = harness({ readyAt: 1400 });
  let invoked = false;
  const result = await h.execute(() => {
    invoked = true;
    return "{}";
  });
  deadline(result.startupError);
  assert.equal(invoked, false);
  assert.ok(!h.trace.some((row) => row.op === "snapshot"));
});
for (const phase of ["configuration", "readiness"] as const) {
  test(`expiry before observer invocation rejects already-resolved ${phase}`, async () => {
    const h = harness(
      phase === "configuration" ? { configAt: 1000 } : { readyAt: 1000 },
    );
    let invoked = false;
    const result = await h.execute(() => {
      invoked = true;
      return "{}";
    });
    assert.equal(
      invoked,
      false,
      "observer must never be dispatched after entry-clock cutoff",
    );
    deadline(result.startupError);
    assert.ok(!h.trace.some((row) => row.op === "snapshot"));
  });
}
test("already-resolved automatic snapshot cannot succeed at phase expiry", async () => {
  const h = harness({ snapshotAt: 1000 });
  const result = await h.execute(() => '{"prior":true}');
  assert.deepEqual(result.observation, { prior: true });
  deadline(result.snapshotError);
  assert.equal(result.survivors, undefined);
  stopAt(h, 1000);
});
test("never-settling observer leaves reserve for confirmed cleanup", async () => {
  const h = harness({ cleanupDelay: 700 });
  const result = await h.execute(() => new Promise(() => {}));
  stopAt(h, 1000);
  deadline(result.observationError);
  deadline(result.snapshotError);
  assert.equal(result.survivors, undefined);
  stopAt(h, 1000);
  assert.equal(result.cleanup.confirmedEmpty, true);
  assert.equal(h.now, 1700);
});
test("automatic snapshot delay retains earlier observation and reserves cleanup", async () => {
  const h = harness({ snapshotAt: 3000, cleanupDelay: 700 });
  const result = await h.execute(() => '{"prior":true}');
  assert.deepEqual(result.observation, { prior: true });
  stopAt(h, 1000);
  deadline(result.snapshotError);
  assert.equal(result.survivors, undefined);
  stopAt(h, 1000);
  assert.equal(result.cleanup.confirmedEmpty, true);
});
for (const asyncReturn of [false, true]) {
  test(`expired ${asyncReturn ? "resolved promise" : "synchronous return"} cannot become success or dispatch automatic snapshot`, async () => {
    const h = harness();
    const result = await h.execute(() => {
      h.jump(1001);
      return asyncReturn ? Promise.resolve('{"late":true}') : '{"late":true}';
    });
    deadline(result.observationError);
    deadline(result.snapshotError);
    assert.equal(result.observation, undefined);
    assert.equal(result.survivors, undefined);
    assert.deepEqual(
      h.trace.map((row) => row.op),
      ["config", "stop", "kill-helper"],
    );
    stopAt(h, 1001);
  });
}
for (const operation of [
  "nextFrame",
  "waitForIngress",
  "snapshot",
  "send",
  "outboundBarrier",
  "waitForOutboundBarrier",
] as const) {
  test(`pending ${operation} and queues stop at cutoff`, async () => {
    const h = harness({ pendingWrite: true, snapshotAt: 3000 });
    const result = await h.execute(async (c) => {
      if (operation === "waitForIngress") await c.waitForIngress(0);
      else if (operation === "send") await c.send('{"value":1}');
      else if (operation === "outboundBarrier") {
        const gate = c.holdNextUserWrite();
        void c.send('{"value":1}').catch(() => {});
        await gate.entered;
        const queued = c.send('{"value":2}');
        void queued.catch(() => {});
        await c.outboundBarrier();
      } else await c[operation]();
      return '{"late":true}';
    });
    deadline(result.observationError);
    deadline(result.snapshotError);
    assert.equal(result.observation, undefined);
    stopAt(h, 1000);
    assert.equal(result.cleanup.confirmedEmpty, true);
    assert.equal(
      h.trace.filter((row) => row.op === "snapshot").length,
      operation === "snapshot" ? 1 : 0,
    );
    if (operation === "outboundBarrier")
      assert.ok(!h.trace.some((row) => row.op === "write"));
  });
}
test("buffered control completions and dispatch cannot succeed after expiry", async () => {
  const h = harness();
  const result = await h.execute(async (c) => {
    h.worker({ retained: true });
    h.jump(1001);
    await assert.rejects(c.nextFrame(), { code: "DEADLINE_EXCEEDED" });
    await assert.rejects(c.waitForIngress(0), { code: "DEADLINE_EXCEEDED" });
    await assert.rejects(c.snapshot(), { code: "DEADLINE_EXCEEDED" });
    await assert.rejects(c.send('{"value":1}'), { code: "DEADLINE_EXCEEDED" });
    return "{}";
  });
  deadline(result.observationError);
  deadline(result.snapshotError);
  assert.ok(
    !h.trace.some((row) => row.op === "snapshot" || row.op === "write"),
  );
});
test("late observer cannot regain controls after deactivation", async () => {
  const h = harness();
  let control!: WindowsContainmentControl;
  let finish!: (text: string) => void;
  const result = await h.execute((c) => {
    control = c;
    return new Promise<string>((resolve) => {
      finish = resolve;
    });
  });
  const before = [...h.trace];
  finish('{"late":true}');
  await Promise.resolve();
  await assert.rejects(control.send("{}"), { code: "CHANNEL_CLOSED" });
  await assert.rejects(control.snapshot(), { code: "CHANNEL_CLOSED" });
  await assert.rejects(control.nextFrame(), { code: "CHANNEL_CLOSED" });
  await assert.rejects(control.waitForIngress(0), { code: "CHANNEL_CLOSED" });
  await assert.rejects(control.outboundBarrier(), { code: "CHANNEL_CLOSED" });
  await assert.rejects(control.waitForOutboundBarrier(), {
    code: "CHANNEL_CLOSED",
  });
  assert.throws(() => control.holdNextUserWrite(), { code: "CHANNEL_CLOSED" });
  assert.deepEqual(h.trace, before);
  assert.equal(result.observation, undefined);
});
test("cleanup timeout stays unconfirmed and helper exit does not restart total budget", async () => {
  const h = harness({ noCleanup: true, noClose: true });
  const result = await h.execute(() => new Promise(() => {}));
  deadline(result.observationError);
  deadline(result.snapshotError);
  stopAt(h, 1000);
  assert.equal(h.now, 5000);
  assert.equal(result.cleanup.confirmedEmpty, false);
  assert.deepEqual(result.cleanup.errors, ["CLEANUP_UNCONFIRMED"]);
});
