import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { findCommand, spawnPlan } from "../plugin/common.ts";
import { capture } from "./fixture-capture.ts";

const root = path.resolve(import.meta.dirname, "../../../..");
const corpus = path.join(
  root,
  "hooks/go/cmd/hook/testdata/guard-regressions.json",
);
const request = {
  provider: "codex",
  tool: "Bash",
  dialect: "posix",
  guard: "command-guardian",
  category: "destructive_git_ops",
  expected: {
    "command-guardian": { decision: "deny", reason: "destructive_git_ops" },
    "secrets-guardian": { decision: "pass" },
    "release-guardian": { decision: "pass" },
  },
  payload: {
    hook_event_name: "PreToolUse",
    tool_name: "exec_command",
    cwd: "/PRIVATE_CWD",
    tool_input: { command: "git clean -f" },
  },
};

function runCapture(t: test.TestContext, input: unknown, cwd = root) {
  const npm = findCommand("npm");
  assert.ok(npm);
  const plan = spawnPlan(
    npm,
    ["run", "--silent", "fixture:capture"],
    process.platform,
  );
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "capture-test-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const before = fs.readFileSync(corpus);
  const result = spawnSync(plan.file, plan.args, {
    cwd,
    env: {
      ...process.env,
      TEMP: scratch,
      TMP: scratch,
      TMPDIR: scratch,
      NODE_DISABLE_COMPILE_CACHE: "1",
    },
    windowsVerbatimArguments: plan.windowsVerbatimArguments,
    encoding: "utf8",
    input: JSON.stringify(input),
  });
  assert.ifError(result.error);
  assert.deepEqual(fs.readdirSync(scratch), []);
  assert.deepEqual(fs.readFileSync(corpus), before);
  assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE/);
  return result;
}

function assertReplay(
  result: ReturnType<typeof runCapture>,
  example: { tool: string; dialect: string },
) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const tc = JSON.parse(result.stdout);
  assert.equal(result.stdout, JSON.stringify(tc) + "\n");
  assert.deepEqual(
    tc,
    {
      id: tc.id,
      provenance: "redacted",
      origins: ["synthetic"],
      tool: example.tool,
      dialect: example.dialect,
      command: "git clean -f",
      capabilities: ["current-pretool-guards"],
      expected: request.expected,
    },
    "fixture:capture must emit only the replayed case",
  );
  assert.match(tc.id, /^capture-[0-9a-f]{24}$/);
}

test("npm capture emits one replayed case and removes scratch", (t) => {
  const result = runCapture(t, request);
  assertReplay(result, request);

  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "capture-binding-"));
  t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  manifest.scripts["fixture:capture"] =
    "node -p \"JSON.stringify(require('./unverified.json'))\"";
  fs.writeFileSync(path.join(copy, "package.json"), JSON.stringify(manifest));
  fs.writeFileSync(
    path.join(copy, "unverified.json"),
    JSON.stringify({ ...JSON.parse(result.stdout), payload: "unexpected" }),
  );
  const rebound = runCapture(t, request, copy);
  assert.equal(rebound.status, 0, rebound.stderr);
  assert.throws(
    () => assertReplay(rebound, request),
    /fixture:capture must emit only the replayed case/,
  );

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "capture-failure-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const frame = "AGX_CAPTURE_OK\t" + result.stdout + "PASS\n";
  const success = { status: 0, stdout: frame, stderr: "" };
  const run = (child: typeof success) => {
    const response = capture(
      Buffer.from(JSON.stringify(request)),
      (_file, _args, input) =>
        input ? child : { status: 0, stdout: "", stderr: "" },
      scratch,
    );
    assert.deepEqual(fs.readdirSync(scratch), []);
    return response;
  };
  assert.deepEqual(run(success), { json: result.stdout.trimEnd() });
  for (const change of [
    { status: 1 },
    { stdout: "AGX_CAPTURE_OK\t{}\nPASS\n" },
    { stdout: "AGX_CAPTURE_OK\t{\nPASS\n" },
    { stdout: frame + "PRIVATE" },
    { stdout: frame.replace("git clean -f", "PRIVATE") },
    { stdout: frame + frame },
    { stderr: "PRIVATE" },
    { status: 1, stderr: "AGX_CAPTURE_ERROR\tPRIVATE\n" },
  ]) {
    assert.deepEqual(run({ ...success, ...change }), {
      error: "check the Go toolchain and guard replay",
    });
  }
});

