import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

test(
  "negative: a caught reserved inbound frame cannot expose later data",
  { skip: process.platform !== "win32", timeout: 30000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "agentics-sticky-read-"));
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
      AGENTICS_STDIN_ORACLE_RUNNER: fileURLToPath(
        new URL("./windows-containment-sticky-read-runner.ts", import.meta.url),
      ),
      AGENTICS_STDIN_ORACLE_SOURCE: "sticky-read",
      AGENTICS_STDIN_ORACLE_OUTPUT: dir,
      AGENTICS_OUTER_TEST_BOOTSTRAP: fileURLToPath(
        new URL("./windows-containment-bootstrap.ps1", import.meta.url),
      ),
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
      if (output.length < 65536)
        output += chunk.slice(0, 65536 - output.length);
    });
    const closed = once(child, "close");
    const timer = setTimeout(() => child.kill(), 20000);
    timer.unref();
    try {
      const [code] = await closed;
      clearTimeout(timer);
      const runner = /ORACLE_RUNNER_PID=(\d+)/.exec(output);
      if (child.pid)
        assert.throws(() => process.kill(child.pid!, 0), { code: "ESRCH" });
      if (runner)
        assert.throws(() => process.kill(Number(runner[1]), 0), {
          code: "ESRCH",
        });
      t.diagnostic(
        `owned sticky-read bootstrap ${child.pid}, runner ${runner?.[1] ?? "not-started"} exited`,
      );
      if (output.includes("STICKY_FRAME_DELIVERED"))
        t.diagnostic(
          "a later frame was delivered after the first protocol failure",
        );
      assert.equal(code, 0, "owned sticky-read case failed");
      assert.equal(output.includes("STICKY_READ_CASE_OK"), true);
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
