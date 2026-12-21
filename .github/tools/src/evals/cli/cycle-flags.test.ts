import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
  ArgumentError,
  defaultCycleTimeout,
  isHelpRequest,
  parseCycleArgs,
  parseCycleFlags,
} from "./cycle-flags.ts";

const base = realpathSync(
  mkdtempSync(path.join(tmpdir(), "agentics-cycle-flags-")),
);
after(() => rmSync(base, { recursive: true, force: true }));
let made = 0;
function freshDir(): string {
  const dir = path.join(base, `d${made++}`);
  mkdirSync(dir);
  return dir;
}

const repo = freshDir();
const home = freshDir();
const env = { AGENTICS_EVALS_HOME: home };

function parse(
  argv: string[],
  name = "evals cycle",
  options: { env?: Record<string, string | undefined>; cwd?: string } = {},
) {
  const result = parseCycleFlags(
    name,
    argv,
    options.env ?? env,
    options.cwd ?? repo,
  );
  if (isHelpRequest(result)) assert.fail("unexpected help request");
  return result;
}

function refused(
  argv: string[],
  expected: string,
  name = "evals cycle",
  options: { env?: Record<string, string | undefined>; cwd?: string } = {},
): void {
  assert.throws(
    () => parseCycleFlags(name, argv, options.env ?? env, options.cwd ?? repo),
    (error: unknown) => {
      assert.ok(error instanceof ArgumentError, String(error));
      assert.equal(error.message, expected);
      return true;
    },
  );
}

const withRepo = (...argv: string[]) => ["--repo", repo, ...argv];

test("providers come back claude, codex, copilot whatever the argv order", () => {
  assert.deepEqual(
    parse(withRepo("--skill", "x", "--codex", "m", "--claude", "n")).providers,
    [
      { name: "claude", model: "n" },
      { name: "codex", model: "m" },
    ],
  );
  assert.deepEqual(
    parse(
      withRepo(
        "--skill",
        "x",
        "--copilot",
        "c",
        "--codex",
        "b",
        "--claude",
        "a",
      ),
    ).providers,
    [
      { name: "claude", model: "a" },
      { name: "codex", model: "b" },
      { name: "copilot", model: "c" },
    ],
  );
});

test("negative: a provider flag with an empty model is not selected", () => {
  assert.deepEqual(
    parse(withRepo("--skill", "x", "--claude", "", "--codex", "m")).providers,
    [{ name: "codex", model: "m" }],
  );
  refused(
    withRepo("--skill", "x", "--claude", ""),
    "select at least one provider",
  );
});

test("negative: a repeated string flag is a parse error and nothing is written", () => {
  refused(
    withRepo("--skill", "x", "--skill", "y", "--claude", "m"),
    'invalid value "y" for flag -skill: flag specified more than once',
  );
  refused(
    withRepo("--skill", "x", "--claude", "m", "--claude", "n"),
    'invalid value "n" for flag -claude: flag specified more than once',
  );
  refused(["--nope"], "flag provided but not defined: -nope");
});

test("negative: a blank --baseline is refused", () => {
  refused(
    withRepo("--baseline", " ", "--skill", "x", "--claude", "m"),
    "--baseline must be none or a snapshot path",
  );
});

test("negative: a blank --ref is refused", () => {
  refused(
    withRepo("--ref", "", "--skill", "x", "--claude", "m"),
    "--ref must name a commit",
  );
});

test("negative: positional arguments are refused after the blank-value checks", () => {
  refused(
    withRepo("--skill", "x", "--claude", "m", "extra"),
    "unexpected positional arguments",
  );
  refused(
    withRepo("--baseline", "", "extra"),
    "--baseline must be none or a snapshot path",
  );
  refused(withRepo("--ref", " ", "extra"), "--ref must name a commit");
});

test("negative: --out and --output together are refused before the empty-output check", () => {
  refused(
    withRepo("--out", "a", "--output", "b", "--skill", "x", "--claude", "m"),
    "--out and --output are aliases; specify one",
  );
  refused(
    withRepo("--out", "", "--output", "", "--skill", "x", "--claude", "m"),
    "--out and --output are aliases; specify one",
  );
});

test("negative: an empty given output names the flag that was used", () => {
  refused(
    withRepo("--out", "", "--skill", "x", "--claude", "m"),
    "--out is empty; pass a directory or omit the flag for a run under the eval evidence root",
  );
  refused(
    withRepo("--output", "", "--skill", "x", "--claude", "m"),
    "--output is empty; pass a directory or omit the flag for a run under the eval evidence root",
  );
});

