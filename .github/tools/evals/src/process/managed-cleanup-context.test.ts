import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { startManaged } from "./managed.ts";
import type {
  ManagedCleanupContext,
  ManagedChild,
  ManagedExit,
  ManagedSpec,
  PlatformAdapter,
} from "./types.ts";

type CleanupGetter = () => ManagedCleanupContext | undefined;

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function fixture() {
  let resolve!: (exit: ManagedExit) => void;
  let reject!: (error: Error) => void;
  const exit = new Promise<ManagedExit>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  const contexts: (ManagedCleanupContext | undefined)[] = [];
  const output = new PassThrough();
  let launchSignal: AbortSignal | undefined;
  const adapter: PlatformAdapter = {
    async launch(_spec, _stdio, signal) {
      launchSignal = signal;
      return {
        pid: 101,
        launcherPid: 101,
        targetPid: 101,
        exit,
        stdout: output,
        stderr: null,
        async killTree(context) {
          contexts.push(context);
          resolve({ exitCode: 23, signal: null });
          output.end();
        },
      };
    },
  };
  const spec: ManagedSpec = {
    command: "fake",
    args: [],
    cwd: "/fake",
    env: {},
    stdout: { file: 17 },
    stderr: { file: 18 },
    timeoutMs: 1000,
    cleanupTimeoutMs: 40,
  };
  return {
    spec,
    adapter,
    contexts,
    resolve,
    reject,
    output,
    launchSignal: () => launchSignal,
  };
}

for (const scenario of [
  "natural",
  "nonzero",
  "signal",
  "rejected",
  "stop",
  "cancel",
  "overflow",
  "timeout",
  "captureError",
] as const) {
  test(`cleanup context records successful observation and cause: ${scenario}`, async () => {
    const f = fixture();
    const controller = new AbortController();
    f.spec.signal = controller.signal;
    if (scenario === "overflow" || scenario === "captureError")
      f.spec.stdout = { capture: 2 };
    if (scenario === "timeout") f.spec.timeoutMs = 1;
    const before = performance.now();
    const command = startManaged(f.spec, f.adapter);
    await Promise.resolve();
    if (scenario === "stop") void command.stop();
    else if (scenario === "cancel") controller.abort();
    else if (scenario === "overflow") f.output.write("overflow");
    else if (scenario === "captureError") {
      await nextTurn();
      f.output.emit("error", new Error("capture presentation sentinel"));
      f.resolve({ exitCode: 0, signal: null });
    } else if (scenario === "rejected")
      f.reject(new Error("exit observation sentinel"));
    else if (scenario !== "timeout")
      f.resolve({
        exitCode:
          scenario === "nonzero" ? 23 : scenario === "signal" ? null : 0,
        signal: scenario === "signal" ? "SIGTERM" : null,
      });
    const result = await command.wait();
    const after = performance.now();
    assert.equal(f.contexts.length, 1, "cleanup must run once");
    const context = f.contexts[0];
    assert.ok(context, "controller omitted cleanup cause/deadline");
    assert.equal(
      context.naturalExit,
      ["natural", "nonzero", "signal", "captureError"].includes(scenario),
    );
    assert.ok(context.deadlineMs >= before + f.spec.cleanupTimeoutMs);
    assert.ok(context.deadlineMs <= after + f.spec.cleanupTimeoutMs);
    if (scenario === "captureError")
      assert.ok(
        result.errors.some((x) => x.includes("capture presentation sentinel")),
        "non-observation errors must not erase successful natural observation",
      );
    if (scenario === "rejected")
      assert.ok(result.errors.includes("exit observation sentinel"));
    if (scenario === "natural") assert.equal(f.launchSignal()?.aborted, false);
  });
}

test("negative: natural observation followed by stop before cleanup starts remains forced", async () => {
  const f = fixture();
  const command = startManaged(f.spec, f.adapter);
  f.resolve({ exitCode: 0, signal: null });
  void command.stop();
  await command.wait();
  assert.equal(f.contexts.length, 1);
  assert.equal(f.contexts[0]?.naturalExit, false);
});

test("negative: cleanup consumes the controller's absolute deadline without a fresh adapter budget", async () => {
  const f = fixture();
  let received: ManagedCleanupContext | undefined;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.adapter.launch = async () => ({
    pid: 101,
    launcherPid: 101,
    targetPid: 101,
    exit: Promise.resolve({ exitCode: 0, signal: null }),
    stdout: null,
    stderr: null,
    async killTree(context) {
      received = context;
      await held;
    },
  });
  const before = performance.now();
  const command = startManaged(f.spec, f.adapter);
  const result = await command.wait();
  const after = performance.now();
  release();
  assert.ok(received, "no absolute cleanup deadline supplied");
  assert.equal(received.naturalExit, true);
  assert.ok(received.deadlineMs >= before + f.spec.cleanupTimeoutMs);
  assert.ok(
    received.deadlineMs <= after + 2,
    "controller and adapter received separate budgets",
  );
  assert.equal(result.cleanupTimedOut, true);
});

