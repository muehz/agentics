import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { withWindowsContainment } from "./testing/windows-containment.ts";
import {
  windowsCleanupHelperEnvironment,
  windowsLauncherEnvironment,
} from "./windows.ts";

const worker = fileURLToPath(
  new URL("./testing/windows-adapter-worker.ts", import.meta.url),
);
type Frame = {
  phase: string;
  message?: string;
  pid?: number;
  workerPid?: number;
  launcherPid?: number;
  targetPid?: number;
  actualTargetPid?: number;
  leafPid?: number;
  exit?: { exitCode: number | null; signal: string | null };
  stdout?: string;
  stderr?: string;
  statusDirectories?: string[];
  remainingStatusDirectories?: string[];
  launchJsonPresent?: boolean;
  failure?: string | null;
  targetStarted?: boolean;
  directories?: string[];
  cleanupError?: string;
  removed?: boolean;
  exits?: { exitCode: number | null; signal: string | null }[];
};

for (const scenario of [
  "quiet",
  "pipes",
  "status",
  "kill-tree",
  "natural-tree",
  "bad-cwd",
  "held-file",
  "consoleless",
]) {
  const timeoutMs =
    scenario === "held-file"
      ? 110_000
      : scenario === "consoleless"
        ? 65_000
        : 20_000;
  // oracle: TestWindowsJobContainsImmediateDescendantHeldPipeAndFile (kill-tree scenario)
  // oracle: TestWindowsLaunchFailuresCloseTerminateAndReap (bad-cwd scenario: a failure before the target is created only)
  // oracle: TestWindowsJobInJob (every scenario launches inside the outer containment Job)
  // oracle: TestWindowsOutputMatrixOverflowAndReuse (pipes scenario)
  test(
    scenario === "held-file"
      ? "windows completion: held file is immediately removable after cleanup"
      : `Windows adapter ${scenario} preserves its owned boundary`,
    {
      skip:
        process.platform !== "win32" && "Windows Job objects require Windows",
      timeout: timeoutMs + 10_000,
    },
    async (t) => {
      const cwd = tmpdir();
      const dir = await mkdtemp(join(cwd, "agentics-windows-adapter-"));
      let failure: unknown;
      let observedPid: number | undefined;
      try {
        const env = Object.fromEntries(
          ["SystemRoot", "WINDIR", "PATH", "PSModuleAnalysisCachePath"].flatMap(
            (key) =>
              process.env[key] === undefined ? [] : [[key, process.env[key]!]],
          ),
        );
        const result = await withWindowsContainment(
          {
            command: process.execPath,
            args: [worker, scenario, dir, cwd, String(timeoutMs)],
            cwd,
            env: { ...env, TEMP: dir, TMP: dir },
            timeoutMs,
          },
          async (control) => {
            try {
              const hello = (await control.nextFrame()) as Frame;
              assert.equal(hello.phase, "worker");
              assert.ok(hello.pid);
              observedPid = hello.pid;
              const baseline = await control.snapshot();
              const identity = (member: {
                pid: number;
                creationTime: string;
              }) => `${member.pid}:${member.creationTime}`;
              const baselineIdentities = new Set(baseline.map(identity));
              assert.equal(baselineIdentities.size, baseline.length);
              assert.ok(
                baseline.some((member) => member.pid === hello.pid),
                "test worker must be an observed outer Job member",
              );
              const assertNoNewMembers = async () => {
                assert.deepEqual(
                  (await control.snapshot()).filter(
                    (member) => !baselineIdentities.has(identity(member)),
                  ),
                  [],
                  "adapter left a live Job member before outer cleanup",
                );
              };
              await control.send('{"op":"run"}');
              if (scenario === "held-file") {
                for (let run = 0; run < 20; run++) {
                  const started = (await control.nextFrame()) as Frame;
                  assert.equal(
                    started.phase,
                    "started",
                    started.message ?? "held-file target did not start",
                  );
                  const members = await control.snapshot();
                  assert.ok(
                    members.some((member) => member.pid === started.targetPid),
                  );
                  assert.ok(
                    members.some((member) => member.pid === started.leafPid),
                  );
                  await control.send('{"op":"finish"}');
                  const done = (await control.nextFrame()) as Frame;
                  assert.equal(
                    done.phase,
                    "done",
                    done.message ?? "held-file cleanup did not finish",
                  );
                  assert.equal(done.removed, true);
                  await assertNoNewMembers();
                  if (run < 19) await control.send('{"op":"repeat"}');
                }
                return '{"ok":true}';
              }
              let frame = (await control.nextFrame()) as Frame;
              assert.notEqual(
                frame.phase,
                "failed",
                frame.message ?? "adapter worker failed",
              );
              if (scenario === "consoleless") {
                assert.equal(frame.phase, "consoleless-host");
                assert.ok(
                  (await control.snapshot()).some(
                    (member) => member.pid === frame.pid,
                  ),
                );
                await control.send('{"op":"finish"}');
                frame = (await control.nextFrame()) as Frame;
              }
              if (
                scenario === "status" ||
                scenario === "kill-tree" ||
                scenario === "natural-tree"
              ) {
                assert.equal(frame.phase, "started");
                assert.equal(frame.actualTargetPid, frame.targetPid);
                assert.notEqual(
                  frame.launcherPid,
                  frame.targetPid,
                  "launcher and target need distinct native identities",
                );
                const members = await control.snapshot();
                assert.ok(
                  members.some((member) => member.pid === frame.targetPid),
                  "target must be an observed outer Job member",
                );
                if (scenario !== "status")
                  assert.ok(
                    members.some((member) => member.pid === frame.leafPid),
                    "detached leaf must be observed alive before adapter cleanup",
                  );
                assert.equal(
                  frame.statusDirectories?.length,
                  1,
                  "the running launcher must retain one private status directory",
                );
                assert.equal(
                  frame.launchJsonPresent,
                  false,
                  "credential JSON must disappear before target execution",
                );
                await control.send('{"op":"finish"}');
                frame = (await control.nextFrame()) as Frame;
                assert.notEqual(
                  frame.phase,
                  "failed",
                  frame.message ?? "adapter worker failed",
                );
                assert.deepEqual(
                  frame.remainingStatusDirectories,
                  [],
                  "terminal adapter cleanup must remove its status directory",
                );
              }
              assert.equal(
                frame.phase,
                "done",
                frame.message ?? "adapter worker did not finish",
              );
              if (scenario === "natural-tree") {
                assert.equal(frame.exit?.exitCode, 0);
                assert.match(
                  frame.cleanupError ?? "",
                  /Job retained \d+ active members after natural exit/,
                );
              }
              if (scenario === "quiet" || scenario === "pipes") {
                assert.equal(
                  frame.exit?.exitCode,
                  23,
                  "native target exit code was lost",
                );
                assert.equal(frame.exit.signal, null);
                assert.notEqual(
                  frame.launcherPid,
                  frame.targetPid,
                  "launcher and target need distinct native identities",
                );
                assert.notEqual(
                  frame.workerPid,
                  frame.launcherPid,
                  "adapter must create a launcher process",
                );
                assert.equal(
                  frame.stdout,
                  "target stdout\n",
                  "launcher must not add stdout bytes",
                );
                assert.equal(
                  frame.stderr,
                  "target stderr\n",
                  "launcher must not add stderr bytes",
                );
              } else if (scenario === "consoleless") {
                assert.deepEqual(
                  frame.exits,
                  Array.from({ length: 10 }, () => ({
                    exitCode: 23,
                    signal: null,
                  })),
                );
              } else if (scenario === "bad-cwd") {
                assert.match(
                  frame.failure ?? "",
                  /^windows job launcher failed:/,
                  "native launch failure must not become successful fallback",
                );
                assert.equal(frame.targetStarted, false);
                assert.deepEqual(
                  frame.directories,
                  [],
                  "failed launch must release its private status directory",
                );
              }
              await assertNoNewMembers();
              return '{"ok":true}';
            } catch (error) {
              failure = error;
              throw error;
            }
          },
        );
        assert.equal(
          result.cleanup.confirmedEmpty,
          true,
          "outer Job cleanup must independently confirm no survivor",
        );
        assert.deepEqual(result.cleanup.errors, []);
        if (observedPid)
          t.diagnostic(`outer Job witnessed and cleaned worker ${observedPid}`);
        if (failure) throw failure;
        assert.equal(result.startupError, undefined);
        assert.equal(result.observationError, undefined);
        assert.equal(result.snapshotError, undefined);
        assert.deepEqual(result.observation, { ok: true });
      } finally {
        await rm(dir, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 100,
        });
      }
    },
  );
}