test("negative: --skill is required, after the empty-output check", () => {
  refused(withRepo("--claude", "m"), "--skill is required");
  refused(
    withRepo("--claude", "m", "--out", ""),
    "--out is empty; pass a directory or omit the flag for a run under the eval evidence root",
  );
});

test("negative: at least one provider is required, before the unsafe-skill check", () => {
  refused(withRepo("--skill", "x"), "select at least one provider");
  refused(withRepo("--skill", "../x"), "select at least one provider");
});

test("negative: an unsafe skill identifier is refused", () => {
  refused(
    withRepo("--skill", "../x", "--claude", "m"),
    `unsafe skill identifier "../x": use one directory name with letters, digits, '-' or '_'`,
  );
});

test("negative: no checkout above the working directory without --repo is refused after the skill check", () => {
  const outside = freshDir();
  refused(
    ["--skill", "x", "--claude", "m"],
    "no agentics checkout found above the working directory (missing .claude-plugin/plugin.json); pass --repo",
    "evals cycle",
    { cwd: outside },
  );
  refused(
    ["--skill", "../x", "--claude", "m"],
    `unsafe skill identifier "../x": use one directory name with letters, digits, '-' or '_'`,
    "evals cycle",
    { cwd: outside },
  );
});

test("the checkout is found above the given working directory when --repo is absent", () => {
  const checkout = freshDir();
  mkdirSync(path.join(checkout, ".claude-plugin"));
  writeFileSync(path.join(checkout, ".claude-plugin", "plugin.json"), "{}");
  const nested = path.join(checkout, "a", "b");
  mkdirSync(nested, { recursive: true });
  const config = parse(["--skill", "x", "--claude", "m"], "evals cycle", {
    cwd: nested,
  });
  assert.equal(config.repoRoot, checkout);
});

test("a given --repo is kept as typed", () => {
  const config = parse(["--repo", "rel-root", "--skill", "x", "--claude", "m"]);
  assert.equal(config.repoRoot, "rel-root");
});

test("the default output is a run under the given env's evidence root and nothing is created", () => {
  const previous = process.env.AGENTICS_EVALS_HOME;
  process.env.AGENTICS_EVALS_HOME = path.join(base, "process-env-home");
  try {
    const config = parse(withRepo("--skill", "x", "--claude", "m"));
    assert.equal(config.outputDefaulted, true);
    assert.equal(
      path.dirname(config.outputDir),
      path.join(home, "skills", "x"),
    );
    assert.match(path.basename(config.outputDir), /^\d{8}T\d{6}Z-cycle$/);
    assert.equal(existsSync(config.outputDir), false);
    assert.deepEqual(readdirSync(home), []);

    const trigger = parse(
      withRepo("--skill", "x", "--claude", "m"),
      "evals trigger",
    );
    assert.equal(
      path.dirname(trigger.outputDir),
      path.join(home, "skills", "x"),
    );
    assert.match(path.basename(trigger.outputDir), /^\d{8}T\d{6}Z-trigger$/);
  } finally {
    if (previous === undefined) delete process.env.AGENTICS_EVALS_HOME;
    else process.env.AGENTICS_EVALS_HOME = previous;
  }
});

test("negative: a relative AGENTICS_EVALS_HOME in the given env is an argument error", () => {
  refused(
    withRepo("--skill", "x", "--claude", "m"),
    'AGENTICS_EVALS_HOME must be an absolute path, got "rel"',
    "evals cycle",
    { env: { AGENTICS_EVALS_HOME: "rel" } },
  );
});

test("a given output is resolved against the repository root and is not defaulted", () => {
  const config = parse(withRepo("--skill", "x", "--claude", "m", "--out", "o"));
  assert.equal(config.outputDefaulted, false);
  assert.equal(config.outputDir, path.resolve(repo, "o"));
  const absolute = path.join(base, "abs-out");
  assert.equal(
    parse(withRepo("--skill", "x", "--claude", "m", "--output", absolute))
      .outputDir,
    absolute,
  );
});

test("negative: a relative output escaping the root is refused under the flag that was used", () => {
  const root = path.resolve(repo);
  const escaped = path.resolve(repo, "../x");
  refused(
    withRepo("--skill", "x", "--claude", "m", "--out", "../x"),
    `--out "../x" resolves outside the repository root ${root}: ${escaped}`,
  );
  refused(
    withRepo("--skill", "x", "--claude", "m", "--output", "../x"),
    `--output "../x" resolves outside the repository root ${root}: ${escaped}`,
  );
});

