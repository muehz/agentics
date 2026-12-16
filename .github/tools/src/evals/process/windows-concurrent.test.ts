import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startManaged } from "./index.ts";

const temps: string[] = [];
after(() => {
  for (const dir of temps)
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

test(
  "Windows Job ledger owns and cleans up eight concurrent process trees with descendants",
  { skip: process.platform !== "win32" && "Windows only", timeout: 90_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentics-win-concurrent-"));
    temps.push(dir);

    // 4 naturally-exiting trees (each spawns a short-lived descendant) and
    // 4 timed-out trees (each spawns a long-lived descendant that must die with the Job).
    const runs = Array.from({ length: 8 }, (_, index) => {
      const hang = index >= 4;
      const pidFile = join(dir, `descendant-${index}.pid`);
      const script = hang
        ? [
            `const { spawn } = require('node:child_process');`,
            `const { writeFileSync } = require('node:fs');`,
            `const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });`,
            `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
            `setInterval(() => {}, 1000);`,
          ].join(" ")
        : [
            `const { spawnSync } = require('node:child_process');`,
            `const { writeFileSync } = require('node:fs');`,
            `const r = spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 100)']);`,
            `writeFileSync(${JSON.stringify(pidFile)}, String(r.pid || 0));`,
            `process.stdout.write('ok-' + ${index});`,
          ].join(" ");
      return { index, hang, pidFile, script };
    });

    const results = await Promise.all(
      runs.map(async ({ index, hang, pidFile, script }) => {
        const res = await startManaged({
          command: process.execPath,
          args: ["-e", script],
          cwd: dir,
          env: {
            SYSTEMROOT: process.env.SYSTEMROOT ?? "C:\\Windows",
            TEMP: process.env.TEMP ?? tmpdir(),
            TMP: process.env.TMP ?? tmpdir(),
          },
          stdout: { capture: 4096 },
          stderr: { capture: 4096 },
          // All eight native launchers start under the same CPU budget.
          // Allow the hanging trees to publish a live descendant first.
          timeoutMs: hang ? 15_000 : 30_000,
          cleanupTimeoutMs: 5_000,
        }).wait();
        return { index, hang, pidFile, res };
      }),
    );

    // Give the OS a brief moment to reap handles, then verify zero surviving descendants.
    await delay(100);
    for (const { index, hang, pidFile, res } of results) {
      if (!hang) {
        assert.equal(
          res.exitCode,
          0,
          `tree ${index} failed: ${res.errors.join("; ")}`,
        );
        assert.deepEqual(res.errors, [], `tree ${index} had errors`);
        assert.equal(
          res.cleanupTimedOut,
          false,
          `tree ${index} cleanup timed out`,
        );
        assert.equal(res.captured.stdout?.toString("utf8"), `ok-${index}`);
      } else {
        assert.equal(res.timedOut, true, `tree ${index} should have timed out`);
        assert.equal(
          res.cleanupTimedOut,
          false,
          `tree ${index} cleanup timed out: ${res.errors.join("; ")}`,
        );
        assert.ok(
          existsSync(pidFile),
          `tree ${index} timed out before it reported its descendant: ${res.errors.join("; ")}`,
        );
        const childPid = Number(readFileSync(pidFile, "utf8").trim());
        assert.ok(
          Number.isInteger(childPid) && childPid > 0,
          `tree ${index} pid`,
        );
        assert.equal(
          isAlive(childPid),
          false,
          `descendant PID ${childPid} of tree ${index} survived Job termination`,
        );
      }
    }
  },
);
