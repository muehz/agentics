import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { withWindowsContainment } from "./testing/windows-containment.ts";
import { refusedPrimaryAdapter } from "./testing/windows-backup-source.ts";

interface Frame {
  phase: string;
  message?: string;
  pid?: number;
  launcherPid?: number;
  targetPid?: number;
  leafPid?: number;
  failures?: { name: string; message: string }[];
  sameCleanupPromise?: boolean;
  elapsedMs?: number;
  cleanupTimeoutMs?: number;
  exitSettled?: boolean;
  exitResult?: { exitCode: number | null; signal: string | null };
  exitError?: string;
  statusPresent?: boolean;
  targetStarted?: boolean;
}
const worker = fileURLToPath(
  new URL("./testing/windows-backup-worker.ts", import.meta.url),
);
for (const scenario of ["missing-helper", "fallback"] as const) {
  test(
    scenario === "missing-helper"
      ? "negative: a missing pre-adoption helper rejects startup before target execution"
      : "negative: refused Job termination reports incomplete cleanup with retained ownership",
    {
      skip:
        process.platform !== "win32" && "Windows Job cleanup requires Windows",
      timeout: 35_000,
    },
    async (t) => {
      const cwd = tmpdir();
      const directory = await mkdtemp(join(cwd, "agentics-windows-backup-"));
      let cleaned = false,
        failure: unknown;
      try {
        const adapter = await refusedPrimaryAdapter(directory, scenario);
        const env = Object.fromEntries(
          Object.entries(process.env).filter(([key]) =>
            [
              "SYSTEMROOT",
              "WINDIR",
              "PATH",
              "PSMODULEANALYSISCACHEPATH",
            ].includes(key.toUpperCase()),
          ),
        );
        const result = await withWindowsContainment(
          {
            command: process.execPath,
            args: [worker, scenario, directory, cwd, adapter],
            cwd,
            env: { ...env, TEMP: directory, TMP: directory },
            timeoutMs: 30_000,
          },
          async (control) => {
            try {
              const hello = (await control.nextFrame()) as Frame;
              assert.equal(hello.phase, "worker");
              assert.ok(hello.pid);
              const identity = (member: {
                pid: number;
                creationTime: string;
              }) => `${member.pid}:${member.creationTime}`;
              const baselineMembers = await control.snapshot();
              const baseline = new Set(baselineMembers.map(identity));
              assert.equal(baseline.size, baselineMembers.length);
              assert.ok(
                baselineMembers.some((member) => member.pid === hello.pid),
              );
              await control.send('{"op":"run"}');
              const started = (await control.nextFrame()) as Frame;
              if (scenario === "missing-helper") {
                assert.equal(
                  started.phase,
                  "done",
                  started.message ?? "missing helper did not settle startup",
                );
                assert.deepEqual(
                  started.failures?.map(({ message }) => message),
                  [
                    "windows job launcher failed: injected pre-adoption binding refusal",
                    "windows job launcher failed: cleanup helper failed",
                  ],
                );
                assert.equal(started.targetStarted, false);
                assert.equal(started.statusPresent, false);
                assert.deepEqual(
                  (await control.snapshot()).filter(
                    (member) => !baseline.has(identity(member)),
                  ),
                  [],
                  "pre-adoption failure must reap the launcher and helper",
                );
                return '{"ok":true}';
              }
              assert.equal(
                started.phase,
                "started",
                started.message ?? "adapter launch failed",
              );
              const members = await control.snapshot();
              const launcher = members.find(
                (member) => member.pid === started.launcherPid,
              );
              assert.ok(
                launcher,
                "live launcher must be an observed owned Job member before primary refusal",
              );
              const target = members.find(
                (member) => member.pid === started.targetPid,
              );
              const leaf = members.find(
                (member) => member.pid === started.leafPid,
              );
              assert.ok(target);
              assert.ok(leaf);
              await control.send('{"op":"refuse"}');
              const attempted = (await control.nextFrame()) as Frame;
              assert.equal(
                attempted.phase,
                "attempted",
                attempted.message ?? "primary refusal observation failed",
              );
              const remaining = new Set(
                (await control.snapshot()).map(identity),
              );
              for (const member of [launcher, target, leaf])
                assert.ok(
                  remaining.has(identity(member)),
                  `refusal prematurely released member ${identity(member)}`,
                );
              assert.equal(
                attempted.sameCleanupPromise,
                true,
                "repeated cleanup must share the one pending operation",
              );
              assert.deepEqual(attempted.failures, [
                {
                  name: "Error",
                  message:
                    "windows job launcher failed: injected Job termination refusal",
                },
                {
                  name: "ManagedCleanupDeadlineError",
                  message:
                    "windows job launcher failed: Job completion deadline exceeded",
                },
              ]);
              assert.equal(attempted.exitSettled, false);
              assert.equal(attempted.statusPresent, true);
              assert.ok(
                attempted.elapsedMs !== undefined &&
                  attempted.cleanupTimeoutMs !== undefined,
              );
              assert.ok(
                attempted.elapsedMs < attempted.cleanupTimeoutMs + 500,
                "backup must not add a second cleanup budget",
              );
              await control.send('{"op":"release"}');
              const done = (await control.nextFrame()) as Frame;
              assert.equal(
                done.phase,
                "done",
                done.message ?? "real launcher exit failed",
              );
              assert.equal(done.exitError, undefined);
              assert.equal(done.exitResult?.exitCode, 0);
              assert.equal(done.statusPresent, false);
              assert.deepEqual(
                (await control.snapshot()).filter(
                  (member) => !baseline.has(identity(member)),
                ),
                [],
                "released refusal fixture must leave no live Job member",
              );
              return '{"ok":true}';
            } catch (error) {
              failure = error;
              throw error;
            }
          },
        );
        cleaned = result.cleanup.confirmedEmpty;
        assert.equal(
          cleaned,
          true,
          "outer Job must confirm cleanup even when backup assertions fail",
        );
        assert.deepEqual(result.cleanup.errors, []);
        t.diagnostic(`outer Job cleanup confirmed for ${scenario}`);
        if (failure) throw failure;
        assert.equal(result.startupError, undefined);
        assert.equal(result.observationError, undefined);
        assert.equal(result.snapshotError, undefined);
        assert.deepEqual(result.observation, { ok: true });
      } finally {
        if (cleaned)
          await rm(directory, {
            recursive: true,
            force: true,
            maxRetries: 10,
            retryDelay: 100,
          });
      }
    },
  );
}
