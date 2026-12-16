import assert from "node:assert/strict";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startManaged } from "./managed.ts";
import {
  posixNative,
  PosixProcessError,
  PosixProcessIdentityError,
} from "./posix-native.ts";
import { posixAdapter } from "./posix.ts";
import type { ManagedChild, ManagedSpec } from "./types.ts";

const skip =
  process.platform !== "linux"
    ? "POSIX process groups are not available on Windows; the Windows launcher is tested in windows.test.ts"
    : process.env.AGENTICS_POSIX_LIFECYCLE_CONTAINER !== "1"
      ? "native POSIX lifecycle qualification requires the owned-container runner"
      : false;

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "agentics-posix-lifecycle-"));
  const output = path.join(root, "stdout");
  const error = path.join(root, "stderr");
  const stdout = openSync(output, "w+");
  const stderr = openSync(error, "w+");
  return {
    root,
    output,
    stdout,
    stderr,
    spec(code: string): ManagedSpec {
      return {
        command: process.execPath,
        args: ["-e", code],
        cwd: root,
        env: { ONLY: "exact" },
        stdout: { file: stdout },
        stderr: { file: stderr },
        timeoutMs: 3000,
        cleanupTimeoutMs: 1000,
      };
    },
    dispose() {
      closeSync(stdout);
      closeSync(stderr);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function state(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[0];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

// Descriptor numbers and targets, minus the directory handle this listing opens.
function descriptors(): string[] {
  return readdirSync("/proc/self/fd").flatMap((fd) => {
    try {
      const target = readlinkSync(`/proc/self/fd/${fd}`);
      return target.startsWith("/proc/") ? [] : [`${fd}:${target}`];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  });
}

// oracle: TestNaturalNonzeroExitIsPreserved
test(
  "native child exit status is preserved",
  { skip, timeout: 5000 },
  async () => {
    const files = fixture();
    let child: ManagedChild | undefined;
    try {
      child = await posixAdapter.launch(files.spec("process.exit(23)"), {
        stdout: files.stdout,
        stderr: files.stderr,
      });
      const observed = await child.exit;
      assert.equal(
        observed.exitCode,
        23,
        "native child exit status was not preserved",
      );
      assert.equal(observed.signal, null);
      assert.ok(child.pid > 1 && child.pid !== process.pid);
      assert.equal(child.launcherPid, child.pid);
      assert.equal(child.targetPid, child.pid);
    } finally {
      await child?.killTree();
      files.dispose();
    }
  },
);

// oracle: TestLinuxWaitidExitObservedWithoutReaping
test(
  "negative: exit observation retains the unreaped leader",
  { skip, timeout: 5000 },
  async () => {
    const files = fixture();
    let child: ManagedChild | undefined;
    try {
      child = await posixAdapter.launch(files.spec("process.exit(0)"), {
        stdout: files.stdout,
        stderr: files.stderr,
      });
      await child.exit;
      assert.equal(
        state(child.pid),
        "Z",
        "leader was reaped before group cleanup",
      );
      console.log(
        JSON.stringify({
          event: "unreaped-leader",
          pid: child.pid,
          state: "Z",
        }),
      );
      await child.killTree();
      assert.equal(
        state(child.pid),
        undefined,
        "owned leader was not reaped after cleanup",
      );
      await child.killTree();
    } finally {
      await child?.killTree();
      files.dispose();
    }
  },
);

// oracle: TestLinuxWaitidStoppedChildDoesNotReportExit
test(
  "a stopped native child reports no exit",
  { skip, timeout: 5000 },
  async () => {
    const files = fixture();
    let child: ManagedChild | undefined;
    try {
      child = await posixAdapter.launch(
        files.spec("setInterval(() => {}, 1000)"),
        { stdout: files.stdout, stderr: files.stderr },
      );
      process.kill(child.pid, "SIGSTOP");
      for (let i = 0; i < 300 && state(child.pid) !== "T"; i++) await delay(10);
      assert.equal(state(child.pid), "T", "child did not enter stopped state");
      let settled = false;
      child.exit.then(
        () => (settled = true),
        () => (settled = true),
      );
      // Several observation polls run at the adapter's 10 ms interval.
      await delay(200);
      assert.equal(settled, false, "a stopped child was reported as exited");
    } finally {
      await child?.killTree();
      files.dispose();
    }
  },
);

// oracle: TestLinuxWaitidRejectsECHILDAndUnexpectedPID
test(
  "negative: observation refuses a PID that is not an owned waitable child",
  { skip, timeout: 5000 },
  () => {
    const native = posixNative();
    assert.throws(
      () => native.observe(1),
      PosixProcessIdentityError,
      "a PID this process does not own was observed",
    );
    // Linux EINVAL; the native ABI exposes no constant for it and this test runs only on Linux.
    const invalidArgument = 22;
    for (const pid of [0, -1])
      assert.throws(
        () => native.observe(pid),
        (error: unknown) =>
          error instanceof PosixProcessError &&
          !(error instanceof PosixProcessIdentityError) &&
          error.errno === invalidArgument,
        `invalid PID ${pid} was not refused by waitid with EINVAL`,
      );
  },
);

// oracle: TestBorrowedFilesRemainOpen
test(
  "native file input, environment and cwd are exact",
  { skip, timeout: 5000 },
  async () => {
    const files = fixture();
    let child: ManagedChild | undefined;
    try {
      const input = path.join(files.root, "stdin");
      writeFileSync(input, "private input");
      const spec = files.spec(
        'process.stdout.write(JSON.stringify({env:process.env,cwd:process.cwd(),input:require("node:fs").readFileSync(0,"utf8")}))',
      );
      spec.stdin = input;
      child = await posixAdapter.launch(spec, {
        stdout: files.stdout,
        stderr: files.stderr,
      });
      await child.exit;
      await child.killTree();
      assert.equal(
        readFileSync(files.output, "utf8"),
        JSON.stringify({
          env: { ONLY: "exact" },
          cwd: files.root,
          input: "private input",
        }),
        "native launch did not preserve file input, environment and cwd",
      );
      writeSync(files.stdout, ".");
      assert.ok(
        readFileSync(files.output, "utf8").endsWith("."),
        "borrowed output descriptor was closed",
      );
    } finally {
      await child?.killTree();
      files.dispose();
    }
  },
);

// oracle: TestStartFailureClosesOwnedDescriptors
test(
  "negative: failed native spawn closes every owned descriptor",
  { skip, timeout: 5000 },
  async () => {
    const files = fixture();
    try {
      const before = descriptors();
      const result = await startManaged(
        {
          ...files.spec(""),
          command: path.join(files.root, "missing"),
          args: [],
          stdout: { capture: 64 },
          stderr: { capture: 64 },
        },
        posixAdapter,
      ).wait();
      const leaked = descriptors().filter((entry) => !before.includes(entry));
      assert.equal(result.targetPid, null, "missing executable started");
      assert.ok(
        result.errors.some((error) => error.startsWith("posix_spawn: ENOENT")),
        `spawn failure was not retained: ${JSON.stringify(result.errors)}`,
      );
      assert.deepEqual(leaked, [], "failed spawn leaked an owned descriptor");
    } finally {
      files.dispose();
    }
  },
);
