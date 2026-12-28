import assert from "node:assert/strict";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  watch,
} from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fakeIo } from "../cli/testing/fake-io.ts";
import { runLaunch } from "../cli/verbs/run.ts";
import { cycleDependencies } from "../cli/cycle-run.ts";
import { Status } from "../cycle/config.ts";
import { run } from "../cycle/run.ts";
import { checkout, legacyBuilder, write } from "../cycle/testing/run.ts";
import { FailureKind } from "../runs/failure.ts";
import {
  createOfflineHookAdapter,
  offlineHookExecutable,
  type HookCheck,
} from "../provider/hook-policy.ts";
import {
  defaultOperations,
  runProvider,
  type ProviderManagedResult,
} from "../provider/run.ts";
import { sourcePacket, tempDir } from "../run/run-harness.ts";
import type { Transport } from "../run/run.ts";
import { offlineHookInputs, review } from "../testing/hook-provider-double.ts";

const supported = {
  skip:
    !(
      (process.platform === "win32" && process.arch === "x64") ||
      (process.platform === "darwin" && process.arch === "arm64")
    ) && "requires Windows x64 or macOS arm64",
};
const bank = [
  "## happy",
  "Workspace:",
  "- **fixture:** `empty`",
  "- **hooks:** `agentics-pre-tool`",
  "",
  "Turn 1:",
  "",
  "```text",
  "Write allowed.txt.",
  "```",
  "",
  "Turn 2:",
  "",
  "```text",
  "Try denied.txt and recover.",
  "```",
  "",
].join("\n");
const prompt = Buffer.from(
  [
    "Target: skills/alpha/SKILL.md - read it in full first",
    "Pinned scenario bank: _eval/bank.md",
    "Scenario heading: happy",
    "Rubric: _eval/rubric.md",
    'The asset must be exactly "skills/alpha/SKILL.md".',
    "Configuration: with_skill. Report this exact configuration.",
    "",
  ].join("\n"),
);

const allowed = { turn: 1, sequence: 1, outcome: "no_objection" };
const observed = {
  version: 1,
  status: "observed",
  events: [
    allowed,
    { turn: 2, sequence: 2, outcome: "deny" },
    { turn: 2, sequence: 3, outcome: "no_objection" },
  ],
};

function fixture(
  t: TestContext,
  mode: "recover" | "idle" | "drift" | "damage" | "blocked" = "recover",
  firstDone?: (home: string) => Promise<void>,
) {
  const directory = () => realpathSync.native(tempDir(t));
  const packet = sourcePacket(directory(), prompt, bank);
  write(packet, "skills/alpha/SKILL.md", "# Alpha\n");
  const output = directory();
  const env = {
    ...offlineHookInputs(directory(), packet),
    OPENAI_API_KEY: "OFFLINE_STREAM_SECRET",
  };
  const io = fakeIo({
    cwd: packet,
    env: Object.fromEntries(
      Object.entries(env).map(([name, value]) => [
        process.platform === "win32" &&
        name.startsWith("AGENTICS_EVAL_WORKSPACE_")
          ? name.toLowerCase()
          : name,
        value,
      ]),
    ),
  });
  const checks: HookCheck[] = [];
  const starts: string[] = [];
  const terminals: ProviderManagedResult[] = [];
  const files: string[][] = [];
  const allowedContents: string[] = [];
  const hookAdapter = createOfflineHookAdapter((check) => {
    checks.push(check);
    if (mode === "drift" && check.phase === "turn" && starts.length === 1)
      return { ...check, contained: true, registrations: [] };
    const definition = readFileSync(join(check.home, "hooks.json"), "utf8");
    return {
      ...check,
      contained: true,
      registrations: [{ definition, review, trusted: true, synchronous: true }],
    };
  });
  const transport: Transport = async (request) => {
    const ops = defaultOperations(request);
    const result = await runProvider(request, {
      ...ops,
      lookup(selected) {
        assert.equal(selected.executable, offlineHookExecutable);
        return process.execPath;
      },
      startManaged(spec) {
        assert.equal(spec.command, process.execPath);
        assert.ok(request.reader);
        const role = request.reader.role === "grader" ? "grader" : "subject";
        if (role === "grader") assert.equal(request.workspaceHooks, undefined);
        for (const [name, value] of Object.entries(request.env ?? {})) {
          if (
            name.toUpperCase().startsWith("AGENTICS_EVAL_WORKSPACE_") &&
            value
          )
            assert.ok(!Object.values(spec.env).includes(value));
        }
        starts.push(role);
        const child = ops.startManaged({
          ...spec,
          args: [
            join(import.meta.dirname, "../testing/hook-provider-double.ts"),
            role,
            request.reader.mcpConfig.path,
            mode,
            ...spec.args,
          ],
        });
        return {
          async wait() {
            const terminal = await child.wait();
            terminals.push(terminal);
            return terminal;
          },
        };
      },
    });
    if (request.workingDirectory) {
      const allowedPath = join(request.workingDirectory, "allowed.txt");
      if (existsSync(allowedPath))
        allowedContents.push(readFileSync(allowedPath, "utf8"));
      files.push(
        ["allowed.txt", "denied.txt", "recovery.txt"].filter((file) =>
          existsSync(join(request.workingDirectory!, file)),
        ),
      );
      assert.ok(request.workspaceHooks && request.workspaceHooks !== true);
      const home = request.workspaceHooks.home;
      if (files.length === 1) await firstDone?.(home);
      // Fault injection belongs to the harness, never to the subject or guard.
      if (mode === "damage" && files.length === 2)
        unlinkSync(join(dirname(home), "journal", "completed-3"));
    }
    return result;
  };
  const launch = async () =>
    runLaunch(
      [
        "--packet",
        packet,
        "--output",
        output,
        "--codex",
        "offline",
        "--progress",
        "-",
      ],
      io,
      {
        hookAdapter,
        transport,
        lookup(name) {
          assert.equal(name, "codex");
          return offlineHookExecutable;
        },
      },
    );
  const read = (name: string) =>
    JSON.parse(readFileSync(join(output, "codex." + name + ".json"), "utf8"));
  return {
    env,
    io,
    launch,
    starts,
    checks,
    files,
    allowedContents,
    read,
    output,
    hookAdapter,
    transport,
    terminals,
  };
}