test("--baseline none stays none, and a relative snapshot resolves under the root", () => {
  const none = parse(
    withRepo("--skill", "x", "--claude", "m", "--baseline", "none"),
  );
  assert.equal(none.baseline, "none");
  assert.equal(none.baselineSet, true);
  const snap = parse(
    withRepo("--skill", "x", "--claude", "m", "--baseline", "snap"),
  );
  assert.equal(snap.baseline, path.resolve(repo, "snap"));
  assert.equal(snap.baselineSet, true);
  const unset = parse(withRepo("--skill", "x", "--claude", "m"));
  assert.equal(unset.baseline, "");
  assert.equal(unset.baselineSet, false);
});

test("negative: the blank-baseline check uses Go's space set, so U+FEFF alone is not blank", () => {
  const config = parse(
    withRepo("--skill", "x", "--claude", "m", "--baseline", "\ufeff"),
  );
  assert.equal(config.baseline, path.join(path.resolve(repo), "\ufeff"));
});

test("negative: a cycle baseline escaping the root is refused", () => {
  refused(
    withRepo("--skill", "x", "--claude", "m", "--baseline", "../x"),
    `--baseline "../x" resolves outside the repository root ${path.resolve(repo)}: ${path.resolve(repo, "../x")}`,
  );
});

test("trigger --fleet defaults to development under the evidence root and preserves lanes", () => {
  const config = parse(
    withRepo(
      "--fleet",
      "--codex",
      "b",
      "--claude",
      "a",
      "--effort",
      "low",
      "--codex-effort",
      "high",
    ),
    "evals trigger",
  );
  assert.equal(config.skill, "");
  assert.equal(config.fleetSplit, "development");
  assert.deepEqual(config.providers, [
    { name: "claude", model: "a", effort: "low" },
    { name: "codex", model: "b", effort: "high" },
  ]);
  assert.equal(config.outputDefaulted, true);
  assert.equal(
    path.dirname(config.outputDir),
    path.join(home, "fleet", "development"),
  );
  assert.match(path.basename(config.outputDir), /^\d{8}T\d{6}Z-trigger$/);
  assert.deepEqual(readdirSync(home), []);
});

test("trigger fleet resolves each explicit split with default output or either output alias", () => {
  for (const split of ["development", "holdout"]) {
    const args = withRepo("-fleet=true", "--split", split, "--claude", "m");
    const config = parse(args, "evals trigger");
    assert.equal(config.fleetSplit, split);
    assert.equal(
      path.dirname(config.outputDir),
      path.join(home, "fleet", split),
    );
    for (const alias of ["--out", "--output"]) {
      const explicit = parse([...args, alias, "results"], "evals trigger");
      assert.equal(explicit.fleetSplit, split);
      assert.equal(explicit.outputDefaulted, false);
      assert.equal(explicit.outputDir, path.join(repo, "results"));
      refused(
        [...args, alias, ""],
        `${alias} is empty; pass a directory or omit the flag for a run under the eval evidence root`,
        "evals trigger",
      );
    }
  }
});

test("trigger fleet requires exactly one valid split when specified", () => {
  const args = withRepo("--fleet", "--claude", "m");
  for (const split of [
    "",
    "both",
    "development,holdout",
    "Holdout",
    "holdout ",
  ]) {
    refused(
      [...args, "--split", split],
      "--split must be development or holdout",
      "evals trigger",
    );
  }
  refused(
    [...args, "--split=development", "--split=holdout"],
    'invalid value "holdout" for flag -split: flag specified more than once',
    "evals trigger",
  );
});

test("trigger requires one mode and only fleet accepts --split", () => {
  const args = withRepo("--claude", "m");
  for (const skill of ["x", ""]) {
    refused(
      [...args, "--fleet", "--skill", skill],
      "--fleet and --skill are mutually exclusive",
      "evals trigger",
    );
  }
  refused(
    [...args, "--skill", "x", "--split=development"],
    "--split requires --fleet",
    "evals trigger",
  );
  refused(args, "--skill is required", "evals trigger");
  refused([...args, "--fleet=false"], "--skill is required", "evals trigger");
  refused([...args, "--fleet"], "flag provided but not defined: -fleet");
  refused(
    [...args, "--split", "holdout"],
    "flag provided but not defined: -split",
  );
  const single = parse(
    [...args, "--fleet=false", "--skill", "x"],
    "evals trigger",
  );
  assert.equal(single.skill, "x");
  assert.ok(!("fleetSplit" in single));
});

