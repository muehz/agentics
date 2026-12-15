import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startManaged } from "./index.ts";
import { posixAdapter } from "./posix.ts";
import type { ManagedChild, ManagedSpec } from "./types.ts";

const skip =
  process.platform !== "darwin"
    ? "native Darwin lifecycle qualification runs on macOS"
    : process.arch !== "arm64"
      ? `Darwin ${process.arch} is unqualified; native Darwin lifecycle qualification requires arm64`
      : false;

function psState(pid: number): string | undefined {
  const result = spawnSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], {
    encoding: "utf8",
    env: { LC_ALL: "C", COMMAND_MODE: "unix2003" },
  });
  if (result.status !== 0) return undefined;
  const text = result.stdout.trim();
  return text === "" ? undefined : text;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function waitForFile(file: string, timeoutMs = 5_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      const content = readFileSync(file, "utf8").trim();
      if (content !== "") return content;
    }
    await delay(20);
  }
  throw new Error(`timed out waiting for ${file}`);
}

function fixture() {
  const root = realpathSync(
    mkdtempSync(path.join(tmpdir(), "agentics-darwin-lifecycle-")),
  );
  return {
    root,
    spec(code: string, overrides: Partial<ManagedSpec> = {}): ManagedSpec {
      return {
        command: process.execPath,
        args: ["-e", code],
        cwd: root,
        env: { ONLY: "exact", PATH: "/usr/bin:/bin" },
        stdout: { capture: 8192 },
        stderr: { capture: 8192 },
        timeoutMs: 10_000,
        cleanupTimeoutMs: 3_000,
        ...overrides,
      };
    },
    dispose() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test(
  "Darwin arm64 native launch preserves nonzero exit, pipes, borrowed stdin, exact env/cwd, and closes extra fds",
  { skip, timeout: 15_000 },
  async () => {
    const f = fixture();
    const extraPath = path.join(f.root, "extra-parent-fd.txt");
    const stdinPath = path.join(f.root, "stdin.txt");
    writeFileSync(extraPath, "parent-only");
    writeFileSync(stdinPath, "stdin-payload");
    const extraFd = openSync(extraPath, "r");
    const stdinFd = openSync(stdinPath, "r");
    try {
      const result = await startManaged(
        f.spec(
          `
          const fs = require('node:fs');
          const input = fs.readFileSync(0, 'utf8');
          const fds = fs.readdirSync('/dev/fd').map(Number).sort((a, b) => a - b);
          process.stdout.write(JSON.stringify({
            cwd: fs.realpathSync(process.cwd()),
            env: process.env,
            input,
            fds,
          }));
          process.stderr.write('err-line');
          process.exit(23);
          `,
          { stdin: { file: stdinFd } },
        ),
      ).wait();
      assert.deepEqual(result.errors, []);
      assert.equal(result.exitCode, 23);
      assert.equal(result.signal, null);
      assert.equal(result.timedOut, false);
      assert.equal(result.cleanupTimedOut, false);
      assert.equal(result.captured.stderr?.toString("utf8"), "err-line");
      const payload = JSON.parse(
        result.captured.stdout?.toString("utf8") ?? "{}",
      );
      assert.equal(payload.cwd, f.root);
      assert.equal(payload.env.ONLY, "exact");
      assert.equal(payload.input, "stdin-payload");
      assert.equal(
        payload.fds.includes(extraFd),
        false,
        `parent fd ${extraFd} leaked into child: ${JSON.stringify(payload.fds)}`,
      );
    } finally {
      closeSync(extraFd);
      closeSync(stdinFd);
      f.dispose();
    }
  },
);

// oracle: TestDarwinExitObservedBeforeWait
test(
  "Darwin kqueue + waitid(WNOWAIT) observes exit while leader remains unreaped zombie until killTree",
  { skip, timeout: 15_000 },
  async () => {
    const f = fixture();
    const stdoutPath = path.join(f.root, "stdout");
    const stderrPath = path.join(f.root, "stderr");
    const stdout = openSync(stdoutPath, "w+");
    const stderr = openSync(stderrPath, "w+");
    let child: ManagedChild | undefined;
    try {
      child = await posixAdapter.launch(
        f.spec("process.exit(23)", {
          stdout: { file: stdout },
          stderr: { file: stderr },
        }),
        { stdout, stderr },
      );
      const observed = await child.exit;
      assert.equal(observed.exitCode, 23);
      assert.equal(observed.signal, null);
      // Before killTree(), the child must still be an unreaped zombie in the process table.
      const beforeReap = psState(child.pid);
      assert.ok(
        beforeReap !== undefined && beforeReap.startsWith("Z"),
        `expected unreaped zombie before killTree, got ps stat=${JSON.stringify(beforeReap)}`,
      );
      await child.killTree({
        naturalExit: true,
        deadlineMs: performance.now() + 3_000,
      });
      assert.equal(
        psState(child.pid),
        undefined,
        "child remained in process table after killTree reap",
      );
    } finally {
      if (child) {
        try {
          await child.killTree();
        } catch {
          // Best-effort cleanup if assertion failed mid-test.
        }
      }
      closeSync(stdout);
      closeSync(stderr);
      f.dispose();
    }
  },
);

// oracle: TestDarwinRapidExitRegistrationESRCH
test(
  "Darwin rapid exits racing kqueue registration still report exact status cleanly",
  { skip, timeout: 20_000 },
  async () => {
    const f = fixture();
    try {
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          startManaged({
            command: "/usr/bin/true",
            args: [],
            cwd: f.root,
            env: { ITER: String(i) },
            stdout: { capture: 1024 },
            stderr: { capture: 1024 },
            timeoutMs: 10_000,
            cleanupTimeoutMs: 3_000,
          }).wait(),
        ),
      );
      for (const [i, res] of results.entries()) {
        assert.deepEqual(res.errors, [], `rapid exit ${i} had errors`);
        assert.equal(res.exitCode, 0, `rapid exit ${i} exitCode`);
        assert.equal(res.signal, null);
        assert.equal(res.cleanupTimedOut, false);
      }
    } finally {
      f.dispose();
    }
  },
);

