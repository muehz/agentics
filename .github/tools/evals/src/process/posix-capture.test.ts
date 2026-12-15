import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { startManaged } from "./managed.ts";
import { posixAdapter } from "./posix.ts";
import { failedSecondPipeAdoption } from "./testing/posix-capture-source.ts";
import type {
  ManagedChild,
  ManagedCommand,
  ManagedOutput,
  ManagedResult,
  ManagedSpec,
  PlatformAdapter,
} from "./types.ts";

const skip =
  process.platform !== "linux" ||
  process.env.AGENTICS_POSIX_LIFECYCLE_CONTAINER !== "1"
    ? "native POSIX capture qualification requires the owned Linux container runner"
    : false;
const options = { skip, timeout: 15000 };
const program = fileURLToPath(
  new URL("./testing/posix-capture-fixture.ts", import.meta.url),
);
type Identity = { pid: number; startTime: string };

function processState(pid: number) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(") ") + 2).split(" ");
    return { state: fields[0], startTime: fields[19] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

function live(identity: Identity): boolean {
  const current = processState(identity.pid);
  return (
    current?.startTime === identity.startTime &&
    current.state !== "Z" &&
    current.state !== "X"
  );
}

function bytes(name: "stdout" | "stderr", size: number): Buffer {
  const pattern = Buffer.from(
    name === "stdout" ? "stdout-0123456789\n" : "stderr-9876543210\n",
  );
  const result = Buffer.alloc(size);
  for (let index = 0; index < size; index++)
    result[index] = pattern[index % pattern.length]!;
  return result;
}

function equalBytes(
  actual: Buffer | undefined,
  expected: Buffer,
  message: string,
) {
  assert.ok(actual, `${message}: capture missing`);
  assert.equal(
    actual.length,
    expected.length,
    `${message}: byte length differs`,
  );
  assert.equal(actual.equals(expected), true, message);
}

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "agentics-posix-capture-"));
  const stdout = openSync(path.join(root, "stdout"), "w+");
  const stderr = openSync(path.join(root, "stderr"), "w+");
  let command: ManagedCommand | undefined;
  let child: ManagedChild | undefined;
  let cleanups = 0;
  return {
    root,
    stdout,
    stderr,
    start(
      mode: string,
      output: number,
      error: number,
      outputs: { stdout: ManagedOutput; stderr: ManagedOutput },
      adapter: PlatformAdapter = posixAdapter,
      overrides: Partial<ManagedSpec> = {},
    ) {
      const counted: PlatformAdapter = {
        async launch(spec, stdio, signal) {
          child = await adapter.launch(spec, stdio, signal);
          const owned = child;
          return {
            ...owned,
            killTree() {
              cleanups++;
              return owned.killTree();
            },
          };
        },
      };
      command = startManaged(
        {
          command: process.execPath,
          args: [program, mode, root, String(output), String(error)],
          cwd: tmpdir(),
          env: { ONLY: "capture-fixture" },
          ...outputs,
          timeoutMs: 3000,
          cleanupTimeoutMs: 300,
          ...overrides,
        },
        counted,
      );
      return command;
    },
    async cleaned(result: ManagedResult) {
      assert.equal(
        cleanups,
        1,
        "capture invoked owned cleanup more or less than once",
      );
      assert.ok(
        child && result.targetPid === child.pid,
        "capture did not return its owned child identity",
      );
      const first = child.killTree();
      assert.equal(child.killTree(), first, "native cleanup was not memoized");
      await first;
      assert.equal(
        processState(child.pid),
        undefined,
        "capture leader was not reaped",
      );
    },
    async dispose() {
      try {
        writeFileSync(path.join(root, "release"), "release");
        if (command) await command.stop();
        const leaf = path.join(root, "leaf.json");
        if (existsSync(leaf)) {
          const identity: Identity = JSON.parse(readFileSync(leaf, "utf8"));
          const until = performance.now() + 2000;
          while (live(identity) && performance.now() < until) await delay(25);
          assert.equal(
            live(identity),
            false,
            "cooperative capture leaf did not release before namespace teardown",
          );
        }
      } finally {
        try {
          closeSync(stdout);
        } finally {
          try {
            closeSync(stderr);
          } finally {
            rmSync(root, { recursive: true, force: true });
          }
        }
      }
    },
  };
}

// oracle: TestCaptureExactLimit
test(
  "native capture accepts the exact limit and drains natural exit",
  options,
  async () => {
    const files = fixture();
    try {
      const result = await files
        .start("output", 100, 0, {
          stdout: { capture: 100 },
          stderr: { file: files.stderr },
        })
        .wait();
      equalBytes(
        result.captured.stdout,
        bytes("stdout", 100),
        "exact native capture prefix differs",
      );
      assert.equal(result.exitCode, 0);
      assert.equal(result.outputLimit, false);
      assert.equal(
        result.pipeTimeout,
        false,
        "parent writer kept the native capture pipe open",
      );
      assert.equal(result.cleanupTimedOut, false);
      assert.deepEqual(result.errors, []);
      await files.cleaned(result);
    } finally {
      await files.dispose();
    }
  },
);