test("only trigger help describes fleet coverage and attempts per bank", () => {
  const trigger = parseCycleFlags("evals trigger", ["--help"], env, repo);
  assert.ok(isHelpRequest(trigger));
  assert.match(trigger.usage, /-fleet\n\s+.*all available roster banks/);
  assert.match(trigger.usage, /-skill value\n\s+.*both splits/);
  assert.match(
    trigger.usage,
    /-split value\n\s+.*--fleet.*default development/,
  );
  assert.match(
    trigger.usage,
    /36.*development.*24.*holdout.*per bank.*per provider/,
  );
  const cycle = parseCycleArgs(["--help"], env, repo);
  assert.ok(isHelpRequest(cycle));
  assert.doesNotMatch(cycle.usage, /-fleet|-split/);
});

test("the trigger variant leaves --baseline unresolved", () => {
  const argv = withRepo("--skill", "x", "--claude", "m");
  assert.equal(
    parse([...argv, "--baseline", "snap"], "evals trigger").baseline,
    "snap",
  );
  assert.equal(
    parse([...argv, "--baseline", "../x"], "evals trigger").baseline,
    "../x",
  );
});

test("the timeout defaults to 15 minutes and accepts any positive duration", () => {
  const argv = withRepo("--skill", "x", "--claude", "m");
  assert.equal(parse(argv).timeout, 900_000_000_000n);
  assert.equal(defaultCycleTimeout, 900_000_000_000n);
  assert.equal(parse([...argv, "--timeout", "1ns"]).timeout, 1n);
  assert.equal(parse([...argv, "--timeout", "90s"]).timeout, 90_000_000_000n);
});

test("negative: a non-positive or malformed --timeout is refused", () => {
  const argv = withRepo("--skill", "x", "--claude", "m");
  for (const value of ["0s", "abc", "-1s", ""])
    refused(
      [...argv, "--timeout", value],
      "--timeout must be a positive duration",
    );
});

test("--ref and the remaining fields are carried into the config", () => {
  const config = parse(
    withRepo("--skill", "x", "--claude", "m", "--ref", "HEAD~1"),
  );
  assert.equal(config.ref, "HEAD~1");
  assert.equal(config.skill, "x");
  assert.equal(config.repoRoot, repo);
});

test("a help request is passed through with the verb's usage", () => {
  for (const flag of ["-h", "-help", "--help"]) {
    const result = parseCycleFlags("evals cycle", [flag], env, repo);
    assert.ok(isHelpRequest(result), flag);
    assert.ok(result.usage.startsWith("Usage of evals cycle:\n"), result.usage);
    assert.ok(
      result.usage.includes(
        "  -baseline value\n    \tnone, or a snapshot root holding the old skill\n",
      ),
      result.usage,
    );
  }
  const trigger = parseCycleFlags("evals trigger", ["-h"], env, repo);
  assert.ok(isHelpRequest(trigger));
  assert.ok(trigger.usage.startsWith("Usage of evals trigger:\n"));
});

test("parseCycleArgs names the cycle verb", () => {
  const result = parseCycleArgs(["-h"], env, repo);
  assert.ok(isHelpRequest(result));
  assert.ok(result.usage.startsWith("Usage of evals cycle:\n"));
  assert.match(result.usage, /-scenario-concurrency value/);
});

test("scenario concurrency defaults to 4, reads AGENTICS_EVAL_SCENARIO_CONCURRENCY, and lets the flag win", () => {
  const argv = withRepo("--skill", "x", "--claude", "m");
  assert.equal(parse(argv).scenarioConcurrency, 4);
  assert.equal(
    parse(argv, "evals cycle", {
      env: { ...env, AGENTICS_EVAL_SCENARIO_CONCURRENCY: "2" },
    }).scenarioConcurrency,
    2,
  );
  assert.equal(
    parse([...argv, "--scenario-concurrency", "1"], "evals cycle", {
      env: { ...env, AGENTICS_EVAL_SCENARIO_CONCURRENCY: "3" },
    }).scenarioConcurrency,
    1,
  );
  assert.equal(
    parse([...argv, "--scenario-concurrency", "6"]).scenarioConcurrency,
    6,
  );
  // Empty environment variable falls back to the default.
  assert.equal(
    parse(argv, "evals cycle", {
      env: { ...env, AGENTICS_EVAL_SCENARIO_CONCURRENCY: "" },
    }).scenarioConcurrency,
    4,
  );
});

test("negative: non-positive or malformed scenario concurrency is refused", () => {
  const argv = withRepo("--skill", "x", "--claude", "m");
  for (const value of ["0", "-1", "abc", "1.5", "", " 2 "]) {
    refused(
      [...argv, "--scenario-concurrency", value],
      "--scenario-concurrency must be a positive integer",
    );
  }
  for (const value of ["0", "-2", "nope", "2.5"]) {
    refused(
      argv,
      "AGENTICS_EVAL_SCENARIO_CONCURRENCY must be a positive integer",
      "evals cycle",
      { env: { ...env, AGENTICS_EVAL_SCENARIO_CONCURRENCY: value } },
    );
  }
  refused(
    [...argv, "--scenario-concurrency", "1", "--scenario-concurrency", "2"],
    'invalid value "2" for flag -scenario-concurrency: flag specified more than once',
  );
});

