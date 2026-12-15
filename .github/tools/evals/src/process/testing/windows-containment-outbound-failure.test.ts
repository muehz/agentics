import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const runner = fileURLToPath(
  new URL("./windows-containment-outbound-failure-runner.ts", import.meta.url),
);
const wrapper = fileURLToPath(
  new URL("./windows-containment-bootstrap.ps1", import.meta.url),
);
for (const scenario of ["invalid-control", "broken-pipe"]) {
  test(
    `negative: outbound barrier ${scenario} preserves failed-write evidence`,
    { skip: process.platform !== "win32", timeout: 100_000 },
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
        { env, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
      );
      let output = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        if (output.length < 65_536)
          output += chunk.slice(0, 65_536 - output.length);
      });
      const closed = once(child, "close");
      const timer = setTimeout(() => child.kill(), 90_000);
      timer.unref();
      try {
        const [code] = await closed;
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
        if (output.includes("BARRIER_SWALLOWED_WRITE_ERROR"))
          t.diagnostic(
            "barrier returned success after the actual pipe write failed",
          );
        if (output.includes("BOOTSTRAP_IDENTITY_CONFIRMED="))
          t.diagnostic(
            "trusted outer Job independently confirmed the live member identity and cleanup",
          );
        assert.equal(
          output.includes("OUTBOUND_FAILURE_SENTINEL"),
          false,
          "bootstrap and runner output must not expose fixture payload text",
        );
        assert.equal(code, 0, `outbound-failure ${scenario} failed`);
        assert.equal(output.includes("OUTBOUND_FAILURE_CASE_OK"), true);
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