test("startup abort fixes the context before the pending launch returns", async () => {
  const f = fixture();
  const caller = new AbortController();
  f.spec.signal = caller.signal;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let readCleanup: CleanupGetter | undefined;
  let atAbort: ManagedCleanupContext | undefined;
  const launch = f.adapter.launch;
  f.adapter.launch = async (spec, stdio, signal, cleanup?: CleanupGetter) => {
    readCleanup = cleanup;
    signal?.addEventListener("abort", () => {
      atAbort = readCleanup?.();
    });
    await held;
    return launch(spec, stdio, signal);
  };
  const command = startManaged(f.spec, f.adapter);
  try {
    assert.equal(readCleanup?.(), undefined);
    const before = performance.now();
    caller.abort();
    const after = performance.now();
    assert.ok(atAbort, "startup abort did not expose its absolute deadline");
    assert.equal(atAbort.naturalExit, false);
    assert.ok(atAbort.deadlineMs >= before + f.spec.cleanupTimeoutMs);
    assert.ok(atAbort.deadlineMs <= after + f.spec.cleanupTimeoutMs);
    assert.equal(readCleanup?.()?.deadlineMs, atAbort.deadlineMs);
    release();
    const result = await command.wait();
    assert.equal(result.cleanupTimedOut, false);
    assert.deepEqual(f.contexts, [atAbort]);
  } finally {
    release();
    await command.wait();
  }
});

test("late stop changes a live natural context without moving its deadline", async () => {
  const f = fixture();
  const { promise: entered, resolve: enter } = deferred();
  const { promise: held, resolve: release } = deferred();
  let readCleanup: CleanupGetter | undefined;
  const launch = f.adapter.launch;
  f.adapter.launch = async (spec, stdio, signal, cleanup?: CleanupGetter) => {
    readCleanup = cleanup;
    const child = await launch(spec, stdio, signal);
    return {
      ...child,
      async killTree(context) {
        enter();
        await held;
        return child.killTree(context);
      },
    };
  };
  const command = startManaged(f.spec, f.adapter);
  f.resolve({ exitCode: 0, signal: null });
  await entered;
  try {
    const first = readCleanup?.();
    assert.ok(first, "cleanup context was not visible during the live cleanup");
    assert.equal(first.naturalExit, true);
    const stopped = command.stop();
    assert.equal(stopped, command.wait());
    assert.deepEqual(readCleanup?.(), {
      naturalExit: false,
      deadlineMs: first.deadlineMs,
      reportEarlyFailure: first.reportEarlyFailure,
    });
  } finally {
    release();
    await command.wait();
  }
});

for (const adapterFirst of [true, false]) {
  test(`cleanup deadline result when ${adapterFirst ? "the adapter" : "the controller timer"} wins`, async () => {
    const f = fixture();
    const failure = Object.assign(
      new Error("adapter did not prove tree completion"),
      {
        name: "ManagedCleanupDeadlineError",
      },
    );
    const { promise: held, reject: rejectCleanup } = deferred();
    f.adapter.launch = async (): Promise<ManagedChild> => ({
      pid: 101,
      launcherPid: 101,
      targetPid: 101,
      exit: Promise.resolve({ exitCode: 23, signal: null }),
      stdout: null,
      stderr: null,
      async killTree() {
        if (adapterFirst) throw failure;
        await held;
      },
    });
    const command = startManaged(f.spec, f.adapter);
    const result = await command.wait();
    const causes = result.errorCauses;
    assert.equal(result.cleanupTimedOut, true);
    assert.equal(result.exitCode, 23);
    if (adapterFirst) {
      assert.deepEqual(result.errors, [failure.message]);
      assert.equal(causes?.[0], failure);
    } else {
      assert.deepEqual(result.errors, ["managed process cleanup timed out"]);
      rejectCleanup(failure);
      await nextTurn();
      assert.deepEqual(result.errors, ["managed process cleanup timed out"]);
      assert.equal(result.errorCauses, causes);
      assert.equal(await command.wait(), result);
    }
  });
}