const reportsNothing = (): string | undefined => undefined;
const hostReporting =
  (values: Record<string, string>) =>
  (name: string): string | undefined =>
    values[name];

test("launcher PowerShell child environment is SYSTEMROOT, TEMP, TMP and the status directory when the host reports nothing", () => {
  assert.deepEqual(
    windowsLauncherEnvironment("C:\\Windows", "C:\\status", reportsNothing),
    {
      SYSTEMROOT: "C:\\Windows",
      TEMP: tmpdir(),
      TMP: tmpdir(),
      AGENTICS_LAUNCH_STATUS: "C:\\status",
    },
  );
});

test("launcher PowerShell child environment forwards the host's PSMODULEANALYSISCACHEPATH under its canonical name", () => {
  assert.deepEqual(
    windowsLauncherEnvironment(
      "C:\\Windows",
      "C:\\status",
      hostReporting({
        TEMP: "C:\\host-temp",
        TMP: "C:\\host-tmp",
        PSMODULEANALYSISCACHEPATH: "C:\\cache\\analysis",
      }),
    ),
    {
      SYSTEMROOT: "C:\\Windows",
      TEMP: "C:\\host-temp",
      TMP: "C:\\host-tmp",
      AGENTICS_LAUNCH_STATUS: "C:\\status",
      PSModuleAnalysisCachePath: "C:\\cache\\analysis",
    },
  );
});

