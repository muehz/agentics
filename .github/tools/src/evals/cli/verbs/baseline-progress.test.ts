import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join, relative } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BaselineError,
  baselineSkills,
  type Config,
  type Dependencies,
  type Result,
} from "../../baseline/baseline.ts";
import { writeChainFixture } from "../../compare/baseline/chain-fixture.ts";
import { createSandbox, type Sandbox } from "../../compare/fixture.ts";
import { normalizeBytes } from "../../compare/normalize.ts";
import { separateGradingEnv } from "../../compare/provider/responders.ts";
import { shimServices } from "../../compare/provider/shim-services.ts";
import { stageDirectoryMask } from "../../compare/provider/shim-services.ts";
import { readShimRecords } from "../../compare/shims/records.ts";
import { ownerUnavailable } from "../../compare/testing/owner.ts";
import { canonicalTmpdir } from "../../compare/testing/tmp.ts";
import {
  defaultScenarios,
  type Attempt,
  type Config as CycleConfig,
  type Failure,
  type Outcome,
} from "../../cycle/config.ts";
import type { PreflightPlan } from "../../cycle/preflight.ts";
import { laneEnd, laneStart } from "../../progress/events.ts";
import { validateProgressLine } from "../../progress/validate.ts";
import type { Transport } from "../../run/run.ts";
import { launchWithPlainStaging as runLaunch } from "../../testing/plain-stage.ts";
import { cycleDependencies } from "../cycle-run.ts";
import { fakeIo, type FakeIo } from "../testing/fake-io.ts";
import {
  attemptCalls,
  bankChunks,
  readEveryPage,
  shimCalls,
  writeReaderPacket,
} from "./testing/cycle.ts";
import {
  baselineUsage,
  runBaseline,
  type BaselineVerbDependencies,
} from "./baseline.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const temps: string[] = [];
const sandboxes: Sandbox[] = [];
after(() => {
  for (const box of sandboxes) box.dispose();
  for (const dir of temps)
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

function tempDir(): string {
  const dir = mkdtempSync(
    join(canonicalTmpdir(), "agentics-baseline-progress-"),
  );
  temps.push(dir);
  return dir;
}

// A checkout root with the marker, which is all the verb needs before it
// reaches the core.
function checkout(): string {
  const root = tempDir();
  mkdirSync(join(root, ".claude-plugin"));
  writeFileSync(join(root, ".claude-plugin", "plugin.json"), "{}\n");
  return root;
}

const env = { EVAL_MODEL: "m" };

interface Reply {
  result?: Partial<Result>;
  error?: BaselineError | null;
  reject?: Error;
  /** Runs the cycles through the verb's own runner, as the core does. */
  cycles?: (
    runCycle: Dependencies["runCycle"],
    root: string,
  ) => Promise<Outcome[]>;
}

/** A baseline core whose reply is fixed, or computed from the verb's runner. */
function fakeCore(
  reply: Reply = {},
): Pick<BaselineVerbDependencies, "capture" | "compare"> {
  const answer = async (
    _signal: AbortSignal,
    _config: Config,
    dir: string,
    deps: Dependencies,
  ) => {
    if (reply.reject) throw reply.reject;
    const cycles = reply.cycles
      ? await reply.cycles(deps.runCycle, dir)
      : (reply.result?.cycles ?? []);
    return {
      result: {
        root: "",
        findings: [],
        captured: false,
        failed: false,
        ...reply.result,
        cycles,
      },
      error: reply.error ?? null,
    };
  };
  return { capture: answer, compare: answer };
}

function cycleConfig(skill: string, outputDir: string): CycleConfig {
  return {
    repoRoot: "/repo",
    skill,
    providers: [{ name: "copilot", model: "m" }],
    outputDir,
    timeout: 900_000_000_000n,
    baseline: "",
    baselineSet: false,
    ref: "",
    outputDefaulted: false,
  };
}

function outcome(
  skill: string,
  failures: Failure[] | null = null,
  status: Outcome["status"] = "complete" as Outcome["status"],
): Outcome {
  return {
    classification: { Status: "passing", Reason: "", RetestRecommended: false },
    status,
    err: null,
    diagnostics: null,
    report: null,
    failures,
    record: null,
    comparison: "",
  } as Outcome;
}

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
  file: string;
  lines: Record<string, unknown>[];
  raw: string[];
}

async function drive(
  argv: string[],
  deps: BaselineVerbDependencies,
  options: { progress?: boolean; cwd?: string; got?: FakeIo } = {},
): Promise<Ran> {
  const root = options.cwd ?? checkout();
  const file = join(tempDir(), "progress.jsonl");
  const got = options.got ?? fakeIo({ cwd: root, env });
  const code = await runBaseline(
    [...argv, ...(options.progress ? ["--progress", file] : [])],
    got,
    deps,
  );
  const raw = existsSync(file)
    ? readFileSync(file, "utf8").split("\n").filter(Boolean)
    : [];
  return {
    code,
    stdout: got.stdoutText,
    stderr: got.stderrText,
    file,
    raw,
    lines: raw.map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

const events = (ran: Ran, name: string) =>
  ran.lines.filter((l) => l.event === name);

const plan = (config: CycleConfig): PreflightPlan => ({
  config,
  runners: config.providers.map((p) => ({
    name: p.name,
    model: p.model,
    executable: `/bin/${p.name}`,
  })) as PreflightPlan["runners"],
});

/** A transport whose provider exits cleanly, with the given stdout. */
const transport =
  (stdout: string): Transport =>
  async (req) => {
    assert.ok(
      req.reader && req.reader.role !== "grader",
      "malformed subject response reached the grader",
    );
    // The lane's reader read its whole required set and Copilot showed it.
    writeSync(req.stdout.fd, readEveryPage(req));
    writeSync(req.stdout.fd, Buffer.from(stdout));
    closeSync(req.stdout.fd);
    closeSync(req.stderr.fd);
    return {
      stdoutPath: req.stdout.path,
      stderrPath: req.stderr.path,
      exitCode: 0,
      cancelled: false,
      durationMs: 3,
      redactions: [],
      errors: [],
    };
  };

/** A launch that reports each lane as the real one does, with every lane healthy. */
const healthy: NonNullable<
  Parameters<typeof cycleDependencies>[0]["launch"]
> = async (
  _signal,
  selections,
  _packet,
  _prompt,
  _timeout,
  _deps,
  reporter,
) => {
  for (const selection of selections) {
    closeSync(selection.stdout!.fd);
    closeSync(selection.stderr!.fd);
    // The reader files openOutputs reserved; no reader runs here.
    closeSync(selection.readerLog!.fd);
    closeSync(selection.mcpConfig!.fd);
    if (reporter === undefined) continue;
    const identity = {
      scenario: reporter.scenario,
      configuration: selection.configuration,
      lane: selection.name as "copilot",
      model: selection.model,
    };
    reporter.emit(laneStart(identity));
    reporter.emit(laneEnd({ ...identity, outcome: "ok", durationMs: 1 }));
  }
  return selections.map((s) => ({
    name: s.name,
    err: null,
    warnings: null,
    durationMs: 0,
  })) as unknown as Awaited<ReturnType<typeof runLaunch>>;
};

/** The cycle seam: the real lane reporter over a transport, and an engine that launches per scenario. */
function lanes(
  stdout: string | null,
): NonNullable<BaselineVerbDependencies["cycle"]> {
  return {
    dependencies: (d) =>
      cycleDependencies({
        ...d,
        preflight: plan,
        launch:
          stdout === null
            ? healthy
            : (signal, selections, packet, prompt, timeout, _deps, reporter) =>
                runLaunch(
                  signal,
                  selections,
                  packet,
                  prompt,
                  timeout,
                  { transport: transport(stdout) },
                  reporter,
                ),
      }),
    run: async (signal, config, deps) => {
      await deps.preflight!(config);
      const failures: Failure[] = [];
      for (const scenario of defaultScenarios) {
        const resultsDir = join(config.outputDir, scenario, "with_skill");
        mkdirSync(resultsDir, { recursive: true });
        // Every cycle lane is a reader lane, so the prompt names its files.
        const packet = join(config.outputDir, "packets", scenario);
        const prompt = Buffer.concat([
          writeReaderPacket(packet),
          Buffer.from(
            `The asset must be exactly "skills/demo/SKILL.md".\nScenario heading: ${scenario}\n`,
          ),
        ]);
        if (stdout !== null) {
          const bank = `# Demo\n\n## ${scenario}\n\nTask.\n`;
          mkdirSync(join(packet, "_eval"), { recursive: true });
          writeFileSync(join(packet, "_eval/bank.md"), bank);
          writeFileSync(
            join(packet, "_eval/subject-input.md"),
            `%% scenario ${scenario}\n%% case\nTask.\n`,
          );
          writeFileSync(join(packet, ".github/evals/skills/demo.md"), bank);
          writeFileSync(join(packet, "_eval/rubric.md"), "# Rubric\n");
          writeFileSync(join(packet, "prompt.md"), prompt);
        }
        const attempts: Attempt[] = await deps.launch!(signal, {
          config,
          configuration: "with_skill",
          scenario,
          packet,
          resultsDir,
          prompt,
          inventory: null,
          captures: new Map(),
        });
        for (const a of attempts)
          if (a.err)
            failures.push({
              scenario,
              configuration: "with_skill",
              provider: a.provider,
              kind: a.kind,
              err: a.err,
            });
      }
      return outcome(
        config.skill,
        failures.length > 0 ? failures : null,
        failures.length > 0 ? ("incomplete" as Outcome["status"]) : undefined,
      );
    },
  };
}

/** The capture a real one makes: every chain skill through the runner, stopping at a failed cycle. */
function chain(
  reply: Reply = {},
): Pick<BaselineVerbDependencies, "capture" | "compare"> {
  return fakeCore({
    ...reply,
    cycles: async (runCycle, root) => {
      const outcomes: Outcome[] = [];
      for (const skill of baselineSkills) {
        const out = await runCycle(
          new AbortController().signal,
          cycleConfig(skill, join(root, skill)),
        );
        outcomes.push(out);
        if (out.failures !== null) break;
      }
      return outcomes;
    },
  });
}

test("a capture streams run.start, 16 lane pairs, and run.end ok", async () => {
  const root = checkout();
  const base = join(tempDir(), "base");
  const ran = await drive(
    ["--capture", base],
    { ...chain({ result: { captured: true } }), cycle: lanes(null) },
    { progress: true, cwd: root },
  );
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.lines[0]!.event, "run.start");
  assert.equal(ran.lines[0]!.skill, undefined);
  assert.deepEqual(ran.lines[0]!.scenarios, [...defaultScenarios]);
  assert.deepEqual(ran.lines[0]!.configurations, ["with_skill"]);
  assert.deepEqual(ran.lines[0]!.lanes, [{ lane: "copilot", model: "m" }]);
  const starts = events(ran, "lane.start");
  const ends = events(ran, "lane.end");
  assert.equal(starts.length, 16);
  assert.equal(ends.length, 16);
  assert.deepEqual(
    new Set(starts.map((l) => l.scenario)),
    new Set(defaultScenarios),
  );
  for (const l of starts) {
    assert.equal(l.lane, "copilot");
    assert.equal(l.configuration, "with_skill");
  }
  assert.equal(events(ran, "run.start").length, 1);
  assert.equal(events(ran, "run.end").length, 1);
  assert.equal(ran.lines.at(-1)!.event, "run.end");
  assert.equal(ran.lines.at(-1)!.outcome, "ok");
  assert.equal(ran.lines.at(-1)!.exit, 0);
  for (const line of ran.raw)
    assert.deepEqual(validateProgressLine(line), [], line);
});

test("a transport failure ends its lane and the run as transport", async () => {
  const base = join(tempDir(), "base");
  const ran = await drive(
    ["--capture", base],
    {
      ...chain({
        error: new BaselineError("capture", "cycle failed: intent"),
      }),
      cycle: lanes("not an envelope"),
    },
    { progress: true },
  );
  assert.equal(ran.code, 1);
  const ends = events(ran, "lane.end");
  assert.equal(ends.length, 4);
  for (const scenario of defaultScenarios) {
    const dir = join(base, baselineSkills[0]!, scenario, "with_skill");
    const failure = JSON.parse(
      readFileSync(join(dir, "copilot.failure.json"), "utf8"),
    );
    assert.match(failure.diagnostic, /^subject evidence: /);
    assert.equal(existsSync(join(dir, "copilot.grader.stdout.txt")), false);
    assert.equal(existsSync(join(dir, "copilot.scorecard.json")), false);
  }
  assert.deepEqual(
    ends.map((l) => [l.outcome, l.failureKind]),
    Array(4).fill(["transport", "transport"]),
  );
  const last = ran.lines.at(-1)!;
  assert.equal(last.event, "run.end");
  assert.equal(last.outcome, "transport");
  assert.equal(last.failureKind, "transport");
  assert.equal(last.exit, 1);
});

test("negative: a regression with healthy lanes ends ok", async () => {
  const ran = await drive(
    ["--compare", join(tempDir(), "base")],
    fakeCore({
      result: { root: "/r/run", failed: true, cycles: [outcome("intent")] },
    }),
    { progress: true },
  );
  assert.equal(ran.code, 1);
  const end = ran.lines.at(-1)!;
  assert.equal(end.event, "run.end");
  assert.equal(end.outcome, "ok", "outcome failed for healthy lanes");
  assert.equal(end.exit, 1);
  assert.equal(end.failureKind, undefined);
});

test("a refused stored baseline ends as process with exit 1 and no lane events", async () => {
  const ran = await drive(
    ["--compare", join(tempDir(), "base")],
    fakeCore({
      error: new BaselineError("preflight", "evals baseline: stored baseline"),
    }),
    { progress: true },
  );
  assert.equal(ran.code, 1);
  assert.deepEqual(
    ran.lines.map((l) => l.event),
    ["run.start", "run.end"],
    "run.start without run.end",
  );
  assert.equal(ran.lines[1]!.outcome, "process");
  assert.equal(ran.lines[1]!.exit, 1);
});

test("a cycle's rejected status ends as process", async () => {
  const ran = await drive(
    ["--capture", join(tempDir(), "base")],
    fakeCore({
      result: {
        cycles: [
          outcome("intent", null, "argument-rejected" as Outcome["status"]),
        ],
      },
      error: new BaselineError("capture", "cycle failed: intent"),
    }),
    { progress: true },
  );
  assert.equal(ran.code, 1);
  assert.equal(ran.lines.at(-1)!.outcome, "process");
  assert.equal(ran.lines.at(-1)!.exit, 1);
});

test("a rejecting core ends the stream as process with exit 1 and rethrows", async () => {
  const boom = new Error("core exploded");
  const file = join(tempDir(), "progress.jsonl");
  await assert.rejects(
    runBaseline(
      ["--capture", "dir", "--progress", file],
      fakeIo({ cwd: checkout(), env }),
      fakeCore({ reject: boom }) as BaselineVerbDependencies,
    ),
    boom,
  );
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.deepEqual(
    lines.map((l) => l.event),
    ["run.start", "run.end"],
    "run.start without run.end",
  );
  assert.equal(lines[1]!.outcome, "process");
  assert.equal(lines[1]!.exit, 1);
});

test("negative: argument and mode errors emit nothing and create no file", async () => {
  const root = checkout();
  const dir = tempDir();
  const file = join(dir, "progress.jsonl");
  const cases: {
    argv: string[];
    code: number;
    stdout: string;
    stderr: string;
  }[] = [
    {
      argv: ["--bogus", "--progress", file],
      code: 2,
      stdout: `${baselineUsage}\n`,
      stderr: "",
    },
    {
      argv: ["--capture", "dir", "--progress", file, "--model", "bad id"],
      code: 2,
      stdout: "",
      stderr: `evals baseline: invalid model identifier\n${baselineUsage}\n`,
    },
    {
      argv: ["--capture", "dir", "--progress", file, "-h"],
      code: 0,
      stdout: `${baselineUsage}\n`,
      stderr: "",
    },
  ];
  for (const c of cases) {
    const got = fakeIo({ cwd: root, env });
    assert.equal(
      await runBaseline(c.argv, got, fakeCore() as BaselineVerbDependencies),
      c.code,
      c.argv.join(" "),
    );
    assert.equal(got.stdoutText, c.stdout);
    assert.equal(got.stderrText, c.stderr);
    assert.equal(existsSync(file), false, c.argv.join(" "));
  }
});

test("a relative --progress target resolves against the working directory", async () => {
  const root = checkout();
  const sub = join(root, "work");
  mkdirSync(sub);
  const got = fakeIo({ cwd: sub, env });
  const code = await runBaseline(
    ["--capture", "dir", "--progress", "p.jsonl"],
    got,
    fakeCore({ result: { captured: true } }) as BaselineVerbDependencies,
  );
  assert.equal(code, 0, got.stderrText);
  assert.ok(statSync(join(sub, "p.jsonl")).isFile());
  assert.equal(existsSync(join(root, "p.jsonl")), false);
});

test("the flag changes no stdout, stderr, or exit code of a file target", async () => {
  const replies: [string, string, Reply][] = [
    ["capture", "--capture", { result: { captured: true, root: "/r/base" } }],
    [
      "regression",
      "--compare",
      { result: { root: "/r/run", failed: true, findings: ["intent: a"] } },
    ],
    [
      "preflight",
      "--compare",
      { error: new BaselineError("preflight", "evals baseline: refused") },
    ],
  ];
  for (const [name, mode, reply] of replies) {
    const plain = await drive([mode, "dir"], fakeCore(reply));
    const streamed = await drive([mode, "dir"], fakeCore(reply), {
      progress: true,
    });
    assert.equal(streamed.code, plain.code, name);
    assert.equal(streamed.stdout, plain.stdout, name);
    assert.equal(streamed.stderr, plain.stderr, name);
    assert.equal(plain.raw.length, 0);
    assert.ok(streamed.raw.length > 0, name);
  }
  // A report that cannot be written stops the verb the same way.
  const throwing = () => {
    throw new Error("disk full");
  };
  const reply: Reply = {
    result: { root: "/r/run", cycles: [reportOutcome()], failed: false },
  };
  const results: Ran[] = [];
  for (const progress of [false, true]) {
    const root = checkout();
    const base = fakeIo({ cwd: root, env });
    const got = Object.assign(base, { stdout: { write: throwing } });
    results.push(
      await drive(["--compare", "dir"], fakeCore(reply), {
        progress,
        cwd: root,
        got,
      }),
    );
  }
  assert.equal(results[1]!.code, results[0]!.code);
  assert.equal(results[1]!.stderr, results[0]!.stderr);
  assert.equal(results[0]!.code, 1);
});

function reportOutcome(): Outcome {
  const out = outcome("intent");
  return {
    ...out,
    report: {
      config: cycleConfig("intent", join(canonicalTmpdir(), "absent-progress")),
      lanes: [],
      aggregateErr: null,
      warnings: null,
      cards: null,
    },
  } as Outcome;
}

test("a progress file that cannot open is reported once and the run is unchanged", async () => {
  const reply: Reply = { result: { captured: true, root: "/r/base" } };
  const plain = await drive(["--capture", "dir"], fakeCore(reply));
  const bad = join(tempDir(), "absent", "p.jsonl");
  const got = fakeIo({ cwd: checkout(), env });
  const code = await runBaseline(
    ["--capture", "dir", "--progress", bad],
    got,
    fakeCore(reply) as BaselineVerbDependencies,
  );
  assert.equal(code, plain.code);
  assert.equal(got.stdoutText, plain.stdout);
  assert.ok(
    got.stderrText.startsWith("evals baseline: progress: "),
    got.stderrText,
  );
  const rest = got.stderrText.slice(got.stderrText.indexOf("\n") + 1);
  assert.equal(rest, plain.stderr);
  assert.equal(
    got.stderrText.split("\n").length,
    2 + plain.stderr.split("\n").length - 1,
  );
});

test("without the flag the cycle dependencies carry no progress", async () => {
  const built: unknown[] = [];
  const reply = chain({ result: { captured: true } });
  const dependencies = (d: Parameters<typeof cycleDependencies>[0]) => {
    built.push(d);
    return cycleDependencies(d);
  };
  const code = await runBaseline(
    ["--capture", "dir"],
    fakeIo({ cwd: checkout(), env }),
    {
      ...reply,
      cycle: {
        dependencies,
        run: async (_s, c) => outcome(c.skill),
      },
    } as BaselineVerbDependencies,
  );
  assert.equal(code, 0);
  assert.equal(built.length, 4);
  for (const d of built)
    assert.deepEqual(Object.keys(d as object).sort(), [
      "cleanupTimeout",
      "env",
    ]);
  const streamed: unknown[] = [];
  await drive(
    ["--capture", "dir"],
    {
      ...reply,
      cycle: {
        dependencies: (d) => {
          streamed.push(d);
          return cycleDependencies(d);
        },
        run: async (_s, c) => outcome(c.skill),
      },
    },
    { progress: true },
  );
  assert.equal(streamed.length, 4);
  for (const d of streamed)
    assert.equal(typeof (d as { progress: unknown }).progress, "function");
});

// A real capture through the provider shim, once with the flag and once
// without. The shim is slow on Windows, where a capture takes about 80
// minutes.
const slow = {
  timeout: 2 * 1_800_000 * 2,
  skip:
    ownerUnavailable ||
    (process.platform === "win32" &&
      !process.env.AGENTICS_EVALS_SLOW &&
      "a shim capture takes about 80 minutes on Windows (AGENTICS_EVALS_SLOW=1)"),
};

function files(root: string): Map<string, Buffer> {
  const found = new Map<string, Buffer>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(verdict\.txt|scorecard\.json)$/.test(entry.name))
        found.set(
          relative(root, path),
          normalizeBytes(readFileSync(path), {
            root,
            extra: [stageDirectoryMask],
          }),
        );
    }
  };
  walk(root);
  return found;
}