for (const phase of ["launch", "killTree"] as const) {
  test(`nested adapter cleanup deadline is retained from ${phase}`, async () => {
    const f = fixture();
    const deadline = Object.assign(new Error("adapter deadline"), {
      name: "ManagedCleanupDeadlineError",
    });
    const bridge = Object.defineProperty(
      new Error("bridge", { cause: deadline }),
      "name",
      {
        get() {
          throw new Error("name trap");
        },
      },
    );
    const unreadable = Object.defineProperty(new Error("unreadable"), "cause", {
      get() {
        throw new Error("cause trap");
      },
    });
    const cycle = new Error("cycle");
    const aggregate = new AggregateError(
      [bridge, unreadable, cycle],
      "cleanup",
    );
    const failure = new Error("adapter failure", { cause: aggregate });
    cycle.cause = failure;

    const launch = f.adapter.launch;
    f.adapter.launch = async (spec, stdio) => {
      if (phase === "launch") throw failure;
      const child = await launch(spec, stdio);
      return {
        ...child,
        async killTree() {
          throw failure;
        },
      };
    };
    const command = startManaged(f.spec, f.adapter);
    f.resolve({ exitCode: 23, signal: null });
    const result = await command.wait();
    assert.equal(
      result.cleanupTimedOut,
      true,
      "nested adapter deadline was lost",
    );
    assert.equal(result.pipeTimeout, false);
    assert.equal(result.exitCode, phase === "launch" ? null : 23);
    assert.deepEqual(result.errors, ["adapter failure"]);
    assert.equal(result.errorCauses?.length, 1);
    assert.equal(result.errorCauses[0], failure);
    assert.equal(failure.cause, aggregate);
    assert.equal(bridge.cause, deadline);
  });
}

test("a cyclic cleanup failure without a deadline settles normally", async () => {
  const failure = new AggregateError([], "adapter startup failed");
  failure.errors.push(failure);
  const f = fixture();
  f.adapter.launch = async () => {
    throw failure;
  };
  const result = await startManaged(f.spec, f.adapter).wait();
  assert.equal(result.cleanupTimedOut, false);
  assert.equal(result.pipeTimeout, false);
  assert.equal(result.errorCauses?.[0], failure);
});

for (const phase of ["launch", "killTree"] as const) {
  for (const controllerFirst of [true, false]) {
    const winner = controllerFirst
      ? "controller timeout"
      : "adapter settlement";
    test(`${winner} preserves earlier ${phase} failures once`, async () => {
      const f = fixture();
      const first = new Error("early native failure");
      const second = new Error("early release failure");
      const aggregate = new AggregateError(
        [first, second],
        "adapter cleanup failed",
      );
      const { promise: held, resolve: release } = deferred();
      let report: ManagedCleanupContext["reportEarlyFailure"];
      let readCleanup: CleanupGetter | undefined;
      async function fail(context?: ManagedCleanupContext): Promise<never> {
        report = context?.reportEarlyFailure;
        report?.(first);
        report?.(second);
        if (controllerFirst) await held;
        throw aggregate;
      }
      const launch = f.adapter.launch;
      f.adapter.launch = async (spec, stdio, signal, cleanup) => {
        readCleanup = cleanup;
        if (phase === "launch") {
          return new Promise<ManagedChild>((_resolve, reject) => {
            signal?.addEventListener(
              "abort",
              () => {
                void fail(cleanup?.()).catch(reject);
              },
              { once: true },
            );
          });
        }
        const child = await launch(spec, stdio, signal);
        return { ...child, killTree: fail };
      };
      const command = startManaged(f.spec, f.adapter);
      if (phase === "launch") void command.stop();
      else f.resolve({ exitCode: 23, signal: null });

      try {
        const result = await command.wait();
        const errors = result.errors;
        const causes = result.errorCauses;
        assert.equal(result.cleanupTimedOut, controllerFirst);
        if (controllerFirst) {
          assert.equal(causes?.[0], first);
          assert.equal(causes?.[1], second);
          assert.equal(causes?.length, 3);
          assert.deepEqual(errors, [
            first.message,
            second.message,
            "managed process cleanup timed out",
          ]);
        } else {
          assert.deepEqual(causes, [aggregate]);
          assert.deepEqual(errors, [
            "adapter cleanup failed: early native failure; early release failure",
          ]);
        }
        assert.ok(report, "adapter did not receive an early failure callback");
        const later = readCleanup?.();
        assert.equal(
          later?.reportEarlyFailure,
          report,
          "early failure callback changed between context reads",
        );
        report(new Error("reported after publication"));
        release();
        await nextTurn();
        assert.equal(await command.wait(), result);
        assert.equal(result.errorCauses, causes);
        assert.equal(result.errors, errors);
      } finally {
        release();
        await command.wait();
      }
    });
  }
}

test("settled adapter aggregate remains the only adapter error when exit observation times out", async () => {
  const f = fixture();
  const inner = new Error("early failure from completed adapter cleanup");
  const aggregate = new AggregateError(
    [inner],
    "completed adapter cleanup failed",
  );
  const launch = f.adapter.launch;
  f.adapter.launch = async (spec, stdio, signal) => {
    const child = await launch(spec, stdio, signal);
    return {
      ...child,
      async killTree(context) {
        assert.ok(context?.reportEarlyFailure);
        context.reportEarlyFailure(inner);
        throw aggregate;
      },
    };
  };
  const command = startManaged(f.spec, f.adapter);
  try {
    const result = await command.stop();
    assert.equal(result.cleanupTimedOut, true);
    assert.equal(result.errorCauses?.length, 2);
    assert.equal(result.errorCauses[0], aggregate);
    assert.equal(result.errors[1], "managed process cleanup timed out");
  } finally {
    f.resolve({ exitCode: 23, signal: null });
  }
});
