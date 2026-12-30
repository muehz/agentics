import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Scorecard } from "../results/scorecard.ts";
import { buildArgv, readerMcpConfig } from "../provider/argv.ts";
import { workspaceSupportError } from "../provider/argv.ts";
import type { ProviderRequest } from "../provider/types.ts";
import { observedCommands } from "./capture.ts";
import {
  applyDecidedAssertions,
  evaluateWorkspaceChecks,
  workspaceClaimError,
} from "./checks.ts";
import {
  containerCommandRunner,
  shellServerScript,
  startWorkspaceContainer,
  type Docker,
  type HostIdentity,
} from "./container.ts";
import { bankWorkspaceDeclaration } from "./schema.ts";
import { BoundedOutput, boundOutput } from "./shell-server.ts";
import type { WorkspaceCheckResult } from "./types.ts";

function fakeDocker(...results: { code: number | null; output?: string }[]) {
  const calls: (readonly string[])[] = [];
  const info = { output: "[name=seccomp,profile=builtin name=cgroupns]" };
  const run: Docker = (args) => {
    // An engine query is not one of the commands a test queues results for.
    if (args[0] === "info")
      return Promise.resolve({ code: 0, output: info.output });
    calls.push(args);
    const next = results.shift() ?? { code: 0 };
    return Promise.resolve({ code: next.code, output: next.output ?? "" });
  };
  return { calls, run, info };
}

const linuxUser: HostIdentity = { platform: "linux", uid: 1000, gid: 1001 };

/** The value after `flag` in each place it appears. */
const flagValues = (args: readonly string[], flag: string) =>
  args.flatMap((arg, i) => (arg === flag ? [args[i + 1]] : []));

test("a subject's container has no network, no capabilities and one mount", async () => {
  const { calls, run } = fakeDocker({ code: 0 });
  const container = await startWorkspaceContainer("img:1", "/tmp/repo-x", run);
  const args = calls[0]!;
  assert.equal(args[0], "run");
  assert.equal(args[args.indexOf("--network") + 1], "none");
  assert.equal(args[args.indexOf("--cap-drop") + 1], "ALL");
  assert.equal(args[args.indexOf("--security-opt") + 1], "no-new-privileges");
  assert.deepEqual(
    args.flatMap((arg, i) => (arg === "--volume" ? [args[i + 1]] : [])),
    ["/tmp/repo-x:/work"],
  );
  assert.equal(args[args.indexOf("--name") + 1], container.id);
  assert.ok(!args.includes("--privileged"));
});

test("on a native Linux engine both containers run as the repository's owner and keep every restriction", async () => {
  const { calls, run } = fakeDocker({ code: 0 }, { code: 0 });
  await startWorkspaceContainer("img", "/tmp/r", run, linuxUser);
  await containerCommandRunner(
    "img",
    run,
    linuxUser,
  )({ repoDir: "/tmp/c", baseCommit: "a", command: "true" });
  assert.equal(calls.length, 2);
  for (const args of calls) {
    assert.deepEqual(flagValues(args, "--user"), ["1000:1001"]);
    assert.ok(args.includes("HOME=/tmp"));
    assert.equal(args[args.indexOf("--cap-drop") + 1], "ALL");
    assert.equal(args[args.indexOf("--network") + 1], "none");
    assert.equal(args[args.indexOf("--security-opt") + 1], "no-new-privileges");
  }
});

for (const [name, host, securityOptions] of [
  ["a rootless engine", linuxUser, "[name=seccomp name=rootless]"],
  [
    "Docker Desktop on Windows or macOS",
    { ...linuxUser, platform: "win32" as const },
    undefined,
  ],
  ["a root host user", { ...linuxUser, uid: 0 }, undefined],
  [
    "a host with no user ids",
    { platform: "linux" as const, uid: undefined, gid: undefined },
    undefined,
  ],
] as const)
  test(`${name} keeps the image's own user`, async () => {
    const { calls, run, info } = fakeDocker({ code: 0 }, { code: 0 });
    if (securityOptions !== undefined) info.output = securityOptions;
    await startWorkspaceContainer("img", "/tmp/r", run, host);
    await containerCommandRunner(
      "img",
      run,
      host,
    )({ repoDir: "/tmp/c", baseCommit: "a", command: "true" });
    for (const args of calls) assert.ok(!args.includes("--user"));
  });

