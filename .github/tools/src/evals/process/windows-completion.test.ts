import assert from "node:assert/strict";
import { test } from "node:test";
import {
  setImmediate as nextTurn,
  setTimeout as delay,
} from "node:timers/promises";
import { startManaged } from "./managed.ts";
import type { PlatformAdapter } from "./types.ts";
import { completeWindowsJob } from "./windows.ts";
import {
  WindowsJobLedger,
  type WindowsJobNativeOps,
} from "./windows-job-ledger.ts";

const job = 1n;
const port = 2n;
const launcher = 3n;
const target = 4n;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function fixture() {
  const state = { time: 0, active: 0, total: 2, natural: false };
  const events: string[] = [];
  const released: bigint[] = [];
  const reported: unknown[] = [];
  let statusReleases = 0;
  const clock = () => state.time;
  const sleep = async (ms: number) => {
    state.time += ms;
  };
  const operations: WindowsJobNativeOps = {
    drainPort: () => [],
    queryPidList: () => ({
      kind: "list",
      byteLength: 8,
      assigned: 0,
      listed: 0,
      pids: [],
    }),
    queryAccounting(ownedJob) {
      assert.equal(ownedJob, job);
      events.push(`query at ${clock()}`);
      return { active: state.active, total: state.total };
    },
    openMember(pid) {
      assert.fail(`unexpected PID open: ${pid}`);
    },
    isProcessInJob: () => true,
    compareObjects: (a, b) => a === b,
    processId: (handle) => handle + 100n,
    creationTime: (handle) => handle + 1000n,
    waitZero(handle) {
      events.push(`wait ${handle} at ${clock()}`);
      return state.active === 0;
    },
    terminateJob(ownedJob) {
      assert.equal(ownedJob, job);
      events.push(`terminate at ${clock()}`);
      state.active = 0;
    },
    close(handle) {
      released.push(handle);
    },
  };
  const ledger = new WindowsJobLedger(operations, { job, port, clock, sleep });
  ledger.registerRoot(launcher + 100n, launcher);
  const transferTarget = () =>
    ledger.registerTarget(target + 100n, target + 1000n, target);
  const options: Parameters<typeof completeWindowsJob>[0] = {
    operations,
    ownedJob: job,
    ledger,
    deadlineMs: 300,
    isNaturalExit: () => state.natural,
    waitForUnreleasedLauncher: async () =>
      assert.fail("adopted launcher must use ledger"),
    closeNative() {
      const errors: unknown[] = [];
      for (const close of [
        () => ledger.close(),
        ...[port, job, launcher].map(
          (handle) => () => operations.close(handle),
        ),
      ]) {
        try {
          close();
        } catch (error) {
          errors.push(error);
        }
      }
      return errors;
    },
    async releaseStatus() {
      statusReleases++;
    },
    operationErrors: [],
    reportFailure: (error) => reported.push(error),
    clock,
    sleep,
  };
  return {
    state,
    events,
    released,
    reported,
    get statusReleases() {
      return statusReleases;
    },
    operations,
    ledger,
    options,
    transferTarget,
  };
}

function join(...messages: string[]) {
  return (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(
      error.errors.map((failure: Error) => failure.message),
      messages,
    );
    return true;
  };
}

test("windows completion: natural exit waits an already-signaled transferred target without reopening its PID", async () => {
  const f = fixture();
  f.transferTarget();
  f.state.natural = true;
  await completeWindowsJob(f.options);
  assert.deepEqual(f.events, [
    "query at 0",
    "query at 0",
    "wait 3 at 0",
    "wait 4 at 0",
    "query at 0",
  ]);
  assert.deepEqual(f.released, [target, port, job, launcher]);
  assert.equal(f.statusReleases, 1);
});

test("windows completion: stop during natural settling terminates under the original deadline", async () => {
  const f = fixture();
  f.transferTarget();
  f.state.active = 1;
  f.state.natural = true;
  f.options.deadlineMs = 70;
  f.options.sleep = async (milliseconds) => {
    f.state.time += milliseconds;
    f.state.natural = false;
  };
  await completeWindowsJob(f.options);
  assert.deepEqual(f.events, [
    "query at 0",
    "terminate at 20",
    "query at 20",
    "wait 3 at 20",
    "wait 4 at 20",
    "query at 20",
  ]);
  assert.equal(f.statusReleases, 1);
  assert.deepEqual(f.reported, []);
});

