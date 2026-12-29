import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import YAML from "yaml";
import {
  fixtureGitEnv,
  git,
  initCheckout,
} from "../conformance/testing/git-checkout.ts";
import {
  type CommandResult,
  type CommandRun,
  HOST_TABLE,
  main,
  makeArgs,
} from "./ci-native-smoke.ts";
import { platformArtifactName } from "./ci-platforms.ts";
import {
  lookupWorkflowStep,
  runWorkflowStep,
  withRunBody,
  workflowShellSkip,
  type WorkflowStepData,
} from "./testing/workflow-steps.ts";

const MODULE = path.join(import.meta.dirname, "ci-native-smoke.ts");
const ROOT = path.resolve(import.meta.dirname, "../../../..");
const MAC_NAME = "agx-darwin-amd64";
const binary = (name: string) =>
  name === MAC_NAME
    ? Buffer.from(`#!/bin/sh
printf '%s\\n' "$0" >> "$TRACE"
[ "$*" = "claude-code command-guardian --mode block" ] || exit 17
payload=$(cat)
fixtures="$GITHUB_WORKSPACE/hooks/go/surfaces/claude-code/payloads"
if [ "$payload" = "$(cat "$fixtures/pre-tool-use-dangerous.json")" ]; then
  echo "$DENY_REASON" >&2
  exit 2
fi
[ "$payload" = "$(cat "$fixtures/pre-tool-use.json")" ] || exit 18
printf '%s' "$ALLOW_OUTPUT"
exit 0
`)
    : Buffer.from(`source build of ${name}`);
const digest = (data: Buffer | string) =>
  createHash("sha256").update(data).digest("hex");

const HOSTS = [
  ["Linux", "X64", "agx-linux-amd64"],
  ["Linux", "ARM64", "agx-linux-arm64"],
  ["macOS", "X64", "agx-darwin-amd64"],
  ["macOS", "ARM64", "agx-darwin-arm64"],
  ["Windows", "X64", "agx-windows-amd64.exe"],
  ["Windows", "ARM64", "agx-windows-arm64.exe"],
] as const;

const names = HOSTS.map(([, , name]) => name).sort();
const BUILD_SUMS = names
  .map((name) => `${digest(binary(name))}  bin/${name}\n`)
  .join("");
const SHIPPED_SUMS = names
  .map((name) => `${digest(`release of ${name}`)}  bin/${name}\n`)
  .join("");