test("--skip-controls and --scenarios configure iteration mode", () => {
  const argv = withRepo("--skill", "x", "--claude", "m");
  assert.equal(parse(argv).skipControls, undefined);
  assert.equal(parse(argv).scenarios, undefined);

  const skipped = parse([
    ...argv,
    "--baseline",
    "none",
    "--skip-controls",
    "--scenarios",
    "routing_boundary,edge",
  ]);
  assert.equal(skipped.skipControls, true);
  assert.equal(skipped.baselineSet, true);
  assert.deepEqual(skipped.scenarios, ["edge", "routing_boundary"]);

  const full = parse([
    ...argv,
    "--scenarios",
    "adversarial,happy,routing_boundary,edge",
  ]);
  assert.deepEqual(full.scenarios, [
    "happy",
    "edge",
    "routing_boundary",
    "adversarial",
  ]);
});

test("negative: invalid --scenarios values are refused", () => {
  const argv = withRepo("--skill", "x", "--claude", "m");
  const listMessage =
    "--scenarios must be a comma-separated list of canonical scenarios (happy, edge, routing_boundary, adversarial)";
  refused([...argv, "--scenarios", ""], listMessage);
  refused([...argv, "--scenarios", " , "], listMessage);
  refused([...argv, "--scenarios", "happy,,edge"], listMessage);
  refused(
    [...argv, "--scenarios", "happy,bogus"],
    '--scenarios: unknown scenario "bogus"; must be one of happy, edge, routing_boundary, adversarial',
  );
  refused(
    [...argv, "--scenarios", "edge,edge"],
    '--scenarios: duplicate scenario "edge"',
  );
  refused(
    [...argv, "--scenarios", "happy", "--scenarios", "edge"],
    'invalid value "edge" for flag -scenarios: flag specified more than once',
  );
});

test("sub-scenario chunk size defaults to 4, reads AGENTICS_EVAL_SUB_SCENARIO_CHUNK_SIZE, accepts 0 to disable, and lets the flag win", () => {
  const argv = withRepo("--skill", "x", "--claude", "m");
  assert.equal(parse(argv).subScenarioChunkSize, 4);
  assert.equal(parse(argv).subScenarioChunkSizeSet, undefined);
  assert.equal(
    parse(argv, "evals cycle", {
      env: { ...env, AGENTICS_EVAL_SUB_SCENARIO_CHUNK_SIZE: "6" },
    }).subScenarioChunkSize,
    6,
  );
  assert.equal(
    parse(argv, "evals cycle", {
      env: { ...env, AGENTICS_EVAL_SUB_SCENARIO_CHUNK_SIZE: "0" },
    }).subScenarioChunkSize,
    0,
  );
  const fromFlag = parse(
    [...argv, "--sub-scenario-chunk-size", "0"],
    "evals cycle",
    {
      env: { ...env, AGENTICS_EVAL_SUB_SCENARIO_CHUNK_SIZE: "6" },
    },
  );
  assert.equal(fromFlag.subScenarioChunkSize, 0);
  assert.equal(fromFlag.subScenarioChunkSizeSet, true);
  assert.equal(
    parse([...argv, "-sub-scenario-chunk-size", "3"]).subScenarioChunkSize,
    3,
  );
  assert.equal(
    parse(argv, "evals cycle", {
      env: { ...env, AGENTICS_EVAL_SUB_SCENARIO_CHUNK_SIZE: "" },
    }).subScenarioChunkSize,
    4,
  );
});

test("negative: malformed or negative sub-scenario chunk size is refused", () => {
  const argv = withRepo("--skill", "x", "--claude", "m");
  for (const value of ["-1", "abc", "2.5", "", " 4 "]) {
    refused(
      [...argv, "--sub-scenario-chunk-size", value],
      "--sub-scenario-chunk-size must be a non-negative integer (0 disables chunking)",
    );
  }
  for (const value of ["-2", "nope", "1.5"]) {
    refused(
      argv,
      "AGENTICS_EVAL_SUB_SCENARIO_CHUNK_SIZE must be a non-negative integer (0 disables chunking)",
      "evals cycle",
      { env: { ...env, AGENTICS_EVAL_SUB_SCENARIO_CHUNK_SIZE: value } },
    );
  }
  refused(
    [
      ...argv,
      "--sub-scenario-chunk-size",
      "4",
      "--sub-scenario-chunk-size",
      "6",
    ],
    'invalid value "6" for flag -sub-scenario-chunk-size: flag specified more than once',
  );
});

