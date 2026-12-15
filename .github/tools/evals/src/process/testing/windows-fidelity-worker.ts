import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { windowsAdapter } from "../windows.ts";
import type { ManagedChild, ManagedExit, ManagedSpec } from "../types.ts";

type FidelitySpec = ManagedSpec & { stdin?: string };

const [scenario, directory, cwd] = process.argv.slice(2) as [
  string,
  string,
  string,
];
const target = fileURLToPath(
  new URL("./windows-fidelity-target.ts", import.meta.url),
);
const root = (process.env.SYSTEMROOT ?? process.env.SystemRoot)!;
const powershell = join(
  root,
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
const lines = createInterface({ input: process.stdin });
const queue: unknown[] = [];
let waiting: ((payload: unknown) => void) | undefined;
lines.on("line", (line) => {
  const { payload } = JSON.parse(line);
  if (!waiting) queue.push(payload);
  else {
    const resolve = waiting;
    waiting = undefined;
    resolve(payload);
  }
});
lines.on("close", () => process.exit(0));
const next = () =>
  queue.length
    ? Promise.resolve(queue.shift())
    : new Promise((resolve) => {
        waiting = resolve;
      });
const send = (payload: unknown) =>
  process.stdout.write(JSON.stringify({ kind: "data", payload }) + "\n");
const lifetime = setTimeout(() => process.exit(124), 55_000);
const digest = (bytes: Buffer) => ({
  bytes: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
});
const sorted = (entries: string[][]) =>
  entries.sort(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0));
const statusDirectories = () =>
  readdirSync(directory, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() && entry.name.startsWith("agentics-eval-job-"),
    )
    .map((entry) => entry.name);
let counter = 0;
let active: ManagedChild | undefined;
const spec = (
  args: string[],
  overrides: Partial<FidelitySpec> = {},
): FidelitySpec => ({
  command: process.execPath,
  args: [target, ...args],
  cwd,
  env: { SYSTEMROOT: root },
  stdout: { file: -1 },
  stderr: { file: -1 },
  timeoutMs: 15_000,
  cleanupTimeoutMs: 2000,
  ...overrides,
});
async function execute(invocation: FidelitySpec, direct = false) {
  const prefix = join(directory, `run-${counter++}`);
  const stdoutPath = prefix + ".stdout";
  const stderrPath = prefix + ".stderr";
  const out = openSync(stdoutPath, "wx");
  const err = openSync(stderrPath, "wx");
  let input;
  let child: ChildProcess | ManagedChild | undefined;
  let exit;
  try {
    if (direct) {
      input =
        invocation.stdin === undefined
          ? undefined
          : openSync(invocation.stdin, "r");
      child = spawn(invocation.command, invocation.args, {
        cwd: invocation.cwd,
        env: invocation.env,
        windowsHide: true,
        detached: false,
        stdio: [input ?? "ignore", out, err],
      });
      exit = new Promise<ManagedExit>((resolve, reject) => {
        (child as ChildProcess).once("error", reject);
        (child as ChildProcess).once("exit", (exitCode, signal) =>
          resolve({ exitCode, signal }),
        );
      });
      await exit;
    } else {
      child = await windowsAdapter.launch(
        { ...invocation, stdout: { file: out }, stderr: { file: err } },
        { stdout: out, stderr: err },
      );
      active = child;
      exit = child.exit;
      await exit;
      await child.killTree({
        naturalExit: true,
        deadlineMs: performance.now() + invocation.cleanupTimeoutMs,
      });
    }
    return {
      exit: await exit,
      stdout: readFileSync(stdoutPath),
      stderr: readFileSync(stderrPath),
      stdoutPath,
      stderrPath,
    };
  } finally {
    if (
      direct &&
      child &&
      (child as ChildProcess).exitCode === null &&
      (child as ChildProcess).signalCode === null
    ) {
      (child as ChildProcess).kill();
      await exit;
    } else if (!direct && child) await (child as ManagedChild).killTree();
    active = undefined;
    if (input !== undefined) closeSync(input);
    closeSync(out);
    closeSync(err);
  }
}