test(
  "a shim capture streams 16 lane pairs and changes no output",
  slow,
  async () => {
    const budget = 1_800_000;
    const box = createSandbox();
    sandboxes.push(box);
    writeChainFixture({ sandbox: box, repoRoot });
    const ranges: { dir: string; ran: Ran }[] = [];
    const captures: ReturnType<typeof shimCalls>[] = [];
    // Keep each capture's process records separate. Windows can reuse a
    // completed shim's PID by the time the second capture starts.
    for (const progress of [false, true]) {
      const service = await shimServices({
        lanes: ["copilot"],
        mode: "ok",
        scenarioTimeoutMs: budget,
        env: separateGradingEnv,
      })({ sandbox: box, repoRoot });
      const failures: unknown[] = [];
      try {
        const dir = join(tempDir(), "base");
        const file = join(tempDir(), "progress.jsonl");
        const got = fakeIo({
          cwd: box.root,
          env: { ...service.env!, EVAL_MODEL: "m" },
        });
        const code = await runBaseline(
          ["--capture", dir, ...(progress ? ["--progress", file] : [])],
          got,
          {
            capture: (await import("../../baseline/baseline.ts")).capture,
            compare: (await import("../../baseline/baseline.ts")).compare,
          },
        );
        const raw = existsSync(file)
          ? readFileSync(file, "utf8").split("\n").filter(Boolean)
          : [];
        ranges.push({
          dir,
          ran: {
            code,
            stdout: got.stdoutText.replaceAll(dir, "<DIR>"),
            stderr: got.stderrText,
            file,
            raw,
            lines: raw.map((l) => JSON.parse(l) as Record<string, unknown>),
          },
        });
        captures.push(
          shimCalls(
            readShimRecords(service.env!.AGENTICS_EVAL_SHIM_DIR!).map(
              ({ value }) => value,
            ),
          ).sort((a, b) => a.callIndex - b.callIndex),
        );
      } catch (cause) {
        failures.push(cause);
      }
      try {
        const observed = await service.observeSurvivors!(
          service.observationDeadlineMs!,
        );
        assert.deepEqual(observed.survivors, [], "a recorded process survived");
      } catch (cause) {
        failures.push(cause);
      }
      try {
        await service.finish();
      } catch (cause) {
        failures.push(cause);
      }
      if (failures.length) throw failures[0];
    }
    const [plain, streamed] = ranges as [
      (typeof ranges)[0],
      (typeof ranges)[0],
    ];
    assert.equal(streamed.ran.code, 0, streamed.ran.stderr);
    assert.equal(plain.ran.code, 0, plain.ran.stderr);
    const lanes = baselineSkills.length * defaultScenarios.length;
    const chunks = bankChunks(box.root);
    // Both runs launch the same calls: one grade per lane or chunk, one subject
    // call per turn of each case, and one version call per skill's cycle.
    assert.equal(captures.length, 2);
    assert.equal(captures[0]!.length, captures[1]!.length);
    const expected = baselineSkills.flatMap((skill) =>
      defaultScenarios.map((scenario) => [
        `skills/${skill}/SKILL.md`,
        scenario,
      ]),
    );
    for (const calls of captures) {
      assert.ok(
        calls.length >= 2 * lanes + baselineSkills.length,
        String(calls.length),
      );
      // Each skill's cycle asks for the version after its own lanes, so the
      // version calls separate the skills.
      const cycles: Set<string>[] = [new Set()];
      for (const { argv, asset } of calls)
        if (argv.includes("--version")) cycles.push(new Set());
        else if (asset !== "") cycles.at(-1)!.add(asset);
      assert.deepEqual(
        cycles.map((assets) => [...assets]),
        [...baselineSkills.map((skill) => [`skills/${skill}/SKILL.md`]), []],
      );
      const actual = attemptCalls(calls, true, {
        expectedChunks: chunks,
        finishedCycles: baselineSkills.length,
      }).map(({ subject, grader }) => {
        for (const call of [subject, grader!]) {
          assert.equal(call.lane, "copilot");
          assert.equal(call.configuration, "with_skill");
          assert.equal(call.argv[call.argv.indexOf("--model") + 1], "m");
        }
        return [subject.asset, subject.scenario];
      });
      assert.deepEqual(
        actual.map(([asset]) => asset),
        expected.map(([asset]) => asset),
      );
      assert.deepEqual(actual.sort(), [...expected].sort());
    }
    assert.equal(events(streamed.ran, "lane.start").length, 16);
    assert.equal(events(streamed.ran, "lane.end").length, 16);
    assert.equal(streamed.ran.lines.at(-1)!.outcome, "ok");
    assert.equal(streamed.ran.lines.at(-1)!.exit, 0);
    assert.equal(streamed.ran.stdout, plain.ran.stdout);
    assert.equal(streamed.ran.stderr, plain.ran.stderr);
    const retained = files(streamed.dir);
    assert.deepEqual(retained, files(plain.dir));
    const cards = [...retained.keys()].filter((name) =>
      name.endsWith(".scorecard.json"),
    );
    // A chunked heading leaves one card per chunk beside its own.
    const chunkCards = expected
      .map(([asset, scenario]) => chunks(asset!, scenario!))
      .filter((count) => count > 1)
      .reduce((sum, count) => sum + count, 0);
    assert.equal(cards.length, lanes + chunkCards);
    for (const card of cards)
      assert.equal(
        JSON.parse(readFileSync(join(streamed.dir, card), "utf8")).grading
          .method,
        "separate-provider-v1",
      );
  },
);