test("grader model flags, env vars, and floor-model defaults resolve with clear precedence", () => {
  // Known floor models default to stronger graders automatically.
  const floorDefaults = parse(
    withRepo(
      "--skill",
      "x",
      "--claude",
      "claude-haiku-5-5",
      "--codex",
      "gpt-6-luna",
    ),
  );
  assert.deepEqual(floorDefaults.providers, [
    {
      name: "claude",
      model: "claude-haiku-5-5",
      graderModel: "claude-sonnet-5-6",
    },
    {
      name: "codex",
      model: "gpt-6-luna",
      graderModel: "gpt-6.1-terra",
    },
  ]);
  assert.equal(floorDefaults.graderFlagsSet, undefined);

  // Non-floor models omit graderModel (self-model grading).
  const nonFloor = parse(
    withRepo(
      "--skill",
      "x",
      "--claude",
      "claude-sonnet-5-6",
      "--codex",
      "gpt-6.1-terra",
      "--copilot",
      "gpt-5.4-mini",
    ),
  );
  assert.deepEqual(nonFloor.providers, [
    { name: "claude", model: "claude-sonnet-5-6" },
    { name: "codex", model: "gpt-6.1-terra" },
    { name: "copilot", model: "gpt-5.4-mini" },
  ]);

  // Explicit flags override defaults and set graderFlagsSet; single-dash and =value forms work.
  const explicit = parse(
    withRepo(
      "--skill",
      "x",
      "--claude",
      "claude-haiku-5-5",
      "-claude-grader",
      "claude-opus-4",
      "--codex",
      "gpt-6-luna",
      "--codex-grader=gpt-6.1-pro",
      "--copilot",
      "gpt-5.4-mini",
      "--copilot-grader",
      "gpt-5.4",
    ),
  );
  assert.deepEqual(explicit.providers, [
    {
      name: "claude",
      model: "claude-haiku-5-5",
      graderModel: "claude-opus-4",
    },
    {
      name: "codex",
      model: "gpt-6-luna",
      graderModel: "gpt-6.1-pro",
    },
    {
      name: "copilot",
      model: "gpt-5.4-mini",
      graderModel: "gpt-5.4",
    },
  ]);
  assert.deepEqual(explicit.graderFlagsSet, ["claude", "codex", "copilot"]);

  // Explicit same-model grader opts back into self-model grading (omits distinct graderModel).
  const pinnedSame = parse(
    withRepo(
      "--skill",
      "x",
      "--claude",
      "claude-haiku-5-5",
      "--claude-grader",
      "claude-haiku-5-5",
    ),
  );
  assert.deepEqual(pinnedSame.providers, [
    { name: "claude", model: "claude-haiku-5-5" },
  ]);
  assert.deepEqual(pinnedSame.graderFlagsSet, ["claude"]);

  // Env vars override floor defaults and apply only to selected lanes; CLI flags beat env vars.
  const fromEnv = parse(
    withRepo(
      "--skill",
      "x",
      "--claude",
      "claude-haiku-5-5",
      "--copilot",
      "c-mini",
    ),
    "evals cycle",
    {
      env: {
        ...env,
        AGENTICS_EVAL_CLAUDE_GRADER: "claude-env-grader",
        AGENTICS_EVAL_CODEX_GRADER: "ignored-because-codex-not-selected",
        AGENTICS_EVAL_COPILOT_GRADER: "copilot-env-grader",
      },
    },
  );
  assert.deepEqual(fromEnv.providers, [
    {
      name: "claude",
      model: "claude-haiku-5-5",
      graderModel: "claude-env-grader",
    },
    {
      name: "copilot",
      model: "c-mini",
      graderModel: "copilot-env-grader",
    },
  ]);

  const flagWinsOverEnv = parse(
    withRepo(
      "--skill",
      "x",
      "--claude",
      "claude-haiku-5-5",
      "--claude-grader",
      "claude-flag-grader",
    ),
    "evals cycle",
    {
      env: {
        ...env,
        AGENTICS_EVAL_CLAUDE_GRADER: "claude-env-grader",
      },
    },
  );
  assert.deepEqual(flagWinsOverEnv.providers, [
    {
      name: "claude",
      model: "claude-haiku-5-5",
      graderModel: "claude-flag-grader",
    },
  ]);

  // Usage text documents the grader flags.
  const help = parseCycleFlags("evals cycle", ["-h"], env, repo);
  assert.ok(isHelpRequest(help));
  assert.match(help.usage, /-claude-grader value/);
  assert.match(help.usage, /-codex-grader value/);
  assert.match(help.usage, /-copilot-grader value/);
});

