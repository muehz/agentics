import assert from "node:assert/strict";
import { test } from "node:test";
import { startManaged } from "./managed.ts";
import type {
  ManagedChild,
  ManagedExit,
  ManagedSpec,
  PlatformAdapter,
} from "./types.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

function specification(overrides: Partial<ManagedSpec>): ManagedSpec {
  return {
    command: "fake-command",
    args: [],
    cwd: "/fake-working-directory",
    env: {},
    stdout: { file: 17 },
    stderr: { file: 18 },
    timeoutMs: 500,
    cleanupTimeoutMs: 100,
    ...overrides,
  };
}

function adapter(exit: Promise<ManagedExit>, cleanup: () => Promise<void>) {
  const child: ManagedChild = {
    pid: 101,
    launcherPid: 102,
    targetPid: 103,
    exit,
    killTree: cleanup,
    stdout: null,
    stderr: null,
  };
  return { launch: async () => child } satisfies PlatformAdapter;
}

test("negative: long execution deadline does not overflow before abort", async () => {
  const exit = deferred<ManagedExit>();
  const abort = new AbortController();
  const command = startManaged(
    specification({ timeoutMs: 2 ** 31, signal: abort.signal }),
    adapter(exit.promise, async () => {
      exit.resolve({ exitCode: null, signal: "SIGKILL" });
    }),
  );
  const abortTimer = setTimeout(() => abort.abort(), 30);
  try {
    const result = await command.wait();
    assert.equal(
      result.timedOut,
      false,
      "long execution deadline fired before the explicit abort",
    );
    assert.equal(result.cancelled, true);
    assert.equal(result.cleanupTimedOut, false);
  } finally {
    clearTimeout(abortTimer);
    abort.abort();
    exit.resolve({ exitCode: null, signal: "SIGKILL" });
    await command.wait();
  }
});

test("negative: long cleanup deadline permits delayed successful cleanup", async () => {
  const exit = deferred<ManagedExit>();
  const cleanup = deferred<void>();
  const command = startManaged(
    specification({ cleanupTimeoutMs: 2 ** 31 }),
    adapter(exit.promise, () => cleanup.promise),
  );
  const release = () => {
    cleanup.resolve();
    exit.resolve({ exitCode: null, signal: "SIGKILL" });
  };
  const releaseTimer = setTimeout(release, 30);
  try {
    const result = await command.stop();
    assert.equal(
      result.cleanupTimedOut,
      false,
      "long cleanup deadline fired before the delayed cleanup completed",
    );
    assert.equal(result.stopped, true);
    assert.equal(result.signal, "SIGKILL");
    assert.deepEqual(result.errors, []);
  } finally {
    clearTimeout(releaseTimer);
    release();
    await command.wait();
  }
});