/** A sink that records what reached it, in order, and optionally throws. */
function recordingSink(throwing = false) {
  const log: string[] = [];
  const events: Record<string, unknown>[] = [];
  return {
    log,
    events,
    open: () => ({
      emit(event: unknown) {
        log.push((event as { event: string }).event);
        events.push(event as Record<string, unknown>);
        if (throwing) throw new Error("emit broke");
      },
      close() {
        log.push("close");
        if (throwing) throw new Error("close broke");
      },
    }),
  };
}

async function driveSink(
  argv: string[],
  core: Pick<BaselineVerbDependencies, "capture" | "compare">,
  sink: ReturnType<typeof recordingSink>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const got = fakeIo({ cwd: checkout(), env });
  const code = await runBaseline(argv, got, {
    ...core,
    openProgress: sink.open,
  });
  return { code, stdout: got.stdoutText, stderr: got.stderrText };
}

test("the sink is closed exactly once, after run.end", async () => {
  const sink = recordingSink();
  const ran = await driveSink(
    ["--capture", "dir", "--progress", "x"],
    fakeCore({ result: { captured: true, root: "/r/base" } }),
    sink,
  );
  assert.equal(ran.code, 0);
  assert.deepEqual(sink.log, ["run.start", "run.end", "close"]);
});