test("negative: invalid or unmatched grader flags and blank env vars are refused", () => {
  // Grader flag without matching provider lane.
  refused(
    withRepo(
      "--skill",
      "x",
      "--codex",
      "m",
      "--claude-grader",
      "claude-sonnet-5-6",
    ),
    "--claude-grader requires --claude",
  );
  refused(
    withRepo(
      "--skill",
      "x",
      "--claude",
      "m",
      "--codex-grader",
      "gpt-6.1-terra",
    ),
    "--codex-grader requires --codex",
  );
  refused(
    withRepo("--skill", "x", "--claude", "m", "--copilot-grader", "gpt-5.4"),
    "--copilot-grader requires --copilot",
  );

  // Empty or whitespace-only grader flag values.
  for (const [provider, grader] of [
    ["--claude", "--claude-grader"],
    ["--codex", "--codex-grader"],
    ["--copilot", "--copilot-grader"],
  ] as const) {
    for (const blank of ["", "   ", "\t"]) {
      refused(
        withRepo("--skill", "x", provider, "m", grader, blank),
        `${grader} must name a model`,
      );
    }
  }

  // Repeated grader flags.
  refused(
    withRepo(
      "--skill",
      "x",
      "--claude",
      "m",
      "--claude-grader",
      "g1",
      "--claude-grader",
      "g2",
    ),
    'invalid value "g2" for flag -claude-grader: flag specified more than once',
  );

  // Whitespace-only env var for an active lane is refused.
  refused(
    withRepo("--skill", "x", "--claude", "m"),
    "AGENTICS_EVAL_CLAUDE_GRADER must name a model",
    "evals cycle",
    { env: { ...env, AGENTICS_EVAL_CLAUDE_GRADER: "   " } },
  );
});

test("effort flags resolve with clear precedence (grader-effort > lane-effort > global effort)", () => {
  // Global --effort sets subject and grader effort across every selected lane (omitting redundant graderEffort).
  const globalHigh = parse(
    withRepo(
      "--skill",
      "x",
      "--claude",
      "claude-haiku-5-5",
      "--codex",
      "gpt-6-luna",
      "--copilot",
      "gpt-5.4-mini",
      "-effort",
      "high",
    ),
  );
  assert.deepEqual(globalHigh.providers, [
    {
      name: "claude",
      model: "claude-haiku-5-5",
      graderModel: "claude-sonnet-5-6",
      effort: "high",
    },
    {
      name: "codex",
      model: "gpt-6-luna",
      graderModel: "gpt-6.1-terra",
      effort: "high",
    },
    {
      name: "copilot",
      model: "gpt-5.4-mini",
      effort: "high",
    },
  ]);
  assert.equal(globalHigh.graderEffortFlagsSet, undefined);

  // Precedence: --claude-grader-effort > --claude-effort > --effort.
  const layered = parse(
    withRepo(
      "--skill",
      "x",
      "--claude",
      "claude-haiku-5-5",
      "--codex",
      "gpt-6-luna",
      "--effort",
      "low",
      "-claude-effort=medium",
      "--claude-grader-effort",
      "max",
      "--codex-grader-effort=xhigh",
    ),
  );
  assert.deepEqual(layered.providers, [
    {
      name: "claude",
      model: "claude-haiku-5-5",
      graderModel: "claude-sonnet-5-6",
      effort: "medium",
      graderEffort: "max",
    },
    {
      name: "codex",
      model: "gpt-6-luna",
      graderModel: "gpt-6.1-terra",
      effort: "low",
      graderEffort: "xhigh",
    },
  ]);
  assert.deepEqual(layered.graderEffortFlagsSet, ["claude", "codex"]);

  // Lane effort alone defaults grader effort to the same level (no distinct graderEffort).
  const laneOnly = parse(
    withRepo(
      "--skill",
      "x",
      "--claude",
      "m",
      "--claude-effort",
      "medium",
      "--effort",
      "high",
    ),
  );
  assert.deepEqual(laneOnly.providers, [
    { name: "claude", model: "m", effort: "medium" },
  ]);

  // Grader effort alone leaves subject effort unset and sets distinct graderEffort.
  const graderOnly = parse(
    withRepo("--skill", "x", "--codex", "m", "--codex-grader-effort", "high"),
  );
  assert.deepEqual(graderOnly.providers, [
    { name: "codex", model: "m", graderEffort: "high" },
  ]);

  // Explicit grader effort equal to subject effort omits distinct graderEffort.
  const explicitSame = parse(
    withRepo(
      "--skill",
      "x",
      "--claude",
      "m",
      "--effort",
      "high",
      "--claude-grader-effort",
      "high",
    ),
  );
  assert.deepEqual(explicitSame.providers, [
    { name: "claude", model: "m", effort: "high" },
  ]);
  assert.deepEqual(explicitSame.graderEffortFlagsSet, ["claude"]);

  // Usage text documents the effort flags.
  const help = parseCycleFlags("evals cycle", ["-h"], env, repo);
  assert.ok(isHelpRequest(help));
  for (const flag of [
    "-effort value",
    "-claude-effort value",
    "-claude-grader-effort value",
    "-codex-effort value",
    "-codex-grader-effort value",
    "-copilot-effort value",
    "-copilot-grader-effort value",
  ]) {
    assert.ok(help.usage.includes(flag), `missing ${flag} in usage`);
  }
});