for (const [name, host, securityOptions] of [
  ["native Linux non-root", linuxUser, "[name=seccomp,profile=builtin]"],
  ["a rootless engine", linuxUser, "[name=seccomp name=rootless]"],
  [
    "Docker Desktop on Windows or macOS",
    { ...linuxUser, platform: "win32" as const },
    undefined,
  ],
  ["a root host user", { ...linuxUser, uid: 0 }, undefined],
] as const)
  test(`${name} mounts the container root filesystem read-only with a writable /tmp`, async () => {
    const { calls, run, info } = fakeDocker({ code: 0 }, { code: 0 });
    if (securityOptions !== undefined) info.output = securityOptions;
    await startWorkspaceContainer("img", "/tmp/r", run, host);
    await containerCommandRunner(
      "img",
      run,
      host,
    )({ repoDir: "/tmp/c", baseCommit: "a", command: "true" });
    assert.equal(calls.length, 2);
    for (const args of calls) {
      assert.ok(args.includes("--read-only"), "expected --read-only rootfs");
      assert.deepEqual(flagValues(args, "--tmpfs"), [
        "/tmp:rw,exec,nosuid,nodev,size=512m",
      ]);
      assert.deepEqual(
        flagValues(args, "--env").filter((value) => value === "HOME=/tmp"),
        ["HOME=/tmp"],
      );
    }
  });

test("the shell server clears bash startup hooks when executing commands in the container", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "shell-server-argv-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "commands.jsonl");
  const captureFile = join(dir, "spawn-args.json");
  const preload = `
    import child from "node:child_process";
    import { writeFileSync } from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const spawn = child.spawn;
    child.spawn = (cmd, args) => {
      writeFileSync(process.env.CAPTURE_FILE, JSON.stringify({ cmd, args }));
      return spawn(process.execPath, ["-e", "process.stdout.write('OK')"]);
    };
    syncBuiltinESMExports();
  `;
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "data:text/javascript," + encodeURIComponent(preload),
      shellServerScript,
      "--container",
      "box-1",
      "--log",
      log,
    ],
    {
      env: { ...process.env, CAPTURE_FILE: captureFile },
      encoding: "utf8",
      input:
        '{"id":1,"method":"tools/call","params":{"name":"run","arguments":{"command":"echo hi"}}}\n',
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const captured = JSON.parse(readFileSync(captureFile, "utf8")) as {
    cmd: string;
    args: string[];
  };
  assert.equal(captured.cmd, "docker");
  assert.equal(captured.args[0], "exec");
  const envFlags = flagValues(captured.args, "--env");
  assert.ok(envFlags.includes("BASH_ENV="), "expected --env BASH_ENV=");
  assert.ok(envFlags.includes("ENV="), "expected --env ENV=");
  const bashIndex = captured.args.indexOf("bash");
  assert.notEqual(bashIndex, -1, "expected bash invocation");
  assert.deepEqual(captured.args.slice(bashIndex, bashIndex + 4), [
    "bash",
    "--noprofile",
    "--norc",
    "-c",
  ]);
});

test("a container that does not start is an error naming the image", async () => {
  const { run } = fakeDocker({ code: 125, output: "no such image" });
  await assert.rejects(
    startWorkspaceContainer("img:missing", "/tmp/r", run),
    /img:missing.*no such image/,
  );
});

test("removing a container twice calls docker once", async () => {
  const { calls, run } = fakeDocker({ code: 0 }, { code: 0 });
  const container = await startWorkspaceContainer("img", "/tmp/r", run);
  await container.remove();
  await container.remove();
  assert.deepEqual(
    calls.map((args) => args[0]),
    ["run", "rm"],
  );
});