test("windows completion: natural settle is clipped to the shared deadline", async () => {
  const f = fixture();
  f.transferTarget();
  f.state.active = 1;
  f.state.natural = true;
  f.options.deadlineMs = 35;
  await assert.rejects(
    completeWindowsJob(f.options),
    join(
      "windows job launcher failed: Job retained 1 active members after natural exit",
      "windows job launcher failed: Job completion deadline exceeded",
    ),
  );
  assert.deepEqual(f.events, ["query at 0", "query at 20", "terminate at 35"]);
  assert.deepEqual(f.released, []);
  await nextTurn();
  assert.deepEqual(f.released, [target, port, job, launcher]);
});

test("windows completion: deadline keeps handles for one deferred quiescence observation", async () => {
  const f = fixture();
  f.transferTarget();
  f.state.active = 2;
  f.options.deadlineMs = 35;
  f.operations.terminateJob = () => f.events.push("termination accepted");
  const error = await completeWindowsJob(f.options).catch(
    (failure: Error) => failure,
  );
  assert.ok(error instanceof Error);
  assert.equal(error.name, "ManagedCleanupDeadlineError");
  assert.equal(f.statusReleases, 1);
  assert.deepEqual(f.released, []);
  const beforeDeferred = f.events.length;
  f.state.active = 0;
  await nextTurn();
  assert.deepEqual(f.events.slice(beforeDeferred), [
    "query at 35",
    "wait 3 at 35",
    "wait 4 at 35",
  ]);
  assert.deepEqual(f.released, [target, port, job, launcher]);
  assert.equal(
    f.events.filter((entry) => entry === "termination accepted").length,
    1,
  );
  assert.deepEqual(f.reported, [error]);
});

test("windows completion: joins the settle query, termination, close and status failures", async () => {
  const f = fixture();
  f.transferTarget();
  f.state.natural = true;
  f.operations.queryAccounting = () => {
    f.events.push("query");
    if (f.events.length === 1) throw new Error("natural settle query failed");
    return { active: 0, total: 2 };
  };
  f.operations.terminateJob = () => {
    f.events.push("terminate");
    throw new Error("termination failed");
  };
  f.operations.close = (handle) => {
    f.released.push(handle);
    if (handle === target) throw new Error("target close failed");
  };
  const releaseStatus = f.options.releaseStatus;
  f.options.releaseStatus = async () => {
    await releaseStatus();
    throw new Error("status removal failed");
  };
  await assert.rejects(
    completeWindowsJob(f.options),
    join(
      "natural settle query failed",
      "termination failed",
      "target close failed",
      "status removal failed",
    ),
  );
  assert.deepEqual(f.events, [
    "query",
    "terminate",
    "query",
    "wait 3 at 0",
    "wait 4 at 0",
    "query",
  ]);
  assert.deepEqual(f.released, [target, port, job, launcher]);
  assert.equal(f.statusReleases, 1);
  assert.equal(new Set(f.reported).size, 4);
});

test("windows completion: controller deadline retains a status failure observed before the next poll", async () => {
  const f = fixture();
  f.transferTarget();
  f.options.deadlineMs = 20;
  const status = deferred<void>();
  const started = deferred<void>();
  const nextPoll = deferred<void>();
  const controllerDeadline = deferred<unknown[]>();
  const statusFailure = new Error("status removal failed before deadline");
  f.options.releaseStatus = () => {
    started.resolve();
    return status.promise;
  };
  f.options.sleep = () => nextPoll.promise;
  const completion = completeWindowsJob(f.options);
  const published = Promise.race([
    controllerDeadline.promise,
    completion.then(
      () => "adapter resolved",
      () => "adapter rejected",
    ),
  ]);
  await started.promise;
  f.state.time = 19;
  status.reject(statusFailure);
  await nextTurn();
  try {
    f.state.time = 20;
    controllerDeadline.resolve([...f.reported]);
    assert.deepEqual(await published, [statusFailure]);
  } finally {
    nextPoll.resolve();
  }
  await assert.rejects(completion, (error) => error === statusFailure);
  assert.deepEqual(f.reported, [statusFailure]);
});

test("windows completion: status failure after the deadline cannot change the published failure", async () => {
  const f = fixture();
  f.transferTarget();
  f.options.deadlineMs = 20;
  const status = deferred<void>();
  f.options.releaseStatus = () => status.promise;
  const completion = completeWindowsJob(f.options);
  const error = await completion.catch((failure: Error) => failure);
  assert.ok(error instanceof Error);
  assert.match(error.message, /launcher resource cleanup deadline exceeded/);
  status.reject(new Error("late status removal failure"));
  await nextTurn();
  assert.deepEqual(f.reported, []);
  await assert.rejects(completion, (failure) => failure === error);
});