// oracle: TestDarwinStoppedChildDoesNotReportExit
test(
  "Darwin stopped child (SIGSTOP) does not report exit until resumed and terminated",
  { skip, timeout: 15_000 },
  async () => {
    const f = fixture();
    const readyFile = path.join(f.root, "ready");
    const exitFile = path.join(f.root, "go-exit");
    const stdout = openSync(path.join(f.root, "stdout"), "w+");
    const stderr = openSync(path.join(f.root, "stderr"), "w+");
    let child: ManagedChild | undefined;
    try {
      child = await posixAdapter.launch(
        f.spec(
          `
          const fs = require('node:fs');
          fs.writeFileSync(${JSON.stringify(readyFile)}, String(process.pid));
          const timer = setInterval(() => {
            if (fs.existsSync(${JSON.stringify(exitFile)})) {
              clearInterval(timer);
              process.exit(17);
            }
          }, 20);
          `,
          { stdout: { file: stdout }, stderr: { file: stderr } },
        ),
        { stdout, stderr },
      );
      await waitForFile(readyFile);
      let exited = false;
      void child.exit.then(() => {
        exited = true;
      });
      process.kill(child.pid, "SIGSTOP");
      await delay(250);
      assert.equal(exited, false, "SIGSTOP must not report child exit");
      writeFileSync(exitFile, "1");
      process.kill(child.pid, "SIGCONT");
      const observed = await child.exit;
      assert.equal(observed.exitCode, 17);
      assert.equal(observed.signal, null);
      await child.killTree({
        naturalExit: true,
        deadlineMs: performance.now() + 3_000,
      });
    } finally {
      if (child) {
        try {
          process.kill(child.pid, "SIGCONT");
        } catch {
          // Process may already have exited.
        }
        try {
          await child.killTree();
        } catch {
          // Best-effort cleanup.
        }
      }
      closeSync(stdout);
      closeSync(stderr);
      f.dispose();
    }
  },
);

for (const mode of [
  "timeout",
  "abort",
  "stop",
  "natural-grandchild",
] as const) {
  test(
    `Darwin lifecycle tree matrix (${mode}): kills live grandchild in process group and leaves no survivor`,
    { skip, timeout: 20_000 },
    async () => {
      const f = fixture();
      const pidFile = path.join(f.root, `${mode}-grandchild.pid`);
      const controller = new AbortController();
      const leaderCode =
        mode === "natural-grandchild"
          ? `
            const { spawn } = require('node:child_process');
            const fs = require('node:fs');
            const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
            fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
            child.unref();
            process.exit(0);
          `
          : `
            const { spawn } = require('node:child_process');
            const fs = require('node:fs');
            const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
            fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
            setInterval(() => {}, 1000);
          `;
      try {
        const command = startManaged(
          f.spec(leaderCode, {
            timeoutMs: mode === "timeout" ? 1_200 : 10_000,
            signal: mode === "abort" ? controller.signal : undefined,
          }),
        );
        const grandchildPid = Number(await waitForFile(pidFile));
        assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 1);
        if (mode === "abort") controller.abort(new Error("test abort"));
        if (mode === "stop") command.stop();
        const result = await command.wait();
        await delay(100);
        if (mode === "abort") assert.deepEqual(result.errors, ["test abort"]);
        else assert.deepEqual(result.errors, []);
        assert.equal(result.cleanupTimedOut, false);
        if (mode === "timeout") assert.equal(result.timedOut, true);
        if (mode === "abort") assert.equal(result.cancelled, true);
        if (mode === "stop") assert.equal(result.stopped, true);
        if (mode === "natural-grandchild") assert.equal(result.exitCode, 0);
        assert.equal(
          isAlive(grandchildPid),
          false,
          `grandchild ${grandchildPid} survived ${mode} cleanup`,
        );
      } finally {
        f.dispose();
      }
    },
  );
}

test(
  "Darwin pipe capture enforces outputLimit and cleans up the child tree",
  { skip, timeout: 15_000 },
  async () => {
    const f = fixture();
    try {
      const result = await startManaged(
        f.spec(
          `
          process.stdout.write('x'.repeat(2048));
          setInterval(() => {}, 1000);
          `,
          {
            stdout: { capture: 64 },
            stderr: { capture: 64 },
            timeoutMs: 10_000,
          },
        ),
      ).wait();
      assert.equal(result.outputLimit, true);
      assert.equal(result.cleanupTimedOut, false);
      assert.equal(result.captured.stdout?.length, 64);
    } finally {
      f.dispose();
    }
  },
);