test("a container that is already gone counts as removed", async () => {
  const { run } = fakeDocker(
    { code: 0 },
    { code: 1, output: "Error: No such container: x" },
  );
  const container = await startWorkspaceContainer("img", "/tmp/r", run);
  await container.remove();
});

test("a container that cannot be removed is an error", async () => {
  const { run } = fakeDocker({ code: 0 }, { code: 1, output: "daemon busy" });
  const container = await startWorkspaceContainer("img", "/tmp/r", run);
  await assert.rejects(container.remove(), /daemon busy/);
});

test("a command check reads the capture read-only and gets the base commit", async () => {
  const { calls, run } = fakeDocker({ code: 0 });
  const result = await containerCommandRunner(
    "img",
    run,
  )({ repoDir: "/tmp/capture", baseCommit: "abc123", command: "true" });
  assert.deepEqual(result, { passed: true, detail: "exit 0" });
  const args = calls[0]!;
  assert.ok(args.includes("/tmp/capture:/src:ro"));
  assert.ok(args.includes("BASE=abc123"));
  assert.equal(args[args.indexOf("--network") + 1], "none");
  const script = args.at(-1)!;
  assert.match(script, /^cp -a \/src \/tmp\/repo && cd \/tmp\/repo/);
  assert.match(script, /git config --unset-all diff\.external\ntrue$/);
});

test("a command that exits non-zero fails its check with its output", async () => {
  const { run } = fakeDocker({ code: 1, output: "src changed\n" });
  const result = await containerCommandRunner(
    "img",
    run,
  )({ repoDir: "/r", baseCommit: "a", command: "false" });
  assert.deepEqual(result, { passed: false, detail: "exit 1: src changed" });
});

for (const code of [null, 125, 126, 127])
  test(`a command that could not run (exit ${code}) is an error, not a failed check`, async () => {
    const { run } = fakeDocker({ code, output: "boom" });
    await assert.rejects(
      containerCommandRunner(
        "img",
        run,
      )({ repoDir: "/r", baseCommit: "a", command: "x" }),
      /could not run/,
    );
  });

test("long command output keeps its start and its end", () => {
  assert.equal(boundOutput("short", 10), "short");
  assert.equal(
    boundOutput("aaaaabbbbbbbccccc", 10),
    "aaaaa\n[... 7 characters omitted ...]\nccccc",
  );
});

test("streamed output keeps its first and its last characters however much comes between", () => {
  const bound = new BoundedOutput(10);
  for (let i = 0; i < 100; i++) bound.push(String(i % 10).repeat(7));
  bound.push("FINAL");
  assert.equal(
    bound.result(),
    "00000\n[... 695 characters omitted ...]\nFINAL",
  );
});

test("streamed output that fits is returned whole across chunk boundaries", () => {
  const bound = new BoundedOutput(10);
  for (const chunk of ["ab", "", "cdef", "g", "hij"]) bound.push(chunk);
  assert.equal(bound.result(), "abcdefghij");
});

