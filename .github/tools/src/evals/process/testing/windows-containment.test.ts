import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const runner = fileURLToPath(
  new URL("./windows-containment-runner.ts", import.meta.url),
);
const wrapper =
  process.env.AGENTICS_CONTAINMENT_BOOTSTRAP_OVERRIDE ??
  fileURLToPath(
    new URL("./windows-containment-bootstrap.ps1", import.meta.url),
  );

test(
  "negative: independently owned nonmember handle is rejected by bootstrap Job witness",
  { skip: process.platform !== "win32", timeout: 40_000 },
  async (t) => {
    const mainDir = await mkdtemp(
      join(tmpdir(), "agentics-outer-nonmember-main-"),
    );
    const outsiderDir = await mkdtemp(
      join(tmpdir(), "agentics-outer-nonmember-other-"),
    );
    const baseEnv = Object.fromEntries(
      [
        "SystemRoot",
        "WINDIR",
        "PATH",
        "TEMP",
        "TMP",
        "PSModuleAnalysisCachePath",
      ].flatMap((key) =>
        process.env[key] === undefined ? [] : [[key, process.env[key]!]],
      ),
    );
    const command =
      "& ([ScriptBlock]::Create([IO.File]::ReadAllText($env:AGENTICS_OUTER_TEST_BOOTSTRAP)))";
    const args = [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(command, "utf16le").toString("base64"),
    ];
    const makeEnv = (dir: string, scenario: string) => ({
      ...baseEnv,
      AGENTICS_STDIN_ORACLE_NODE: process.execPath,
      AGENTICS_STDIN_ORACLE_RUNNER: runner,
      AGENTICS_STDIN_ORACLE_SOURCE: scenario,
      AGENTICS_STDIN_ORACLE_OUTPUT: dir,
      AGENTICS_OUTER_TEST_BOOTSTRAP: wrapper,
    });
    const outsider = spawn("powershell.exe", args, {
      env: makeEnv(outsiderDir, "bootstrap-outsider"),
      windowsHide: true,
      stdio: ["ignore", "ignore", "ignore"],
    });
    const outsiderExit = once(outsider, "close");
    const outsiderStop = setTimeout(() => outsider.kill(), 25_000);
    outsiderStop.unref();
    let primary: ReturnType<typeof spawn> | undefined;
    let primaryExit: Promise<unknown[]> | undefined;
    let outsiderPid: number | undefined;
    let outsiderTime: string | undefined;
    let cleanupError: unknown;
    try {
      const readyDeadline = Date.now() + 8000;
      while (Date.now() < readyDeadline) {
        try {
          const identity = JSON.parse(
            await readFile(join(outsiderDir, "outsider-identity.json"), "utf8"),
          );
          outsiderPid = identity.pid;
          outsiderTime = identity.creationTime;
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }
      assert.ok(outsiderPid, "independently Job-owned outsider must start");
      assert.match(
        outsiderTime ?? "",
        /^(0|[1-9][0-9]*)$/,
        "outsider FILETIME must remain exact decimal text",
      );
      assert.equal(
        outsider.exitCode,
        null,
        "outsider Job owner must remain alive",
      );
      await writeFile(
        join(mainDir, "nonmember-control.json"),
        JSON.stringify({ pid: outsiderPid, creationTime: outsiderTime }),
      );
      primary = spawn("powershell.exe", args, {
        env: makeEnv(mainDir, "bootstrap-nonmember"),
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      assert.ok(primary.stdout);
      let output = "";
      primary.stdout.setEncoding("utf8");
      primary.stdout.on("data", (chunk) => {
        if (output.length < 65_536)
          output += chunk.slice(0, 65_536 - output.length);
      });
      primaryExit = once(primary, "close");
      const primaryStop = setTimeout(() => primary?.kill(), 15_000);
      primaryStop.unref();
      try {
        const [code] = await primaryExit;
        assert.notEqual(
          code,
          0,
          "bootstrap must reject an independently owned nonmember handle",
        );
        if (output.includes("BOOTSTRAP_NONMEMBER_WRONGLY_ACCEPTED"))
          t.diagnostic(
            "bootstrap wrongly accepted nonmember with its own matching FILETIME",
          );
        assert.equal(
          output.includes("BOOTSTRAP_NONMEMBER_REJECTED"),
          true,
          "IsProcessInJob must reject the substituted held handle",
        );
      } finally {
        clearTimeout(primaryStop);
      }
    } finally {
      clearTimeout(outsiderStop);
      if (primary?.exitCode === null && primary.signalCode === null)
        primary.kill();
      if (outsider.exitCode === null && outsider.signalCode === null)
        outsider.kill();
      await Promise.all([primaryExit, outsiderExit]);
      const observed = new Set<number>();
      if (outsiderPid) observed.add(outsiderPid);
      try {
        const request = JSON.parse(
          await readFile(join(mainDir, "precleanup-request.json"), "utf8"),
        );
        if (Number.isInteger(request.pid)) observed.add(request.pid);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          cleanupError ??= error;
      }
      const pids = [...observed];
      const deadline = Date.now() + 5000;
      while (
        cleanupError === undefined &&
        observed.size &&
        Date.now() < deadline
      ) {
        for (const pid of observed) {
          try {
            process.kill(pid, 0);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ESRCH")
              observed.delete(pid);
            else {
              cleanupError ??= error;
              break;
            }
          }
        }
        if (cleanupError === undefined && observed.size)
          await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const unresolved = [...observed];
      for (const dir of [mainDir, outsiderDir])
        await rm(dir, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 100,
        });
      if (cleanupError === undefined) {
        assert.deepEqual(
          unresolved,
          [],
          "both independently owned Jobs must terminate their observed members",
        );
        t.diagnostic(
          `owned nonmember-control processes ${pids.join(", ")} exited`,
        );
      }
    }
    if (cleanupError !== undefined) throw cleanupError;
  },
);

test(
  "negative: cooperative pre-ack fixture only spawns after acknowledgement",
  { skip: process.platform !== "win32", timeout: 30_000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "agentics-outer-preack-control-"));
    const env = {
      ...Object.fromEntries(
        [
          "SystemRoot",
          "WINDIR",
          "PATH",
          "TEMP",
          "TMP",
          "PSModuleAnalysisCachePath",
        ].flatMap((key) =>
          process.env[key] === undefined ? [] : [[key, process.env[key]!]],
        ),
      ),
      AGENTICS_STDIN_ORACLE_NODE: process.execPath,
      AGENTICS_STDIN_ORACLE_RUNNER: runner,
      AGENTICS_STDIN_ORACLE_SOURCE: "bootstrap-preack",
      AGENTICS_STDIN_ORACLE_OUTPUT: dir,
      AGENTICS_OUTER_TEST_BOOTSTRAP: wrapper,
      ...(process.env.AGENTICS_PREACK_WORKER
        ? { AGENTICS_PREACK_WORKER: process.env.AGENTICS_PREACK_WORKER }
        : {}),
    };
    const command =
      "& ([ScriptBlock]::Create([IO.File]::ReadAllText($env:AGENTICS_OUTER_TEST_BOOTSTRAP)))";
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(command, "utf16le").toString("base64"),
      ],
      { env, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
    );
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (data) => {
      if (output.length < 65536) output += data.slice(0, 65536 - output.length);
    });
    const exited = once(child, "close");
    const timer = setTimeout(() => child.kill(), 15_000);
    timer.unref();
    let cleanupError: unknown;
    try {
      const [code] = await exited;
      clearTimeout(timer);
      if (output.includes("PREACK_EARLY_DETECTED"))
        t.diagnostic("cooperative fixture spawned before acknowledgement");
      assert.equal(code, 0, "bootstrap pre-ack positive control must succeed");
      const ids = /PREACK_WORKER_PID=(\d+) PREACK_CHILD_PID=(\d+)/.exec(output);
      assert.ok(ids, "cooperative fixture must confirm descendant after ack");
      const remaining = new Set([Number(ids[1]), Number(ids[2])]);
      const deadline = Date.now() + 5000;
      while (remaining.size && Date.now() < deadline) {
        for (const pid of remaining) {
          try {
            process.kill(pid, 0);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ESRCH")
              remaining.delete(pid);
            else throw error;
          }
        }
        if (remaining.size)
          await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.deepEqual(
        [...remaining],
        [],
        "bootstrap Job must clean cooperative fixture",
      );
      t.diagnostic(`owned pre-ack worker ${ids[1]} and child ${ids[2]} exited`);
    } finally {
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await exited;
      }
      const ownedIds = new Set<number>();
      const reportedWorker = /PREACK_OWN_WORKER_PID=(\d+)/.exec(output);
      const reportedRunner = /ORACLE_RUNNER_PID=(\d+)/.exec(output);
      if (reportedWorker) ownedIds.add(Number(reportedWorker[1]));
      if (reportedRunner) ownedIds.add(Number(reportedRunner[1]));
      if (child.pid) ownedIds.add(child.pid);
      try {
        const marker = JSON.parse(
          await readFile(join(dir, "preack-child.json"), "utf8"),
        );
        if (Number.isInteger(marker.childPid)) ownedIds.add(marker.childPid);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          cleanupError ??= error;
      }
      const observed = [...ownedIds];
      const end = Date.now() + 5000;
      while (cleanupError === undefined && ownedIds.size && Date.now() < end) {
        for (const pid of ownedIds) {
          try {
            process.kill(pid, 0);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ESRCH")
              ownedIds.delete(pid);
            else {
              cleanupError ??= error;
              break;
            }
          }
        }
        if (cleanupError === undefined && ownedIds.size)
          await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const unresolved = [...ownedIds];
      await rm(dir, { recursive: true, force: true });
      if (cleanupError === undefined) {
        assert.deepEqual(
          unresolved,
          [],
          "trusted bootstrap must clean all observed pre-ack fixture processes",
        );
        if (reportedWorker)
          t.diagnostic(
            `owned pre-ack fixture processes ${observed.join(", ")} exited`,
          );
      }
    }
    if (cleanupError !== undefined) throw cleanupError;
  },
);

