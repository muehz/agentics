import assert from "node:assert/strict";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import {
  setImmediate as turn,
  setTimeout as delay,
} from "node:timers/promises";
import { test } from "node:test";
import { startManaged } from "./managed.ts";
import type {
  ManagedChild,
  ManagedExit,
  ManagedSpec,
  ManagedStdio,
  PlatformAdapter,
} from "./types.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

function specification(overrides: Partial<ManagedSpec> = {}): ManagedSpec {
  return {
    command: "fake-command",
    args: [],
    cwd: "/fake-working-directory",
    env: {},
    stdout: { capture: 100 },
    stderr: { capture: 100 },
    timeoutMs: 500,
    cleanupTimeoutMs: 80,
    ...overrides,
  };
}

function fixture() {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const exit = deferred<ManagedExit>();
  let launches = 0;
  let kills = 0;
  let stdio: ManagedStdio | undefined;
  let cleanup = async () => {
    stdout.end();
    stderr.end();
    exit.resolve({ exitCode: null, signal: "SIGKILL" });
  };
  const child: ManagedChild = {
    pid: 101,
    launcherPid: 102,
    targetPid: 103,
    exit: exit.promise,
    async killTree() {
      kills++;
      await cleanup();
    },
    stdout,
    stderr,
  };
  const adapter: PlatformAdapter = {
    async launch(_spec, entries) {
      launches++;
      stdio = entries;
      return child;
    },
  };
  return {
    stdout,
    stderr,
    exit,
    child,
    adapter,
    launches: () => launches,
    kills: () => kills,
    stdio: () => stdio,
    cleanup: (fn: () => Promise<void>) => {
      cleanup = fn;
    },
    release() {
      stdout.destroy();
      stderr.destroy();
      exit.resolve({ exitCode: null, signal: "SIGKILL" });
    },
  };
}

// oracle: TestWindowsOutputMatrixOverflowAndReuse (exact case)
test("capture accepts exactly the byte limit", async () => {
  const f = fixture();
  try {
    const command = startManaged(specification(), f.adapter);
    await turn();
    f.stdout.end(Buffer.alloc(100, 0x61));
    f.stderr.end();
    f.exit.resolve({ exitCode: 0, signal: null });
    const result = await command.wait();
    assert.deepEqual(result.captured.stdout, Buffer.alloc(100, 0x61));
    assert.equal(result.outputLimit, false);
    assert.deepEqual(f.stdio(), { stdout: "pipe", stderr: "pipe" });
    assert.equal(f.kills(), 1);
  } finally {
    f.release();
  }
});

// oracle: TestWindowsOutputMatrixOverflowAndReuse (plus-one case)
test("negative: limit plus one byte stops the tree and retains only the prefix", async () => {
  const f = fixture();
  try {
    const command = startManaged(specification(), f.adapter);
    await turn();
    f.stdout.write(Buffer.alloc(101, 0x62));
    const result = await command.wait();
    assert.equal(
      result.outputLimit,
      true,
      "capture overflow did not stop the tree",
    );
    assert.deepEqual(result.captured.stdout, Buffer.alloc(100, 0x62));
    assert.equal(f.kills(), 1);
  } finally {
    f.release();
  }
});

// oracle: TestWindowsOutputMatrixOverflowAndReuse (separate stdout and stderr)
test("negative: split stdout and concurrent stderr use independent byte limits", async () => {
  const f = fixture();
  try {
    const command = startManaged(specification(), f.adapter);
    await turn();
    f.stdout.write(Buffer.alloc(60, 0x61));
    f.stderr.write(Buffer.alloc(100, 0x65));
    f.stdout.write(Buffer.alloc(40, 0x62));
    f.stderr.write(Buffer.from([0x66]));
    const result = await command.wait();
    assert.equal(result.outputLimit, true, "stderr overflow was ignored");
    assert.deepEqual(
      result.captured.stdout,
      Buffer.concat([Buffer.alloc(60, 0x61), Buffer.alloc(40, 0x62)]),
    );
    assert.deepEqual(result.captured.stderr, Buffer.alloc(100, 0x65));
    assert.equal(f.kills(), 1);
  } finally {
    f.release();
  }
});