test("capture rejects unexpected build output and removes a partial binary", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "capture-build-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  for (const status of [0, 1]) {
    let launches = 0;
    const result = capture(
      Buffer.from("PRIVATE"),
      (_file, args) => {
        launches++;
        if (args[3]) fs.writeFileSync(args[3], "partial");
        return { status, stdout: status === 0 ? "PRIVATE" : "", stderr: "" };
      },
      scratch,
    );
    assert.deepEqual(result, {
      error: "check the Go toolchain and guard replay",
    });
    assert.deepEqual(fs.readdirSync(scratch), []);
    assert.equal(launches, 1);
  }
});

function expectRefusal(t: test.TestContext, input: unknown, reason: string) {
  const result = runCapture(t, input);
  assert.equal(result.stderr, reason + "\n");
  assert.equal(result.stdout, "");
  assert.equal(result.status, 1);
}

test("npm capture requires a native Codex tool even for a replayable Bash command", (t) => {
  expectRefusal(
    t,
    { ...request, payload: { ...request.payload, tool_name: "Bash" } },
    "match the native provider call, tool and initial dialect",
  );
});

test("documented payload and completed log replay identically within each dialect", (t) => {
  const guide = fs.readFileSync(path.join(root, "hooks/REFERENCE.md"), "utf8");
  const section = guide
    .split("### Capture a guard regression")[1]
    ?.split("\n## ")[0];
  assert.ok(section, "missing capture instructions");
  const examples = [...section.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)];
  assert.equal(examples.length, 2);
  const [payload, log] = examples.map((match) => JSON.parse(match[1]!));
  const sentinelDir = fs.mkdtempSync(path.join(os.tmpdir(), "capture-inert-"));
  t.after(() => fs.rmSync(sentinelDir, { recursive: true, force: true }));
  const sentinel = path
    .join(sentinelDir, "PRIVATE_SENTINEL")
    .replaceAll("\\", "/");
  const command = `git clean -f; echo executed > '${sentinel}'`;
  const completed = {
    ...payload,
    payload: undefined,
    synthetic_command: "git clean -f",
    log: {
      ...log.log,
      tool: "Bash",
      threats: [
        {
          ...log.log.threats[0],
          match: "PRIVATE_MATCH",
          suggestion: "PRIVATE_FIX",
        },
      ],
    },
  };
  const native = {
    ...log,
    log: undefined,
    payload: {
      toolName: "powershell",
      toolArgs: { cmd: command, env: { MARK: "PRIVATE_ENV" } },
    },
  };
  for (const [example, other] of [
    [payload, completed],
    [log, native],
  ]) {
    const first = runCapture(t, example);
    assertReplay(first, example);
    const second = runCapture(t, other);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stderr, "");
    assert.equal(second.stdout, first.stdout);
    assert.deepEqual(fs.readdirSync(sentinelDir), []);
    expectRefusal(
      t,
      {
        ...other,
        expected: {
          ...request.expected,
          "secrets-guardian": { decision: "deny", reason: "dotenv" },
        },
      },
      "check the synthetic command and all three guard decisions",
    );
    assert.deepEqual(fs.readdirSync(sentinelDir), []);
  }
  expectRefusal(
    t,
    { ...completed, synthetic_command: undefined },
    "supply a synthetic command for the detection log",
  );
  expectRefusal(
    t,
    { ...log, provider: "codex" },
    "match the native provider call, tool and initial dialect",
  );
});

test("npm capture withholds a lost trigger and rejects private input without echo", (t) => {
  for (const [input, reason] of [
    [
      { ...request, synthetic_command: "git status" },
      "check the synthetic command and all three guard decisions",
    ],
    [
      { ...request, category: "PRIVATE_REASON" },
      "match the reported guard and category to an expected denial",
    ],
    // JSON's two quotes put the input one byte past the limit.
    [
      "PRIVATE".padEnd((1 << 20) - 1),
      "provide one capture request up to 1 MiB",
    ],
  ] as const) {
    expectRefusal(t, input, reason);
  }
});
