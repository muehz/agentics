import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { startManaged } from "./managed.ts";
import type { PosixNative } from "./posix-native.ts";
import { posixOwnershipSource } from "./testing/posix-ownership-source.ts";
import type { ManagedSpec, PlatformAdapter } from "./types.ts";

function specification(): ManagedSpec {
  return {
    command: "fake-native-target",
    args: [],
    cwd: "/fake-working-directory",
    env: {},
    stdout: { file: 17 },
    stderr: { file: 18 },
    timeoutMs: 100,
    cleanupTimeoutMs: 30,
  };
}

test("negative: exit decoding failure retains owned group cleanup", async () => {
  const original = new Error(
    "waitid identified the child but exit decoding failed",
  );
  const fixture = await posixOwnershipSource(original);
  try {
    const child = await fixture.adapter.launch(specification(), {
      stdout: 17,
      stderr: 18,
    });
    await assert.rejects(child.exit, (error) => error === original);
    const first = child.killTree();
    const second = child.killTree();
    assert.equal(first, second, "cleanup was not memoized");
    const outcomes = await Promise.allSettled([first, second]);
    assert.deepEqual(
      fixture.calls.signals,
      [101],
      "non-identity observation failure abandoned the owned process group",
    );
    assert.deepEqual(
      fixture.calls.reaps,
      [101],
      "non-identity observation failure abandoned the exact child reap",
    );
    for (const outcome of outcomes)
      if (outcome.status === "rejected")
        assert.equal(
          outcome.reason,
          original,
          "cleanup replaced the original observation error",
        );
    await child.killTree().catch((error: unknown) => {
      assert.equal(error, original);
    });
    assert.deepEqual(fixture.calls.signals, [101]);
    assert.deepEqual(fixture.calls.reaps, [101]);
  } finally {
    fixture.dispose();
  }
});

test("ECHILD identity loss permanently revokes group signaling", async () => {
  const fixture = await posixOwnershipSource("identity");
  try {
    const child = await fixture.adapter.launch(specification(), {
      stdout: 17,
      stderr: 18,
    });
    await assert.rejects(child.exit, (error) => error === fixture.error);
    const first = child.killTree();
    const second = child.killTree();
    assert.equal(first, second);
    await assert.rejects(first, (error) => error === fixture.error);
    await assert.rejects(second, (error) => error === fixture.error);
    assert.deepEqual(
      fixture.calls.signals,
      [],
      "identity loss authorized a potentially reused process group",
    );
    assert.deepEqual(fixture.calls.reaps, []);
  } finally {
    fixture.dispose();
  }
});

