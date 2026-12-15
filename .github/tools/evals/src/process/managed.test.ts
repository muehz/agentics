import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import {
  setImmediate as nextTurn,
  setTimeout as delay,
} from "node:timers/promises";
import { test } from "node:test";
import { startManaged } from "./managed.ts";
import type {
  ManagedChild,
  ManagedCleanupContext,
  ManagedExit,
  ManagedResult,
  ManagedSpec,
  ManagedStdio,
  PlatformAdapter,
} from "./types.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function specification(overrides: Partial<ManagedSpec> = {}): ManagedSpec {
  return {
    command: "fake-command",
    args: ["literal argument"],
    cwd: "/fake-working-directory",
    env: { ONLY: "supplied" },
    stdout: { file: 17 },
    stderr: { file: 18 },
    timeoutMs: 500,
    cleanupTimeoutMs: 80,
    ...overrides,
  };
}

function fake() {
  const exit = deferred<ManagedExit>();
  let kills = 0;
  let launches = 0;
  let cleanup = async () => {};
  let received: { spec: ManagedSpec; stdio: ManagedStdio } | undefined;
  const child: ManagedChild = {
    pid: 101,
    launcherPid: 102,
    targetPid: 103,
    exit: exit.promise,
    killTree: async () => {
      kills++;
      await cleanup();
    },
    stdout: null,
    stderr: null,
  };
  const adapter: PlatformAdapter = {
    async launch(spec, stdio) {
      launches++;
      received = { spec, stdio };
      return child;
    },
  };
  return {
    adapter,
    child,
    exit,
    kills: () => kills,
    launches: () => launches,
    received: () => received,
    cleanup: (fn: () => Promise<void>) => {
      cleanup = fn;
    },
  };
}

test("negative: natural exit still kills the tree", async () => {
  const fixture = fake();
  const spec = specification();
  const command = startManaged(spec, fixture.adapter);
  fixture.exit.resolve({ exitCode: 0, signal: null });
  const result = await command.wait();
  assert.equal(fixture.kills(), 1, "killTree was not called after leader exit");
  assert.equal(fixture.launches(), 1);
  assert.equal(fixture.received()?.spec, spec);
  assert.deepEqual(fixture.received()?.stdio, { stdout: 17, stderr: 18 });
  assert.equal(result.exitCode, 0);
  assert.equal(result.signal, null);
  assert.equal(result.launcherPid, 102);
  assert.equal(result.targetPid, 103);
  assert.equal(result.timedOut, false);
  assert.equal(result.cancelled, false);
  assert.equal(result.stopped, false);
  assert.deepEqual(result.errors, []);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.errors), true);
});

// oracle: TestWindowsProcessStateBridgePreservesRawExitError
test("nonzero natural exit and signal preserve the adapter observation", async () => {
  for (const observation of [
    { exitCode: 23, signal: null },
    { exitCode: null, signal: "SIGTERM" as const },
  ]) {
    const fixture = fake();
    const command = startManaged(specification(), fixture.adapter);
    fixture.exit.resolve(observation);
    const result = await command.wait();
    assert.equal(result.exitCode, observation.exitCode);
    assert.equal(result.signal, observation.signal);
    assert.deepEqual(result.errors, []);
    assert.equal(fixture.kills(), 1);
  }
});

test("negative: timeout cleans up and bounds an exit that never settles", async () => {
  const fixture = fake();
  const start = performance.now();
  const result = await startManaged(
    specification({ timeoutMs: 25, cleanupTimeoutMs: 50 }),
    fixture.adapter,
  ).wait();
  assert.equal(result.timedOut, true, "timeout cause was lost");
  assert.equal(result.cancelled, false);
  assert.equal(result.cleanupTimedOut, true);
  assert.equal(fixture.kills(), 1);
  assert.ok(result.errors.some((text) => /cleanup.*timed out/i.test(text)));
  assert.ok(
    performance.now() - start < 500,
    "cleanup deadline was not bounded",
  );
});

test("negative: abort initiates tree cleanup", async () => {
  const fixture = fake();
  const abort = new AbortController();
  fixture.cleanup(async () => {
    fixture.exit.resolve({ exitCode: null, signal: "SIGKILL" });
  });
  const command = startManaged(
    specification({ signal: abort.signal }),
    fixture.adapter,
  );
  abort.abort();
  const result = await command.wait();
  assert.equal(result.cancelled, true, "abort cause was lost");
  assert.equal(result.timedOut, false);
  assert.equal(fixture.kills(), 1);
});

// oracle: TestConcurrentWaitAndStopSignalAndReapOnce
test("negative: concurrent stop and wait share one result and one cleanup", async () => {
  const fixture = fake();
  fixture.cleanup(async () => {
    fixture.exit.resolve({ exitCode: null, signal: "SIGKILL" });
  });
  const command = startManaged(specification(), fixture.adapter);
  const wait = command.wait();
  const stop = command.stop();
  assert.equal(command.wait(), wait);
  assert.equal(command.stop(), stop);
  const results = await Promise.all([
    wait,
    stop,
    command.wait(),
    command.stop(),
  ]);
  assert.equal(results[0]?.stopped, true, "stop cause was lost");
  for (const result of results) assert.equal(result, results[0]);
  assert.equal(fixture.kills(), 1, "cleanup must run exactly once");
});

// oracle: TestWaitAndStopAreIdempotentAfterCompletion
test("negative: stop after natural completion returns the same result without a second cleanup", async () => {
  const fixture = fake();
  const command = startManaged(specification(), fixture.adapter);
  fixture.exit.resolve({ exitCode: 0, signal: null });
  const waited = await command.wait();
  const stopped = await command.stop();
  assert.equal(
    stopped,
    waited,
    "stop after completion replaced the terminal result",
  );
  assert.equal(stopped.stopped, false, "late stop rewrote the natural cause");
  assert.equal(fixture.kills(), 1, "stop after completion ran cleanup again");
  assert.equal(fixture.launches(), 1, "stop after completion relaunched");
});