for (const name of ["stdout", "stderr"] as const)
  // oracle: TestCaptureLimitPlusOneStopsGroup (stdout and stderr scenarios)
  test(
    `negative: native ${name} overflow preserves the bounded prefix`,
    options,
    async () => {
      const files = fixture();
      try {
        const result = await files
          .start(
            "linger",
            name === "stdout" ? 101 : 0,
            name === "stderr" ? 101 : 0,
            {
              stdout:
                name === "stdout" ? { capture: 100 } : { file: files.stdout },
              stderr:
                name === "stderr" ? { capture: 100 } : { file: files.stderr },
            },
          )
          .wait();
        assert.equal(
          result.outputLimit,
          true,
          `${name} overflow was not reported`,
        );
        equalBytes(
          result.captured[name],
          bytes(name, 100),
          `${name} overflow retained the wrong prefix`,
        );
        assert.equal(result.pipeTimeout, false);
        assert.equal(result.cleanupTimedOut, false);
        await files.cleaned(result);
      } finally {
        await files.dispose();
      }
    },
  );

for (const [title, mode, size] of [
  ["native capture drains both interleaved outputs", "dual", 256 * 1024 + 17],
  [
    "multi-MiB blocking writers drain after natural exit",
    "large",
    3 * 1024 * 1024 + 13,
  ],
] as const)
  test(title, options, async () => {
    const files = fixture();
    try {
      const result = await files
        .start(mode, size, size, {
          stdout: { capture: size + 1 },
          stderr: { capture: size + 1 },
        })
        .wait();
      equalBytes(
        result.captured.stdout,
        bytes("stdout", size),
        "native stdout was truncated or its writer became nonblocking",
      );
      equalBytes(
        result.captured.stderr,
        bytes("stderr", size),
        "native stderr was truncated or its writer became nonblocking",
      );
      assert.equal(result.exitCode, 0);
      assert.equal(result.outputLimit, false);
      assert.equal(result.pipeTimeout, false);
      assert.equal(result.cleanupTimedOut, false);
      assert.deepEqual(result.errors, []);
      await files.cleaned(result);
    } finally {
      await files.dispose();
    }
  });

// oracle: TestNaturalExitStopsInGroupPipeHolderBeforeReap
test(
  "negative: ordinary-group pipe holder dies after natural leader exit",
  options,
  async () => {
    const files = fixture();
    try {
      const result = await files
        .start("group", 0, 0, {
          stdout: { capture: 1024 },
          stderr: { file: files.stderr },
        })
        .wait();
      assert.equal(
        result.exitCode,
        0,
        "ordinary-group leader did not exit normally",
      );
      const leaf: Identity = JSON.parse(
        readFileSync(path.join(files.root, "leaf.json"), "utf8"),
      );
      if (live(leaf))
        console.log(
          JSON.stringify({ event: "ordinary-group-survivor", ...leaf }),
        );
      assert.equal(
        result.pipeTimeout,
        false,
        "ordinary-group descendant kept the capture pipe open",
      );
      assert.equal(result.cleanupTimedOut, false);
      assert.equal(
        live(leaf),
        false,
        "ordinary-group capture descendant survived cleanup",
      );
      await files.cleaned(result);
    } finally {
      await files.dispose();
    }
  },
);

// oracle: TestDetachedDescendantIsOutsideContractAndSelfCleans
test(
  "new-session pipe holder is the documented Go exception",
  options,
  async () => {
    const files = fixture();
    try {
      const started = performance.now();
      const result = await files
        .start("session", 0, 0, {
          stdout: { capture: 1024 },
          stderr: { file: files.stderr },
        })
        .wait();
      assert.equal(
        result.exitCode,
        0,
        "new-session holder's leader did not exit normally",
      );
      assert.equal(
        result.pipeTimeout,
        true,
        "outside-group holder did not exercise the pipe deadline",
      );
      assert.equal(
        result.cleanupTimedOut,
        false,
        "pipe drainage consumed the tree cleanup result",
      );
      assert.ok(
        performance.now() - started < 2000,
        "held pipe escaped the cleanup bound",
      );
      const leaf: Identity = JSON.parse(
        readFileSync(path.join(files.root, "leaf.json"), "utf8"),
      );
      assert.equal(
        live(leaf),
        true,
        "documented new-session survivor was not observed before release",
      );
      console.log(
        JSON.stringify({ event: "documented-setsid-survivor", ...leaf }),
      );
      await files.cleaned(result);
    } finally {
      await files.dispose();
    }
  },
);