async function cleanupFixture(native: Partial<PosixNative>) {
  const directory = mkdtempSync(join(tmpdir(), "agentics-posix-cleanup-"));
  const dispose = () => rmSync(directory, { recursive: true, force: true });
  try {
    const source = readFileSync(new URL("./posix.ts", import.meta.url), "utf8");
    writeFileSync(
      join(directory, "adapter.mts"),
      source
        .replace('from "./posix-native.ts"', 'from "./native.mts"')
        .replace('from "node:perf_hooks"', 'from "./native.mts"')
        .replace('from "node:timers/promises"', 'from "./native.mts"'),
    );
    writeFileSync(
      join(directory, "native.mts"),
      `export class PosixProcessError extends Error {}
export class PosixProcessIdentityError extends Error {}
export const clock = { now: 100, delays: [] };
export const performance = { now: () => clock.now };
export const setTimeout = async (ms) => {
  clock.delays.push(ms);
  if (clock.pause) await clock.pause;
  clock.now += ms;
};
let configured;
export function configure(value) { configured = value; }
export function posixNative() { return configured; }
`,
    );
    const fake = await import(
      pathToFileURL(join(directory, "native.mts")).href
    );
    const exit = { exitCode: 23, signal: null };
    fake.configure({
      aggregateCleanupFailures: true,
      interrupted: 4,
      spawnFiles: () => ({ pid: 101, setupErrors: [] }),
      observe: () => exit,
      signalGroup() {},
      reap: () => exit,
      ...native,
    });
    const loaded: { posixAdapter: PlatformAdapter } = await import(
      pathToFileURL(join(directory, "adapter.mts")).href
    );
    return {
      adapter: loaded.posixAdapter,
      clock: fake.clock as {
        now: number;
        delays: number[];
        pause?: Promise<void>;
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

function assertCleanupCauses(error: unknown, expected: readonly Error[]) {
  assert.ok(
    error instanceof AggregateError,
    "all cleanup causes must be retained",
  );
  assert.equal(error.errors.length, expected.length);
  for (const [index, cause] of expected.entries()) {
    assert.equal(error.errors[index], cause);
  }
}

test("posix cleanup aggregation: signal and classification failures survive reap and release", async () => {
  const signal = Object.assign(new Error("signal denied"), { code: "EPERM" });
  const classification = new Error("classification failed");
  const calls: string[] = [];
  const fixture = await cleanupFixture({
    signalGroup() {
      calls.push("signal");
      throw signal;
    },
    async classifyGroupSignal(failure) {
      calls.push("classify");
      assert.equal(failure, signal);
      throw classification;
    },
    reap() {
      calls.push("reap");
      return { exitCode: 23, signal: null };
    },
    closeObserver() {
      calls.push("close");
    },
  });
  try {
    fixture.clock.now = performance.now();
    const result = await startManaged(specification(), fixture.adapter).wait();
    assert.equal(result.exitCode, 23);
    assert.equal(result.errorCauses?.length, 1);
    assertCleanupCauses(result.errorCauses[0], [signal, classification]);
    assert.deepEqual(calls, ["signal", "classify", "reap", "close"]);
  } finally {
    fixture.dispose();
  }
});

test("posix cleanup aggregation: a failed reap still attempts observer release", async () => {
  const signal = new Error("signal denied");
  const reap = new Error("waitpid failed");
  const close = new Error("observer close failed");
  const calls: string[] = [];
  const fixture = await cleanupFixture({
    signalGroup() {
      calls.push("signal");
      throw signal;
    },
    reap() {
      calls.push("reap");
      throw reap;
    },
    closeObserver() {
      calls.push("close");
      throw close;
    },
  });
  try {
    fixture.clock.now = performance.now();
    const result = await startManaged(specification(), fixture.adapter).wait();
    assert.equal(result.exitCode, 23);
    assert.equal(result.errorCauses?.length, 1);
    assertCleanupCauses(result.errorCauses[0], [signal, reap, close]);
    assert.deepEqual(calls, ["signal", "reap", "close"]);
  } finally {
    fixture.dispose();
  }
});

test("posix cleanup aggregation: a signal failure is reported before the controller deadline while reap is pending", async () => {
  const signal = new Error("signal failed while reap was pending");
  const close = new Error("observer release failed");
  const early: unknown[] = [];
  let reapPending = true;
  let release!: () => void;
  const fixture = await cleanupFixture({
    signalGroup() {
      throw signal;
    },
    reap() {
      if (!reapPending) return { exitCode: 23, signal: null };
    },
    closeObserver() {
      throw close;
    },
  });
  const context = {
    naturalExit: false,
    deadlineMs: 106,
    reportEarlyFailure: (error: unknown) => early.push(error),
  };
  fixture.clock.pause = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    const child = await fixture.adapter.launch(specification(), {
      stdout: 17,
      stderr: 18,
    });
    const cleanup = child.killTree(context);
    try {
      assert.deepEqual(fixture.clock.delays, [6]);
      assert.deepEqual(early, [signal]);
      assert.equal(fixture.clock.now, 100);
    } finally {
      reapPending = false;
      release();
      await assert.rejects(cleanup, (error) => {
        assertCleanupCauses(error, [signal, close]);
        return true;
      });
    }
    assert.deepEqual(early, [signal, close]);
  } finally {
    fixture.dispose();
  }
});

test("posix cleanup aggregation: rejected startup reports known failures before waiting for reap", async () => {
  const setup = new Error("startup setup failed");
  const signal = new Error("startup cleanup signal failed");
  const early: unknown[] = [];
  let reapPending = true;
  let release!: () => void;
  const fixture = await cleanupFixture({
    spawnFiles: () => ({ pid: 101, setupErrors: [setup] }),
    signalGroup() {
      throw signal;
    },
    reap() {
      if (!reapPending) return { exitCode: 23, signal: null };
    },
  });
  const context = {
    naturalExit: false,
    deadlineMs: 106,
    reportEarlyFailure: (error: unknown) => early.push(error),
  };
  fixture.clock.pause = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    const launching = fixture.adapter.launch(
      specification(),
      { stdout: 17, stderr: 18 },
      undefined,
      () => context,
    );
    try {
      assert.deepEqual(fixture.clock.delays, [6]);
      assert.deepEqual(early, [setup, signal]);
    } finally {
      reapPending = false;
      release();
      await assert.rejects(launching, (error) => {
        assertCleanupCauses(error, [setup, signal]);
        return true;
      });
    }
    assert.deepEqual(early, [setup, signal]);
  } finally {
    fixture.dispose();
  }
});

test("posix cleanup aggregation: the controller retains a signal failure when its deadline wins", async () => {
  const signal = new Error("signal failed before the controller deadline");
  let reapPending = true;
  let release!: () => void;
  let observerReleased!: () => void;
  const closed = new Promise<void>((resolve) => {
    observerReleased = resolve;
  });
  const fixture = await cleanupFixture({
    signalGroup() {
      throw signal;
    },
    reap() {
      if (!reapPending) return { exitCode: 23, signal: null };
    },
    closeObserver: observerReleased,
  });
  fixture.clock.pause = new Promise<void>((resolve) => {
    release = resolve;
  });
  fixture.clock.now = performance.now();
  const command = startManaged(specification(), fixture.adapter);
  try {
    const result = await command.wait();
    assert.equal(result.exitCode, 23);
    assert.equal(result.cleanupTimedOut, true);
    assert.equal(result.errorCauses?.[0], signal);
    assert.deepEqual(result.errors, [
      signal.message,
      "managed process cleanup timed out",
    ]);
    assert.equal(fixture.clock.delays.length, 1);
    reapPending = false;
    release();
    await closed;
    assert.equal(await command.wait(), result);
  } finally {
    reapPending = false;
    release();
    await closed;
    fixture.dispose();
  }
});

test("posix cleanup aggregation: a cleanup observation failure survives an earlier natural exit", async () => {
  const observation = new Error("cleanup waitid failed");
  const terminal = { exitCode: 23, signal: null };
  const calls: string[] = [];
  const fixture = await cleanupFixture({
    observe() {
      calls.push("observe");
      if (calls.length === 1) return terminal;
      throw observation;
    },
    signalGroup() {
      calls.push("signal");
    },
    reap() {
      calls.push("reap");
      return terminal;
    },
    closeObserver() {
      calls.push("close");
    },
  });
  try {
    fixture.clock.now = performance.now();
    const result = await startManaged(specification(), fixture.adapter).wait();
    assert.equal(result.exitCode, 23);
    assert.equal(result.errorCauses?.length, 1);
    assert.equal(result.errorCauses[0], observation);
    assert.deepEqual(calls, [
      "observe",
      "observe",
      "signal",
      "observe",
      "reap",
      "close",
    ]);
  } finally {
    fixture.dispose();
  }
});

test("posix cleanup aggregation: rejected startup reports its private observation failure", async () => {
  const setup = new Error("spawn setup failed after acquiring the child");
  const observation = new Error("startup waitid failed");
  const terminal = { exitCode: 23, signal: null };
  const calls: string[] = [];
  const fixture = await cleanupFixture({
    spawnFiles: () => ({ pid: 101, setupErrors: [setup] }),
    observe() {
      calls.push("observe");
      if (calls.length === 1) throw observation;
      return terminal;
    },
    signalGroup() {
      calls.push("signal");
    },
    reap() {
      calls.push("reap");
      return terminal;
    },
    closeObserver() {
      calls.push("close");
    },
  });
  try {
    await assert.rejects(
      fixture.adapter.launch(specification(), { stdout: 17, stderr: 18 }),
      (error) => {
        assertCleanupCauses(error, [setup, observation]);
        return true;
      },
    );
    assert.deepEqual(calls, [
      "observe",
      "observe",
      "signal",
      "observe",
      "reap",
      "close",
    ]);
  } finally {
    fixture.dispose();
  }
});

test("posix cleanup aggregation: an observation failure already reported by exit appears once", async () => {
  const observation = new Error("waitid failed before reporting exit");
  const fixture = await cleanupFixture({
    observe() {
      throw observation;
    },
  });
  try {
    fixture.clock.now = performance.now();
    const result = await startManaged(specification(), fixture.adapter).wait();
    assert.equal(result.exitCode, null);
    assert.equal(result.errorCauses?.length, 1);
    assert.equal(result.errorCauses[0], observation);
  } finally {
    fixture.dispose();
  }
});

test("posix cleanup aggregation: an independent launch failure keeps its deadline across retries", async () => {
  const failure = new Error("spawn setup failed after acquiring the child");
  const reapTimes: number[] = [];
  const fixture = await cleanupFixture({
    spawnFiles: () => ({ pid: 101, setupErrors: [failure] }),
    signalGroup() {
      throw new Error("classification required");
    },
    async classifyGroupSignal(_error, _pid, context) {
      assert.equal(context?.deadlineMs, 130);
      fixture.clock.now += 19;
      return true;
    },
    reap() {
      reapTimes.push(fixture.clock.now);
      if (reapTimes.length === 3) return { exitCode: 23, signal: null };
    },
  });
  try {
    let contextReads = 0;
    await assert.rejects(
      fixture.adapter.launch(
        specification(),
        { stdout: 17, stderr: 18 },
        undefined,
        () => {
          contextReads++;
          return undefined;
        },
      ),
      (error) => error === failure,
    );
    assert.equal(contextReads, 1);
    assert.deepEqual(reapTimes, [119, 129, 130]);
    assert.deepEqual(fixture.clock.delays, [10, 1]);
  } finally {
    fixture.dispose();
  }
});

test("posix cleanup aggregation: rejected startup spends only the shared controller deadline", async () => {
  const failure = new Error("spawn setup failed after acquiring the child");
  const context = { naturalExit: false, deadlineMs: 106 };
  const fixture = await cleanupFixture({
    spawnFiles: () => ({ pid: 101, setupErrors: [failure] }),
    signalGroup() {
      throw new Error("classification required");
    },
    async classifyGroupSignal(_error, _pid, currentContext) {
      assert.equal(currentContext, context);
      return true;
    },
    reap() {
      if (fixture.clock.now > 100) return { exitCode: 23, signal: null };
    },
  });
  try {
    await assert.rejects(
      fixture.adapter.launch(
        specification(),
        { stdout: 17, stderr: 18 },
        undefined,
        () => context,
      ),
      (error) => error === failure,
    );
    assert.deepEqual(fixture.clock.delays, [6]);
  } finally {
    fixture.dispose();
  }
});
