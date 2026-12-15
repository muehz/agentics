import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { installShim } from "./install.ts";

// The descendant ends itself after this lifetime; every wait below is bounded by it.
const descendantLifetimeMs = 4000;
const closeBoundMs = 1500;
const entrySource = `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const descendant = spawn(process.execPath, ["-e", "setTimeout(() => {}, ${descendantLifetimeMs})"], {
  detached: true,
  stdio: "ignore",
  windowsHide: true,
});
descendant.unref();
writeFileSync(process.argv[3], String(descendant.pid));
`;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw cause;
  }
}

test(
  "Windows wrapper stdio reaches end-of-file while a detached shim descendant lives",
  {
    skip:
      process.platform !== "win32" &&
      "the compiled .NET wrapper and its handle inheritance exist only on Windows",
  },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "agentics-handle-isolation-"));
    const pids: number[] = [];
    t.after(async () => {
      // Bounded cleanup by recorded PID only; a passing run leaves nothing to stop.
      for (const pid of pids) if (alive(pid)) process.kill(pid);
      for (let i = 0; i < 20 && pids.some(alive); i++) await delay(100);
      t.diagnostic(
        `recorded pids=${JSON.stringify(pids)} alive=${JSON.stringify(pids.filter(alive))}`,
      );
      await rm(home, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 100,
      });
    });
    const entry = join(home, "entry.mjs");
    const pidFile = join(home, "descendant.pid");
    writeFileSync(entry, entrySource);
    const installed = await installShim(
      { dir: join(home, "shim"), lane: "codex", entry, env: process.env },
      { extraDirectories: () => [] },
    );
    const started = performance.now();
    const wrapper = spawn(join(installed.binDir, "codex.exe"), [pidFile], {
      cwd: home,
      env: installed.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    assert.ok(wrapper.pid, "wrapper failed to start");
    pids.push(wrapper.pid);
    wrapper.stdin.end();
    wrapper.stdout.resume();
    wrapper.stderr.resume();
    const at = (event: Promise<unknown>) =>
      event.then(() => performance.now() - started);
    const exited = at(
      new Promise((resolve) => wrapper.once("exit", (code) => resolve(code))),
    );
    const stdoutClosed = at(
      new Promise((resolve) => wrapper.stdout.once("close", resolve)),
    );
    const stderrClosed = at(
      new Promise((resolve) => wrapper.stderr.once("close", resolve)),
    );
    let descendantAtClose: boolean | undefined;
    const closed = Promise.all([stdoutClosed, stderrClosed]).then((times) => {
      // The entry writes this file before it exits, so it exists before stdio can close.
      descendantAtClose = alive(Number(readFileSync(pidFile, "utf8")));
      return times;
    });
    const exitMs = await Promise.race([
      exited,
      delay(10000, undefined, { ref: false }).then(() => {
        throw new Error("wrapper did not exit within 10 s");
      }),
    ]);
    assert.equal(wrapper.exitCode, 0, "wrapper relays the entry's exit code");
    const descendant = Number(readFileSync(pidFile, "utf8"));
    assert.ok(Number.isInteger(descendant) && descendant > 0);
    pids.push(descendant);
    assert.equal(
      alive(descendant),
      true,
      "descendant must outlive the wrapper",
    );
    const timeline = await Promise.race([
      closed,
      delay(descendantLifetimeMs + 3000, undefined, { ref: false }).then(
        () => undefined,
      ),
    ]);
    const [stdoutMs, stderrMs] = timeline ?? [Infinity, Infinity];
    t.diagnostic(
      `wrapper pid=${wrapper.pid} descendant pid=${descendant} exit=${exitMs.toFixed(0)}ms stdoutClose=${stdoutMs.toFixed(0)}ms stderrClose=${stderrMs.toFixed(0)}ms descendantAliveAtClose=${descendantAtClose}`,
    );
    assert.ok(
      stdoutMs - exitMs <= closeBoundMs &&
        stderrMs - exitMs <= closeBoundMs &&
        descendantAtClose === true,
      `wrapper stdio stayed open while the detached descendant lived: exit=${exitMs.toFixed(0)}ms stdoutClose=${stdoutMs.toFixed(0)}ms stderrClose=${stderrMs.toFixed(0)}ms descendantAliveAtClose=${descendantAtClose}`,
    );
    for (let i = 0; i < 50 && alive(descendant); i++) await delay(100);
    assert.equal(alive(descendant), false, "descendant ends on its own");
  },
);