test(
  "negative: bootstrap Job kills the owned detached fixture on wrapper loss",
  { skip: process.platform !== "win32", timeout: 30_000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "agentics-outer-job-control-"));
    const env = {
      ...Object.fromEntries(
        [
          "SystemRoot",
          "WINDIR",
          "PATH",
          "TEMP",
          "TMP",
          "PSModuleAnalysisCachePath",
        ].flatMap((key) =>
          process.env[key] === undefined ? [] : [[key, process.env[key]!]],
        ),
      ),
      AGENTICS_STDIN_ORACLE_NODE: process.execPath,
      AGENTICS_STDIN_ORACLE_RUNNER: runner,
      AGENTICS_STDIN_ORACLE_SOURCE: "bootstrap-control",
      AGENTICS_STDIN_ORACLE_OUTPUT: dir,
      AGENTICS_OUTER_TEST_BOOTSTRAP: wrapper,
    };
    const command =
      "& ([ScriptBlock]::Create([IO.File]::ReadAllText($env:AGENTICS_OUTER_TEST_BOOTSTRAP)))";
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(command, "utf16le").toString("base64"),
      ],
      { env, windowsHide: true, stdio: ["ignore", "ignore", "ignore"] },
    );
    const exited = once(child, "exit");
    const stop = setTimeout(() => child.kill(), 15_000);
    stop.unref();
    let record: { runnerPid: number; childPid: number } | undefined;
    try {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        try {
          record = JSON.parse(
            await readFile(join(dir, "bootstrap-control.json"), "utf8"),
          );
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
      assert.ok(
        record?.runnerPid && record.childPid,
        "owned runner and detached child must start",
      );
      child.kill();
      await exited;
      clearTimeout(stop);
      const remaining = new Set([record.runnerPid, record.childPid]);
      const deadline2 = Date.now() + 5000;
      while (remaining.size && Date.now() < deadline2) {
        for (const pid of remaining) {
          try {
            process.kill(pid, 0);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ESRCH")
              remaining.delete(pid);
            else throw error;
          }
        }
        if (remaining.size)
          await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.deepEqual(
        [...remaining],
        [],
        "bootstrap Job must terminate all observed children",
      );
      t.diagnostic(
        `bootstrap ${child.pid}, runner ${record.runnerPid} and detached child ${record.childPid} exited`,
      );
    } finally {
      clearTimeout(stop);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await exited;
      }
      await rm(dir, { recursive: true, force: true });
    }
  },
);