test("windows completion: failed wait visits later handles and deferred release cannot replace the result", async () => {
  const f = fixture();
  f.transferTarget();
  const originalWait = f.operations.waitZero;
  const waitFailure = new Error("launcher wait failed");
  f.operations.waitZero = (handle) => {
    const result = originalWait(handle);
    if (handle === launcher) throw waitFailure;
    return result;
  };
  const originalClose = f.options.closeNative;
  f.options.closeNative = () => {
    originalClose();
    throw new Error("deferred close failed");
  };
  f.options.releaseStatus = async () => {
    throw new Error("deferred status removal failed");
  };
  const completion = completeWindowsJob(f.options);
  await assert.rejects(completion, (error) => error === waitFailure);
  assert.deepEqual(f.events, [
    "terminate at 0",
    "query at 0",
    "wait 3 at 0",
    "wait 4 at 0",
  ]);
  assert.deepEqual(f.released, []);
  await nextTurn();
  assert.deepEqual(f.released, [target, port, job, launcher]);
  assert.deepEqual(f.reported, [waitFailure]);
  await assert.rejects(completion, (error) => error === waitFailure);
});

test("windows completion: permanent coverage fault remains rejected after verified release", async () => {
  const f = fixture();
  f.transferTarget();
  f.state.total = 5000;
  const completion = completeWindowsJob(f.options);
  const failCoverage = { message: "Invalid Windows Job accounting coverage" };
  await assert.rejects(completion, failCoverage);
  assert.deepEqual(f.released, []);
  await nextTurn();
  assert.deepEqual(f.events, [
    "terminate at 0",
    "query at 0",
    "wait 3 at 0",
    "wait 4 at 0",
    "query at 0",
    "wait 3 at 0",
    "wait 4 at 0",
  ]);
  assert.deepEqual(f.released, [target, port, job, launcher]);
  await assert.rejects(completion, failCoverage);
});

test("windows completion: permanent query failure uses deferred best-effort close without retrying termination", async () => {
  const f = fixture();
  f.transferTarget();
  f.state.natural = true;
  f.operations.queryAccounting = () => {
    f.events.push(`failed query at ${f.state.time}`);
    throw new Error("query failed");
  };
  const completion = completeWindowsJob(f.options);
  await assert.rejects(completion, join("query failed", "query failed"));
  assert.deepEqual(f.released, []);
  await nextTurn();
  assert.deepEqual(f.events, [
    "failed query at 0",
    "terminate at 0",
    "failed query at 0",
    "wait 3 at 0",
    "wait 4 at 0",
    "failed query at 0",
    "wait 3 at 0",
    "wait 4 at 0",
  ]);
  assert.deepEqual(f.released, [target, port, job, launcher]);
  assert.equal(f.statusReleases, 1);
  await assert.rejects(completion, join("query failed", "query failed"));
});

test("windows completion: invalid native target identity remains an observer failure", async () => {
  const f = fixture();
  const identityFailure = { message: "Windows Job target identity mismatch" };
  assert.throws(
    () => f.ledger.registerTarget(999n, 1004n, target),
    identityFailure,
  );
  assert.deepEqual(f.released, [target]);
  await assert.rejects(completeWindowsJob(f.options), identityFailure);
  await nextTurn();
  assert.deepEqual(f.released, [target, port, job, launcher]);
});

// #23: a host stall during directory removal discarded a finished, contained turn.
test("windows completion: a deferrable release that overruns the deadline after Job completion keeps the result", async () => {
  const f = fixture();
  f.transferTarget();
  f.options.deadlineMs = 20;
  const status = deferred<void>();
  f.options.releaseStatus = () => status.promise;
  f.options.pendingRelease = () => "removal of the launcher directory D";
  f.options.releaseDeferrable = () => true;
  await completeWindowsJob(f.options);
  assert.deepEqual(f.released, [target, port, job, launcher]);
  status.reject(new Error("late status removal failure"));
  await nextTurn();
  assert.deepEqual(f.reported, []);
});