function tempDir(t: test.TestContext): string {
  const dir = fs.mkdtempSync(
    path.join(fs.realpathSync(os.tmpdir()), "agentics-native-smoke-"),
  );
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface Call {
  command: string;
  args: string[];
  cwd: string | undefined;
}

// Both records are canonical. No released runtime matches the source build.
function checkout(t: test.TestContext, manifest = BUILD_SUMS) {
  const root = tempDir(t);
  fs.mkdirSync(path.join(root, "hooks", "bin"), { recursive: true });
  fs.writeFileSync(path.join(root, "hooks", "SHA256SUMS"), SHIPPED_SUMS);
  fs.writeFileSync(path.join(root, "hooks", "BUILD-SHA256SUMS"), manifest);
  return root;
}

function fakes(
  root: string,
  name: string,
  options: {
    make?: Partial<CommandResult>;
    git?: Partial<CommandResult>;
    uname?: string;
    binary?: Buffer;
  } = {},
) {
  const calls: Call[] = [];
  const run: CommandRun = (command, args, runOptions) => {
    calls.push({ command, args, cwd: runOptions.cwd });
    if (command === "make") {
      fs.writeFileSync(
        path.join(root, "hooks", "bin", name),
        options.binary ?? binary(name),
        { mode: 0o755 },
      );
      return { status: 0, stdout: "", ...options.make };
    }
    if (command === "uname") {
      return { status: 0, stdout: `${options.uname ?? "x86_64"}\n` };
    }
    return { status: 0, stdout: "", ...options.git };
  };
  return { calls, run };
}

function build(
  root: string,
  run: CommandRun,
  env: Record<string, string | undefined>,
) {
  const errors: string[] = [];
  const out: string[] = [];
  const status = main(["build"], {
    env,
    cwd: root,
    run,
    write: (line) => out.push(line),
    report: (line) => errors.push(line),
  });
  return { status, errors, out };
}

for (const [runnerOs, arch, name] of HOSTS) {
  test(`build on ${runnerOs}/${arch} builds, verifies and diffs ${name}`, (t) => {
    const root = checkout(t);
    const f = fakes(root, name);
    const r = build(root, f.run, { RUNNER_OS: runnerOs, RUNNER_ARCH: arch });
    assert.equal(r.status, 0, r.errors.join("\n"));
    assert.deepEqual(
      f.calls.map((c) => [c.command, ...c.args]),
      [
        ["make", "-B", "-C", "hooks/go", `../bin/${name}`],
        [
          "git",
          "diff",
          "--exit-code",
          "--",
          "hooks/BUILD-SHA256SUMS",
          "hooks/SHA256SUMS",
          `hooks/bin/${name}`,
        ],
      ],
    );
    assert.equal(f.calls[0]!.cwd, root);
  });
}

test("the exported host table is the six supported hosts and the make arguments name one binary", () => {
  assert.deepEqual(
    Object.keys(HOST_TABLE).sort(),
    HOSTS.map(([o, a]) => `${o}/${a}`).sort(),
  );
  for (const [runnerOs, arch, name] of HOSTS) {
    const host = HOST_TABLE[`${runnerOs}/${arch}`]!;
    assert.equal(`agx-${host.os}-${host.arch}${host.ext}`, name);
  }
  assert.deepEqual(makeArgs("agx-x"), ["-B", "-C", "hooks/go", "../bin/agx-x"]);
});

test("an unsupported host prints the exact line and runs nothing", (t) => {
  for (const env of [
    { RUNNER_OS: "FreeBSD", RUNNER_ARCH: "X64" },
    { RUNNER_OS: "Linux", RUNNER_ARCH: "X86" },
    {},
  ]) {
    const root = checkout(t);
    const f = fakes(root, "agx-linux-amd64");
    const r = build(root, f.run, env);
    assert.equal(r.status, 1);
    assert.deepEqual(r.errors, [
      `unsupported host ${env.RUNNER_OS ?? ""}/${env.RUNNER_ARCH ?? ""}`,
    ]);
    assert.equal(f.calls.length, 0);
  }
});

const LINUX = { RUNNER_OS: "Linux", RUNNER_ARCH: "X64" };
const LINUX_NAME = "agx-linux-amd64";

test("a failing make fails the build and checks nothing further", (t) => {
  const root = checkout(t);
  const f = fakes(root, LINUX_NAME, { make: { status: 2 } });
  const r = build(root, f.run, LINUX);
  assert.equal(r.status, 2);
  assert.deepEqual(
    f.calls.map((c) => c.command),
    ["make"],
  );
});

test("a make that cannot start is reported and fails", (t) => {
  const root = checkout(t);
  const errors: string[] = [];
  const status = main(["build"], {
    env: LINUX,
    cwd: root,
    run: () => ({
      status: null,
      stdout: "",
      error: new Error("spawn make ENOENT"),
    }),
    report: (line) => errors.push(line),
  });
  assert.notEqual(status, 0);
  assert.match(errors.join("\n"), /^ci-native-smoke: cannot start make/);
});

test("a missing build entry fails even with a complete shipped record", (t) => {
  for (const manifest of [
    BUILD_SUMS.replace(/^.*  bin\/agx-linux-amd64\n/m, ""),
    "",
    BUILD_SUMS.replace(`bin/${LINUX_NAME}`, `hooks/bin/${LINUX_NAME}`),
  ]) {
    const root = checkout(t, manifest);
    const f = fakes(root, LINUX_NAME);
    const r = build(root, f.run, LINUX);
    assert.equal(r.status, 1, manifest);
    assert.match(
      r.errors.join("\n"),
      /^ci-native-smoke: .*BUILD-SHA256SUMS.*bin\/agx-linux-amd64/,
    );
    assert.deepEqual(
      f.calls.map((c) => c.command),
      ["make"],
    );
  }
});

test("released bytes cannot satisfy a stale source build before the diff", (t) => {
  const root = checkout(t);
  const f = fakes(root, LINUX_NAME, {
    binary: Buffer.from(`release of ${LINUX_NAME}`),
  });
  const r = build(root, f.run, LINUX);
  assert.equal(r.status, 1);
  assert.match(
    r.errors.join("\n"),
    /^ci-native-smoke: .*hash.*agx-linux-amd64.*BUILD-SHA256SUMS/,
  );
  assert.deepEqual(
    f.calls.map((c) => c.command),
    ["make"],
  );
});

test("a missing built binary fails", (t) => {
  const root = checkout(t);
  const run: CommandRun = () => ({ status: 0, stdout: "" });
  const r = build(root, run, LINUX);
  assert.equal(r.status, 1);
  assert.match(r.errors.join("\n"), /^ci-native-smoke: cannot read/);
});

test("a non-zero git diff fails the build with its status", (t) => {
  const root = checkout(t);
  const f = fakes(root, LINUX_NAME, { git: { status: 7 } });
  const r = build(root, f.run, LINUX);
  assert.equal(r.status, 7);
  const killed = fakes(root, LINUX_NAME, {
    git: { status: null, signal: "SIGKILL" },
  });
  const k = build(root, killed.run, LINUX);
  assert.equal(k.status, 1);
  assert.match(
    k.errors.join("\n"),
    /^ci-native-smoke: git was killed by SIGKILL/,
  );
});

test("arch macos passes on x86_64 and prints the architecture", () => {
  const f = fakes("", "", { uname: "x86_64" });
  const out: string[] = [];
  const status = main(["arch", "macos"], {
    env: {},
    run: f.run,
    write: (line) => out.push(line),
  });
  assert.equal(status, 0);
  assert.deepEqual(out, ["uname -m: x86_64"]);
  assert.deepEqual(
    f.calls.map((c) => [c.command, ...c.args]),
    [["uname", "-m"]],
  );
});

test("arch macos fails on arm64 with the exact line", () => {
  const f = fakes("", "", { uname: "arm64" });
  const out: string[] = [];
  const status = main(["arch", "macos"], {
    env: {},
    run: f.run,
    write: (line) => out.push(line),
  });
  assert.equal(status, 1);
  assert.deepEqual(out, [
    "uname -m: arm64",
    "::error::expected x86_64 on macos-15-intel, got arm64",
  ]);
});

test("arch macos reports a uname that cannot run", () => {
  const errors: string[] = [];
  const status = main(["arch", "macos"], {
    env: {},
    run: () => ({ status: 1, stdout: "" }),
    report: (line) => errors.push(line),
  });
  assert.equal(status, 1);
  const spawnFail = main(["arch", "macos"], {
    env: {},
    run: () => ({ status: null, stdout: "", error: new Error("spawn failed") }),
    report: (line) => errors.push(line),
  });
  assert.equal(spawnFail, 1);
  assert.match(errors.join("\n"), /^ci-native-smoke: cannot start uname/m);
});

test("arch windows reads PROCESSOR_ARCHITECTURE from the environment", () => {
  const ok: string[] = [];
  assert.equal(
    main(["arch", "windows"], {
      env: { PROCESSOR_ARCHITECTURE: "ARM64" },
      write: (line) => ok.push(line),
    }),
    0,
  );
  assert.deepEqual(ok, ["PROCESSOR_ARCHITECTURE: ARM64"]);
  for (const env of [{ PROCESSOR_ARCHITECTURE: "AMD64" }, {}]) {
    const out: string[] = [];
    const errors: string[] = [];
    const status = main(["arch", "windows"], {
      env,
      write: (line) => out.push(line),
      report: (line) => errors.push(line),
    });
    assert.equal(status, 1);
    assert.deepEqual(errors, [
      `expected ARM64 on windows-11-arm, got ${env.PROCESSOR_ARCHITECTURE ?? ""}`,
    ]);
  }
});

test("a missing or unknown subcommand prints the usage and exits 2", () => {
  for (const argv of [
    [],
    ["bogus"],
    ["arch"],
    ["arch", "linux"],
    ["build", "extra"],
  ]) {
    const errors: string[] = [];
    const status = main(argv, {
      env: {},
      run: () => assert.fail("nothing may start"),
      report: (line) => errors.push(line),
    });
    assert.equal(status, 2, argv.join(" "));
    assert.deepEqual(errors, [
      "usage: ci-native-smoke.ts build|arch macos|arch windows",
    ]);
  }
});

test("run as a script, the module sets the exit status", () => {
  const result = spawnSync(process.execPath, [MODULE], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(
    result.stderr,
    /usage: ci-native-smoke\.ts build\|arch macos\|arch windows/,
  );
});

const WORKFLOW = ".github/workflows/validate-manual.yml";
const RUN = { run: "12345678901234567890", attempt: "2" };
const BUILD = "Build the hook binaries from source";
const STAGE_FILES = [
  ".claude-plugin/plugin.json",
  "hooks/run-hook.cmd",
  "hooks/fetch-hook.ps1",
  "bin/agx",
];

const workflow = YAML.parse(
  fs.readFileSync(path.join(ROOT, WORKFLOW), "utf8"),
) as Record<string, unknown>;

function nativeJob(t: test.TestContext, runnerOs: string, arch: string) {
  const cwd = checkout(t);
  const temp = tempDir(t);
  const all = runnerOs === "Windows" && arch === "X64";
  const job = all ? "validate-windows-dispatch" : "native-hook-smoke";
  const step = (name: string) =>
    lookupWorkflowStep(workflow, WORKFLOW, job, name);
  const buildStep = step(BUILD);
  const dispatch = step(
    all
      ? "cmd dispatches the built binary and denies"
      : `command-guardian dispatch smoke (${runnerOs})`,
  );
  for (const file of [
    ...STAGE_FILES,
    ...["pre-tool-use.json", "pre-tool-use-dangerous.json"].map(
      (file) => `hooks/go/surfaces/claude-code/payloads/${file}`,
    ),
  ]) {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, file), path.join(cwd, file));
  }
  const envFor = ({ step }: typeof buildStep): NodeJS.ProcessEnv => ({
    ...process.env,
    RUNNER_OS: runnerOs,
    RUNNER_ARCH: arch,
    RUNNER_TEMP: temp,
    GITHUB_WORKSPACE: cwd,
    HOME: path.join(cwd, "user"),
    LOCALAPPDATA: path.join(cwd, "user", "local"),
    CLAUDE_PLUGIN_DATA: path.join(cwd, "user", "data"),
    ...Object.fromEntries(
      Object.entries(step.env ?? {}).map(([key, value]) => [
        key,
        value
          .replaceAll("${{ runner.temp }}", temp)
          .replaceAll("${{ github.workspace }}", cwd),
      ]),
    ),
  });
  const stage = path.normalize(
    envFor(dispatch)["CLAUDE_PLUGIN_ROOT"]!.replaceAll("\\", "/"),
  );
  function checkStage(name: string) {
    assert.ok(
      stage && path.resolve(stage).startsWith(temp + path.sep),
      `${job} must dispatch from a private plugin under runner.temp, got ${stage}`,
    );
    assert.equal(
      fs.readFileSync(path.join(stage, "hooks/SHA256SUMS"), "utf8"),
      BUILD_SUMS,
    );
    assert.equal(
      fs.readFileSync(path.join(cwd, "hooks/SHA256SUMS"), "utf8"),
      SHIPPED_SUMS,
    );
    assert.equal(
      fs.readFileSync(path.join(cwd, "hooks/BUILD-SHA256SUMS"), "utf8"),
      BUILD_SUMS,
    );
    for (const file of STAGE_FILES) {
      assert.deepEqual(
        fs.readFileSync(path.join(stage, file)),
        fs.readFileSync(path.join(cwd, file)),
        file,
      );
    }
    const stagedNames = fs.readdirSync(path.join(stage, "hooks/bin"));
    assert.ok(stagedNames.includes(name));
    if (!all) assert.deepEqual(stagedNames, [name]);
    for (const staged of stagedNames) {
      assert.ok(
        names.some((n) => n === staged),
        staged,
      );
      assert.deepEqual(
        fs.readFileSync(path.join(stage, "hooks/bin", staged)),
        binary(staged),
      );
    }
  }
  return { cwd, temp, stage, buildStep, dispatch, envFor, checkStage, step };
}

