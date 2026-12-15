import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import {
  BaselineError,
  type BaselineErrorKind,
  type Config,
  type Dependencies,
  type Result,
} from "../../baseline/baseline.ts";
import { canonicalTmpdir } from "../../compare/testing/tmp.ts";
import type { Config as CycleConfig, Outcome } from "../../cycle/config.ts";
import type { Scorecard } from "../../results/scorecard.ts";
import { testScorecard } from "../../results/testing.ts";
import type { Io } from "../io.ts";
import { main } from "../main.ts";
import {
  cycleDependencies,
  presentCycleReport,
  type CycleRunDependencies,
} from "../cycle-run.ts";
import { fakeIo, type FakeIo } from "../testing/fake-io.ts";
import { baselineUsage, runBaseline } from "./baseline.ts";

const usage = `usage: evals baseline --capture DIR   capture a baseline for the chain skills
       evals baseline --compare DIR   re-run and check against a captured baseline
       both accept [--model MODEL] and [--rebanked "NAMES"]`;

const record =
  "model-ladders-reviewed: 2026-01-01\n\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.0.0\n\nskills:\n  a:\n    last-evaluated: never\n    eval-status: not-run\n";

const temps: string[] = [];
after(() => {
  for (const dir of temps)
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

function tempDir(): string {
  const dir = mkdtempSync(join(canonicalTmpdir(), "agentics-baseline-verb-"));
  temps.push(dir);
  return dir;
}

// A checkout root: the marker, and the eval record when one is given.
function checkout(recordText?: string): string {
  const root = tempDir();
  mkdirSync(join(root, ".claude-plugin"));
  writeFileSync(join(root, ".claude-plugin", "plugin.json"), "{}\n");
  if (recordText !== undefined) {
    mkdirSync(join(root, ".github", "evals"), { recursive: true });
    writeFileSync(join(root, ".github", "evals", "skills.yaml"), recordText);
  }
  return root;
}

interface Call {
  mode: "capture" | "compare";
  config: Config;
  dir: string;
}

interface Reply {
  result?: Partial<Result>;
  error?: BaselineError | null;
}

// A baseline core that records its arguments and returns a fixed reply.
function fakeCore(reply: Reply = {}) {
  const calls: Call[] = [];
  const answer =
    (mode: Call["mode"]) =>
    async (_signal: AbortSignal, config: Config, dir: string) => {
      calls.push({ mode, config, dir });
      return {
        result: {
          root: "",
          cycles: [],
          findings: [],
          captured: false,
          failed: false,
          ...reply.result,
        },
        error: reply.error ?? null,
      };
    };
  return {
    calls,
    deps: { capture: answer("capture"), compare: answer("compare") },
  };
}

function io(cwd: string, env: NodeJS.ProcessEnv = {}): FakeIo {
  return fakeIo({ cwd, env });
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
  options: {
    diagnostic?: string;
    comparison?: string;
    outputDir?: string;
    cards?: Record<string, Record<string, Scorecard>>;
  } = {},
): Outcome {
  // By default a results root that does not exist: the coverage reader
  // tolerates it.
  const outputDir =
    options.outputDir ??
    join(canonicalTmpdir(), "agentics-baseline-verb-absent", skill);
  return {
    classification: { Status: "passing", Reason: "", RetestRecommended: false },
    status: "complete" as Outcome["status"],
    err: null,
    diagnostics:
      options.diagnostic === undefined ? null : [new Error(options.diagnostic)],
    report: {
      config: cycleConfig(skill, outputDir),
      lanes: [],
      aggregateErr: null,
      warnings: null,
      cards: options.cards ?? null,
    },
    failures: null,
    record: null,
    comparison: options.comparison ?? "",
  };
}

async function rendered(o: Outcome): Promise<string> {
  const chunks: Buffer[] = [];
  const report = o.report!;
  await presentCycleReport(
    { write: (chunk) => void chunks.push(Buffer.from(chunk)) },
    report.config,
    report.lanes,
    o.classification,
    report.aggregateErr,
    o.failures,
    report.warnings,
    report.config.outputDir,
    report.cards,
  );
  return Buffer.concat(chunks).toString("utf8");
}

function failure(kind: BaselineErrorKind, text: string, preserve = "") {
  return new BaselineError(kind, text, preserve);
}

test("the usage constant matches the frozen Go text byte for byte", async () => {
  const { readFileSync } = await import("node:fs");
  const recorded = JSON.parse(
    readFileSync(
      new URL("./fixtures/baseline-usage.json", import.meta.url),
      "utf8",
    ),
  ) as { usage: string };
  assert.equal(baselineUsage, recorded.usage);
  assert.equal(baselineUsage, usage);
});

// oracle: TestBaselineUsageAndArgumentErrors (no argument, help)
test("no arguments and a help spelling first print the usage on stdout", async () => {
  for (const argv of [[], ["-h"], ["--help"], ["-help"], ["--h", "x"]]) {
    const { calls, deps } = fakeCore();
    const got = io(tempDir());
    assert.equal(await runBaseline(argv, got, deps), 0, argv.join(" "));
    assert.equal(got.stdoutText, `${usage}\n`);
    assert.equal(got.stderrText, "");
    assert.equal(calls.length, 0);
  }
});

// oracle: TestBaselineUsageAndArgumentErrors (unknown first argument)
test("negative: an unknown mode exits 2", async () => {
  const { calls, deps } = fakeCore();
  const got = io(tempDir());
  assert.equal(await runBaseline(["--bogus"], got, deps), 2, "expected exit 2");
  assert.equal(got.stdoutText, `${usage}\n`, "expected usage on stdout");
  assert.equal(got.stderrText, "");
  assert.equal(calls.length, 0);
});

// oracle: TestBaselineUsageAndArgumentErrors (capture or compare without a directory)
test("negative: a mode without a directory is a usage error", async () => {
  for (const argv of [
    ["--capture"],
    ["--capture", "--model", "x"],
    ["--compare"],
  ]) {
    const { deps } = fakeCore();
    const got = io(checkout());
    assert.equal(await runBaseline(argv, got, deps), 2);
    assert.equal(
      got.stderrText,
      `evals baseline: ${argv[0]} requires a directory\n${usage}\n`,
    );
    assert.equal(got.stdoutText, "");
  }
});

test("negative: help in the second argument or among the flags prints the baseline usage", async () => {
  for (const argv of [
    ["--capture", "-h"],
    ["--compare", "--help"],
    ["--capture", "dir", "--model", "m", "-h"],
  ]) {
    const { calls, deps } = fakeCore();
    const got = io(checkout());
    assert.equal(await runBaseline(argv, got, deps), 0, argv.join(" "));
    assert.equal(got.stdoutText, `${usage}\n`);
    assert.equal(got.stderrText, "");
    assert.equal(calls.length, 0);
  }
});

test("negative: an undefined flag is a usage error", async () => {
  const { deps } = fakeCore();
  const got = io(checkout());
  assert.equal(
    await runBaseline(["--capture", "dir", "--bogus"], got, deps),
    2,
  );
  assert.equal(
    got.stderrText,
    `evals baseline: flag provided but not defined: -bogus\n${usage}\n`,
  );
  assert.equal(got.stdoutText, "");
});

// oracle: TestBaselineUsageAndArgumentErrors (extra positional argument)
test("negative: a second positional is refused before the checkout is found", async () => {
  const { deps } = fakeCore();
  const got = io(tempDir());
  assert.equal(await runBaseline(["--capture", "dir", "extra"], got, deps), 2);
  assert.equal(
    got.stderrText,
    `evals baseline: one directory only; put the flags after it\n${usage}\n`,
  );
  assert.equal(got.stdoutText, "");
});

test("negative: no checkout", async () => {
  const { calls, deps } = fakeCore();
  const got = io(tempDir(), { EVAL_MODEL: "m" });
  assert.equal(await runBaseline(["--capture", "dir"], got, deps), 2);
  assert.equal(
    got.stderrText,
    `evals baseline: no agentics checkout found above the working directory (missing .claude-plugin/plugin.json)\n${usage}\n`,
  );
  assert.equal(got.stdoutText, "");
  assert.equal(calls.length, 0);
});

// oracle: TestBaselineUsageAndArgumentErrors (model that fails the pattern)
test("negative: the model identifier must match the shared pattern", async () => {
  const root = checkout();
  for (const model of ["bad model", "a".repeat(129), ".m"]) {
    const { calls, deps } = fakeCore();
    const got = io(root);
    assert.equal(
      await runBaseline(["--capture", "dir", "--model", model], got, deps),
      2,
      model,
    );
    assert.equal(
      got.stderrText,
      `evals baseline: invalid model identifier\n${usage}\n`,
    );
    assert.equal(got.stdoutText, "");
    assert.equal(calls.length, 0);
  }
  const { calls, deps } = fakeCore();
  const longest = "a".repeat(128);
  const got = io(root);
  assert.equal(
    await runBaseline(["--capture", "dir", "--model", longest], got, deps),
    0,
    got.stderrText,
  );
  assert.equal(calls[0]!.config.model, longest);
});

// oracle: TestBaselineModelPrecedence
test("the model resolves from the flag, then EVAL_MODEL, then the record", async () => {
  const root = checkout(record);
  const model = async (argv: string[], env: NodeJS.ProcessEnv) => {
    const { calls, deps } = fakeCore();
    const got = io(root, env);
    assert.equal(
      await runBaseline(["--capture", "dir", ...argv], got, deps),
      0,
      got.stderrText,
    );
    return calls[0]!.config.model;
  };
  assert.equal(await model([], { EVAL_MODEL: "m1" }), "m1");
  assert.equal(await model(["--model", "m2"], { EVAL_MODEL: "m1" }), "m2");
  assert.equal(await model([], {}), "gpt-test");
});

// oracle: TestBaselineModelPrecedence (refusal names the record)
test("negative: no model anywhere is a usage error and runs nothing", async () => {
  const { calls, deps } = fakeCore();
  const got = io(checkout());
  assert.equal(await runBaseline(["--capture", "dir"], got, deps), 2);
  assert.ok(
    got.stderrText.startsWith(
      "evals baseline: no Copilot model: pass --model, set EVAL_MODEL, or record settings.copilot-model in .github/evals/skills.yaml (",
    ),
    got.stderrText,
  );
  assert.ok(got.stderrText.endsWith(`)\n${usage}\n`), got.stderrText);
  assert.equal(got.stdoutText, "");
  assert.equal(calls.length, 0);
});

test("negative: the rebanked set splits on commas and Go white space", async () => {
  const root = checkout();
  const rebanked = async (argv: string[]) => {
    const { calls, deps } = fakeCore();
    const got = io(root, { EVAL_MODEL: "m" });
    assert.equal(
      await runBaseline(["--capture", "dir", ...argv], got, deps),
      0,
      got.stderrText,
    );
    return [...calls[0]!.config.rebanked].sort();
  };
  assert.deepEqual(await rebanked(["--rebanked", "a,b c"]), ["a", "b", "c"]);
  assert.deepEqual(await rebanked(["--rebanked", "a\u00a0b"]), ["a", "b"]);
  assert.deepEqual(await rebanked([]), ["decompose", "spec"]);
  assert.deepEqual(await rebanked(["--rebanked", ""]), []);
});

// oracle: TestParseBaselineArgsResolvesDirectoryAgainstRepoRoot
test("negative: a relative directory resolves against the checkout", async () => {
  const root = checkout();
  mkdirSync(join(root, "sub"));
  const { calls, deps } = fakeCore();
  const got = io(join(root, "sub"), { EVAL_MODEL: "m" });
  assert.equal(
    await runBaseline(["--compare", "evals/runs/b"], got, deps),
    0,
    got.stderrText,
  );
  assert.equal(calls[0]!.dir, join(root, "evals", "runs", "b"));
  assert.equal(calls[0]!.config.repoRoot, root);

  const outside = fakeCore();
  const refused = io(join(root, "sub"), { EVAL_MODEL: "m" });
  assert.equal(
    await runBaseline(["--compare", "../b"], refused, outside.deps),
    2,
  );
  assert.equal(
    refused.stderrText,
    `evals baseline: --compare "../b" resolves outside the repository root ${root}: ${join(dirname(root), "b")}\n${usage}\n`,
  );
  assert.equal(refused.stdoutText, "");
  assert.equal(outside.calls.length, 0);
});

test("a capture prints the captured root and a clean compare prints no regression", async () => {
  const root = checkout();
  const captured = fakeCore({ result: { root: "/r/base", captured: true } });
  const got = io(root, { EVAL_MODEL: "m" });
  assert.equal(await runBaseline(["--capture", "dir"], got, captured.deps), 0);
  assert.equal(captured.calls[0]!.mode, "capture");
  assert.equal(got.stdoutText, "baseline captured: /r/base\n");
  assert.equal(got.stderrText, "");

  const clean = fakeCore({ result: { root: "/r/run" } });
  const compared = io(root, { EVAL_MODEL: "m" });
  assert.equal(
    await runBaseline(["--compare", "dir"], compared, clean.deps),
    0,
  );
  assert.equal(clean.calls[0]!.mode, "compare");
  assert.equal(compared.stdoutText, "current run: /r/run\nno regression\n");
  assert.equal(compared.stderrText, "");
});

test("negative: a regression preserves the run", async () => {
  const { deps } = fakeCore({
    result: { root: "/r/run", findings: ["intent: fell"], failed: true },
  });
  const got = io(checkout(), { EVAL_MODEL: "m" });
  assert.equal(await runBaseline(["--compare", "dir"], got, deps), 1);
  assert.equal(got.stdoutText, "current run: /r/run\nintent: fell\n");
  assert.equal(
    got.stderrText,
    "evals baseline: failed run preserved: /r/run\n",
  );
});

test("negative: preflight errors print unprefixed", async () => {
  const root = checkout();
  const preflight = fakeCore({
    error: failure("preflight", "baseline preflight: ineligible lane intent"),
  });
  const got = io(root, { EVAL_MODEL: "m" });
  assert.equal(await runBaseline(["--compare", "dir"], got, preflight.deps), 1);
  assert.equal(got.stdoutText, "");
  assert.equal(got.stderrText, "baseline preflight: ineligible lane intent\n");

  const captureFailed = fakeCore({
    result: { root: "/r/base" },
    error: failure("capture", "missing lane: spec"),
  });
  const captured = io(root, { EVAL_MODEL: "m" });
  assert.equal(
    await runBaseline(["--capture", "dir"], captured, captureFailed.deps),
    1,
  );
  assert.equal(captured.stdoutText, "");
  assert.equal(captured.stderrText, "evals baseline: missing lane: spec\n");

  const first = outcome("intent");
  const runFailed = fakeCore({
    result: { root: "/r/run", cycles: [first], failed: true },
    error: failure("compare-run", "cycle failed: intent", "/r/run"),
  });
  const compared = io(root, { EVAL_MODEL: "m" });
  assert.equal(
    await runBaseline(["--compare", "dir"], compared, runFailed.deps),
    1,
  );
  assert.equal(
    compared.stdoutText,
    `current run: /r/run\n${await rendered(first)}`,
  );
  assert.equal(
    compared.stderrText,
    "evals baseline: cycle failed: intent\nevals baseline: failed run preserved: /r/run\n",
  );
});

test("cycles, comparisons and findings print in Go's order", async () => {
  const first = outcome("intent", {
    diagnostic: "lane warning",
    comparison: "complete",
  });
  const second = outcome("spec");
  const { deps } = fakeCore({
    result: {
      root: "/r/run",
      cycles: [first, second],
      findings: ["intent: a", "spec: b"],
    },
  });
  const got = io(checkout(), { EVAL_MODEL: "m" });
  assert.equal(await runBaseline(["--compare", "dir"], got, deps), 0);
  const one = await rendered(first);
  const two = await rendered(second);
  assert.match(one, /^bank: intent structurally valid\n/);
  assert.equal(
    got.stdoutText,
    `current run: /r/run\n${one}comparison: complete\n${two}intent: a\nspec: b\nno regression\n`,
  );
  assert.equal(got.stderrText, "evals cycle: lane warning\n");
});

function failingIo(cwd: string, write: () => unknown): FakeIo & Io {
  const base = io(cwd, { EVAL_MODEL: "m" });
  return Object.assign(base, { stdout: { write } });
}

test("negative: a report write failure stops the verb", async () => {
  const root = checkout();
  const reply = {
    result: {
      root: "/r/run",
      cycles: [outcome("intent", { comparison: "complete" })],
      findings: ["intent: a"],
    },
  };
  const throwing = () => {
    throw new Error("disk full");
  };

  const compared = failingIo(root, throwing);
  assert.equal(
    await runBaseline(["--compare", "dir"], compared, fakeCore(reply).deps),
    1,
  );
  assert.equal(
    compared.stderrText,
    "evals baseline: disk full\nevals baseline: failed run preserved: /r/run\n",
  );

  const captured = failingIo(root, throwing);
  assert.equal(
    await runBaseline(["--capture", "dir"], captured, fakeCore(reply).deps),
    1,
  );
  assert.equal(captured.stderrText, "evals baseline: disk full\n");

  const short = failingIo(root, () => 0);
  assert.equal(
    await runBaseline(["--compare", "dir"], short, fakeCore(reply).deps),
    1,
  );
  assert.equal(
    short.stderrText,
    "evals baseline: short write\nevals baseline: failed run preserved: /r/run\n",
  );
});

test("negative: a status line write failure is ignored", async () => {
  const { deps } = fakeCore({ result: { root: "/r/run" } });
  const got = failingIo(checkout(), () => {
    throw new Error("disk full");
  });
  assert.equal(await runBaseline(["--compare", "dir"], got, deps), 0);
  assert.equal(got.stderrText, "");
});

test("negative: a stderr write failure changes neither the exit nor stdout", async () => {
  const throwing = {
    write: () => {
      throw new Error("disk full");
    },
  };
  const root = checkout();
  const regression = Object.assign(io(root, { EVAL_MODEL: "m" }), {
    stderr: throwing,
  });
  const { deps } = fakeCore({
    result: { root: "/r/run", findings: ["intent: fell"], failed: true },
  });
  assert.equal(await runBaseline(["--compare", "dir"], regression, deps), 1);
  assert.equal(regression.stdoutText, "current run: /r/run\nintent: fell\n");

  const refused = Object.assign(io(root, { EVAL_MODEL: "m" }), {
    stderr: throwing,
  });
  assert.equal(
    await runBaseline(["--capture", "dir", "extra"], refused, deps),
    2,
  );
  assert.equal(refused.stdoutText, "");
});

test("negative: the presented report reads the cycle's output directory, not the run root", async () => {
  const output = tempDir();
  mkdirSync(join(output, "packets", "happy"), { recursive: true });
  writeFileSync(
    join(output, "packets", "happy", "prompt.md"),
    "Header\n\nSub-scenarios under this heading:\n- s1: one\n- s2: two\n\nrest\n",
  );
  const card = testScorecard({
    scenario: "happy",
    assertions: [{ id: "s1-a", text: "t", passed: true, evidence: '"e"' }],
  });
  const { deps } = fakeCore({
    result: {
      // A run root without the packet prompts.
      root: tempDir(),
      cycles: [
        outcome("intent", {
          outputDir: output,
          cards: { copilot: { happy: card } },
        }),
      ],
    },
  });
  const got = io(checkout(), { EVAL_MODEL: "m" });
  assert.equal(await runBaseline(["--compare", "dir"], got, deps), 0);
  assert.ok(
    got.stdoutText.includes(
      `\nsub-scenario coverage\n${"copilot".padEnd(26)} happy 1/2\nclassification: passing\n`,
    ),
    got.stdoutText,
  );
});

test("negative: each cycle builds its own dependencies from the caller's environment and a one-second cleanup", async () => {
  const got = io(checkout(), { EVAL_MODEL: "m", MARK: "io" });
  const built: CycleRunDependencies[] = [];
  const handed: Array<{ deps: unknown; env: unknown; skill: string }> = [];
  const core = async (
    signal: AbortSignal,
    _config: Config,
    _dir: string,
    deps: Dependencies,
  ) => {
    await deps.runCycle(signal, cycleConfig("intent", "/out/intent"));
    await deps.runCycle(signal, cycleConfig("spec", "/out/spec"));
    return {
      result: {
        root: "/r/base",
        cycles: [],
        findings: [],
        captured: true,
        failed: false,
      },
      error: null,
    };
  };
  const code = await runBaseline(["--capture", "dir"], got, {
    capture: core,
    compare: core,
    cycle: {
      dependencies: (d) => {
        built.push(d);
        return cycleDependencies(d);
      },
      run: async (_signal, c, d, env) => {
        handed.push({ deps: d, env, skill: c.skill });
        return outcome(c.skill);
      },
    },
  });
  assert.equal(code, 0, got.stderrText);
  assert.equal(built.length, 2);
  for (const d of built) {
    assert.deepEqual(Object.keys(d).sort(), ["cleanupTimeout", "env"]);
    assert.equal(d.cleanupTimeout, 1_000_000_000n);
    assert.equal(d.env, got.env);
  }
  assert.deepEqual(
    handed.map((h) => h.skill),
    ["intent", "spec"],
  );
  assert.notEqual(handed[0]!.deps, handed[1]!.deps);
  for (const h of handed) assert.equal(h.env, got.env);
});

test("negative: a report write failure on a compare without a root names no preserved run (a state the real core never produces)", async () => {
  const { deps } = fakeCore({
    result: { root: "", cycles: [outcome("intent")] },
  });
  const got = failingIo(checkout(), () => {
    throw new Error("disk full");
  });
  assert.equal(await runBaseline(["--compare", "dir"], got, deps), 1);
  assert.equal(got.stderrText, "evals baseline: disk full\n");
});

test("negative: findings print before the error that accompanies them (a state the real core never produces)", async () => {
  const { deps } = fakeCore({
    result: { root: "/r/run", findings: ["intent: a", "spec: b"] },
    error: failure("compare-run", "cycle failed: spec", "/r/run"),
  });
  const got = io(checkout(), { EVAL_MODEL: "m" });
  assert.equal(await runBaseline(["--compare", "dir"], got, deps), 1);
  assert.equal(got.stdoutText, "current run: /r/run\nintent: a\nspec: b\n");
  assert.equal(
    got.stderrText,
    "evals baseline: cycle failed: spec\nevals baseline: failed run preserved: /r/run\n",
  );
});

// oracle: TestBaselineProductionMainMapsRetiredEvidenceError
test("the production verb refuses a baseline with retired skill names", async () => {
  const root = checkout();
  const base = join(root, "base");
  mkdirSync(join(base, "ideation"), { recursive: true });
  const got = io(root, { EVAL_MODEL: "fixture" });
  assert.equal(await main(["baseline", "--compare", base], got), 1);
  assert.equal(got.stdoutText, "");
  assert.equal(
    got.stderrText,
    "evals baseline: baseline uses retired skill names; capture a fresh baseline for intent and decompose\n",
  );
});

test("baseline resolves AGENTICS_EVAL_COPILOT_GRADER and refuses invalid grader identifiers", async () => {
  const root = checkout();
  const captured = fakeCore({ result: { root: "/r/base", captured: true } });
  const got = io(root, {
    EVAL_MODEL: "gpt-5.4-mini",
    AGENTICS_EVAL_COPILOT_GRADER: "gpt-5.4",
  });
  assert.equal(
    await runBaseline(["--capture", "dir"], got, captured.deps),
    0,
    got.stderrText,
  );
  assert.equal(captured.calls[0]!.config.model, "gpt-5.4-mini");
  assert.equal(captured.calls[0]!.config.graderModel, "gpt-5.4");

  const same = fakeCore({ result: { root: "/r/base", captured: true } });
  const sameIo = io(root, {
    EVAL_MODEL: "gpt-5.4-mini",
    AGENTICS_EVAL_COPILOT_GRADER: "gpt-5.4-mini",
  });
  assert.equal(
    await runBaseline(["--compare", "dir"], sameIo, same.deps),
    0,
    sameIo.stderrText,
  );
  assert.equal(same.calls[0]!.config.graderModel, undefined);

  const bad = fakeCore();
  const badIo = io(root, {
    EVAL_MODEL: "gpt-5.4-mini",
    AGENTICS_EVAL_COPILOT_GRADER: "bad grader",
  });
  assert.equal(await runBaseline(["--capture", "dir"], badIo, bad.deps), 2);
  assert.match(
    badIo.stderrText,
    /evals baseline: invalid grader model identifier/,
  );
  assert.equal(bad.calls.length, 0);
});

test("cross-provider baseline passes a pinned grader to Copilot cycles", async () => {
  const got = io(checkout(), { EVAL_MODEL: "new-model" });
  const captured = fakeCore({ result: { root: "/r/base", captured: true } });
  assert.equal(
    await runBaseline(
      [
        "--capture",
        "dir",
        "--copilot-grader-provider",
        "agy",
        "--copilot-grader",
        "judge-x",
        "--copilot-grader-effort",
        "medium",
      ],
      got,
      captured.deps,
    ),
    0,
    got.stderrText,
  );
  assert.equal(captured.calls[0]!.config.graderProvider, "agy");
  assert.equal(captured.calls[0]!.config.graderModel, "judge-x");
  assert.equal(captured.calls[0]!.config.graderEffort, "medium");
});
