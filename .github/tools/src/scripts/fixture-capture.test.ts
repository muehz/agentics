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

function runCapture(t: test.TestContext, input: unknown) {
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
    cwd: root,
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

test("npm capture emits one replayed case and removes scratch", (t) => {
  const result = runCapture(t, request);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const tc = JSON.parse(result.stdout);
  assert.equal(result.stdout, JSON.stringify(tc) + "\n");
  assert.match(tc.id, /^capture-[0-9a-f]{24}$/);
  assert.equal(tc.command, "git clean -f");
  assert.deepEqual(tc.expected, request.expected);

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
    const result = runCapture(t, input);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, reason + "\n");
  }
});