async function environmentTarget() {
  const output = join(directory, "environment.exe");
  const source = `using System;using System.Collections;using System.Text;public static class FidelityEnvironment { public static int Main(){foreach(DictionaryEntry entry in Environment.GetEnvironmentVariables()){Console.WriteLine(Convert.ToBase64String(Encoding.UTF8.GetBytes((string)entry.Key))+":"+Convert.ToBase64String(Encoding.UTF8.GetBytes((string)entry.Value)));}return 0;} }`;
  const command = `Add-Type -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(source).toString("base64")}'))) -OutputAssembly '${output.replaceAll("'", "''")}' -OutputType ConsoleApplication -ErrorAction Stop`;
  const compiled = await execute(
    spec([], {
      command: powershell,
      args: [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(command, "utf16le").toString("base64"),
      ],
      env: {
        SYSTEMROOT: root,
        TEMP: directory,
        TMP: directory,
        ...(process.env.PSModuleAnalysisCachePath === undefined
          ? {}
          : {
              PSModuleAnalysisCachePath: process.env.PSModuleAnalysisCachePath,
            }),
      },
    }),
    true,
  );
  assert.equal(
    compiled.exit.exitCode,
    0,
    "owned environment fixture compilation failed: " +
      compiled.stderr.toString("utf8").slice(0, 1000),
  );
  return output;
}