// The managed controller's own timer fires at the same cleanup deadline, so a
// deferrable release must settle the foreground cleanup before it, not at it.
test("windows completion: a pending deferrable release keeps the result through startManaged", async () => {
  const attempts = 100;
  let lost = 0;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const f = fixture();
    f.transferTarget();
    const status = deferred<void>();
    f.options.releaseStatus = () => status.promise;
    f.options.pendingRelease = () => "removal of the launcher directory D";
    f.options.releaseDeferrable = () => true;
    f.options.clock = () => performance.now();
    f.options.sleep = (milliseconds) => delay(milliseconds);
    const adapter: PlatformAdapter = {
      async launch() {
        return {
          pid: 1,
          launcherPid: 1,
          targetPid: 2,
          exit: Promise.resolve({ exitCode: 0, signal: null }),
          stdout: null,
          stderr: null,
          killTree: (context) => {
            assert.ok(context);
            return completeWindowsJob({
              ...f.options,
              deadlineMs: context.deadlineMs,
            });
          },
        };
      },
    };
    const result = await startManaged(
      {
        command: "provider",
        args: [],
        cwd: ".",
        env: {},
        stdout: { file: 1 },
        stderr: { file: 2 },
        cleanupTimeoutMs: 20,
      },
      adapter,
    ).wait();
    status.resolve();
    assert.equal(result.exitCode, 0);
    if (result.cleanupTimedOut) lost++;
  }
  assert.equal(lost, 0, `${lost} of ${attempts} finished turns were lost`);
});

test("windows completion: a release deadline names the call site, the pending step and the budget left", async () => {
  const f = fixture();
  f.transferTarget();
  f.options.deadlineMs = 20;
  f.options.releaseStatus = () => new Promise<void>(() => {});
  f.options.pendingRelease = () => "launcher raw exit";
  f.options.releaseDeferrable = () => false;
  const error = await completeWindowsJob(f.options).catch(
    (failure: Error) => failure,
  );
  assert.ok(error instanceof Error);
  assert.match(
    error.message,
    /^windows job launcher failed: launcher resource cleanup deadline exceeded after Job completion; pending: launcher raw exit; \d+ ms of the cleanup budget remained when the release wait began$/,
  );
});

test("windows completion: real-clock status release settles immediately via Promise.race without 20 ms poll lag", async () => {
  const f = fixture();
  f.transferTarget();
  const status = deferred<void>();
  setTimeout(() => status.resolve(), 1);
  const start = performance.now();
  await completeWindowsJob({
    ...f.options,
    deadlineMs: start + 5000,
    releaseStatus: () => status.promise,
    clock: undefined,
    sleep: undefined,
  });
  const elapsed = performance.now() - start;
  assert.ok(
    elapsed < 1000,
    `expected prompt status release wakeup, took ${elapsed.toFixed(1)} ms`,
  );
  assert.deepEqual(f.released, [target, port, job, launcher]);
});

test("windows completion: deferrable release wait caps sleep to remaining minus reserve so foreground cleanup detaches before deadline", async () => {
  const f = fixture();
  f.transferTarget();
  f.options.deadlineMs = 55;
  const status = deferred<void>();
  const sleeps: number[] = [];
  f.options.releaseStatus = () => status.promise;
  f.options.pendingRelease = () => "removal of the launcher directory D";
  f.options.releaseDeferrable = () => true;
  f.options.sleep = async (ms) => {
    sleeps.push(ms);
    f.state.time += ms;
  };
  await completeWindowsJob(f.options);
  // With DEFERRABLE_RESERVE_MS = 40 and deadlineMs = 55, sleep is capped to 15 ms
  // (remaining - reserve) rather than 20 ms, detaching at time = 15 (40 ms left).
  assert.deepEqual(sleeps, [15]);
  assert.equal(f.state.time, 15);
  status.resolve();

  // Verify real-clock directWake also detaches cleanly before startManaged's
  // deadline timer when cleanupTimeoutMs exceeds DEFERRABLE_RESERVE_MS.
  const attempts = 25;
  let lost = 0;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const r = fixture();
    r.transferTarget();
    const pending = deferred<void>();
    const adapter: PlatformAdapter = {
      async launch() {
        return {
          pid: 1,
          launcherPid: 1,
          targetPid: 2,
          exit: Promise.resolve({ exitCode: 0, signal: null }),
          stdout: null,
          stderr: null,
          killTree: (context) => {
            assert.ok(context);
            return completeWindowsJob({
              ...r.options,
              deadlineMs: context.deadlineMs,
              releaseStatus: () => pending.promise,
              pendingRelease: () => "removal of the launcher directory D",
              releaseDeferrable: () => true,
              clock: undefined,
              sleep: undefined,
            });
          },
        };
      },
    };
    const result = await startManaged(
      {
        command: "provider",
        args: [],
        cwd: ".",
        env: {},
        stdout: { file: 1 },
        stderr: { file: 2 },
        cleanupTimeoutMs: 55,
      },
      adapter,
    ).wait();
    pending.resolve();
    assert.equal(result.exitCode, 0);
    if (result.cleanupTimedOut) lost++;
  }
  assert.equal(
    lost,
    0,
    `${lost} of ${attempts} finished turns timed out despite deferrable reserve`,
  );
});