test("the shell server offers one tool and creates its log at startup", () => {
  const dir = mkdtempSync(join(tmpdir(), "shell-server-test-"));
  try {
    const log = join(dir, "commands.jsonl");
    const result = spawnSync(
      process.execPath,
      [shellServerScript, "--container", "unused", "--log", log],
      {
        encoding: "utf8",
        input:
          '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' +
          '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"other"}}\n',
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const replies = result.stdout
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            result: {
              tools?: { name: string; description: string }[];
              isError?: boolean;
            };
          },
      );
    assert.deepEqual(
      replies[0]!.result.tools!.map((tool) => tool.name),
      ["run"],
    );
    // The CLI runs on the host, so its environment can name another system.
    assert.match(
      replies[0]!.result.tools![0]!.description,
      /in a Linux container, even if your environment reports another operating system/,
    );
    assert.equal(replies[1]!.result.isError, true);
    assert.equal(readFileSync(log, "utf8"), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an interrupted shell invocation invalidates even a previously successful command log", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "shell-server-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Stop the server exactly at the Docker launch boundary, without timing a kill.
  const preload = `
    import child from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    const spawn = child.spawn;
    child.spawn = () => {
      if (process.env.INTERRUPT === "yes") process.exit(42);
      return spawn(process.execPath, ["-e", "process.stdout.write('OK')"]);
    };
    syncBuiltinESMExports();
  `;
  const invoke = (log: string, interrupt: boolean) => {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "data:text/javascript," + encodeURIComponent(preload),
        shellServerScript,
        "--container",
        "unused",
        "--log",
        log,
      ],
      {
        env: { ...process.env, INTERRUPT: interrupt ? "yes" : "no" },
        encoding: "utf8",
        input:
          '{"id":1,"method":"tools/call","params":{"name":"run","arguments":{"command":"npm test"}}}\n',
      },
    );
    assert.equal(result.status, interrupt ? 42 : 0, result.stderr);
  };
  for (const previous of [false, true]) {
    const log = join(dir, previous ? "retry.jsonl" : "first.jsonl");
    const read = () => observedCommands(readFileSync(log, "utf8"));
    if (previous) {
      invoke(log, false);
      assert.deepEqual(read(), [
        { command: "npm test", exit: 0, output: "OK" },
      ]);
    }
    invoke(log, true);
    assert.throws(
      read,
      /observation gap: incomplete workspace shell observation/,
    );
  }
});

