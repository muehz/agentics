import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { startManaged } from "./managed.ts";
import type {
  ManagedChild,
  ManagedExit,
  ManagedResult,
  ManagedSpec,
  PlatformAdapter,
} from "./types.ts";

function specification(
  signal: AbortSignal,
  overrides: Partial<ManagedSpec> = {},
): ManagedSpec {
  return {
    command: "fake-command",
    args: [],
    cwd: "/unused",
    env: {},
    stdout: { file: 17 },
    stderr: { file: 18 },
    cleanupTimeoutMs: 1000,
    signal,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function adapter(
  exit: Promise<ManagedExit>,
  killTree: ManagedChild["killTree"],
  streams: Pick<ManagedChild, "stdout" | "stderr"> = {
    stdout: null,
    stderr: null,
  },
): PlatformAdapter {
  return {
    launch: async () => ({
      pid: 101,
      launcherPid: 102,
      targetPid: 103,
      exit,
      killTree,
      ...streams,
    }),
  };
}

const exited = { exitCode: 0, signal: null };
const killed = { exitCode: null, signal: "SIGKILL" } as const;

function assertCancellation(result: ManagedResult, reason: unknown) {
  assert.equal(result.cancelled, true);
  const causes = result.errorCauses;
  assert.ok(causes);
  const matching = causes.filter((cause) => Object.is(cause, reason));
  assert.equal(matching.length, 1, "record the caller's exact cause once");
  assert.strictEqual(matching[0], reason);
  assert.equal(result.errors.length, causes.length);
  const index = causes.findIndex((cause) => Object.is(cause, reason));
  assert.equal(
    result.errors[index],
    reason instanceof Error ? reason.message : String(reason),
  );
}

test("negative: a pre-aborted command records the caller cause", async () => {
  const caller = new AbortController();
  const reason = new Error("pre-aborted");
  caller.abort(reason);
  const result = await startManaged(specification(caller.signal), {
    launch() {
      assert.fail("pre-aborted command launched");
    },
  }).wait();
  assertCancellation(result, reason);
  assert.equal(result.errorCauses?.length, 1);
});

for (const rejection of ["internal", "caller"] as const) {
  test(`negative: startup abort records the caller cause once when launch rejects with the ${rejection} reason`, async () => {
    const caller = new AbortController();
    const reason = new Error("aborted during startup");
    const command = startManaged(specification(caller.signal), {
      launch(_spec, _stdio, signal) {
        assert.ok(signal);
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(rejection === "caller" ? reason : signal.reason),
            { once: true },
          );
        });
      },
    });
    caller.abort(reason);
    const result = await command.wait();
    assertCancellation(result, reason);
    assert.equal(result.errorCauses?.length, 1);
  });
}

test("negative: a running command records a non-Error caller cause", async () => {
  const caller = new AbortController();
  const exit = deferred<ManagedExit>();
  const command = startManaged(
    specification(caller.signal),
    adapter(exit.promise, async () => exit.resolve(killed)),
  );
  await Promise.resolve();
  caller.abort(false);
  assertCancellation(await command.wait(), false);
});

test("negative: matching exit and cleanup rejections do not duplicate the caller cause", async () => {
  const caller = new AbortController();
  const reason = new Error("same caller, exit, and cleanup cause");
  const exit = deferred<ManagedExit>();
  const command = startManaged(
    specification(caller.signal),
    adapter(exit.promise, async () => {
      throw reason;
    }),
  );
  await Promise.resolve();
  caller.abort(reason);
  exit.reject(reason);
  assertCancellation(await command.wait(), reason);
});