test("negative: invalid, unmatched, or repeated effort flags are refused", () => {
  // Invalid values on global and per-lane flags.
  for (const bad of ["", " ", "HIGH", "ultra", "high;rm", "high "]) {
    refused(
      withRepo("--skill", "x", "--claude", "m", "--effort", bad),
      `--effort must be one of low, medium, high, xhigh, max; got ${JSON.stringify(bad)}`,
    );
    refused(
      withRepo("--skill", "x", "--claude", "m", "--claude-effort", bad),
      `--claude-effort must be one of low, medium, high, xhigh, max; got ${JSON.stringify(bad)}`,
    );
    refused(
      withRepo("--skill", "x", "--claude", "m", "--claude-grader-effort", bad),
      `--claude-grader-effort must be one of low, medium, high, xhigh, max; got ${JSON.stringify(bad)}`,
    );
  }

  // Lane effort / grader effort without matching provider lane.
  refused(
    withRepo("--skill", "x", "--codex", "m", "--claude-effort", "high"),
    "--claude-effort requires --claude",
  );
  refused(
    withRepo("--skill", "x", "--claude", "m", "--codex-effort", "high"),
    "--codex-effort requires --codex",
  );
  refused(
    withRepo("--skill", "x", "--claude", "m", "--copilot-effort", "high"),
    "--copilot-effort requires --copilot",
  );
  refused(
    withRepo("--skill", "x", "--codex", "m", "--claude-grader-effort", "high"),
    "--claude-grader-effort requires --claude",
  );
  refused(
    withRepo("--skill", "x", "--claude", "m", "--codex-grader-effort", "high"),
    "--codex-grader-effort requires --codex",
  );
  refused(
    withRepo(
      "--skill",
      "x",
      "--claude",
      "m",
      "--copilot-grader-effort",
      "high",
    ),
    "--copilot-grader-effort requires --copilot",
  );

  // Repeated effort flags.
  refused(
    withRepo(
      "--skill",
      "x",
      "--claude",
      "m",
      "--effort",
      "low",
      "--effort",
      "high",
    ),
    'invalid value "high" for flag -effort: flag specified more than once',
  );
  refused(
    withRepo(
      "--skill",
      "x",
      "--claude",
      "m",
      "--claude-effort",
      "low",
      "--claude-effort",
      "high",
    ),
    'invalid value "high" for flag -claude-effort: flag specified more than once',
  );
  refused(
    withRepo(
      "--skill",
      "x",
      "--claude",
      "m",
      "--claude-grader-effort",
      "low",
      "--claude-grader-effort",
      "high",
    ),
    'invalid value "high" for flag -claude-grader-effort: flag specified more than once',
  );
});

test("cross-provider grader choice is subject-scoped and requires a known provider and explicit model", () => {
  const args = withRepo(
    "--skill",
    "x",
    "--claude",
    "claude-haiku-5-5",
    "--claude-grader-provider",
    "codex",
  );
  assert.deepEqual(
    parse([
      ...args,
      "--claude-grader",
      "gpt-6.2-sol",
      "--effort",
      "low",
      "--claude-grader-effort",
      "high",
    ]).providers,
    [
      {
        name: "claude",
        model: "claude-haiku-5-5",
        graderProvider: "codex",
        graderModel: "gpt-6.2-sol",
        effort: "low",
        graderEffort: "high",
      },
    ],
  );
  refused(
    args,
    "--claude-grader-provider requires --claude-grader when changing provider",
  );
  refused(
    [...args.slice(0, -1), "other"],
    "--claude-grader-provider must be one of claude, codex, copilot, agy",
  );
  refused(
    [...args.slice(0, -2), "--agy-grader-provider", "codex"],
    "--agy-grader-provider requires --agy",
  );
});