test("a sink whose emit and close throw changes no exit code or output", async () => {
  const replies: [string, string, Reply][] = [
    ["capture", "--capture", { result: { captured: true, root: "/r/base" } }],
    [
      "regression",
      "--compare",
      { result: { root: "/r/run", failed: true, findings: ["intent: a"] } },
    ],
  ];
  for (const [name, mode, reply] of replies) {
    const plain = await drive([mode, "dir"], fakeCore(reply));
    const broken = recordingSink(true);
    const ran = await driveSink(
      [mode, "dir", "--progress", "x"],
      fakeCore(reply),
      broken,
    );
    assert.equal(ran.code, plain.code, name);
    assert.equal(ran.stdout, plain.stdout, name);
    assert.equal(ran.stderr, plain.stderr, name);
    assert.deepEqual(broken.log, ["run.start", "run.end", "close"], name);
  }
});

test("a cycle outcome of preflight-rejected ends as process even without a core error", async () => {
  const sink = recordingSink();
  const ran = await driveSink(
    ["--capture", "dir", "--progress", "x"],
    fakeCore({
      result: {
        cycles: [
          outcome("intent", null, "preflight-rejected" as Outcome["status"]),
        ],
      },
    }),
    sink,
  );
  assert.equal(ran.code, 0);
  const end = sink.events.at(-1)!;
  assert.equal(end.event, "run.end");
  assert.equal(end.outcome, "process", "preflight rejection reported as ok");
});