test("cleanup helper PowerShell child environment is SYSTEMROOT, TEMP and TMP when the host reports nothing", () => {
  assert.deepEqual(
    windowsCleanupHelperEnvironment("C:\\Windows", reportsNothing),
    { SYSTEMROOT: "C:\\Windows", TEMP: tmpdir(), TMP: tmpdir() },
  );
});

test("cleanup helper PowerShell child environment forwards the host's PSMODULEANALYSISCACHEPATH", () => {
  assert.deepEqual(
    windowsCleanupHelperEnvironment(
      "C:\\Windows",
      hostReporting({ PSMODULEANALYSISCACHEPATH: "C:\\cache\\analysis" }),
    ),
    {
      SYSTEMROOT: "C:\\Windows",
      TEMP: tmpdir(),
      TMP: tmpdir(),
      PSModuleAnalysisCachePath: "C:\\cache\\analysis",
    },
  );
});

test("negative: PowerShell child environments never carry PSModulePath or another host variable", () => {
  const host = hostReporting({
    PSMODULEPATH: "C:\\modules",
    USERPROFILE: "C:\\Users\\someone",
    ANTHROPIC_API_KEY: "secret",
  });
  assert.deepEqual(
    Object.keys(windowsLauncherEnvironment("C:\\Windows", "C:\\status", host)),
    ["SYSTEMROOT", "TEMP", "TMP", "AGENTICS_LAUNCH_STATUS"],
  );
  assert.deepEqual(
    Object.keys(windowsCleanupHelperEnvironment("C:\\Windows", host)),
    ["SYSTEMROOT", "TEMP", "TMP"],
  );
});
