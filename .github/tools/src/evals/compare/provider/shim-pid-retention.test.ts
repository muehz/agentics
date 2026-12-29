import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  WindowsNativeError,
  loadWindowsNative,
} from "../../process/windows-native.ts";
import { createSandbox } from "../fixture.ts";
import type { ScenarioService } from "../scenario.ts";
import { installShims, mergeShimEnv } from "../shims/install.ts";
import { readShimRecords } from "../shims/records.ts";
import { cleanEnv } from "../spawn.ts";
import { canonicalTmpdir } from "../testing/tmp.ts";
import { providerFixture } from "./fixture.ts";
import { runWithShimLifecycle } from "./shim-lifecycle.ts";
import { shimServices } from "./shim-services.ts";

const repoRoot = fileURLToPath(new URL("../../../../../../", import.meta.url));
const ERROR_INVALID_PARAMETER = 87;
const win32Only = {
  skip:
    process.platform !== "win32" ? "Windows-only PID handle retention" : false,
};

const samplePrompt = [
  'asset must be exactly "skills/handoff/SKILL.md"',
  "Scenario heading: happy",
  "Configuration: with_skill. Report this exact configuration.",
  "",
].join("\n");

const sampleBank = [
  "# handoff",
  "",
  "## happy",
  "",
  "Assertions:",
  "- **H-1:** Sample assertion.",
  "",
].join("\n");

type PidProbe =
  | {
      readonly open: true;
      readonly exited: boolean;
      readonly creationTime: bigint;
    }
  | { readonly open: false; readonly code: number };

function probePidHandle(pid: number): PidProbe {
  const native = loadWindowsNative();
  let handle: bigint;
  try {
    handle = native.openMember(BigInt(pid));
  } catch (cause) {
    if (cause instanceof WindowsNativeError)
      return { open: false, code: cause.code };
    throw cause;
  }
  try {
    return {
      open: true,
      exited: native.waitZero(handle),
      creationTime: native.creationTime(handle),
    };
  } finally {
    native.close(handle);
  }
}

function assertRetainedExited(pid: number, label: string): bigint {
  const probe = probePidHandle(pid);
  assert.equal(probe.open, true, `${label}: expected pid ${pid} to be open`);
  assert.equal(
    probe.exited,
    true,
    `${label}: expected pid ${pid} to have exited`,
  );
  return probe.creationTime;
}

async function assertReleased(
  pid: number,
  creationTime: bigint,
  label: string,
): Promise<void> {
  // Libuv closes ChildProcess handles asynchronously after emitting "close".
  const deadline = performance.now() + 500;
  for (;;) {
    const after = probePidHandle(pid);
    if (!after.open) {
      assert.equal(
        after.code,
        ERROR_INVALID_PARAMETER,
        `${label}: unexpected OpenProcess error ${after.code} for pid ${pid}`,
      );
      return;
    }
    if (after.creationTime !== creationTime) return;
    if (performance.now() >= deadline)
      assert.fail(
        `${label}: expected Windows process handle for pid ${pid} to be released`,
      );
    await delay(10);
  }
}

function makeWorkDir(root: string): string {
  const workDir = join(root, "work");
  mkdirSync(join(workDir, "_eval"), { recursive: true });
  writeFileSync(join(workDir, "_eval", "bank.md"), sampleBank);
  return workDir;
}

async function withFixtureService(
  body: (ctx: { service: ScenarioService; workDir: string }) => Promise<void>,
): Promise<void> {
  const sandbox = createSandbox();
  try {
    providerFixture({ sandbox, repoRoot });
    const workDir = makeWorkDir(sandbox.root);
    const service = await shimServices({ lanes: ["claude"] })({
      sandbox,
      repoRoot,
    });
    await body({ service, workDir });
  } finally {
    sandbox.dispose();
  }
}

async function runClaudeShim(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): Promise<{ code: number | null; stderr: string }> {
  const binDir = env.PATH?.split(";")[0];
  assert.ok(binDir, "shim PATH must start with the installed bin directory");
  const child = spawn(join(binDir, "claude.exe"), ["--model", "fixture"], {
    cwd,
    env: { ...env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let settled = false;
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", (err) => {
      settled = true;
      reject(err);
    });
    child.once("close", (exitCode) => {
      settled = true;
      resolve(exitCode);
    });
  });
  try {
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.stdout.resume();
    child.stdin.end(samplePrompt);
    return { code: await exited, stderr };
  } finally {
    if (!settled) {
      child.stdin.destroy();
      child.kill();
      await exited.catch(() => {});
    }
  }
}

async function runUnrelatedChild(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): Promise<{ pid: number; creationTime: bigint }> {
  const child = spawn(
    process.execPath,
    [
      "-e",
      "process.stdin.resume(); process.stdin.on('end', () => process.exit(0));",
    ],
    {
      cwd,
      env: { ...env },
      stdio: ["pipe", "ignore", "ignore"],
      windowsHide: true,
    },
  );
  let settled = false;
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", (err) => {
      settled = true;
      reject(err);
    });
    child.once("close", (code) => {
      settled = true;
      resolve(code);
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", reject);
    });
    assert.ok(child.pid, "unrelated child must have a pid");
    const live = probePidHandle(child.pid);
    assert.equal(live.open, true);
    assert.equal(live.exited, false);
    child.stdin.end();
    assert.equal(await exited, 0);
    return { pid: child.pid, creationTime: live.creationTime };
  } finally {
    if (!settled) {
      child.stdin.destroy();
      child.kill();
      await exited.catch(() => {});
    }
  }
}