test("the run's failure kind is the first failure over every cycle, not only the first cycle", async () => {
  const sink = recordingSink();
  const failure: Failure = {
    scenario: "s",
    configuration: "with_skill",
    provider: "copilot",
    kind: "timeout",
    err: null,
  };
  const ran = await driveSink(
    ["--capture", "dir", "--progress", "x"],
    fakeCore({
      result: { cycles: [outcome("intent"), outcome("spec", [failure])] },
      error: new BaselineError("capture", "cycle failed: spec"),
    }),
    sink,
  );
  assert.equal(ran.code, 1);
  const end = sink.events.at(-1)!;
  assert.equal(end.outcome, "timeout");
  assert.equal(end.failureKind, "timeout");
});

test("negative: a stream file at the path of the baseline directory is not created and the capture is unchanged", async () => {
  const core = await import("../../baseline/baseline.ts");
  const once = async (streamed: boolean) => {
    const dir = join(tempDir(), "base");
    const got = fakeIo({ cwd: checkout(), env });
    const code = await runBaseline(
      ["--capture", dir, ...(streamed ? ["--progress", dir] : [])],
      got,
      {
        capture: core.capture,
        compare: core.compare,
        // The real capture core over cycles that launch nothing.
        cycle: {
          dependencies: cycleDependencies,
          run: async (_signal, config) => outcome(config.skill),
        },
      },
    );
    return {
      code,
      stdout: got.stdoutText.replaceAll(dir, "<DIR>"),
      stderr: got.stderrText.replaceAll(dir, "<DIR>"),
      listing: readdirSync(dir).sort(),
    };
  };
  const plain = await once(false);
  const streamed = await once(true);
  assert.equal(plain.code, 1);
  assert.ok(plain.listing.length > 0);
  assert.equal(streamed.code, plain.code);
  assert.equal(streamed.stdout, plain.stdout);
  assert.equal(
    streamed.stderr,
    "evals baseline: progress: file is one of the run's directories, inside one, or above one\n" +
      plain.stderr,
  );
  assert.deepEqual(streamed.listing, plain.listing);
});

test("negative: a stream file among a chain skill's digested references is not created", async () => {
  const root = checkout();
  const references = join(root, "skills", baselineSkills[0]!, "references");
  mkdirSync(references, { recursive: true });
  const target = join(references, "p.jsonl");
  const reply: Reply = { result: { captured: true, root: "/r/base" } };
  const plain = await drive(["--capture", "dir"], fakeCore(reply), {
    cwd: root,
  });
  const got = fakeIo({ cwd: root, env });
  const code = await runBaseline(
    ["--capture", "dir", "--progress", target],
    got,
    fakeCore(reply) as BaselineVerbDependencies,
  );
  assert.equal(existsSync(target), false);
  assert.equal(code, plain.code);
  assert.equal(got.stdoutText, plain.stdout);
  assert.equal(
    got.stderrText,
    "evals baseline: progress: file is one of the run's directories, inside one, or above one\n" +
      plain.stderr,
  );
});