send({ phase: "worker", pid: process.pid });
await next();
try {
  let response;
  if (scenario === "exit") {
    const rows = [];
    for (const code of [0, 1, 2, 7, 255, 259, 0xc000013a]) {
      const invocation =
        code <= 255
          ? spec(["exit", directory, String(code)])
          : spec([], {
              command: powershell,
              args: [
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                `exit ${code === 259 ? 259 : -1073741510}`,
              ],
              env: {
                SYSTEMROOT: root,
                ...(process.env.PSModuleAnalysisCachePath === undefined
                  ? {}
                  : {
                      PSModuleAnalysisCachePath:
                        process.env.PSModuleAnalysisCachePath,
                    }),
              },
            });
      const direct = await execute(invocation, true);
      const managed = await execute(invocation);
      rows.push({ expected: code, direct: direct.exit, managed: managed.exit });
    }
    response = { rows };
  } else if (scenario === "stdin" || scenario === "stdin-eof") {
    const input =
      scenario === "stdin"
        ? Buffer.alloc(4 * 1024 * 1024, Buffer.from("é漢🙂\r\nabcde"))
        : Buffer.alloc(0);
    let stdin;
    if (scenario === "stdin") {
      stdin = join(directory, "input.bin");
      writeFileSync(stdin, input);
    }
    const run = await execute(spec(["stdin", directory], { stdin }));
    assert.equal(run.exit.exitCode, 0);
    response = {
      actual: JSON.parse(run.stdout.toString("utf8")),
      expected: digest(input),
    };
  } else if (scenario === "output") {
    const out = Buffer.alloc(3 * 1024 * 1024),
      err = Buffer.alloc(out.length);
    for (let i = 0; i < out.length; i++) {
      out[i] = i % 251;
      err[i] = 255 - (i % 251);
    }
    const run = await execute(spec(["output", directory]));
    assert.equal(run.exit.exitCode, 0);
    response = {
      actual: { stdout: digest(run.stdout), stderr: digest(run.stderr) },
      expected: { stdout: digest(out), stderr: digest(err) },
    };
  } else if (scenario.startsWith("env-")) {
    const environment = await environmentTarget();
    let env, expected;
    // The last case-insensitive name wins and keeps its spelling. Append
    // SYSTEMROOT when absent. The expected values are independent of Node.
    if (scenario === "env-exact") {
      env = {
        Alpha_Mixed: 'a b "c" =% é漢🙂',
        PATH: "fixture path",
        Empty: "",
        SYSTEMROOT: root,
      };
      expected = Object.entries(env);
    } else if (scenario === "env-duplicate") {
      env = { Alpha_Mixed: "first", aLPHA_mIXED: "last", SYSTEMROOT: root };
      expected = [
        ["aLPHA_mIXED", "last"],
        ["SYSTEMROOT", root],
      ];
    } else if (scenario === "env-omitted") {
      env = { Alpha_Mixed: "only" };
      expected = [
        ["Alpha_Mixed", "only"],
        ["SYSTEMROOT", root],
      ];
    } else if (scenario === "env-empty") {
      env = {};
      expected = [["SYSTEMROOT", root]];
    } else if (scenario === "env-root-supplied") {
      env = { sYsTeMrOoT: root, Alpha_Mixed: "only" };
      expected = Object.entries(env);
    } else {
      env = { sYsTeMrOoT: "", Alpha_Mixed: "only" };
      expected = Object.entries(env);
    }
    const run = await execute(
      spec([], { command: environment, args: [], env }),
    );
    assert.equal(run.exit.exitCode, 0, "native environment target failed");
    const actual = run.stdout
      .toString("ascii")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) =>
        line
          .split(":")
          .map((part) => Buffer.from(part, "base64").toString("utf8")),
      );
    response = { actual: sorted(actual), expected: sorted(expected) };
  } else if (scenario === "argv") {
    const spaced = join(directory, "working directory");
    mkdirSync(spaced);
    const args = [
      "a b",
      "tab\there",
      'q"uote',
      "back\\",
      "",
      "é漢🙂",
      "trailing\\\\",
    ];
    const invocation = spec(["argv", directory, ...args], { cwd: spaced });
    const direct = await execute(invocation, true),
      managed = await execute(invocation);
    assert.equal(direct.exit.exitCode, 0);
    assert.equal(managed.exit.exitCode, 0);
    response = {
      actual: JSON.parse(managed.stdout.toString("utf8")),
      expected: JSON.parse(direct.stdout.toString("utf8")),
      args,
    };
  } else if (scenario === "batch" || scenario === "batch-unsafe") {
    const batch = join(directory, "fixture.cmd");
    writeFileSync(
      batch,
      '@echo off\r\ntype nul > "%~dp0batch.executed"\r\necho %~1\r\nexit /b 5\r\n',
    );
    const invocation = spec([], {
      command: batch,
      args: [scenario === "batch" ? "safe value" : "unsafe&value"],
    });
    if (scenario === "batch") {
      const run = await execute(invocation);
      response = {
        exitCode: run.exit.exitCode,
        stdout: run.stdout.toString("utf8"),
        executed: existsSync(join(directory, "batch.executed")),
      };
    } else {
      let failure;
      try {
        await execute(invocation);
      } catch (error) {
        failure = (error as Error).message;
      }
      response = {
        failure,
        executed: existsSync(join(directory, "batch.executed")),
        statusDirectories: statusDirectories(),
      };
    }
  } else if (scenario === "length") {
    const value = "x".repeat(31_000);
    const run = await execute(spec(["length", directory, value]));
    assert.equal(run.exit.exitCode, 0);
    response = {
      actual: JSON.parse(run.stdout.toString("utf8")),
      expected: {
        length: value.length,
        sha256: createHash("sha256").update(value).digest("hex"),
      },
    };
  } else if (scenario === "length-reject") {
    let failure,
      statusSeen = false;
    const timer = setInterval(() => {
      if (statusDirectories().length) statusSeen = true;
    }, 5);
    try {
      await execute(spec(["length", directory, "x".repeat(40_000)]));
    } catch (error) {
      failure = (error as Error).message;
    } finally {
      clearInterval(timer);
    }
    response = {
      failure,
      statusSeen,
      executed: existsSync(join(directory, "target-executed")),
      statusDirectories: statusDirectories(),
    };
  } else if (scenario === "writer") {
    const out = openSync(join(directory, "writer.stdout"), "wx");
    const err = openSync(join(directory, "writer.stderr"), "wx");
    try {
      active = await windowsAdapter.launch(spec(["writer-leader", directory]), {
        stdout: out,
        stderr: err,
      });
      const deadline = performance.now() + 6000;
      while (!existsSync(join(directory, "writer.json"))) {
        assert.ok(
          performance.now() < deadline,
          "detached writer did not become ready",
        );
        await delay(20);
      }
      const { pid } = JSON.parse(
        readFileSync(join(directory, "writer.json"), "utf8"),
      );
      send({ phase: "writer", pid, targetPid: active.targetPid });
      await next();
      writeFileSync(join(directory, "leader-exit"), "");
      const exit = await active.exit;
      await active.killTree();
      const before = statSync(join(directory, "writer.stdout")).size;
      await delay(100);
      response = {
        exitCode: exit.exitCode,
        before,
        after: statSync(join(directory, "writer.stdout")).size,
      };
      active = undefined;
    } finally {
      if (active) {
        await active.killTree();
        active = undefined;
      }
      closeSync(out);
      closeSync(err);
    }
  } else throw new Error("unknown fidelity scenario");
  send({ phase: "done", ...response });
  await next();
} catch (error) {
  send({ phase: "failed", message: (error as Error).message });
  await next();
} finally {
  if (active) await (active as ManagedChild).killTree();
  clearTimeout(lifetime);
  lines.close();
}