test(
  "second pipe adoption failure reaps the child and closes only owned pipes",
  options,
  async () => {
    const files = fixture();
    try {
      const copied = await failedSecondPipeAdoption(files.root);
      const result = await files
        .start(
          "linger",
          64,
          64,
          { stdout: { capture: 512 }, stderr: { capture: 512 } },
          copied.adapter,
        )
        .wait();
      assert.ok(
        result.errors.some((error) =>
          error.includes("injected failure before second pipe adoption"),
        ),
        "second pipe adoption failure was not retained",
      );
      assert.equal(
        copied.trace.pids.length,
        1,
        "adoption failure did not exercise an owned native child",
      );
      assert.equal(
        copied.trace.pipes.length,
        2,
        "second adoption was not attempted",
      );
      assert.equal(
        processState(copied.trace.pids[0]!),
        undefined,
        "partially adopted child escaped cleanup",
      );
      const until = performance.now() + 500;
      const openPipes = () =>
        readdirSync("/proc/self/fd").flatMap((fd) => {
          try {
            return [readlinkSync(`/proc/self/fd/${fd}`)];
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
            throw error;
          }
        });
      while (
        copied.trace.pipes.some((pipe) => openPipes().includes(pipe)) &&
        performance.now() < until
      )
        await delay(10);
      assert.ok(
        copied.trace.pipes.every((pipe) => !openPipes().includes(pipe)),
        "partially adopted pipe descriptor leaked",
      );
      assert.ok(
        copied.trace.sockets.every((socket) => socket.destroyed),
        "adopted reader was not destroyed after launch failure",
      );
      writeSync(files.stdout, "caller still owns this descriptor");
    } finally {
      await files.dispose();
    }
  },
);

// The leader keeps running after it starts an ordinary-group leaf that holds
// the capture pipe, so only group cleanup can close that pipe.
const runningLeader = [
  'const { spawn } = require("node:child_process");',
  "const [program, root] = process.argv.slice(1);",
  'spawn(process.execPath, [program, "leaf", root], { stdio: ["ignore", 1, 2] });',
  "setTimeout(() => process.exit(70), 5000);",
].join("\n");

for (const cause of ["cancel", "deadline"] as const)
  // oracle: TestContextTerminationStopsInGroupPipeHolder (cancel and deadline scenarios)
  // oracle: TestDeadlineStopsGroupAndReturnsDeadline (deadline scenario)
  test(
    `negative: ${cause} kills a running leader and its ordinary-group pipe holder`,
    options,
    async () => {
      const files = fixture();
      const abort = new AbortController();
      try {
        const command = files.start(
          "running-leader",
          0,
          0,
          { stdout: { capture: 1024 }, stderr: { file: files.stderr } },
          posixAdapter,
          {
            args: ["-e", runningLeader, program, files.root],
            signal: abort.signal,
            timeoutMs: cause === "deadline" ? 1500 : 3000,
          },
        );
        const ready = path.join(files.root, "leaf.json");
        const until = performance.now() + 1500;
        while (!existsSync(ready) && performance.now() < until) await delay(10);
        assert.ok(existsSync(ready), "ordinary-group leaf did not start");
        const leaf: Identity = JSON.parse(readFileSync(ready, "utf8"));
        const started = performance.now();
        if (cause === "cancel") abort.abort();
        const result = await command.wait();
        assert.equal(result.cancelled, cause === "cancel");
        assert.equal(result.timedOut, cause === "deadline");
        assert.equal(
          result.pipeTimeout,
          false,
          "ordinary-group pipe holder survived cleanup",
        );
        assert.equal(result.cleanupTimedOut, false);
        assert.equal(result.exitCode, null);
        assert.equal(result.signal, "SIGKILL", "leader was not killed");
        assert.equal(
          live(leaf),
          false,
          "ordinary-group capture descendant survived cleanup",
        );
        assert.ok(
          performance.now() - started < 2000,
          "context cleanup escaped the cleanup bound",
        );
        await files.cleaned(result);
      } finally {
        await files.dispose();
      }
    },
  );

// oracle: TestOverflowDuringCleanupRetainsTypedErrors
test(
  "negative: overflow held open by a new-session leaf reports both limit and pipe deadline",
  options,
  async () => {
    const files = fixture();
    try {
      const result = await files
        .start("session", 0, 0, {
          stdout: { capture: 10 },
          stderr: { file: files.stderr },
        })
        .wait();
      assert.equal(
        result.outputLimit,
        true,
        "overflow was lost behind the pipe deadline",
      );
      assert.equal(
        result.pipeTimeout,
        true,
        "outside-group holder did not exercise the pipe deadline",
      );
      assert.equal(result.cleanupTimedOut, false);
      equalBytes(
        result.captured.stdout,
        Buffer.from("leaf holds"),
        "overflow retained the wrong prefix",
      );
      await files.cleaned(result);
    } finally {
      await files.dispose();
    }
  },
);