test("negative: an abort reconciles earlier matching causes without disturbing other errors", async () => {
  const caller = new AbortController();
  const reason = new Error("shared cancellation");
  const other = new Error("other failure");
  const exit = deferred<ManagedExit>();
  const cleanup = deferred<void>();
  const cleaning = deferred<void>();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const command = startManaged(
    specification(caller.signal, {
      stdout: { capture: 10 },
      stderr: { capture: 10 },
    }),
    adapter(
      exit.promise,
      () => {
        cleaning.resolve();
        return cleanup.promise;
      },
      { stdout, stderr },
    ),
  );
  await Promise.resolve();
  async function failCapture(stream: PassThrough, cause: Error) {
    const closed = new Promise<void>((resolve) =>
      stream.once("close", resolve),
    );
    stream.destroy(cause);
    await closed;
  }
  await failCapture(stdout, reason);
  await failCapture(stderr, other);
  exit.reject(reason);
  await cleaning.promise;
  caller.abort(reason);
  cleanup.reject(other);

  const result = await command.wait();
  assertCancellation(result, reason);
  assert.deepEqual(result.errors, [
    reason.message,
    other.message,
    other.message,
  ]);
  assert.equal(result.errorCauses?.length, 3);
  assert.strictEqual(result.errorCauses?.[1], other);
  assert.strictEqual(result.errorCauses?.[2], other);
});

test("negative: an abort during natural-exit cleanup records the caller cause", async () => {
  const caller = new AbortController();
  const reason = new Error("aborted during cleanup");
  const cleaning = deferred<void>();
  const cleanup = deferred<void>();
  const command = startManaged(
    specification(caller.signal),
    adapter(Promise.resolve(exited), () => {
      cleaning.resolve();
      return cleanup.promise;
    }),
  );
  await cleaning.promise;
  caller.abort(reason);
  cleanup.resolve();
  const result = await command.wait();
  assert.equal(result.exitCode, 0);
  assertCancellation(result, reason);
});

test("negative: an abort visible only at publication records the caller cause", async () => {
  const { signal } = new AbortController();
  const reason = new Error("aborted at publication");
  let aborted = false;
  Object.defineProperties(signal, {
    aborted: { get: () => aborted },
    reason: { get: () => (aborted ? reason : undefined) },
  });
  const command = startManaged(
    specification(signal),
    adapter(Promise.resolve(exited), async () => {
      aborted = true;
    }),
  );
  assertCancellation(await command.wait(), reason);
});

test("negative: a caller abort after execution timeout preserves the timeout flag", async () => {
  const caller = new AbortController();
  const reason = new Error("aborted after timeout");
  const cleaning = deferred<void>();
  const cleanup = deferred<void>();
  const exit = deferred<ManagedExit>();
  const command = startManaged(
    specification(caller.signal, { timeoutMs: 15 }),
    adapter(exit.promise, () => {
      cleaning.resolve();
      return cleanup.promise;
    }),
  );
  await cleaning.promise;
  caller.abort(reason);
  exit.resolve(killed);
  cleanup.resolve();
  const result = await command.wait();
  assert.equal(result.timedOut, true);
  assertCancellation(result, reason);
});

test("characterization: an abort after publication leaves the result unchanged", async () => {
  const caller = new AbortController();
  const command = startManaged(
    specification(caller.signal),
    adapter(Promise.resolve(exited), async () => {}),
  );
  const terminal = await command.wait();
  caller.abort(new Error("aborted after publication"));
  const later = await command.wait();
  assert.strictEqual(later, terminal);
  assert.equal(later.cancelled, false);
  assert.deepEqual(later.errorCauses, []);
  assert.deepEqual(later.errors, []);
});

test("characterization: concurrent wait and stop callers share the terminal result", async () => {
  const caller = new AbortController();
  const exit = deferred<ManagedExit>();
  const command = startManaged(
    specification(caller.signal),
    adapter(exit.promise, async () => exit.resolve(killed)),
  );
  const waiting = command.wait();
  const stopping = command.stop();
  const [waited, stopped] = await Promise.all([waiting, stopping]);
  assert.strictEqual(waited, stopped);
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.cancelled, false);
});