test("negative: stalled tree cleanup cannot stall the terminal result", async () => {
  const fixture = fake();
  fixture.cleanup(() => new Promise(() => {}));
  const start = performance.now();
  const command = startManaged(
    specification({ cleanupTimeoutMs: 40 }),
    fixture.adapter,
  );
  fixture.exit.resolve({ exitCode: 0, signal: null });
  const result = await command.wait();
  assert.equal(result.cleanupTimedOut, true, "cleanup timeout was lost");
  assert.equal(result.exitCode, 0);
  assert.equal(fixture.kills(), 1);
  assert.ok(result.errors.some((text) => /cleanup.*timed out/i.test(text)));
  assert.ok(performance.now() - start < 400);
});

test("negative: late abort joins the cause during natural-exit cleanup", async () => {
  const fixture = fake();
  const abort = new AbortController();
  const entered = deferred<void>();
  const release = deferred<void>();
  fixture.cleanup(async () => {
    entered.resolve();
    await release.promise;
  });
  const command = startManaged(
    specification({ signal: abort.signal }),
    fixture.adapter,
  );
  fixture.exit.resolve({ exitCode: 0, signal: null });
  const started = await Promise.race([
    entered.promise.then(() => true),
    command.wait().then(() => false),
  ]);
  assert.equal(started, true, "result escaped before cleanup began");
  abort.abort();
  release.resolve();
  const result = await command.wait();
  assert.equal(result.cancelled, true, "late cancellation was lost");
  assert.equal(result.timedOut, false);
  assert.equal(result.exitCode, 0);
});

test("negative: launch rejection retains the error without inventing a child", async () => {
  let launches = 0;
  const result = await startManaged(specification(), {
    async launch() {
      launches++;
      throw new Error("ENOENT: fake executable unavailable");
    },
  }).wait();
  assert.equal(launches, 1);
  assert.equal(result.exitCode, null);
  assert.equal(result.launcherPid, null);
  assert.equal(result.targetPid, null);
  assert.deepEqual(result.errors, ["ENOENT: fake executable unavailable"]);
});

test("negative: already-aborted input never launches", async () => {
  const fixture = fake();
  const abort = new AbortController();
  abort.abort();
  const result = await startManaged(
    specification({ signal: abort.signal }),
    fixture.adapter,
  ).wait();
  assert.equal(fixture.launches(), 0, "already-aborted input launched a child");
  assert.equal(result.cancelled, true);
  assert.equal(result.cleanupTimedOut, false);
});

test("negative: pending launch publishes at expiry and still cleans a late child", async () => {
  const fixture = fake();
  const launch = deferred<ManagedChild>();
  const abort = new AbortController();
  let published: ManagedResult | undefined;
  const cleaned = deferred<void>();
  const capture = new PassThrough();
  fixture.child.stdout = capture;
  let readCleanup: (() => ManagedCleanupContext | undefined) | undefined;
  let receivedCleanup: ManagedCleanupContext | undefined;
  const killTree = fixture.child.killTree;
  fixture.child.killTree = async (context) => {
    receivedCleanup = context;
    return killTree(context);
  };
  const lateFailure = new Error("late cleanup failure");
  fixture.cleanup(async () => {
    fixture.exit.resolve({ exitCode: null, signal: "SIGKILL" });
    cleaned.resolve();
    throw lateFailure;
  });
  const command = startManaged(
    specification({
      signal: abort.signal,
      cleanupTimeoutMs: 20,
      stdout: { capture: 10 },
    }),
    {
      launch: (_spec, _stdio, _signal, cleanup) => {
        readCleanup = cleanup;
        return launch.promise;
      },
    },
  );
  void command.wait().then((result) => {
    published = result;
  });
  abort.abort(new Error("caller cancellation"));
  const contextBeforeRelease = readCleanup?.();
  await delay(40);
  const beforeRelease = published;
  assert.equal(fixture.kills(), 0);
  launch.resolve(fixture.child);
  await cleaned.promise;
  const result = await command.wait();
  await nextTurn();
  assert.equal(
    beforeRelease,
    result,
    "pending launch held settlement past expiry",
  );
  assert.equal(fixture.kills(), 1);
  assert.ok(contextBeforeRelease);
  assert.deepEqual(receivedCleanup, contextBeforeRelease);
  assert.equal(capture.destroyed, true);
  assert.equal(result.cancelled, true);
  assert.equal(result.cleanupTimedOut, true);
  assert.equal(result.targetPid, null);
  assert.equal(result.launcherPid, null);
  assert.equal(result.errorCauses?.[0], abort.signal.reason);
  assert.equal(result.errorCauses?.[1] instanceof Error, true);
  assert.deepEqual(result.errors, [
    "caller cancellation",
    "managed process cleanup timed out",
  ]);
  assert.equal(result.errorCauses?.includes(lateFailure), false);
});

test("negative: cleanup failure retains the exit and the cleanup error", async () => {
  const fixture = fake();
  fixture.cleanup(async () => {
    throw new Error("owned-tree cleanup failed");
  });
  const command = startManaged(specification(), fixture.adapter);
  fixture.exit.resolve({ exitCode: 4, signal: null });
  const result = await command.wait();
  assert.equal(result.exitCode, 4);
  assert.deepEqual(result.errors, ["owned-tree cleanup failed"]);
  assert.equal(result.cleanupTimedOut, false);
  assert.equal(fixture.kills(), 1);
});
