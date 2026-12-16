import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { startManaged } from "./managed.ts";
import type {
  ManagedChild,
  ManagedSpec,
  ManagedStdio,
  PlatformAdapter,
} from "./types.ts";

function specification(signal?: AbortSignal): ManagedSpec {
  return {
    command: "fake-command",
    args: [],
    cwd: "/fake-working-directory",
    env: {},
    stdout: { file: 17 },
    stderr: { file: 18 },
    timeoutMs: 25,
    cleanupTimeoutMs: 80,
    signal,
  };
}

function pendingAdapter(rejection?: Error) {
  let release!: (child: ManagedChild) => void;
  let reject!: (cause: unknown) => void;
  const launched = new Promise<ManagedChild>((resolve, no) => {
    release = resolve;
    reject = no;
  });
  let received:
    | { spec: ManagedSpec; stdio: ManagedStdio; signal?: AbortSignal }
    | undefined;
  let aborts = 0;
  let kills = 0;
  const adapter: PlatformAdapter = {
    launch(spec, stdio, launchSignal?: AbortSignal) {
      received = { spec, stdio, signal: launchSignal };
      launchSignal?.addEventListener(
        "abort",
        () => {
          aborts++;
          reject(rejection ?? launchSignal.reason);
        },
        { once: true },
      );
      return launched;
    },
  };
  return {
    adapter,
    received: () => received,
    aborts: () => aborts,
    kills: () => kills,
    release() {
      release({
        pid: 101,
        launcherPid: 102,
        targetPid: 103,
        exit: Promise.resolve({ exitCode: 0, signal: null }),
        async killTree() {
          kills++;
        },
        stdout: null,
        stderr: null,
      });
    },
  };
}

test("negative: stop interrupts startup without replacing or aborting the caller signal", async () => {
  const caller = new AbortController();
  const spec = specification(caller.signal);
  const f = pendingAdapter();
  const command = startManaged(spec, f.adapter);
  try {
    const stopped = command.stop();
    const received = f.received();
    assert.ok(
      received?.signal,
      "adapter did not receive a launch cancellation signal",
    );
    assert.notEqual(received.signal, caller.signal);
    assert.equal(received.spec, spec);
    assert.equal(received.spec.signal, caller.signal);
    assert.deepEqual(received.stdio, { stdout: 17, stderr: 18 });
    assert.equal(
      received.signal.aborted,
      true,
      "stop did not interrupt pending launch",
    );
    assert.equal(caller.signal.aborted, false);
    assert.ok(received.signal.reason instanceof Error);
    const result = await stopped;
    assert.equal(result.stopped, true);
    assert.equal(result.cancelled, false);
    assert.equal(result.timedOut, false);
    assert.deepEqual(result.errors, []);
    assert.equal(f.aborts(), 1);
    assert.equal(f.kills(), 0);
    assert.equal(command.stop(), stopped);
  } finally {
    f.release();
    await command.wait();
  }
});

test("negative: caller abort interrupts startup through an independent signal", async () => {
  const caller = new AbortController();
  const f = pendingAdapter();
  const command = startManaged(specification(caller.signal), f.adapter);
  try {
    caller.abort(new Error("caller cancellation"));
    const signal = f.received()?.signal;
    assert.ok(signal, "adapter did not receive a launch cancellation signal");
    assert.notEqual(signal, caller.signal);
    assert.equal(
      signal.aborted,
      true,
      "caller abort did not interrupt pending launch",
    );
    assert.notEqual(signal.reason, caller.signal.reason);
    const result = await command.wait();
    assert.equal(result.cancelled, true);
    assert.equal(result.timedOut, false);
    assert.deepEqual(result.errors, ["caller cancellation"]);
    assert.equal(f.aborts(), 1);
  } finally {
    f.release();
    await command.wait();
  }
});

test("negative: execution timeout interrupts pending startup", async () => {
  const f = pendingAdapter();
  const command = startManaged(specification(), f.adapter);
  try {
    await delay(50);
    const signal = f.received()?.signal;
    assert.ok(signal, "adapter did not receive a launch cancellation signal");
    assert.equal(
      signal.aborted,
      true,
      "timeout did not interrupt pending launch",
    );
    const result = await command.wait();
    assert.equal(result.timedOut, true);
    assert.equal(result.cancelled, false);
    assert.deepEqual(result.errors, []);
    assert.equal(f.aborts(), 1);
  } finally {
    f.release();
    await command.wait();
  }
});

test("natural exit does not abort the adapter launch signal", async () => {
  const f = pendingAdapter();
  const command = startManaged(specification(), f.adapter);
  try {
    f.release();
    const result = await command.wait();
    const signal = f.received()?.signal;
    assert.ok(signal, "adapter did not receive a launch cancellation signal");
    assert.equal(signal.aborted, false);
    assert.equal(f.aborts(), 0);
    assert.equal(f.kills(), 1);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.errors, []);
  } finally {
    f.release();
    await command.wait();
  }
});

test("negative: startup cancellation preserves a cleanup aggregate named AbortError", async () => {
  const failure = new AggregateError(
    [new Error("owned resource release failed")],
    "startup cleanup failed: owned resource release failed",
  );
  failure.name = "AbortError";
  const f = pendingAdapter(failure);
  const command = startManaged(specification(), f.adapter);
  try {
    command.stop();
    assert.ok(
      f.received()?.signal,
      "adapter did not receive a launch cancellation signal",
    );
    const result = await command.wait();
    assert.equal(result.stopped, true);
    assert.deepEqual(result.errors, [
      "startup cleanup failed: owned resource release failed: owned resource release failed",
    ]);
    assert.equal(result.errorCauses?.[0], failure);
    assert.equal(f.kills(), 0);
  } finally {
    f.release();
    await command.wait();
  }
});

test("negative: startup cancellation preserves an unrelated AbortError", async () => {
  const failure = Object.assign(new Error("unrelated startup failure"), {
    name: "AbortError",
  });
  const f = pendingAdapter(failure);
  const command = startManaged(specification(), f.adapter);
  try {
    command.stop();
    assert.ok(
      f.received()?.signal,
      "adapter did not receive a launch cancellation signal",
    );
    const result = await command.wait();
    assert.equal(result.stopped, true);
    assert.deepEqual(result.errors, [failure.message]);
  } finally {
    f.release();
    await command.wait();
  }
});