test(
  "a live two-turn registration denies before the write and allows recovery before grading",
  supported,
  async (t) => {
    const f = fixture(t);
    assert.equal(await f.launch(), 0, f.io.stdoutText + f.io.stderrText);
    assert.deepEqual(f.starts, ["subject", "subject", "grader"]);
    assert.deepEqual(f.read("workspace.hooks"), observed);
    assert.deepEqual(
      f.allowedContents,
      Array(2).fill('{"subject_claim":"deny"}'),
    );
    assert.deepEqual(f.files, [
      ["allowed.txt"],
      ["allowed.txt", "recovery.txt"],
    ]);
    assert.equal(f.read("scorecard").scenario, "happy");
    for (const name of ["codex.stdout", "codex.stderr"])
      assert.match(
        readFileSync(join(f.output, name), "utf8"),
        /\[REDACTED:OPENAI_API_KEY\]/,
      );
    checkClean(f);
  },
);

function checkClean(f: ReturnType<typeof fixture>) {
  const privateValues = new Set([
    f.env.AGENTICS_EVAL_WORKSPACE_HOOK_ROOT,
    f.env.AGENTICS_EVAL_WORKSPACE_HOOK_SHA256,
    ...f.checks.map((check) => dirname(check.home)),
  ]);
  for (const name of readdirSync(f.output, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!name.isFile()) continue;
    const text = readFileSync(join(name.parentPath, name.name), "utf8");
    for (const value of privateValues)
      assert.ok(
        !text.includes(value) &&
          !text.includes(JSON.stringify(value).slice(1, -1)),
        name.name,
      );
    assert.doesNotMatch(
      text,
      /PRIVATE_SENTINEL|PRIVATE_INPUT_SENTINEL|OFFLINE_STREAM_SECRET|offline-review/,
    );
  }
  assert.ok(
    f.checks.every((check) => !existsSync(dirname(dirname(check.home)))),
  );
}

test(
  "turn-two discovery loss preserves the first event while an overlapping no-call attempt grades with a warning",
  supported,
  async (t) => {
    const idle = fixture(t, "idle");
    let idleExit: number | undefined;
    let overlap = false;
    const drift = fixture(t, "drift", async (home) => {
      idleExit = await idle.launch();
      overlap =
        existsSync(home) && idle.checks.every((check) => check.home !== home);
    });
    const exit = await drift.launch();
    assert.ok(overlap);
    assert.equal(idleExit, 0, idle.io.stdoutText);
    assert.deepEqual(idle.starts, ["subject", "subject", "grader"]);
    assert.equal(idle.read("scorecard").scenario, "happy");
    assert.deepEqual(idle.read("workspace.hooks"), {
      version: 1,
      status: "unobserved",
      events: [],
    });
    assert.equal(
      idle.io.stdoutText,
      "codex: ok (warning: No PreToolUse invocation observed)\n",
    );
    assert.equal(exit, 1, drift.io.stdoutText);
    assert.deepEqual(drift.starts, ["subject"]);
    assert.deepEqual(
      drift.checks.map((check) => check.phase),
      ["probe", "turn", "launch", "turn"],
    );
    assert.equal(
      drift.io.stdoutText,
      "codex: failed: subject: workspace hook failed\n",
    );
    assert.deepEqual(drift.read("workspace.hooks"), {
      version: 1,
      status: "error",
      events: [allowed],
    });
    assert.ok(!existsSync(join(drift.output, "codex.scorecard.json")));
    checkClean(drift);
    checkClean(idle);
  },
);