for (const [runnerOs, arch] of [HOSTS[2], HOSTS[4], HOSTS[5]]) {
  test(`${runnerOs}/${arch} discards the private plugin even after dispatch fails`, (t) => {
    const job = nativeJob(t, runnerOs, arch);
    const steps = job.dispatch.job.steps as WorkflowStepData[];
    const cleanup = steps.find((s) =>
      /^(?:\$\{\{\s*)?always\(\)(?:\s*\}\})?$/.test(s.if ?? ""),
    );
    assert.ok(cleanup?.name, "missing unconditional native stage cleanup");
    for (const step of steps.filter((s) =>
      s.run?.includes("command-guardian"),
    )) {
      assert.ok(steps.indexOf(cleanup) > steps.indexOf(step), step.name);
    }
    const checked = job.step(cleanup.name);
    const skip = workflowShellSkip(checked);
    if (skip) return t.skip(skip);
    assert.ok(job.stage.startsWith(job.temp + path.sep));
    fs.mkdirSync(job.stage, { recursive: true });
    fs.writeFileSync(path.join(job.stage, "partial"), "failed dispatch");
    const sentinel = path.join(job.temp, "unrelated");
    fs.writeFileSync(sentinel, "keep");
    const result = runWorkflowStep(checked, {
      cwd: job.cwd,
      env: job.envFor(checked),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.existsSync(job.stage), false);
    assert.equal(fs.readFileSync(sentinel, "utf8"), "keep");
    assert.equal(
      fs.readFileSync(path.join(job.cwd, "hooks/SHA256SUMS"), "utf8"),
      SHIPPED_SUMS,
    );
  });
}

for (const [runnerOs, arch, name] of [HOSTS[2], HOSTS[5]]) {
  test(`${runnerOs}/${arch} stages only its verified native runtime and source record`, (t) => {
    const job = nativeJob(t, runnerOs, arch);
    fs.writeFileSync(
      path.join(job.cwd, "hooks/bin/unverified"),
      "left over from another build",
    );
    const result = build(
      job.cwd,
      fakes(job.cwd, name).run,
      job.envFor(job.buildStep),
    );
    assert.equal(result.status, 0, result.errors.join("\n"));
    job.checkStage(name);
  });
}

const RECORD = "hooks/BUILD-SHA256SUMS";

// Simulate make regenerating the record, including when Git has never seen it.
// Keep the real HEAD, index and diff unless the caller injects a diff failure.
function windowsBuild(job: ReturnType<typeof nativeJob>, committed: boolean) {
  initCheckout(
    job.cwd,
    committed ? ["hooks/SHA256SUMS", RECORD] : ["hooks/SHA256SUMS"],
  );
  git(job.cwd, "commit", "-qm", "native smoke fixture");
  const outputs = path.join(job.cwd, "outputs");
  fs.mkdirSync(outputs);
  for (const file of names)
    fs.writeFileSync(path.join(outputs, file), binary(file));
  fs.writeFileSync(path.join(job.cwd, "generated-sums"), BUILD_SUMS);
  const body = `make() {
  touch make-called
  if [ "$*" = "--version" ]; then return 0; fi
  [ "$*" = "-B -C hooks/go build-all" ] || return 89
  cp outputs/* hooks/bin/
  cp generated-sums ${RECORD}
}
git() {
  if [ "$*" = "diff --exit-code -- hooks/ bin/" ] && [ "$DIFF_STATUS" != 0 ]; then
    [ -f hooks/bin/agx-windows-amd64.exe ] || return 90
    return "$DIFF_STATUS"
  fi
  command git "$@"
}
${job.buildStep.step.run}`;
  const invoke = (diff = "0") =>
    runWorkflowStep(withRunBody(job.buildStep, body), {
      cwd: job.cwd,
      env: { ...fixtureGitEnv(job.envFor(job.buildStep)), DIFF_STATUS: diff },
    });
  return { invoke, outputs };
}

for (const state of [
  "absent from HEAD and disk",
  "untracked",
  "only in the index",
  "deleted from disk",
  "removed from the index",
]) {
  test(`Windows rejects a build record ${state} before make can repair it`, (t) => {
    const job = nativeJob(t, "Windows", "X64");
    const skip = workflowShellSkip(job.buildStep);
    if (skip) return t.skip(skip);
    const { invoke } = windowsBuild(
      job,
      state === "deleted from disk" || state === "removed from the index",
    );
    if (state === "absent from HEAD and disk" || state === "deleted from disk")
      fs.unlinkSync(path.join(job.cwd, RECORD));
    if (state === "only in the index") git(job.cwd, "add", "--", RECORD);
    if (state === "removed from the index")
      git(job.cwd, "rm", "--cached", "--", RECORD);
    const result = invoke();
    assert.notEqual(result.status, 0, `accepted build record ${state}`);
    assert.match(result.stderr, /committed.*hooks\/BUILD-SHA256SUMS/);
    assert.equal(fs.existsSync(path.join(job.cwd, "make-called")), false);
    assert.deepEqual(fs.readdirSync(job.temp), []);
  });
}

test("Windows build-all must leave a clean diff before staging verified outputs", (t) => {
  const job = nativeJob(t, "Windows", "X64");
  const skip = workflowShellSkip(job.buildStep);
  if (skip) return t.skip(skip);
  const name = "agx-windows-amd64.exe";
  const { invoke, outputs } = windowsBuild(job, true);
  const dirty = invoke("41");
  assert.equal(dirty.status, 41, dirty.stderr);
  assert.deepEqual(
    fs.readdirSync(job.temp),
    [],
    "dirty regeneration must not leave a stage",
  );
  fs.writeFileSync(path.join(outputs, name), "corrupt output");
  const stale = invoke("0");
  assert.notEqual(
    stale.status,
    0,
    "Windows must check the built executable against BUILD-SHA256SUMS",
  );
  assert.match(stale.stdout + stale.stderr, /agx-windows-amd64\.exe/);
  assert.deepEqual(
    fs.readdirSync(job.temp),
    [],
    "a corrupt binary must not be staged",
  );
  fs.writeFileSync(path.join(outputs, name), binary(name));
  const clean = invoke("0");
  assert.equal(clean.status, 0, clean.stderr);
  job.checkStage(name);
});

for (const [, arch, name] of [HOSTS[4], HOSTS[5]]) {
  test(`Windows/${arch} rejects an unexpected selected path or hash before dispatch`, (t) => {
    const job = nativeJob(t, "Windows", arch);
    const skip = workflowShellSkip(job.dispatch);
    if (skip) return t.skip(skip);
    const runtime = path.join(job.stage, "hooks/bin", name);
    fs.mkdirSync(path.dirname(runtime), { recursive: true });
    fs.writeFileSync(runtime, binary(name));
    fs.writeFileSync(path.join(job.cwd, "hooks/bin", name), binary(name));
    // Only replace cmd.exe. The checked PowerShell must compare the selection
    // and hash the real file before a second call can reach the guard.
    const script = withRunBody(
      job.dispatch,
      `
function cmd.exe {
  if ($args[-1] -like '*--provision-only*') {
    $global:LASTEXITCODE = 0
    return $env:SELECTED
  }
  Write-Host 'guard invoked'
  exit 0
}
${job.dispatch.step.run}`,
    );
    const invoke = (root: string) =>
      runWorkflowStep(script, {
        cwd: job.cwd,
        env: {
          ...job.envFor(job.dispatch),
          CLAUDE_PLUGIN_ROOT: job.stage,
          SELECTED: `${root}\\hooks\\bin\\${name}`,
        },
      });
    const ok = invoke(job.stage);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /guard invoked/);
    const other = invoke(job.cwd);
    assert.notEqual(
      other.status,
      0,
      "accepted a different path with the right bytes",
    );
    assert.match(other.stderr, /Expected runtime path/);
    assert.doesNotMatch(other.stdout, /guard invoked/);
    fs.writeFileSync(runtime, "wrong bytes");
    const stale = invoke(job.stage);
    assert.notEqual(
      stale.status,
      0,
      "accepted the right path with the wrong bytes",
    );
    assert.match(stale.stderr, /Selected runtime hash differs/);
    assert.doesNotMatch(stale.stdout, /guard invoked/);
  });
}