test(
  "shimServices retains exited Windows shim PIDs through observation and releases them on finish",
  win32Only,
  async () => {
    await withFixtureService(async ({ service, workDir }) => {
      const retained = new Map<number, bigint>();
      let observedBeforeFinish = false;
      let checkedAfterFinish = false;

      const result = await runWithShimLifecycle(
        service,
        async (svc, recordDir) => {
          for (let i = 0; i < 3; i++) {
            const run = await runClaudeShim(svc.env!, workDir);
            assert.equal(run.code, 0, run.stderr);
          }
          await delay(50);
          const rows = readShimRecords(recordDir);
          assert.equal(rows.length, 3);
          for (const { value } of rows) {
            assert.equal(value.role, "shim");
            retained.set(
              value.pid,
              assertRetainedExited(value.pid, "before finish"),
            );
          }
        },
        {
          beforeFinish(records) {
            assert.equal(records.length, 3);
            for (const [pid, creationTime] of retained) {
              assert.equal(
                assertRetainedExited(pid, "through C4 observation"),
                creationTime,
              );
            }
            observedBeforeFinish = true;
          },
          async afterFinish() {
            for (const [pid, creationTime] of retained) {
              await assertReleased(pid, creationTime, "after finish");
            }
            checkedAfterFinish = true;
          },
        },
      );

      assert.equal(observedBeforeFinish, true);
      assert.equal(checkedAfterFinish, true);
      assert.deepEqual(result.c4.survivors, []);
      assert.deepEqual(result.c4.problems, []);
      assert.deepEqual(result.c4.observationErrors, []);
    });
  },
);

test(
  "shimServices releases retained Windows shim PID handles when the lifecycle body throws",
  win32Only,
  async () => {
    await withFixtureService(async ({ service, workDir }) => {
      const bodyErr = new Error("intentional lifecycle body failure");
      let shimPid = 0;
      let shimCreationTime = 0n;
      let afterFinishRan = false;

      await assert.rejects(
        runWithShimLifecycle(
          service,
          async (svc, recordDir) => {
            const run = await runClaudeShim(svc.env!, workDir);
            assert.equal(run.code, 0, run.stderr);
            await delay(50);
            const rows = readShimRecords(recordDir);
            assert.equal(rows.length, 1);
            shimPid = rows[0]!.value.pid;
            shimCreationTime = assertRetainedExited(
              shimPid,
              "before body error",
            );
            throw bodyErr;
          },
          {
            async afterFinish() {
              await assertReleased(
                shimPid,
                shimCreationTime,
                "after failed body",
              );
              afterFinishRan = true;
            },
          },
        ),
        (error: unknown) => error === bodyErr,
      );

      assert.equal(afterFinishRan, true);
      await assertReleased(shimPid, shimCreationTime, "after rejection");
    });
  },
);

test(
  "negative control: unrelated child process inside active shimServices is not retained",
  win32Only,
  async () => {
    await withFixtureService(async ({ service, workDir }) => {
      await runWithShimLifecycle(service, async (svc) => {
        const unrelated = await runUnrelatedChild(svc.env!, workDir);
        await assertReleased(
          unrelated.pid,
          unrelated.creationTime,
          "unrelated child in active service",
        );
      });
    });
  },
);

test(
  "negative control: standalone installShims invocation outside shimServices does not retain its exited PID",
  win32Only,
  async () => {
    const standaloneRoot = mkdtempSync(
      join(canonicalTmpdir(), "agentics-standalone-shim-"),
    );
    try {
      const workDir = makeWorkDir(standaloneRoot);
      const standaloneRecords = join(standaloneRoot, "records");
      const scriptPath = join(standaloneRoot, "script.json");
      writeFileSync(
        scriptPath,
        JSON.stringify({
          rules: [{ match: "", responses: [{ mode: "card" }] }],
        }),
      );
      const installed = await installShims(join(standaloneRoot, "install"), {
        lanes: ["claude"],
        env: mergeShimEnv(cleanEnv(), {
          AGENTICS_EVAL_SHIM_DIR: standaloneRecords,
          AGENTICS_EVAL_SHIM_SCRIPT: scriptPath,
        }),
      });
      const standaloneRun = await runClaudeShim(installed.env, workDir);
      assert.equal(standaloneRun.code, 0, standaloneRun.stderr);
      await delay(50);
      const standaloneRows = readShimRecords(standaloneRecords);
      assert.equal(standaloneRows.length, 1);
      const pid = standaloneRows[0]!.value.pid;
      const probe = probePidHandle(pid);
      if (!probe.open) {
        assert.equal(
          probe.code,
          ERROR_INVALID_PARAMETER,
          `unexpected OpenProcess error ${probe.code} for standalone shim pid ${pid}`,
        );
      } else {
        assert.equal(
          probe.exited,
          false,
          "standalone shim outside shimServices must not keep an exited PID handle open",
        );
      }
    } finally {
      rmSync(standaloneRoot, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    }
  },
);