for (const scenario of [
  "positive",
  "exited-member",
  "observe-error",
  "observe-unsanitized",
  "malformed",
  "startup",
  "fragmented",
  "concurrent",
  "burst",
  "echo",
  "large-send",
  "concurrent-send",
  "oversized-config",
  "valid-crlf",
  "max-frame",
  "max-frame-crlf",
  "oversized",
  "invalid-utf8",
  "partial-eof",
  "spoof-ready",
  "unknown-envelope",
  "registration-capability",
  "nonfinite",
  "clean-eof",
  "broken-pipe",
  "timeout",
  "pre-assignment",
  "pre-registration",
  "post-ready-eof",
  "cleanup-unconfirmed",
]) {
  const needsBuild = ["partial-eof", "clean-eof", "broken-pipe"].includes(
    scenario,
  );
  test(
    `negative: Windows outer containment retains ${scenario} and cleanup evidence`,
    {
      skip: process.platform !== "win32",
      timeout: needsBuild ? 120_000 : 40_000,
    },
    async (t) => {
      const dir = await mkdtemp(join(tmpdir(), "agentics-outer-job-test-"));
      const env = {
        ...Object.fromEntries(
          [
            "SystemRoot",
            "WINDIR",
            "PATH",
            "TEMP",
            "TMP",
            "PSModuleAnalysisCachePath",
          ].flatMap((key) =>
            process.env[key] === undefined ? [] : [[key, process.env[key]!]],
          ),
        ),
        AGENTICS_STDIN_ORACLE_NODE: process.execPath,
        AGENTICS_STDIN_ORACLE_RUNNER: runner,
        AGENTICS_STDIN_ORACLE_SOURCE: scenario,
        AGENTICS_STDIN_ORACLE_OUTPUT: dir,
        AGENTICS_OUTER_TEST_BOOTSTRAP: wrapper,
        ...(process.env.AGENTICS_CONTAINMENT_TEST_STUB
          ? {
              AGENTICS_CONTAINMENT_TEST_STUB:
                process.env.AGENTICS_CONTAINMENT_TEST_STUB,
            }
          : {}),
      };
      const child = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          Buffer.from(
            "& ([ScriptBlock]::Create([IO.File]::ReadAllText($env:AGENTICS_OUTER_TEST_BOOTSTRAP)))",
            "utf16le",
          ).toString("base64"),
        ],
        { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "",
        stderr = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        if (stdout.length < 65_536)
          stdout += chunk.slice(0, 65_536 - stdout.length);
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        if (stderr.length < 65_536)
          stderr += chunk.slice(0, 65_536 - stderr.length);
      });
      const exited = once(child, "close");
      const timer = setTimeout(
        () => child.kill(),
        needsBuild ? 95_000 : 30_000,
      );
      timer.unref();
      try {
        const [code] = await exited;
        clearTimeout(timer);
        const runnerPid = /ORACLE_RUNNER_PID=(\d+)/.exec(stdout);
        if (runnerPid)
          assert.throws(() => process.kill(Number(runnerPid[1]), 0), {
            code: "ESRCH",
          });
        if (child.pid)
          assert.throws(() => process.kill(child.pid!, 0), { code: "ESRCH" });
        const witness = /BOOTSTRAP_VERIFY_PID=(\d+)/.exec(stdout);
        if (witness) {
          const pid = Number(witness[1]);
          const end = Date.now() + 5000;
          let gone = false;
          while (Date.now() < end) {
            try {
              process.kill(pid, 0);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === "ESRCH") {
                gone = true;
                break;
              }
              throw error;
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
          assert.equal(
            gone,
            true,
            "independent bootstrap Job must ultimately release the observed child",
          );
          t.diagnostic(`observed bootstrap child ${pid} exited`);
        }
        if (stdout.includes("BOOTSTRAP_WITNESS_REJECTED"))
          t.diagnostic(
            "independent bootstrap rejected absent or mismatched pre-cleanup witness",
          );
        if (stdout.includes("BOOTSTRAP_CALLBACK_MISSING"))
          t.diagnostic(
            "candidate did not invoke the pre-cleanup observation callback",
          );
        if (stdout.includes("INTERNAL_SEND_CAP_REJECTED"))
          t.diagnostic("the helper control frame exceeded its cap");
        if (stdout.includes("CONCURRENT_SEND_FAILED"))
          t.diagnostic(
            "concurrent sends did not preserve complete FIFO frames",
          );
        if (stdout.includes("NONFINITE_ACCEPTED"))
          t.diagnostic("inbound non-finite JSON was silently accepted");
        t.diagnostic(
          `owned bootstrap ${child.pid} and runner ${runnerPid?.[1] ?? "not-started"} exited`,
        );
        assert.equal(
          code,
          0,
          `owned containment scenario ${scenario} failed:\n${stdout}\n${stderr}`,
        );
        assert.match(stdout, /CONTAINMENT_CASE_OK/);
        if (scenario === "cleanup-unconfirmed")
          assert.match(
            stdout,
            /BOOTSTRAP_CHILD_ABSENT=\d+/,
            "independent bootstrap Job must observe child removal before closing",
          );
      } finally {
        clearTimeout(timer);
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
}