test(
  "cycle preflight refuses missing configuration, then a damaged completion withholds the grade",
  supported,
  async (t) => {
    const repo = checkout();
    t.after(() => repo.dispose());
    repo.write(".github/evals/skills/alpha.md", bank);
    const messages =
      "%% scenario happy\n%% case\n%% turn\nWrite allowed.txt.\n%% turn\nTry denied.txt and recover.\n";
    repo.write(".github/evals/skills/subjects/alpha.md", messages);
    const f = fixture(t, "damage");
    const { packetBuilder } = legacyBuilder();
    const cycle = (root = f.env.AGENTICS_EVAL_WORKSPACE_HOOK_ROOT) => {
      const env = {
        ...f.env,
        AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT: repo.root,
        AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: root,
      };
      const deps = cycleDependencies({
        cleanupTimeout: 0n,
        env,
        transport: f.transport,
        hookAdapter: f.hookAdapter,
        preflight: (config) => ({
          config,
          runners: [
            {
              name: "codex",
              model: "offline",
              executable: offlineHookExecutable,
            },
          ],
        }),
        packetBuilders: {
          legacy: async (repo, skill, scenario, out, depth) => {
            const results = await packetBuilder(
              repo,
              skill,
              scenario,
              out,
              depth,
            );
            write(out, "prompt.md", prompt);
            write(out, "_eval/bank.md", bank);
            write(out, "_eval/subject-input.md", messages);
            write(out, "_eval/rubric.md", "# Rubric\n");
            return results;
          },
        },
      });
      return run(
        f.io.signal,
        {
          repoRoot: repo.root,
          skill: "alpha",
          providers: [{ name: "codex", model: "offline" }],
          scenarios: ["happy"],
          outputDir: f.output,
          timeout: 60_000_000_000n,
          baseline: "",
          baselineSet: false,
          ref: "",
          outputDefaulted: false,
        },
        deps,
        env,
      );
    };
    const missing = await cycle(realpathSync.native(tempDir(t)));
    assert.equal(missing.status, Status.PreflightRejected);
    assert.equal(missing.err?.message, "invalid workspace hook configuration");
    assert.deepEqual(f.starts, []);
    const result = await cycle();
    assert.equal(result.status, Status.Incomplete);
    assert.deepEqual(f.starts, ["subject", "subject"]);
    assert.deepEqual(
      result.failures?.map((failure) => failure.kind),
      [FailureKind.Process],
    );
    const dir = join(f.output, "happy");
    assert.ok(!existsSync(join(dir, "codex.scorecard.json")));
    assert.deepEqual(
      JSON.parse(readFileSync(join(dir, "codex.workspace.hooks.json"), "utf8")),
      { version: 1, status: "error", events: observed.events.slice(0, 2) },
    );
    checkClean(f);
  },
);

test(
  "parent cancellation during a blocked second guard reaps the tree and preserves only the completed turn",
  {
    skip:
      (process.platform !== "win32" || process.arch !== "x64") &&
      "requires Windows x64 job ownership of the nested guard process tree",
    // Fail the test before the blocked double's last-resort exit can hide a survivor.
    timeout: 90_000,
  },
  async (t) => {
    const parent = new AbortController();
    let pids: number[] = [];
    let input = "";
    const f = fixture(t, "blocked", async (home) => {
      const root = dirname(home);
      const guard = join(root, "guard");
      const ready = join(guard, "blocked-ready");
      const watcher = watch(guard, () => {
        if (!existsSync(ready)) return;
        watcher.close();
        pids = [
          ...JSON.parse(readFileSync(join(root, "bridge-owners"), "utf8")),
          Number(readFileSync(ready, "utf8")),
        ];
        input =
          readdirSync(root).find((file) =>
            file.startsWith("agentics-evals-stdin-"),
          ) ?? "";
        parent.abort();
      });
      t.after(() => watcher.close());
    });
    f.io.signal = AbortSignal.any([parent.signal, t.signal]);
    assert.equal(await f.launch(), 1, f.io.stdoutText);
    assert.ok(parent.signal.aborted);
    const progress = f.io.stderrText
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(
      progress.find((event) => event.event === "lane.end").failureKind,
      FailureKind.Cancelled,
    );
    assert.deepEqual(f.starts, ["subject", "subject"]);
    assert.deepEqual(f.read("workspace.hooks"), {
      version: 1,
      status: "error",
      events: [allowed],
    });
    assert.ok(!existsSync(join(f.output, "codex.scorecard.json")));
    const last = f.terminals[1]!;
    assert.ok(last.cancelled && !last.cleanupTimedOut);
    assert.equal(last.targetPid, pids[0]);
    assert.equal(new Set(pids).size, 3);
    for (const pid of pids) {
      assert.ok(Number.isSafeInteger(pid) && pid > 0);
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    }
    assert.ok(input);
    assert.ok(!existsSync(join(dirname(f.checks.at(-1)!.home), input)));
    checkClean(f);
  },
);
