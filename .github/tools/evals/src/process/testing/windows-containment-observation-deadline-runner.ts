import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  runOwnedControl,
  scenarios,
} from "./windows-containment-observation-deadline.fixture.ts";

const runner = fileURLToPath(import.meta.url);
const wrapper = fileURLToPath(
  new URL("./windows-containment-bootstrap.ps1", import.meta.url),
);
const args = process.argv.slice(2) as [(typeof scenarios)[number], string];
if (args.length) {
  assert.equal(args.length, 2);
  assert.equal(process.env.AGENTICS_OBSERVATION_OWNED, "outer-job");
  assert.equal(process.env.AGENTICS_STDIN_ORACLE_RUNNER, runner);
  assert.equal(process.env.AGENTICS_OUTER_TEST_BOOTSTRAP, wrapper);
  assert.ok(scenarios.includes(args[0]));
  assert.equal(args[1], process.env.AGENTICS_STDIN_ORACLE_OUTPUT);
  await runOwnedControl(args[0], args[1]);
} else {
  assert.equal(
    process.platform,
    "win32",
    "native qualification requires Windows",
  );
  const root = resolve("evals/runs/observation-deadline");
  mkdirSync(root, { recursive: true });
  const run = mkdtempSync(join(root, "red-"));
  const summary = [];
  for (const scenario of scenarios) {
    const dir = join(run, scenario);
    mkdirSync(dir);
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
      AGENTICS_OBSERVATION_OWNED: "outer-job",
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
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (b) => {
      stdout += b.toString();
    });
    child.stderr.on("data", (b) => {
      stderr += b.toString();
    });
    // Terminating this owned outer process closes its kill-on-close Job. Never
    // reopen a numeric PID or let the candidate act as the outer authority.
    const timer = setTimeout(() => child.kill(), 110000);
    const [code] = await once(child, "close");
    clearTimeout(timer);
    writeFileSync(join(dir, "outer.stdout.log"), stdout);
    writeFileSync(join(dir, "outer.stderr.log"), stderr);
    const confirmed =
      /BOOTSTRAP_IDENTITY_CONFIRMED=\d+/.test(stdout) &&
      /BOOTSTRAP_CHILD_ABSENT=\d+/.test(stdout);
    let receipt;
    try {
      receipt = JSON.parse(readFileSync(join(dir, "receipt.json"), "utf8"));
    } catch {}
    const status =
      !confirmed ||
      !receipt?.setupComplete ||
      stdout.includes("OBSERVATION_SETUP_FAILURE")
        ? "SETUP_OR_CLEANUP_FAILURE"
        : stdout.includes("OBSERVATION_BEHAVIORAL_RED")
          ? "BEHAVIORAL_RED"
          : code === 0 && stdout.includes("OBSERVATION_CONTROL_PASS")
            ? "PASS"
            : "EXECUTION_FAILURE";
    summary.push({
      scenario,
      code,
      status,
      confirmed,
      candidateCleanup: receipt?.result?.cleanup,
    });
    process.stdout.write(JSON.stringify(summary.at(-1)) + "\n");
  }
  writeFileSync(
    join(run, "summary.json"),
    JSON.stringify(
      {
        inventory: "containment-observation-prerequisite-only",
        node: process.version,
        summary,
      },
      null,
      2,
    ),
  );
  process.stdout.write(`EVIDENCE=${run}\n`);
  process.exitCode = summary.every((row) => row.status === "PASS") ? 0 : 1;
}
