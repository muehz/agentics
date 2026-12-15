import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const runner = fileURLToPath(
  new URL("./windows-containment-history-overflow-runner.ts", import.meta.url),
);
const wrapper = fileURLToPath(
  new URL("./windows-containment-bootstrap.ps1", import.meta.url),
);
for (const scenario of ["used-before", "first-after", "never", "queue"]) {
  test(
    `negative: checkpoint history ${scenario} preserves the protocol boundary`,
    { skip: process.platform !== "win32", timeout: 30_000 },
    async (t) => {
      const dir = await mkdtemp(join(tmpdir(), "agentics-inbound-boundary-"));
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
        { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
      );
      let output = "",
        errors = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        if (output.length < 65_536)
          output += chunk.slice(0, 65_536 - output.length);
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        if (errors.length < 65_536)
          errors += chunk.slice(0, 65_536 - errors.length);
      });
      const closed = once(child, "close");
      const timer = setTimeout(() => child.kill(), 20_000);
      timer.unref();
      try {
        const [code, signal] = await closed;
        clearTimeout(timer);
        const observed = new Set<number>();
        if (child.pid) observed.add(child.pid);
        const runnerPid = /ORACLE_RUNNER_PID=(\d+)/.exec(output);
        if (runnerPid) observed.add(Number(runnerPid[1]));
        try {
          const row = JSON.parse(
            await readFile(join(dir, "descendant.json"), "utf8"),
          );
          if (Number.isInteger(row.pid)) observed.add(row.pid);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        const all = [...observed],
          deadline = Date.now() + 5000;
        while (observed.size && Date.now() < deadline) {
          for (const pid of observed) {
            try {
              process.kill(pid, 0);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === "ESRCH")
                observed.delete(pid);
              else throw error;
            }
          }
          if (observed.size)
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        assert.deepEqual([...observed], [], "owned Job processes must exit");
        t.diagnostic(
          `owned inbound-boundary processes ${all.join(", ")} exited`,
        );
        if (output.includes("CHECKPOINT_OVERFLOW_WRONG"))
          t.diagnostic("checkpoint history loss was not reported separately");
        if (output.includes("CHECKPOINT_HISTORY_SWALLOWED"))
          t.diagnostic(
            "caught checkpoint history loss became a successful observation",
          );
        if (output.includes("WORKER_QUEUE_PRECEDENCE_WRONG"))
          t.diagnostic(
            "the real worker queue failure did not retain precedence",
          );
        if (output.includes("BOOTSTRAP_IDENTITY_CONFIRMED="))
          t.diagnostic(
            "trusted outer Job independently confirmed the live member identity and cleanup",
          );
        assert.equal(
          output.includes("CHECKPOINT_HISTORY_SENTINEL"),
          false,
          "fixture output must not expose the synthetic payload",
        );
        assert.equal(
          code,
          0,
          `history-overflow ${scenario} failed with code ${code}, signal ${signal}\nstdout:\n${output}\nstderr:\n${errors}`,
        );
        assert.equal(output.includes("HISTORY_OVERFLOW_CASE_OK"), true);
        assert.equal(
          output.includes("BOOTSTRAP_IDENTITY_CONFIRMED="),
          true,
          "trusted outer Job must independently witness the survivor before and after cleanup",
        );
      } finally {
        clearTimeout(timer);
        if (child.exitCode === null && child.signalCode === null) {
          child.kill();
          await closed;
        }
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
}