test("negative: capture copies source chunks and terminal bytes detach from the stream", async () => {
  const f = fixture();
  const source = Buffer.from([0, 255, 0x61]);
  try {
    const command = startManaged(specification(), f.adapter);
    await turn();
    f.stdout.write(source);
    source.fill(0x7a);
    f.stdout.end();
    f.stderr.end();
    f.exit.resolve({ exitCode: 0, signal: null });
    const result = await command.wait();
    assert.deepEqual(result.captured.stdout, Buffer.from([0, 255, 0x61]));
    f.stdout.emit("data", Buffer.from("late"));
    assert.deepEqual(result.captured.stdout, Buffer.from([0, 255, 0x61]));
  } finally {
    f.release();
  }
});

// oracle: TestStartRejectsUnsafeLifecycleAndStreams (zero capture case)
test("negative: invalid capture limits fail before any adapter launch", async () => {
  for (const bound of [0, -1, 0.5, NaN, Infinity]) {
    for (const name of ["stdout", "stderr"] as const) {
      const f = fixture();
      try {
        const spec = specification({
          stdout: { file: 17 },
          stderr: { file: 18 },
          [name]: { capture: bound },
        });
        const result = await startManaged(spec, f.adapter).wait();
        assert.deepEqual(result.errors, ["capture limit must be positive"]);
        assert.equal(f.launches(), 0);
      } finally {
        f.release();
      }
    }
  }
});

test("negative: early capture EOF cannot complete a running leader", async () => {
  const f = fixture();
  let settled = false;
  const command = startManaged(specification(), f.adapter);
  void command.wait().then(() => {
    settled = true;
  });
  try {
    await turn();
    f.stdout.end("done");
    f.stderr.end();
    await turn();
    assert.equal(settled, false, "capture EOF completed a running command");
    f.exit.resolve({ exitCode: 7, signal: null });
    const result = await command.wait();
    assert.equal(result.exitCode, 7);
    assert.deepEqual(result.captured.stdout, Buffer.from("done"));
  } finally {
    f.release();
    await command.wait();
  }
});

test("capture drains trailing bytes during tree cleanup", async () => {
  const f = fixture();
  f.cleanup(async () => {
    await delay(20);
    f.stdout.end("tail");
    f.stderr.end("error-tail");
  });
  try {
    const command = startManaged(specification(), f.adapter);
    await turn();
    f.stdout.write("head-");
    f.exit.resolve({ exitCode: 0, signal: null });
    const result = await command.wait();
    assert.deepEqual(result.captured.stdout, Buffer.from("head-tail"));
    assert.deepEqual(result.captured.stderr, Buffer.from("error-tail"));
    assert.equal(result.pipeTimeout, false);
    assert.equal(result.cleanupTimedOut, false);
  } finally {
    f.release();
  }
});

for (const late of ["abort", "stop"] as const)
  // oracle: TestLateCancellationPrecedesOutputPublication (context and stop scenarios)
  test(`negative: late ${late} during cleanup keeps its cause and the complete capture`, async () => {
    const f = fixture();
    const abort = new AbortController();
    const entered = deferred<void>();
    const release = deferred<void>();
    f.cleanup(async () => {
      entered.resolve();
      await release.promise;
    });
    try {
      const command = startManaged(
        specification({ signal: abort.signal }),
        f.adapter,
      );
      await turn();
      f.stdout.end("complete");
      f.stderr.end();
      f.exit.resolve({ exitCode: 0, signal: null });
      await entered.promise;
      if (late === "abort") abort.abort();
      else void command.stop();
      release.resolve();
      const result = await command.wait();
      assert.equal(
        result.cancelled,
        late === "abort",
        "late cancellation was lost",
      );
      assert.equal(result.stopped, late === "stop", "late stop was lost");
      assert.equal(result.exitCode, 0);
      assert.deepEqual(result.captured.stdout, Buffer.from("complete"));
      assert.equal(f.kills(), 1);
    } finally {
      f.release();
    }
  });