test("macOS checks the selected path and digest before accepting a specific denial and silent allow", (t) => {
  if (process.platform === "win32") return t.skip("requires a POSIX runtime");
  const job = nativeJob(t, "macOS", "X64");
  const skip = workflowShellSkip(job.dispatch);
  if (skip) return t.skip(skip);
  const buildResult = build(
    job.cwd,
    fakes(job.cwd, MAC_NAME).run,
    job.envFor(job.buildStep),
  );
  assert.equal(buildResult.status, 0, buildResult.errors.join("\n"));
  job.checkStage(MAC_NAME);
  const trace = path.join(job.temp, "trace");
  const selected = path.join(job.stage, "hooks/bin", MAC_NAME);
  const env = job.envFor(job.dispatch);
  assert.equal(env.AGX_NO_FETCH, "1");
  assert.ok(env.HOME?.startsWith(job.temp + path.sep));
  assert.ok(env.CLAUDE_PLUGIN_DATA?.startsWith(job.temp + path.sep));
  const reason =
    "destructive_file_ops: Remove only specific, verified paths instead of the filesystem root.";
  const run = (deny = reason, allowOutput = "") => {
    fs.writeFileSync(trace, "");
    return runWorkflowStep(job.dispatch, {
      cwd: job.cwd,
      env: {
        ...env,
        OSTYPE: "darwin",
        HOSTTYPE: "x86_64",
        TRACE: trace,
        DENY_REASON: deny,
        ALLOW_OUTPUT: allowOutput,
      },
    });
  };
  const ok = run();
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(fs.readFileSync(trace, "utf8"), `${selected}\n${selected}\n`);
  const generic = run("agx: guard runtime unavailable - failing closed");
  assert.notEqual(generic.status, 0);
  assert.match(
    generic.stdout + generic.stderr,
    /destructive_file_ops|deny|reason/i,
  );
  const noisy = run(reason, "unexpected output");
  assert.notEqual(noisy.status, 0);
  assert.match(noisy.stdout + noisy.stderr, /silent|allow|benign/i);
  // A successful provision call is insufficient. Independently reject equal
  // bytes elsewhere and changed bytes at the expected path before dispatch.
  const dispatcher = path.join(job.stage, "hooks/run-hook.cmd");
  for (const target of [path.join(job.cwd, "hooks/bin", MAC_NAME), selected]) {
    if (target === selected) fs.appendFileSync(selected, "# stale\n");
    fs.writeFileSync(
      dispatcher,
      `if [ "$1" = --provision-only ]; then printf '%s\\n' "${target}"; exit 0; fi
echo dispatched >> "$TRACE"
exit 9\n`,
    );
    const rejected = run();
    assert.notEqual(rejected.status, 0);
    assert.match(
      rejected.stdout + rejected.stderr,
      target === selected
        ? /hash|digest|checksum|sha256/i
        : /path|selected|expected/i,
    );
    assert.equal(
      fs.readFileSync(trace, "utf8"),
      "",
      "unverified runtime reached dispatch",
    );
  }
});

