import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Readable } from "node:stream";
import { startManaged } from "./managed.ts";
import type {
  ManagedExit,
  ManagedResult,
  ManagedSpec,
  PlatformAdapter,
} from "./types.ts";

// These views describe the approved consumer seam without changing production types.
type FutureSpec = Omit<ManagedSpec, "timeoutMs"> & { timeoutMs?: number };
type FutureResult = ManagedResult & {
  readonly errorCauses?: readonly unknown[];
};
const spec = (overrides: Partial<FutureSpec> = {}): ManagedSpec =>
  ({
    command: "injected-only",
    args: [],
    cwd: "/unused",
    env: {},
    stdout: { file: 17 },
    stderr: { file: 18 },
    cleanupTimeoutMs: 40,
    ...overrides,
  }) as ManagedSpec;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
function adapter(
  exit: Promise<ManagedExit>,
  cleanup: () => Promise<void>,
): PlatformAdapter {
  return {
    launch: async () => ({
      pid: 101,
      launcherPid: 102,
      targetPid: 103,
      exit,
      killTree: cleanup,
      stdout: null,
      stderr: null,
    }),
  };
}

test(
  "negative: undefined execution budget allocates no execution timer",
  { timeout: 2000 },
  async (t) => {
    const scheduler = t.mock.method(globalThis, "setTimeout");
    const exit = deferred<ManagedExit>();
    const command = startManaged(
      spec(),
      adapter(exit.promise, async () => {}),
    );
    try {
      await delay(15);
      assert.equal(
        scheduler.mock.callCount(),
        0,
        "undefined must not enter chunked execution scheduling (including NaN polling)",
      );
    } finally {
      exit.resolve({ exitCode: 0, signal: null });
      await command.wait();
      scheduler.mock.restore();
    }
  },
);

for (const timeoutMs of [undefined, 500, 2 ** 31]) {
  test(
    `negative: execution budget ${timeoutMs} preserves parent cancellation`,
    { timeout: 2000 },
    async () => {
      const parent = new AbortController();
      const exit = deferred<ManagedExit>();
      let cleanups = 0;
      const command = startManaged(
        spec({ timeoutMs, signal: parent.signal }),
        adapter(exit.promise, async () => {
          cleanups++;
          exit.resolve({ exitCode: null, signal: "SIGKILL" });
        }),
      );
      try {
        await delay(20);
        assert.equal(
          cleanups,
          0,
          "execution timer must not fire before parent abort",
        );
        parent.abort(new Error("parent reason"));
        const result = await command.wait();
        assert.equal(result.cancelled, true);
        assert.equal(result.timedOut, false);
        assert.equal(result.cleanupTimedOut, false);
        assert.equal(cleanups, 1);
      } finally {
        parent.abort();
        exit.resolve({ exitCode: null, signal: "SIGKILL" });
        await command.wait();
      }
    },
  );
}

test(
  "negative: undefined execution budget still bounds cleanup independently",
  { timeout: 2000 },
  async () => {
    const exit = deferred<ManagedExit>();
    const cleanup = deferred<void>();
    const command = startManaged(
      spec(),
      adapter(exit.promise, () => cleanup.promise),
    );
    exit.resolve({ exitCode: 0, signal: null });
    try {
      const result = await command.wait();
      assert.equal(result.timedOut, false);
      assert.equal(result.cleanupTimedOut, true);
      assert.deepEqual(result.errors, ["managed process cleanup timed out"]);
      const causes = (result as FutureResult).errorCauses;
      assert.ok(causes?.[0] instanceof Error);
      assert.equal(causes[0].message, result.errors[0]);
    } finally {
      cleanup.resolve();
      await command.wait();
    }
  },
);

test(
  "positive: finite execution deadline still interrupts and cleans up",
  { timeout: 2000 },
  async () => {
    const exit = deferred<ManagedExit>();
    const command = startManaged(
      spec({ timeoutMs: 15 }),
      adapter(exit.promise, async () => {
        exit.resolve({ exitCode: null, signal: "SIGKILL" });
      }),
    );
    const result = await command.wait();
    assert.equal(result.timedOut, true);
    assert.equal(result.cleanupTimedOut, false);
  },
);

for (const reason of [
  new Error("launch original"),
  undefined,
  17,
  "primitive",
  new AggregateError([new Error("inner"), undefined], "nested"),
]) {
  test(`negative: launch cause identity survives ${String(reason)}`, async () => {
    const result = (await startManaged(spec({ timeoutMs: 500 }), {
      launch: async () => {
        throw reason;
      },
    }).wait()) as FutureResult;
    assert.deepEqual(result.errors, [
      reason instanceof AggregateError
        ? "nested: inner; undefined"
        : reason instanceof Error
          ? reason.message
          : String(reason),
    ]);
    assert.ok(
      Array.isArray(result.errorCauses),
      "missing original errorCauses",
    );
    assert.equal(result.errorCauses.length, 1);
    assert.equal(result.errorCauses[0], reason);
    assert.ok(Object.isFrozen(result.errorCauses));
    assert.ok(Object.isFrozen(result.errors));
    assert.throws(
      () => (result.errorCauses as unknown[]).push("mutation"),
      TypeError,
    );
  });
}

test("negative: recording order keeps nested aggregates and stream/cleanup identities", async () => {
  const inner = new Error("inner");
  const observed = new AggregateError(
    [inner, undefined, new AggregateError([19], "deeper")],
    "observation",
  );
  const cleanup = new Error("cleanup");
  const result = (await startManaged(
    spec({ timeoutMs: 500 }),
    adapter(Promise.reject(observed), async () => {
      throw cleanup;
    }),
  ).wait()) as FutureResult;
  assert.deepEqual(result.errors, [
    "observation: inner; undefined; deeper: 19",
    "cleanup",
  ]);
  assert.deepEqual(result.errorCauses, [observed, cleanup]);
  assert.equal(result.errorCauses?.[0], observed);
  assert.equal(observed.errors[0], inner);
  assert.equal(observed.errors[1], undefined);
  assert.ok(Object.isFrozen(result.errorCauses));
});

test("negative: captured stream errors retain original cause", async () => {
  const streamCause = new Error("stream sentinel");
  const stream = new Readable({
    read() {
      this.destroy(streamCause);
    },
  });
  const result = (await startManaged(
    spec({ timeoutMs: 500, stdout: { capture: 100 } }),
    {
      launch: async () => ({
        pid: 101,
        launcherPid: 102,
        targetPid: 103,
        exit: Promise.resolve({ exitCode: 0, signal: null }),
        killTree: async () => {},
        stdout: stream,
        stderr: null,
      }),
    },
  ).wait()) as FutureResult;
  assert.deepEqual(result.errors, ["stream sentinel"]);
  assert.equal(result.errorCauses?.[0], streamCause);
});

test("negative: successful result contains an independent frozen empty cause array", async () => {
  const run = () =>
    startManaged(
      spec({ timeoutMs: 500 }),
      adapter(Promise.resolve({ exitCode: 0, signal: null }), async () => {}),
    ).wait();
  const first = (await run()) as FutureResult;
  const second = (await run()) as FutureResult;
  assert.deepEqual(first.errorCauses, []);
  assert.ok(Object.isFrozen(first.errorCauses));
  assert.notEqual(first.errorCauses, second.errorCauses);
});