// oracle: TestOwnedPipeTimeoutForcesCloseAndReportsError
test("negative: held capture pipe is destroyed at the shared deadline", async () => {
  const f = fixture();
  const held = new PassThrough({
    destroy(_error, _callback) {},
  });
  f.child.stdout = held;
  f.cleanup(async () => {});
  try {
    const command = startManaged(
      specification({ cleanupTimeoutMs: 40 }),
      f.adapter,
    );
    await turn();
    held.write("prefix");
    f.stderr.end();
    const started = performance.now();
    f.exit.resolve({ exitCode: 0, signal: null });
    const result = await command.wait();
    assert.equal(result.pipeTimeout, true, "held pipe deadline was ignored");
    assert.equal(held.destroyed, true, "held pipe was not destroyed");
    assert.equal(result.cleanupTimedOut, false);
    assert.deepEqual(result.captured.stdout, Buffer.from("prefix"));
    assert.ok(performance.now() - started < 400);
  } finally {
    held.destroy();
    f.release();
  }
});

// oracle: TestDistinctCapturesShareCleanupDeadline
test("negative: stalled cleanup and both capture pipes share one deadline", async () => {
  const f = fixture();
  f.cleanup(() => new Promise(() => {}));
  try {
    const command = startManaged(
      specification({ cleanupTimeoutMs: 120 }),
      f.adapter,
    );
    await turn();
    const started = performance.now();
    f.exit.resolve({ exitCode: 0, signal: null });
    const result = await command.wait();
    assert.equal(
      result.cleanupTimedOut,
      true,
      "stalled cleanup was not bounded",
    );
    assert.equal(result.pipeTimeout, true);
    assert.equal(f.stdout.destroyed, true);
    assert.equal(f.stderr.destroyed, true);
    assert.ok(
      performance.now() - started < 300,
      "cleanup and pipes received separate deadline budgets",
    );
  } finally {
    f.release();
  }
});

test("negative: missing requested capture streams fail and clean the owned child", async () => {
  for (const name of ["stdout", "stderr"] as const) {
    const f = fixture();
    f.child[name] = null;
    try {
      const result = await startManaged(specification(), f.adapter).wait();
      assert.ok(
        result.errors.some((error) => error.includes(`${name} capture stream`)),
        `missing ${name} capture stream was not reported`,
      );
      assert.equal(f.kills(), 1, "adapter defect skipped owned-child cleanup");
    } finally {
      f.release();
    }
  }
});

test("negative: capture read errors are retained without unhandled stream errors", async () => {
  const f = fixture();
  const broken = new Readable({
    read() {
      this.destroy(new Error("capture read exploded"));
    },
  });
  f.child.stdout = broken;
  try {
    const command = startManaged(specification(), f.adapter);
    await turn();
    f.stderr.end();
    f.exit.resolve({ exitCode: 0, signal: null });
    const result = await command.wait();
    assert.ok(result.errors.includes("capture read exploded"));
    assert.equal(result.exitCode, 0);
    assert.equal(f.kills(), 1);
  } finally {
    broken.destroy();
    f.release();
  }
});

// oracle: TestWindowsOutputMatrixOverflowAndReuse (borrowed file output)
test("negative: borrowed output descriptor remains unread and writable", async () => {
  const f = fixture();
  const dir = mkdtempSync(join(tmpdir(), "agentics-capture-file-"));
  const path = join(dir, "output");
  const fd = openSync(path, "w+");
  let reads = 0;
  const borrowed = new Readable({
    read() {
      reads++;
    },
  });
  f.child.stdout = borrowed;
  try {
    const command = startManaged(
      specification({ stdout: { file: fd } }),
      f.adapter,
    );
    await turn();
    f.stderr.end("ok");
    f.exit.resolve({ exitCode: 0, signal: null });
    const result = await command.wait();
    assert.deepEqual(f.stdio(), { stdout: fd, stderr: "pipe" });
    assert.equal(result.captured.stdout, undefined);
    assert.deepEqual(result.captured.stderr, Buffer.from("ok"));
    assert.equal(reads, 0);
    assert.equal(borrowed.destroyed, false);
    writeSync(fd, "caller still owns this descriptor");
    const content = Buffer.alloc(64);
    const read = readSync(fd, content, 0, content.length, 0);
    assert.equal(
      content.subarray(0, read).toString("utf8"),
      "caller still owns this descriptor",
    );
  } finally {
    borrowed.destroy();
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
    f.release();
  }
});