// Exercise the actual workflow arguments against a mismatched binary and
// the other CPU. Neither rejection should depend on a later dispatch error.
function checkSmokeRejections(
  t: test.TestContext,
  runnerOs: string,
  arch: string,
  label: string,
  buildStep: WorkflowStepData,
  archStep: WorkflowStepData,
) {
  const name =
    runnerOs === "Windows" ? "agx-windows-arm64.exe" : "agx-darwin-amd64";
  const root = checkout(t);
  const bad = fakes(root, name, {
    binary: Buffer.from("wrong binary"),
    uname: "arm64",
  });
  const env = {
    RUNNER_OS: runnerOs,
    RUNNER_ARCH: arch,
    PROCESSOR_ARCHITECTURE: "AMD64",
  };
  function reject(step: WorkflowStepData) {
    const [node, script, ...args] = step.run!.split(" ");
    assert.equal(node, "node");
    assert.equal(script, ".github/tools/src/scripts/ci-native-smoke.ts");
    const lines: string[] = [];
    const collect = (line: string) => lines.push(line);
    const status = main(args, {
      cwd: root,
      run: bad.run,
      env,
      write: collect,
      report: collect,
    });
    assert.equal(status, 1, step.name);
    return lines.join("\n");
  }
  assert.ok(reject(archStep).includes(`on ${label}, got`));
  const reason = reject(buildStep);
  assert.ok(
    reason.startsWith(`ci-native-smoke: hash of hooks/bin/${name} is `),
    reason,
  );
}