test("the shell server refuses to start without a container and a log", () => {
  const result = spawnSync(process.execPath, [shellServerScript], {
    encoding: "utf8",
    input: "",
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /usage:/);
});

const bank = (...entries: string[]) =>
  Buffer.from(
    [
      "## happy",
      "",
      "Assertions:",
      "",
      "- **W1:** [must] Leaves src alone.",
      "",
      "Workspace:",
      "",
      "- **fixture:** `empty`",
      ...entries,
      "",
    ].join("\n"),
  );

test("a decide entry parses as a check that settles its assertion", () => {
  const spec = bankWorkspaceDeclaration(
    bank("- **decide:** `W1` command `git diff --exit-code $BASE -- src`"),
    "happy",
  );
  assert.deepEqual(spec!.checks, [
    {
      id: "W1",
      assertion_id: "W1",
      decides: true,
      kind: "command",
      command: "git diff --exit-code $BASE -- src",
    },
  ]);
});

test("a check entry does not settle its assertion", () => {
  const spec = bankWorkspaceDeclaration(
    bank("- **check:** `W1` command `true`"),
    "happy",
  );
  assert.equal(spec!.checks[0]!.decides, undefined);
});

test("a decide entry must name a declared assertion", () => {
  assert.throws(
    () =>
      bankWorkspaceDeclaration(
        bank("- **decide:** `W9` command `true`"),
        "happy",
      ),
    /W9/,
  );
  assert.throws(
    () =>
      bankWorkspaceDeclaration(
        Buffer.from(
          "## happy\n\nWorkspace:\n\n- **fixture:** `empty`\n- **decide:** `W1` command `true`\n",
        ),
        "happy",
      ),
    /decide entry|W1/,
  );
});

for (const [name, entry] of [
  ["no command", "- **check:** `W1` command"],
  ["two commands", "- **check:** `W1` command `true` `false`"],
  ["a blank command", "- **check:** `W1` command ` `"],
] as const)
  test(`a command check with ${name} is refused`, () => {
    assert.throws(
      () => bankWorkspaceDeclaration(bank(entry), "happy"),
      /exactly 1 backticked shell command/,
    );
  });

const checkInput = {
  repoDir: tmpdir(),
  gitEnv: {},
  initialHashes: new Map(),
  commitCount: 0,
  branch: "main",
  status: "",
  checks: [
    {
      id: "W1",
      assertion_id: "W1",
      decides: true as const,
      kind: "command" as const,
      command: "true",
    },
  ],
};

test("a command check without a runner is an error", async () => {
  await assert.rejects(
    evaluateWorkspaceChecks({ ...checkInput, baseCommit: "abc" }),
    /pass --image/,
  );
});

test("a command check reports its runner's result and keeps decides", async () => {
  const results = await evaluateWorkspaceChecks({
    ...checkInput,
    baseCommit: "abc",
    runCommand: (input) =>
      Promise.resolve({
        passed: false,
        detail: `${input.baseCommit} ${input.command}`,
      }),
  });
  assert.deepEqual(results, [
    {
      id: "W1",
      assertion_id: "W1",
      decides: true,
      kind: "command",
      target: "true",
      passed: false,
      detail: "abc true",
    },
  ]);
});

function card(
  ...assertions: { id: string; passed: boolean; invalid?: string }[]
): Scorecard {
  return {
    assertions: assertions.map((assertion) => ({
      tier: "must",
      text: assertion.id,
      evidence: '"grader"',
      ...assertion,
    })),
  } as unknown as Scorecard;
}

const result = (
  id: string,
  passed: boolean,
  decides = true,
): WorkspaceCheckResult => ({
  id,
  assertion_id: id,
  ...(decides && { decides: true as const }),
  kind: "command",
  target: "x",
  passed,
  detail: passed ? "exit 0" : "exit 1",
});

test("a failed decide check fails an assertion the grader passed", () => {
  const scorecard = card({ id: "W1", passed: true });
  const warnings = applyDecidedAssertions(scorecard, [result("W1", false)]);
  assert.equal(scorecard.assertions[0]!.passed, false);
  assert.equal(scorecard.assertions[0]!.evidence, '"command: exit 1"');
  assert.deepEqual(warnings, [
    "assertion W1 failed by its workspace checks; the grader had it passed",
  ]);
});

test("a passing decide check passes an assertion the grader failed", () => {
  const scorecard = card({ id: "W1", passed: false });
  applyDecidedAssertions(scorecard, [result("W1", true)]);
  assert.equal(scorecard.assertions[0]!.passed, true);
});

test("a decided assertion is never left invalid", () => {
  const scorecard = card({ id: "W1", passed: false, invalid: "unclear" });
  const warnings = applyDecidedAssertions(scorecard, [result("W1", true)]);
  assert.equal(scorecard.assertions[0]!.invalid, undefined);
  assert.match(warnings[0]!, /the grader had it invalid/);
});

test("every decide check on an assertion must pass", () => {
  const scorecard = card({ id: "W1", passed: true });
  applyDecidedAssertions(scorecard, [result("W1", true), result("W1", false)]);
  assert.equal(scorecard.assertions[0]!.passed, false);
});

test("a check without decides leaves the grader's verdict", () => {
  const scorecard = card({ id: "W1", passed: false });
  assert.deepEqual(
    applyDecidedAssertions(scorecard, [result("W1", true, false)]),
    [],
  );
  assert.equal(scorecard.assertions[0]!.passed, false);
  assert.equal(scorecard.assertions[0]!.evidence, '"grader"');
});

test("an agreeing grade is replaced without a warning", () => {
  const scorecard = card({ id: "W1", passed: true });
  assert.deepEqual(applyDecidedAssertions(scorecard, [result("W1", true)]), []);
});

test("a pass over a failed check is refused only when the check does not decide", () => {
  const scorecard = card({ id: "W1", passed: true });
  assert.equal(workspaceClaimError(scorecard, [result("W1", false)]), null);
  assert.notEqual(
    workspaceClaimError(scorecard, [result("W1", false, false)]),
    null,
  );
});

function request(
  lane: ProviderRequest["lane"],
  shell: boolean,
): ProviderRequest {
  return {
    lane,
    model: "m",
    packetDir: "packet",
    promptFile: "prompt",
    executable: "cli",
    artifactWrites: [],
    timeoutMs: 1000,
    stdout: { path: "out", fd: -1 },
    stderr: { path: "err", fd: -1 },
    reader: {
      script: "reader.ts",
      pageBytes: 1000,
      log: { path: "reader.jsonl", fd: -1 },
      mcpConfig: { path: "mcp.json", fd: -1 },
    },
    ...(shell && {
      workspaceShell: {
        script: "shell-server.ts",
        container: "box",
        log: "commands.jsonl",
      },
    }),
  };
}

test("a container subject gets the shell server beside the packet reader", () => {
  const config = JSON.parse(readerMcpConfig(request("claude", true), "/s")) as {
    mcpServers: Record<string, { args: string[] }>;
  };
  assert.deepEqual(Object.keys(config.mcpServers), ["packet", "repo"]);
  assert.deepEqual(config.mcpServers["repo"]!.args, [
    "shell-server.ts",
    "--container",
    "box",
    "--log",
    "commands.jsonl",
  ]);
});

test("the shell server is not named workspace, which Claude Code reserves", () => {
  const config = JSON.parse(readerMcpConfig(request("claude", true), "/s")) as {
    mcpServers: object;
  };
  assert.ok(!("workspace" in config.mcpServers));
});

test("a container subject has no host tools and may call only the shell and the reader", () => {
  const argv = buildArgv(request("claude", true), "win32", "/s");
  assert.equal(argv[argv.indexOf("--tools") + 1], "");
  assert.deepEqual(argv.slice(argv.indexOf("--allowedTools") + 1), [
    "mcp__packet__list_packet_files",
    "mcp__packet__read_packet_file",
    "mcp__repo__run",
  ]);
});

test("a subject without a container is not offered the shell", () => {
  const argv = buildArgv(request("claude", false), "win32", "/s");
  assert.ok(!argv.includes("mcp__repo__run"));
});

for (const lane of ["codex", "copilot", "agy"] as const)
  test(`${lane} is refused a workspace container`, () => {
    assert.match(
      workspaceSupportError(lane, "linux", { image: "img" })!,
      /--image needs a claude subject/,
    );
    assert.throws(
      () => readerMcpConfig(request(lane, true), "/s"),
      /--image needs a claude subject/,
    );
  });

test("Claude may run workspace cases on Windows only with a container image", () => {
  assert.notEqual(workspaceSupportError("claude", "win32"), null);
  assert.equal(
    workspaceSupportError("claude", "win32", { image: "img" }),
    null,
  );
});

test("docker info rootless check is memoized per (run, host) and does not cache failed probes", async () => {
  let infoCalls = 0;
  let infoCode = 0;
  const run: Docker = async (args) => {
    if (args[0] === "info") {
      infoCalls++;
      return { code: infoCode, output: "[name=seccomp]" };
    }
    return { code: 0, output: "" };
  };
  await startWorkspaceContainer("img", "/tmp/r", run, linuxUser);
  await containerCommandRunner(
    "img",
    run,
    linuxUser,
  )({ repoDir: "/tmp/c", baseCommit: "a", command: "true" });
  assert.equal(infoCalls, 1);

  // Non-zero docker info must not poison the memoized cache.
  let retryCalls = 0;
  const flakyRun: Docker = async (args) => {
    if (args[0] === "info") {
      retryCalls++;
      return retryCalls === 1
        ? { code: 1, output: "daemon unavailable" }
        : { code: 0, output: "[name=rootless]" };
    }
    return { code: 0, output: "" };
  };
  await startWorkspaceContainer("img", "/tmp/r", flakyRun, linuxUser);
  await startWorkspaceContainer("img", "/tmp/r", flakyRun, linuxUser);
  await startWorkspaceContainer("img", "/tmp/r", flakyRun, linuxUser);
  assert.equal(retryCalls, 2);
});
