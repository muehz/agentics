import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const runner = fileURLToPath(
  new URL("./windows-containment-reserved-runner.ts", import.meta.url),
);
const wrapper = fileURLToPath(
  new URL("./windows-containment-bootstrap.ps1", import.meta.url),
);
for (const scenario of [
  "register",
  "registered",
  "ready",
  "reserved-case",
  "duplicate-exact",
  "duplicate-case",
  "duplicate-reverse",
  "duplicate-escaped",
  "non-object",
  "malformed",
  "non-string",
  "boxed",
  "accessor",
  "proxy",
  "cyclic",
  "outbound-object-registration",
  "overflow",
  "ordinary",
  "nested",
  "proto",
  "nonstring-op",
  "nonstring-op-polluted",
  "polluted",
  "deep-freeze",
  "observation-proxy",
  "observer-throw",
  "invalid-observation",
]) {
  test(
    `negative: outbound ${scenario} registration boundary`,
    { skip: process.platform !== "win32", timeout: 30_000 },
    async (t) => {
      const dir = await mkdtemp(join(tmpdir(), "agentics-reserved-boundary-"));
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
      const timer = setTimeout(() => child.kill(), 20_000);
      timer.unref();
      let descendant: number | undefined;
      try {
        const [code] = await closed;
        clearTimeout(timer);
        try {
          descendant = JSON.parse(
            await readFile(join(dir, "descendant.json"), "utf8"),
          ).pid;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        const observed = new Set<number>();
        const runnerPid = /ORACLE_RUNNER_PID=(\d+)/.exec(output);
        if (child.pid) observed.add(child.pid);
        if (runnerPid) observed.add(Number(runnerPid[1]));
        if (descendant) observed.add(descendant);
        const all = [...observed];
        const deadline = Date.now() + 5000;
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
          `owned reserved-boundary processes ${all.join(", ")} exited`,
        );
        if (output.includes(`BOUNDARY_CHECK_FAILED=${scenario}`))
          t.diagnostic(
            "the requested boundary behavior failed before observation serialization",
          );
        if (output.includes("SNAPSHOT_MISSING_AFTER_FAILURE"))
          t.diagnostic(
            "a witnessed live Job member was omitted after observer failure",
          );
        if (descendant) {
          if (
            scenario === "outbound-object-registration" ||
            scenario === "registered"
          )
            t.diagnostic(
              `unvalidated acknowledgement caused owned descendant ${descendant} to start`,
            );
          else
            t.diagnostic(
              `owned observation fixture descendant ${descendant} exited`,
            );
        }
        assert.equal(code, 0, `reserved-boundary ${scenario} failed`);
        assert.equal(output.includes("RESERVED_CASE_OK"), true);
        if (scenario === "observer-throw" || scenario === "invalid-observation")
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