for (const [suite, label, runnerOs, arch] of [
  ["dispatch", "windows-latest", "Windows", "X64"],
  ["smoke", "macos-15-intel", "macOS", "X64"],
  ["smoke", "windows-11-arm", "Windows", "ARM64"],
] as const) {
  test(`scheduled ${suite} on ${label} needs every native check before publishing success`, async (t) => {
    const dispatch = suite === "dispatch";
    const job = dispatch ? "validate-windows-dispatch" : "native-hook-smoke";
    const lookup = (name: string) =>
      lookupWorkflowStep(workflow, WORKFLOW, job, name);
    const upload = lookup("Upload platform receipt").step;
    const writer = lookup("Write platform receipt");
    const steps = writer.job.steps as WorkflowStepData[];
    assert.equal(writer.job["runs-on"], dispatch ? label : "${{ matrix.os }}");
    assert.equal(upload.uses, "actions/upload-artifact@v7.0.2");
    assert.equal(upload.with?.["if-no-files-found"], "error");
    assert.ok(steps.indexOf(upload) > steps.indexOf(writer.step));
    const archCheck = `Confirm the runner is the target architecture (${runnerOs})`;
    const required = dispatch
      ? [
          BUILD,
          "cmd dispatches the built binary and denies",
          "benign payload passes silently through the binary",
          "missing binary fails closed for the guard",
          "cmd fetches a missing binary through fetch-hook.ps1",
          "Twin tables under Windows PowerShell 5.1",
        ]
      : [
          BUILD,
          archCheck,
          `Run the native binary directly (${runnerOs})`,
          `command-guardian dispatch smoke (${runnerOs})`,
        ];
    const outcomes: Record<string, { outcome?: string; conclusion: string }> =
      {};
    const runner = {
      os: String(runnerOs),
      arch: String(arch),
      temp: tempDir(t),
    };
    const github = { event_name: "schedule" };
    const matrix = { os: dispatch ? "" : label };
    let cancelled = false;
    // These workflow conditions use only the expression subset shared with JavaScript.
    function enabled(step: WorkflowStepData) {
      if (!step.if) return true;
      const expression = step.if.replace(/^\${{|}}$/g, "");
      return new Function(
        "github",
        "runner",
        "matrix",
        "steps",
        "cancelled",
        "success",
        `return (${expression})`,
      )(
        github,
        runner,
        matrix,
        outcomes,
        () => cancelled,
        () => !cancelled,
      );
    }
    for (const step of steps) {
      if (!step.id) continue;
      outcomes[step.id] = { outcome: "skipped", conclusion: "success" };
    }
    for (const name of required) {
      const step = lookup(name).step;
      assert.ok(
        step.id && step.run && steps.indexOf(step) < steps.indexOf(writer.step),
        name,
      );
      assert.equal(enabled(step), true, name);
      outcomes[step.id]!.outcome = "success";
    }
    assert.equal(enabled(writer.step), true);
    assert.ok(writer.step.id);
    const written = outcomes[writer.step.id]!;
    for (const outcome of ["skipped", "failure", "cancelled", ""]) {
      written.outcome = outcome;
      assert.equal(enabled(upload), false, `receipt writer: ${outcome}`);
    }
    written.outcome = "success";
    assert.equal(enabled(upload), true);
    for (const event of ["workflow_dispatch", "pull_request", "push"]) {
      github.event_name = event;
      assert.equal(enabled(writer.step), false);
      assert.equal(enabled(upload), false);
      if (event === "workflow_dispatch")
        for (const name of required)
          assert.equal(enabled(lookup(name).step), true, name);
    }
    github.event_name = "schedule";
    cancelled = true;
    assert.equal(enabled(writer.step), false);
    assert.equal(enabled(upload), false);
    cancelled = false;
    runner.arch = arch === "X64" ? "ARM64" : "X64";
    assert.equal(enabled(writer.step), false, "wrong CPU");
    runner.arch = arch;
    runner.os = "Linux";
    assert.equal(enabled(writer.step), false, "wrong OS");
    runner.os = runnerOs;
    if (!dispatch) {
      matrix.os =
        label === "windows-11-arm" ? "macos-15-intel" : "windows-11-arm";
      assert.equal(enabled(writer.step), false, "wrong matrix leg");
      matrix.os = label;
      checkSmokeRejections(
        t,
        runnerOs,
        arch,
        label,
        lookup(BUILD).step,
        lookup(archCheck).step,
      );
    }
    for (const name of required) {
      const result = outcomes[lookup(name).step.id!]!;
      for (const outcome of ["failure", "skipped", "cancelled", undefined]) {
        result.outcome = outcome;
        assert.equal(enabled(writer.step), false, `${name}: ${outcome}`);
      }
      result.outcome = "success";
    }
    assert.equal(enabled(writer.step), true);
    const receipt = {
      ...RUN,
      suite,
      os: label,
      check: "",
      workspace: "",
      shard: "",
      conclusion: "success",
    };
    function expand(template: unknown) {
      assert.ok(typeof template === "string");
      return template
        .replaceAll("${{ github.run_id }}", RUN.run)
        .replaceAll("${{ github.run_attempt }}", RUN.attempt)
        .replaceAll("${{ matrix.os }}", matrix.os)
        .replaceAll("${{ runner.temp }}", runner.temp);
    }
    assert.equal(expand(upload.with?.name), platformArtifactName(receipt));
    const file = expand(upload.with?.path);
    assert.equal(path.resolve(file), path.join(runner.temp, "receipt.json"));
    await t.test(
      "the checked shell writes the uploaded record",
      { skip: workflowShellSkip(writer) },
      () => {
        const result = runWorkflowStep(writer, {
          cwd: runner.temp,
          env: {
            ...process.env,
            RUNNER_TEMP: runner.temp,
            RECEIPT: expand(writer.step.env?.RECEIPT),
          },
        });
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), receipt);
      },
    );
  });
}
