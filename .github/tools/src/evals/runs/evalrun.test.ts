import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import {
  cycleRecordText,
  pairedControl as defaultControl,
  type CycleRecordInput,
} from "../compare/results-fixtures/runs.ts";
import { digest } from "../evidence/validate.ts";
import { FilesystemError } from "../platform/fs-error.ts";
import { EffortMismatch } from "../results/comparison.ts";
import { AssetKind } from "../results/kind.ts";
import { utcDateOnly } from "../results/rfc3339.ts";
import {
  marshalNormalizedScorecard,
  type Scorecard,
} from "../results/scorecard.ts";
import { testScorecard, uniformScores } from "../results/testing.ts";
import type { Root } from "../storage/root.ts";
import { memoryRoot, type Tree } from "../storage/testing.ts";
import { loadAggregateLeaf } from "./aggregate.ts";
import {
  assessCycleRun,
  evalRunFrom,
  type CycleRunAssessment,
} from "./assessment-run.ts";
import {
  loadAggregateRun,
  type RunLoaderEnvironment,
} from "./configuration-reader.ts";
import {
  complete,
  cycleRecordFile,
  defaultProviders,
  loadEvalRun,
  pairedControl,
  readCycleRecord,
  recordRoster,
  started,
  validateCycleRecord,
  type EvalRun,
  type EvalRunEnvironment,
  type EvalRunHooks,
} from "./evalrun.ts";
import {
  configurationManifestVersion,
  encodeConfigurationManifest,
  type ConfigurationRunManifest,
} from "./manifest.ts";
import type { PacketInventory } from "./reader.ts";
import {
  decodeCycleRecord,
  ErrNoCycleRecord,
  MaxCycleRecordBytes,
  type CycleRecord,
} from "./schema.ts";

// ---- hooks and environments ----

const inventory = (): PacketInventory => ({
  skill: "",
  bank: "",
  rubric: "",
  harness: "",
  shared: "",
  scenario: "",
  fixture: "",
  paths: null,
});

const hooks: EvalRunHooks = {
  assetIdentity(asset) {
    const match = /^skills\/([^/]+)\/SKILL\.md$/.exec(asset);
    if (match === null) throw new Error(`unsupported asset "${asset}"`);
    return { kind: "skill", name: match[1]! };
  },
  validateName: () => {},
  inspectPacket: inventory,
  validatePacket: () => {},
  kindForAsset: () => AssetKind.Skill,
  validAsset: () => true,
  extractOutput: (_provider, raw) => ({ final: raw, warnings: [] }),
};

interface Served {
  environment: EvalRunEnvironment;
  opened: string[];
  closed: number;
  leaves: { results: string; configuration: string; asset: string }[];
}

/** Serves `tree` for the record, the unmanifested cards, and the paired loader. */
function serve(tree: Tree): Served {
  const served: Served = {
    opened: [],
    closed: 0,
    leaves: [],
    environment: {
      async openRoot(dir) {
        served.opened.push(dir);
        return memoryRoot(tree, () => {
          served.closed++;
        });
      },
      loadLeaf(
        reader,
        results,
        scenarios,
        providers,
        asset,
        configuration,
        models,
        root,
        rel,
        validateGrading,
        graderModels,
        efforts,
        graderProviders,
      ) {
        assert.equal(root, null);
        assert.equal(rel, "");
        served.leaves.push({ results, configuration, asset });
        return loadAggregateLeaf(
          reader,
          results,
          scenarios,
          providers,
          asset,
          configuration,
          models,
          memoryRoot(tree),
          ".",
          validateGrading,
          graderModels,
          efforts,
          graderProviders,
        );
      },
      loadRun: (
        reader,
        results,
        scenarios,
        providers,
        es,
        ep,
        _environment,
        boundCycle,
      ) =>
        loadAggregateRun(
          reader,
          results,
          scenarios,
          providers,
          es,
          ep,
          {
            checkRoot: () => {},
            openRoot: async () => memoryRoot(tree),
            validateManifest: async () => {},
          } satisfies RunLoaderEnvironment,
          boundCycle,
        ),
    },
  };
  return served;
}

const DIR = join("out", "runs", "one");
const SCENARIOS = ["happy", "edge", "routing_boundary", "adversarial"];
const PROVIDERS = ["claude", "codex"];
const gradingFor = (
  provider: string,
  graderModel = `${provider}-model`,
): NonNullable<Scorecard["grading"]> => ({
  method: "separate-provider-v1",
  subject: { provider, requested_model: `${provider}-model` },
  grader: { provider, requested_model: graderModel },
});

const cycleOf = (input: CycleRecordInput = {}) =>
  Buffer.from(cycleRecordText(input));

function cardOf(
  configuration: string,
  provider: string,
  scenario: string,
  overrides: Partial<Scorecard> = {},
): Buffer {
  return marshalNormalizedScorecard(
    testScorecard({
      configuration,
      provider,
      scenario,
      requestedModel: `${provider}-model`,
      scores: uniformScores(configuration === "with_skill" ? 5 : 4),
      ...overrides,
    }),
  );
}

/** A current-only run: cycle.json and a with_skill card per provider and scenario. */
function currentTree(
  input: CycleRecordInput = {},
  cards: Record<string, Buffer | "dir"> = {},
  skip: readonly string[] = [],
): Tree {
  const tree: Tree = { [cycleRecordFile]: cycleOf(input) };
  for (const p of PROVIDERS)
    for (const s of SCENARIOS)
      if (!skip.includes(`${p}/${s}`))
        tree[`${s}/${p}.scorecard.json`] = cardOf("with_skill", p, s);
  return Object.assign(tree, cards);
}

function manifestOf(
  configurations: string[],
  overrides: Partial<ConfigurationRunManifest> = {},
): ConfigurationRunManifest {
  return {
    version: configurationManifestVersion,
    kind: "skill",
    asset: "x",
    providers: PROVIDERS.map((name) => ({
      name,
      requestedModel: `${name}-model`,
    })),
    scenarios: SCENARIOS,
    configurations: configurations.map((name) => ({
      name,
      root: name === "with_skill" ? "." : `controls/${name}`,
      snapshot: name === "with_skill" ? "" : "v1",
      packets: new Map(
        SCENARIOS.map((s) => [s, Buffer.from(`"${name}/${s}"`)] as const),
      ),
    })),
    ...overrides,
  };
}

/** A paired run: cycle.json, the manifest, and every card of every configuration. */
function pairedTree(
  m: ConfigurationRunManifest,
  input: CycleRecordInput = { control: defaultControl },
  skip: readonly string[] = [],
): Tree {
  const tree: Tree = {
    [cycleRecordFile]: cycleOf(input),
    "configurations.json": Buffer.from(encodeConfigurationManifest(m)),
  };
  for (const c of m.configurations ?? [])
    for (const s of m.scenarios ?? [])
      for (const p of m.providers ?? []) {
        const rel = `${c.root === "." ? "" : `${c.root}/`}${s}/${p.name}.scorecard.json`;
        if (!skip.includes(`${c.name}/${s}/${p.name}`))
          tree[rel] = cardOf(c.name, p.name, s);
      }
  return tree;
}

function splitGrade(tree: Tree, configuration: string) {
  const prefix =
    configuration === "with_skill" ? "" : `controls/${configuration}/`;
  for (const provider of PROVIDERS)
    for (const scenario of SCENARIOS)
      tree[`${prefix}${scenario}/${provider}.scorecard.json`] = cardOf(
        configuration,
        provider,
        scenario,
        { grading: gradingFor(provider) },
      );
}

/** A single retained observation, including the bound independent review. */
function observedTree(): Tree {
  const json = (value: unknown) => Buffer.from(JSON.stringify(value));
  const rubric = Buffer.from("rubric");
  const bank = Buffer.from("## happy\nAssertions:\n- **a:** exact\n");
  const inputs = Buffer.from("{}");
  const answer = Buffer.from("done");
  const identity = {
    version: 1,
    asset: "skills/x/SKILL.md",
    scenario: "happy",
    bank_sha256: digest(bank),
  };
  const assertion = { id: "a", text: "exact" };
  const observationCase = json({
    ...identity,
    files: [],
    turns: ["do"],
    assertions: [assertion],
  });
  const transcript = json({
    ...identity,
    provider: "codex",
    requested_model: "codex-model",
    configuration: "with_skill",
    inputs_sha256: digest(inputs),
    case_sha256: digest(observationCase),
    turns: [
      { user: "do", assistant: "done", raw_output: "done", duration_ms: 5 },
    ],
  });
  const card = cardOf("with_skill", "codex", "happy", {
    observation: {
      rubric_sha256: digest(rubric),
      case_sha256: digest(observationCase),
      bank_sha256: digest(bank),
      inputs_sha256: digest(inputs),
      transcript_sha256: digest(transcript),
    },
    assertions: [
      {
        ...assertion,
        passed: true,
        evidence: '{"turn":1,"quote":"done","reason":"matches"}',
      },
    ],
  });
  const prompt = Buffer.from("prompt");
  const stdout = Buffer.from("stdout");
  return {
    [cycleRecordFile]: cycleOf({
      scenarios: ["happy"],
      providers: [{ name: "codex", requestedModel: "codex-model" }],
    }),
    "happy/observation.rubric.md": rubric,
    "happy/observation.bank.md": bank,
    "happy/observation.inputs.json": inputs,
    "happy/observation.case.json": observationCase,
    "happy/codex.transcript.json": transcript,
    "happy/codex.turn-001.stdout": answer,
    "happy/codex.scorecard.json": card,
    "happy/codex.prompt.txt": prompt,
    "happy/codex.stdout": stdout,
    "happy/codex.review.json": json({
      version: 1,
      scorecard_sha256: digest(card),
      grader_prompt_sha256: digest(prompt),
      grader_stdout_sha256: digest(stdout),
      reviewer: "rev",
      reviewer_kind: "human",
      independent: true,
      decision: "accepted",
      summary: "ok",
      assertions: [{ id: "a", passed: true, reason: "exact" }],
    }),
  };
}

function effortRefusal(error: unknown) {
  assert.ok(error instanceof EffortMismatch);
  assert.match(error.message, /incompatible effort/);
  return true;
}

const pairedInput = (): CycleRecordInput => ({ control: defaultControl });

const record = (input: CycleRecordInput = {}): CycleRecord =>
  decodeCycleRecord(cycleOf(input));

const read = (input: CycleRecordInput | Buffer, dir = DIR) =>
  readCycleRecord(
    hooks,
    dir,
    serve({
      [cycleRecordFile]: Buffer.isBuffer(input) ? input : cycleOf(input),
    }).environment,
  );

const cycleFile = join(DIR, cycleRecordFile);

// ---- readCycleRecord ----

describe("readCycleRecord", () => {
  test("a valid record is decoded and its root is closed", async () => {
    const served = serve({ [cycleRecordFile]: cycleOf() });
    const loaded = await readCycleRecord(hooks, DIR, served.environment);
    assert.equal(loaded.name, "x");
    assert.deepEqual(
      loaded.providers?.map((p) => p.name),
      PROVIDERS,
    );
    assert.deepEqual(served.opened, [DIR]);
    assert.equal(served.closed, 1);
  });

  test("negative: a directory that does not exist is a missing cycle record with the marker", async () => {
    const environment: EvalRunEnvironment = {
      ...serve({}).environment,
      async openRoot() {
        throw new FilesystemError("openat", DIR, "not-exist", "gone");
      },
    };
    await assert.rejects(
      readCycleRecord(hooks, DIR, environment),
      (error: Error) => {
        assert.equal(error.message, `no cycle.json in ${DIR}`);
        assert.equal(error.cause, ErrNoCycleRecord);
        return true;
      },
    );
  });

  // oracle: TestEvalRunNoCycleRecord (empty directory)
  test("negative: a directory without cycle.json is a missing cycle record with the marker", async () => {
    const served = serve({ "other.txt": Buffer.from("x") });
    await assert.rejects(
      readCycleRecord(hooks, DIR, served.environment),
      (error: Error) => {
        assert.equal(error.message, `no cycle.json in ${DIR}`);
        assert.equal(error.cause, ErrNoCycleRecord);
        return true;
      },
    );
    assert.equal(served.closed, 1);
  });

  test("negative: an error that is not a missing file passes through unprefixed", async () => {
    const denied = new FilesystemError("openat", DIR, "permission", "denied");
    await assert.rejects(
      readCycleRecord(hooks, DIR, {
        async openRoot() {
          throw denied;
        },
      }),
      (error: unknown) => error === denied,
    );
    const served = serve({ [cycleRecordFile]: "dir" });
    await assert.rejects(readCycleRecord(hooks, DIR, served.environment), {
      message: "packet input cycle.json is not a regular file",
    });
    assert.equal(served.closed, 1);
  });

  test("negative: a record over the size bound is refused", async () => {
    await assert.rejects(read(Buffer.alloc(MaxCycleRecordBytes + 1, 32)), {
      message: `read cycle.json: input exceeds ${MaxCycleRecordBytes}-byte limit`,
    });
  });

  test("negative: a malformed record names the file it came from", async () => {
    await assert.rejects(read(Buffer.from("{")), (error: Error) => {
      assert.ok(error.message.startsWith(`${cycleFile}: `), error.message);
      assert.ok(error.cause instanceof Error);
      return true;
    });
    await assert.rejects(read(Buffer.from('{"nope": 1}')), {
      message: `${cycleFile}: json: unknown field "nope"`,
    });
  });

  test("negative: an invalid record names the file it came from", async () => {
    await assert.rejects(read({ providers: [] }), {
      message: `${cycleFile}: providers: empty aggregate selection`,
    });
  });

  test("a real directory is read through the host root, and a missing one is a missing record", async () => {
    const base = mkdtempSync(join(tmpdir(), "evalrun-"));
    after(() => rmSync(base, { recursive: true, force: true }));
    const run = join(base, "run");
    mkdirSync(run);
    writeFileSync(join(run, cycleRecordFile), cycleRecordText());
    assert.equal((await readCycleRecord(hooks, run)).kind, "skill");
    await assert.rejects(readCycleRecord(hooks, join(base, "absent")), {
      message: `no cycle.json in ${join(base, "absent")}`,
    });
  });
});

// ---- validateCycleRecord and started ----

describe("validateCycleRecord", () => {
  const rejects = (input: CycleRecordInput, message: string) =>
    assert.throws(() => validateCycleRecord(hooks, record(input)), { message });

  test("the supported rosters and both controls pass", () => {
    for (const control of ["old_skill", "without_skill"])
      validateCycleRecord(
        hooks,
        record({
          control: { configuration: control, digest: null },
          providers: defaultProviders.map((name) => ({
            name,
            requestedModel: `${name}-m`,
          })),
        }),
      );
    validateCycleRecord(hooks, record());
  });

  // oracle: TestEvalRunRefusesMalformedRecords (asset)
  test("negative: an asset that does not name the recorded kind and name is refused", () => {
    rejects(
      { asset: "skills/other/SKILL.md" },
      "asset skills/other/SKILL.md does not name skill x",
    );
    rejects({ kind: "agent" }, "asset skills/x/SKILL.md does not name agent x");
  });

  test("negative: an asset the reader cannot identify surfaces the reader's error", () => {
    rejects({ asset: "elsewhere/x.md" }, 'unsupported asset "elsewhere/x.md"');
  });

  test("negative: a provider outside the supported roster is refused", () => {
    rejects(
      { providers: [{ name: "gemini", requestedModel: "g" }] },
      'providers: unknown aggregate selection "gemini"',
    );
  });

  // oracle: TestEvalRunRefusesMalformedRecords (providers)
  test("negative: an empty or repeated provider list is refused", () => {
    rejects({ providers: [] }, "providers: empty aggregate selection");
    rejects(
      {
        providers: [
          { name: "claude", requestedModel: "a" },
          { name: "claude", requestedModel: "b" },
        ],
      },
      'providers: unsafe or duplicate aggregate selection "claude"',
    );
  });

  test("negative: an empty, unsafe or repeated scenario list is refused", () => {
    rejects({ scenarios: [] }, "scenarios: empty aggregate selection");
    rejects(
      { scenarios: ["a/b"] },
      'scenarios: unsafe or duplicate aggregate selection "a/b"',
    );
    rejects(
      { scenarios: ["happy", "happy"] },
      'scenarios: unsafe or duplicate aggregate selection "happy"',
    );
  });

  // oracle: TestEvalRunRefusesMalformedRecords (control)
  test("negative: a control named with_skill is refused", () => {
    rejects(
      { control: { configuration: "with_skill", digest: null } },
      'control configuration "with_skill" is not old_skill or without_skill',
    );
  });

  test("negative: a control that is not a known configuration is refused", () => {
    rejects(
      { control: { configuration: "x", digest: null } },
      'control configuration "x" is not old_skill or without_skill',
    );
  });

  // oracle: TestEvalRunRefusesMalformedRecords (started_at)
  test("negative: a start time that is not RFC 3339 is refused", () => {
    rejects({ startedAt: "x" }, 'started_at "x" is not an RFC 3339 time');
    rejects({ startedAt: "" }, 'started_at "" is not an RFC 3339 time');
    rejects(
      { startedAt: "2026-01-02 03:04:05" },
      'started_at "2026-01-02 03:04:05" is not an RFC 3339 time',
    );
  });

  test("the checks run in order: asset, providers, scenarios, control, start time", () => {
    rejects(
      {
        asset: "skills/y/SKILL.md",
        providers: [],
        scenarios: [],
        startedAt: "x",
      },
      "asset skills/y/SKILL.md does not name skill x",
    );
    rejects(
      { providers: [], scenarios: [], startedAt: "x" },
      "providers: empty aggregate selection",
    );
    rejects(
      {
        scenarios: [],
        control: { configuration: "x", digest: null },
        startedAt: "x",
      },
      "scenarios: empty aggregate selection",
    );
    rejects(
      { control: { configuration: "x", digest: null }, startedAt: "x" },
      'control configuration "x" is not old_skill or without_skill',
    );
  });
});

describe("started", () => {
  test("the UTC date comes from the offset time, not the local one", () => {
    assert.equal(
      utcDateOnly(started(record({ startedAt: "2026-01-02T01:00:00+05:00" }))),
      "2026-01-01",
    );
    assert.equal(
      utcDateOnly(started(record({ startedAt: "2026-01-02T23:30:00-03:00" }))),
      "2026-01-03",
    );
    assert.equal(
      utcDateOnly(started(record({ startedAt: "2026-01-02T03:04:05Z" }))),
      "2026-01-02",
    );
  });

  test("negative: a time Go does not parse as RFC 3339 is refused with the quoted text", () => {
    assert.throws(
      () => started(record({ startedAt: "2026-13-02T00:00:00Z" })),
      {
        message: 'started_at "2026-13-02T00:00:00Z" is not an RFC 3339 time',
      },
    );
    assert.throws(() => started(record({ startedAt: "line\nbreak" })), {
      message: 'started_at "line\\nbreak" is not an RFC 3339 time',
    });
  });
});

// ---- recordRoster ----

describe("recordRoster", () => {
  test("providers keep the record order and carry their requested models", () => {
    assert.deepEqual(
      recordRoster(
        record({
          providers: [
            { name: "codex", requestedModel: "c" },
            { name: "claude", requestedModel: "d" },
          ],
        }),
      ),
      { providers: ["codex", "claude"], models: { codex: "c", claude: "d" } },
    );
  });

  test("a record without providers has an empty roster", () => {
    const empty = { ...record(), providers: null };
    assert.deepEqual(recordRoster(empty), { providers: [], models: {} });
  });

  test("negative: a provider named __proto__ stays an own key", () => {
    const roster = recordRoster({
      ...record(),
      providers: [{ name: "__proto__", requestedModel: "m" }],
    });
    assert.deepEqual(Object.keys(roster.models), ["__proto__"]);
    assert.equal(Object.hasOwn(roster.models, "__proto__"), true);
  });
});

// ---- loadEvalRun, current-only ----

describe("loadEvalRun for a current-only run", () => {
  // oracle: TestEvalRunCurrentOnlyComplete
  test("a run with every card is passing and complete", async () => {
    const served = serve(currentTree());
    const run = await loadEvalRun(hooks, DIR, served.environment);
    assert.equal(run.Dir, DIR);
    assert.equal(run.Record.name, "x");
    assert.equal(run.GradingMethod, "separate-provider-v1");
    assert.deepEqual(
      run.Current.map((lane) => lane.Provider),
      PROVIDERS,
    );
    assert.equal(run.Classification.Status, "passing");
    assert.deepEqual(run.Comparisons, []);
    assert.equal(run.ComparisonComplete, true);
    assert.equal(complete(run), true);
  });

  test("an accepted retained split grade supplies the run's method", async () => {
    const tree = currentTree();
    splitGrade(tree, "with_skill");
    const run = await loadEvalRun(hooks, DIR, serve(tree).environment);
    assert.equal(complete(run), true);
    assert.equal(run.GradingMethod, "separate-provider-v1");
  });

  test("cards omitting grading fail parse on disk and refuse in-memory evalRunFrom", async () => {
    const tree = currentTree();
    for (const scenario of SCENARIOS)
      tree[`${scenario}/codex.scorecard.json`] = cardOf(
        "with_skill",
        "codex",
        scenario,
        { grading: undefined },
      );
    const run = await loadEvalRun(hooks, DIR, serve(tree).environment);
    assert.equal(run.Classification.Status, "incomplete");
    const codex = run.Current.find((l) => l.Provider === "codex")!;
    assert.deepEqual(codex.Missing, SCENARIOS);
    assert.ok(
      codex.Diagnostics?.some((d) => /grading.*separate-provider-v1/.test(d)),
      JSON.stringify(codex.Diagnostics),
    );

    const missingGradingCard = testScorecard({
      provider: "codex",
      grading: undefined,
    });
    const baseEnv = serve(currentTree()).environment;
    const assessment = await assessCycleRun(hooks, DIR, record(), {
      ...baseEnv,
      async loadLeaf() {
        return {
          leaf: {
            Lanes: [],
            Cards: { codex: { happy: missingGradingCard } },
            ExcludedCards: {},
          },
          errors: [],
          error: null,
        };
      },
    });
    assert.throws(
      () => evalRunFrom(assessment),
      /grading.*separate-provider-v1/,
    );
  });

  test("missing scores and missing cards leave the run without a method", async () => {
    const tree: Tree = {
      [cycleRecordFile]: cycleOf(),
      "happy/codex.scorecard.json": cardOf("with_skill", "codex", "happy", {
        scores: {},
        grading: gradingFor("codex"),
      }),
    };
    const run = await loadEvalRun(hooks, DIR, serve(tree).environment);
    assert.equal(run.Classification.Status, "incomplete");
    assert.equal(run.GradingMethod, undefined);
  });

  test("a verified observation card keeps its score without a model grading method", async () => {
    const run = await loadEvalRun(
      hooks,
      DIR,
      serve(observedTree()).environment,
    );
    assert.equal(
      complete(run),
      true,
      JSON.stringify(run.Current[0]?.Diagnostics),
    );
    assert.deepEqual(run.Current[0]!.Assertions, { Passed: 1, Total: 1 });
    assert.equal(run.GradingMethod, undefined);
  });

  test("the cards are read as with_skill against the record's asset, from the run directory", async () => {
    const served = serve(currentTree());
    await loadEvalRun(hooks, DIR, served.environment);
    assert.deepEqual(served.leaves, [
      {
        results: DIR,
        configuration: "with_skill",
        asset: "skills/x/SKILL.md",
      },
    ]);
  });

  // oracle: TestEvalRunCardFromAnotherModelIsMissing
  test("negative: a card with another requested model is missing, so the run is incomplete", async () => {
    const served = serve(
      currentTree(
        {},
        {
          "edge/claude.scorecard.json": cardOf("with_skill", "claude", "edge", {
            requestedModel: "claude-other",
          }),
        },
      ),
    );
    const run = await loadEvalRun(hooks, DIR, served.environment);
    assert.equal(run.Classification.Status, "incomplete");
    assert.match(run.Classification.Reason, /claude has 3 cards, want 4/);
    assert.match(
      run.Classification.Reason,
      /claude lane has missing cards: edge/,
    );
    assert.equal(run.ComparisonComplete, true);
    assert.equal(complete(run), false);
  });

  test("negative: a card of another configuration is missing, so the run is incomplete", async () => {
    const served = serve(
      currentTree(
        {},
        {
          "happy/codex.scorecard.json": cardOf("old_skill", "codex", "happy"),
        },
      ),
    );
    const run = await loadEvalRun(hooks, DIR, served.environment);
    assert.equal(run.Classification.Status, "incomplete");
    assert.match(run.Classification.Reason, /codex has 3 cards, want 4/);
    assert.equal(complete(run), false);
  });

  test("a card of another asset is missing too", async () => {
    const served = serve(
      currentTree(
        {},
        {
          "happy/codex.scorecard.json": cardOf("with_skill", "codex", "happy", {
            asset: "skills/y/SKILL.md",
          }),
        },
      ),
    );
    const run = await loadEvalRun(hooks, DIR, served.environment);
    assert.match(run.Classification.Reason, /codex has 3 cards, want 4/);
  });

  // oracle: TestEvalRunMissingCardIsIncomplete
  test("a card that is not there makes the run incomplete without an error", async () => {
    const served = serve(currentTree({}, {}, ["codex/adversarial"]));
    const run = await loadEvalRun(hooks, DIR, served.environment);
    assert.equal(run.Classification.Status, "incomplete");
    assert.match(run.Classification.Reason, /codex has 3 cards, want 4/);
    assert.equal(complete(run), false);
  });

  test("the classification counts the record's scenarios", async () => {
    const served = serve(
      currentTree({ scenarios: ["happy", "edge"] }, {}, [
        "claude/routing_boundary",
      ]),
    );
    const run = await loadEvalRun(hooks, DIR, served.environment);
    assert.equal(run.Classification.Status, "passing");
    assert.equal(run.Current[0]!.N, 2);
    assert.equal(complete(run), true);
  });

  test("negative: a card that cannot be read fails the load with the file named", async () => {
    const served = serve(
      currentTree({}, { "happy/claude.scorecard.json": "dir" }),
    );
    await assert.rejects(loadEvalRun(hooks, DIR, served.environment), {
      message: `load cards: ${join(DIR, "happy", "claude.scorecard.json")}: packet input happy/claude.scorecard.json is not a regular file`,
    });
  });

  // oracle: TestEvalRunNoCycleRecord
  test("negative: a missing record is reported before any card is read", async () => {
    const served = serve({
      "happy/claude.scorecard.json": cardOf("", "claude", "happy"),
    });
    await assert.rejects(
      loadEvalRun(hooks, DIR, served.environment),
      (error: Error) =>
        error.message === `no cycle.json in ${DIR}` &&
        error.cause === ErrNoCycleRecord,
    );
    assert.deepEqual(served.leaves, []);
  });

  // oracle: TestEvalRunRefusesMalformedRecords (empty providers through loadEvalRun)
  test("negative: an invalid record is reported before any card is read", async () => {
    const served = serve(currentTree({ providers: [] }));
    await assert.rejects(loadEvalRun(hooks, DIR, served.environment), {
      message: `${cycleFile}: providers: empty aggregate selection`,
    });
    assert.deepEqual(served.leaves, []);
  });
});

// ---- loadEvalRun, paired ----

describe("loadEvalRun for a paired run", () => {
  const load = (tree: Tree) => loadEvalRun(hooks, DIR, serve(tree).environment);
  const withControls = () => manifestOf(["with_skill", "old_skill"]);

  test("a run with every card of both configurations is complete", async () => {
    const run = await load(pairedTree(withControls()));
    assert.equal(run.Classification.Status, "passing");
    assert.deepEqual(
      run.Comparisons.map((c) => [c.Configuration, c.Provider, c.Complete]),
      PROVIDERS.map((p) => ["old_skill", p, true]),
    );
    assert.equal(run.ComparisonComplete, true);
    assert.equal(complete(run), true);
    assert.deepEqual(
      run.Current.map((lane) => lane.Provider),
      PROVIDERS,
    );
  });

  test("negative: a missing control card leaves the comparison incomplete", async () => {
    const run = await load(
      pairedTree(withControls(), pairedInput(), ["old_skill/edge/codex"]),
    );
    assert.equal(run.Classification.Status, "passing");
    assert.equal(run.ComparisonComplete, false);
    assert.equal(complete(run), false);
    assert.deepEqual(
      run.Comparisons.map((c) => c.Complete),
      [true, false],
    );
  });

  test("negative: a missing current card leaves the run incomplete", async () => {
    const run = await load(
      pairedTree(withControls(), pairedInput(), ["with_skill/edge/claude"]),
    );
    assert.equal(run.Classification.Status, "incomplete");
    assert.equal(complete(run), false);
  });

  test("a control the record does not name is not compared", async () => {
    const tree = pairedTree(
      manifestOf(["with_skill", "old_skill", "without_skill"]),
    );
    splitGrade(tree, "with_skill");
    splitGrade(tree, "old_skill");
    const run = await load(tree);
    assert.deepEqual(
      run.Comparisons.map((c) => c.Configuration),
      ["old_skill", "old_skill"],
    );
    assert.equal(complete(run), true);
    assert.equal(run.GradingMethod, "separate-provider-v1");
  });

  test("a named control omitting grading is rejected at parse time and an unread EffortMismatch refuses before reducers run", async () => {
    const missingTree = pairedTree(
      manifestOf(["with_skill", "old_skill", "without_skill"]),
    );
    missingTree["controls/old_skill/happy/codex.scorecard.json"] = cardOf(
      "old_skill",
      "codex",
      "happy",
      { grading: undefined },
    );
    const missingRun = await load(missingTree);
    assert.equal(missingRun.ComparisonComplete, false);
    assert.equal(missingRun.Comparisons[1]!.Complete, false);

    const tree = pairedTree(
      manifestOf(["with_skill", "old_skill", "without_skill"]),
    );
    let kindReads = 0;
    const countingHooks: EvalRunHooks = {
      ...hooks,
      kindForAsset() {
        kindReads++;
        return AssetKind.Skill;
      },
    };
    const base = serve(tree).environment;
    let readsAtLoadRun = 0;
    await assert.rejects(
      loadEvalRun(countingHooks, DIR, {
        ...base,
        async loadRun(...args) {
          const loaded = await base.loadRun(...args);
          readsAtLoadRun = kindReads;
          return {
            ...loaded,
            error: new EffortMismatch([
              {
                provider: "codex",
                role: "subject",
                baseline: "medium",
                candidate: "high",
              },
            ]),
          };
        },
      }),
      effortRefusal,
    );
    assert.equal(kindReads, readsAtLoadRun);
  });

  test("a complete control does not supply a method for a current run without scores", async () => {
    const tree = pairedTree(
      withControls(),
      pairedInput(),
      PROVIDERS.flatMap((p) => SCENARIOS.map((s) => `with_skill/${s}/${p}`)),
    );
    splitGrade(tree, "old_skill");
    const run = await load(tree);
    assert.equal(run.GradingMethod, undefined);
    assert.equal(run.ComparisonComplete, false);
  });

  test("a record that names the other control compares that one", async () => {
    const run = await load(
      pairedTree(manifestOf(["with_skill", "old_skill", "without_skill"]), {
        control: { configuration: "without_skill", digest: null },
      }),
    );
    assert.deepEqual(
      run.Comparisons.map((c) => c.Configuration),
      ["without_skill", "without_skill"],
    );
  });

  test("negative: a manifest that evaluated another asset is refused", async () => {
    await assert.rejects(
      load(pairedTree(manifestOf(["with_skill", "old_skill"], { asset: "y" }))),
      {
        message:
          "configurations.json evaluated skills/y/SKILL.md, but cycle.json names skills/x/SKILL.md",
      },
    );
  });

  test("negative: a manifest roster in another order than the record is refused", async () => {
    const reordered = manifestOf(["with_skill", "old_skill"], {
      providers: [...PROVIDERS].reverse().map((name) => ({
        name,
        requestedModel: `${name}-model`,
      })),
    });
    await assert.rejects(load(pairedTree(reordered)), {
      message:
        "configurations.json selected codex/codex-model, claude/claude-model, but cycle.json names claude/claude-model, codex/codex-model",
    });
  });

  test("negative: a manifest roster that differs only in provider names is refused", async () => {
    const renamed = manifestOf(["with_skill", "old_skill"], {
      providers: [
        { name: "codex", requestedModel: "claude-model" },
        { name: "claude", requestedModel: "codex-model" },
      ],
    });
    await assert.rejects(load(pairedTree(renamed)), {
      message:
        "configurations.json selected codex/claude-model, claude/codex-model, but cycle.json names claude/claude-model, codex/codex-model",
    });
  });

  test("negative: a manifest roster with another model than the record is refused", async () => {
    const other = manifestOf(["with_skill", "old_skill"], {
      providers: [
        { name: "claude", requestedModel: "claude-model" },
        { name: "codex", requestedModel: "codex-newer" },
      ],
    });
    await assert.rejects(load(pairedTree(other)), {
      message:
        "configurations.json selected claude/claude-model, codex/codex-newer, but cycle.json names claude/claude-model, codex/codex-model",
    });
  });

  test("negative: a manifest roster of another length than the record is refused", async () => {
    const record = {
      control: defaultControl,
      providers: [{ name: "claude", requestedModel: "claude-model" }],
    };
    await assert.rejects(
      load(pairedTree(manifestOf(["with_skill", "old_skill"]), record)),
      {
        message:
          "configurations.json selected claude/claude-model, codex/codex-model, but cycle.json names claude/claude-model",
      },
    );
  });

  test("negative: control characters in a refused roster are printed escaped", async () => {
    const tree = pairedTree(withControls(), {
      control: defaultControl,
      providers: [
        { name: "claude", requestedModel: "claude\nmodel" },
        { name: "codex", requestedModel: "codex-model" },
      ],
    });
    await assert.rejects(load(tree), (error: Error) => {
      assert.ok(
        error.message.endsWith(
          "but cycle.json names claude/claude\\nmodel, codex/codex-model",
        ),
        error.message,
      );
      return true;
    });
  });

  test("negative: a control the manifest does not list is refused", async () => {
    await assert.rejects(
      load(
        pairedTree(withControls(), {
          control: { configuration: "without_skill", digest: null },
        }),
      ),
      {
        message:
          "cycle.json control without_skill is not in configurations.json",
      },
    );
  });

  // oracle: TestEvalRunPairedWithoutManifestIsRefused
  test("negative: a paired record whose directory has no manifest is refused", async () => {
    await assert.rejects(load(currentTree(pairedInput())), {
      message: `cycle.json names an old_skill control, but ${DIR} has no configurations.json`,
    });
  });

  test("negative: a manifest that cannot be read fails the load", async () => {
    const tree = pairedTree(withControls());
    tree["configurations.json"] = Buffer.from("{");
    await assert.rejects(load(tree), (error: Error) => {
      assert.ok(
        error.message.startsWith("load paired run: configuration manifest: "),
        error.message,
      );
      return true;
    });
  });

  test("negative: a card that cannot be read fails the load with the configuration named", async () => {
    const tree = pairedTree(withControls());
    tree["controls/old_skill/edge/codex.scorecard.json"] = "dir";
    await assert.rejects(load(tree), (error: Error) => {
      assert.ok(
        error.message.startsWith("load paired run: old_skill: "),
        error.message,
      );
      return true;
    });
  });

  test("negative: binding refusals carry no load prefix and failed loads do", async () => {
    const prefix = "load paired run:";
    const unprefixed: [string, Tree][] = [
      ["no manifest", currentTree(pairedInput())],
      [
        "another asset",
        pairedTree(manifestOf(["with_skill", "old_skill"], { asset: "y" })),
      ],
      [
        "another roster",
        pairedTree(
          manifestOf(["with_skill", "old_skill"], {
            providers: [...PROVIDERS].reverse().map((name) => ({
              name,
              requestedModel: `${name}-model`,
            })),
          }),
        ),
      ],
      [
        "a control the manifest lacks",
        pairedTree(withControls(), {
          control: { configuration: "without_skill", digest: null },
        }),
      ],
    ];
    const unreadableManifest = pairedTree(withControls());
    unreadableManifest["configurations.json"] = Buffer.from("{");
    const unreadableCard = pairedTree(withControls());
    unreadableCard["controls/old_skill/edge/codex.scorecard.json"] = "dir";
    const prefixed: [string, Tree][] = [
      ["an unreadable manifest", unreadableManifest],
      ["an unreadable card", unreadableCard],
    ];
    for (const [name, tree] of unprefixed)
      await assert.rejects(load(tree), (error: Error) => {
        assert.ok(
          !error.message.startsWith(prefix),
          `${name}: ${error.message}`,
        );
        return true;
      });
    for (const [name, tree] of prefixed)
      await assert.rejects(load(tree), (error: Error) => {
        assert.ok(
          error.message.startsWith(prefix),
          `${name}: ${error.message}`,
        );
        return true;
      });
  });

  test("negative: an unreadable manifest fails the load even when the binding would also be refused", async () => {
    const tree = pairedTree(withControls(), {
      control: { configuration: "without_skill", digest: null },
    });
    tree["configurations.json"] = Buffer.from("{");
    await assert.rejects(load(tree), (error: Error) => {
      assert.ok(
        error.message.startsWith("load paired run: configuration manifest: "),
        error.message,
      );
      return true;
    });
  });

  test("the record selects the scenarios and providers a paired run reads", async () => {
    const only = [{ name: "codex", requestedModel: "codex-model" }];
    const run = await load(
      pairedTree(manifestOf(["with_skill", "old_skill"], { providers: only }), {
        control: defaultControl,
        providers: only,
        scenarios: ["edge", "happy"],
      }),
    );
    assert.deepEqual(
      run.Current.map((lane) => lane.Provider),
      ["codex"],
    );
    assert.equal(run.Current[0]!.N, 2);
    assert.equal(run.Comparisons.length, 1);
    assert.equal(complete(run), true);
  });

  /** Loads the paired run, then lets `adjust` change what the loader returned. */
  const adjusted = (
    adjust: (run: Awaited<ReturnType<typeof loadAggregateRun>>["run"]) => void,
  ): Promise<EvalRun> => {
    const base = serve(pairedTree(withControls())).environment;
    return loadEvalRun(hooks, DIR, {
      ...base,
      async loadRun(...args) {
        const result = await base.loadRun(...args);
        adjust(result.run);
        return result;
      },
    });
  };

  test("negative: control lanes that classify as incomplete leave the run incomplete even when every comparison is complete", async () => {
    const run = await adjusted((loaded) => {
      loaded.Controls.old_skill!.Lanes[0]!.Missing = ["happy"];
    });
    assert.equal(run.Classification.Status, "passing");
    assert.equal(
      run.Comparisons.every((c) => c.Complete),
      true,
    );
    assert.equal(run.ComparisonComplete, false);
    assert.equal(complete(run), false);
  });

  test("negative: an incomplete comparison leaves the run incomplete even when the control lanes classify", async () => {
    const run = await adjusted((loaded) => {
      loaded.Comparisons![1]!.Complete = false;
    });
    assert.equal(run.Classification.Status, "passing");
    assert.equal(run.Comparisons.length, 2);
    assert.equal(run.ComparisonComplete, false);
    assert.equal(complete(run), false);
  });

  test("negative: a provider without a comparison leaves the run incomplete", async () => {
    const run = await adjusted((loaded) => {
      loaded.Comparisons = loaded.Comparisons!.slice(1);
    });
    assert.equal(run.Comparisons.length, 1);
    assert.equal(run.Comparisons[0]!.Complete, true);
    assert.equal(run.ComparisonComplete, false);
    assert.equal(complete(run), false);
  });

  test("a run the aggregate load left without comparisons is incomplete", async () => {
    const run = await adjusted((loaded) => {
      loaded.Comparisons = null;
    });
    assert.deepEqual(run.Comparisons, []);
    assert.equal(complete(run), false);
  });
});

// ---- pairedControl ----

describe("pairedControl", () => {
  test("returns the control leaf the record names", async () => {
    const served = serve(pairedTree(manifestOf(["with_skill", "old_skill"])));
    const { run } = await served.environment.loadRun(
      hooks,
      DIR,
      SCENARIOS,
      PROVIDERS,
      true,
      true,
    );
    const control = pairedControl(DIR, record(pairedInput()), run);
    assert.equal(control, run.Controls.old_skill);
  });

  test("negative: a control named like an Object.prototype member is not inherited", async () => {
    const served = serve(pairedTree(manifestOf(["with_skill", "old_skill"])));
    const { run } = await served.environment.loadRun(
      hooks,
      DIR,
      SCENARIOS,
      PROVIDERS,
      true,
      true,
    );
    const odd = {
      ...record(pairedInput()),
      control: { configuration: "toString", digest: null },
    };
    assert.throws(() => pairedControl(DIR, odd, run), {
      message: "cycle.json control toString is not in configurations.json",
    });
  });
});

// ---- complete ----

describe("complete", () => {
  const run = (status: string, comparison: boolean): EvalRun => ({
    Dir: DIR,
    Record: record(),
    Current: [],
    Classification: { Status: status, Reason: "", RetestRecommended: false },
    Comparisons: [],
    ComparisonComplete: comparison,
  });

  test("a classified run with a complete comparison is complete, whatever its verdict", () => {
    for (const status of ["passing", "needs-revision", "provider-divergent"])
      assert.equal(complete(run(status, true)), true, status);
  });

  test("negative: an incomplete classification is not complete", () => {
    assert.equal(complete(run("incomplete", true)), false);
  });

  test("negative: an unclassified run is not complete", () => {
    assert.equal(complete(run("", true)), false);
  });

  test("negative: an incomplete comparison is not complete", () => {
    assert.equal(complete(run("passing", false)), false);
  });
});

// ---- assessCycleRun and evalRunFrom ----

const withControls = () => manifestOf(["with_skill", "old_skill"]);

/** The cells as [configuration, provider, scenario, disposition] rows. */
const rowsOf = (a: CycleRunAssessment) =>
  a.cells.map((c) => [c.configuration, c.provider, c.scenario, c.disposition]);

/** What `cells` lists for `configuration`: provider-outer, scenario-inner. */
const expectedRows = (configuration: string, disposition: string) =>
  PROVIDERS.flatMap((p) =>
    SCENARIOS.map((s) => [configuration, p, s, disposition]),
  );

const leafResult = (
  cards: Record<string, Record<string, unknown>>,
  excluded: Record<string, Record<string, unknown>>,
) =>
  ({
    leaf: { Lanes: [], Cards: cards, ExcludedCards: excluded },
    errors: [],
    error: null,
  }) as unknown as Awaited<ReturnType<typeof loadAggregateLeaf>>;

describe("assessCycleRun", () => {
  const assess = (
    tree: Tree,
    input: CycleRecordInput = {},
    environment: EvalRunEnvironment = serve(tree).environment,
  ) => assessCycleRun(hooks, DIR, record(input), environment);

  test("a current-only record yields a leaf source, no binding and with_skill cells in provider-then-scenario order", async () => {
    const rec = record();
    const a = await assessCycleRun(
      hooks,
      DIR,
      rec,
      serve(currentTree()).environment,
    );
    assert.equal(a.dir, DIR);
    assert.equal(a.record, rec);
    assert.equal(a.source.kind, "current-only");
    assert.equal(a.binding, null);
    assert.deepEqual(rowsOf(a), expectedRows("with_skill", "accepted"));
  });

  test("an excluded card is an excluded cell and an absent card a missing cell", async () => {
    const base = serve(currentTree()).environment;
    const card = {} as never;
    const a = await assess(
      currentTree(),
      {},
      {
        ...base,
        loadLeaf: async () =>
          leafResult(
            { claude: { happy: card, edge: card } },
            {
              claude: { edge: card, routing_boundary: card },
              codex: { happy: card },
            },
          ),
      },
    );
    const disposition = (provider: string, scenario: string) =>
      a.cells.find((c) => c.provider === provider && c.scenario === scenario)!
        .disposition;
    assert.equal(disposition("claude", "happy"), "accepted");
    // A card in both maps is accepted: excluded means excluded and not accepted.
    assert.equal(disposition("claude", "edge"), "accepted");
    assert.equal(disposition("claude", "routing_boundary"), "excluded");
    assert.equal(disposition("claude", "adversarial"), "missing");
    assert.equal(disposition("codex", "happy"), "excluded");
    assert.equal(disposition("codex", "edge"), "missing");
  });

  test("negative: a key the maps only inherit is a missing cell", async () => {
    const base = serve(currentTree()).environment;
    const a = await assessCycleRun(
      hooks,
      DIR,
      { ...record(), scenarios: ["toString"] },
      {
        ...base,
        loadLeaf: async () =>
          leafResult({ claude: {}, codex: {} }, { claude: {}, codex: {} }),
      },
    );
    assert.deepEqual(
      a.cells.map((c) => c.disposition),
      ["missing", "missing"],
    );
  });

  test("a paired record yields the run, the binding and the current cells then the control cells", async () => {
    const a = await assess(pairedTree(withControls()), pairedInput());
    assert.ok(a.source.kind === "paired");
    assert.ok(a.binding !== null && a.binding.ok);
    assert.equal(a.binding.control, a.source.run.Controls.old_skill);
    assert.deepEqual(rowsOf(a), [
      ...expectedRows("with_skill", "accepted"),
      ...expectedRows("old_skill", "accepted"),
    ]);
  });

  test("a paired run's cells follow each configuration's own cards", async () => {
    const a = await assess(
      pairedTree(withControls(), pairedInput(), [
        "with_skill/edge/claude",
        "old_skill/happy/codex",
      ]),
      pairedInput(),
    );
    const missing = a.cells.filter((c) => c.disposition !== "accepted");
    assert.deepEqual(
      missing.map((c) => [c.configuration, c.provider, c.scenario]),
      [
        ["with_skill", "claude", "edge"],
        ["old_skill", "codex", "happy"],
      ],
    );
  });

  test("negative: a refused binding keeps the source and makes every cell missing", async () => {
    const rec = record(pairedInput());
    const a = await assessCycleRun(
      hooks,
      DIR,
      rec,
      serve(currentTree(pairedInput())).environment,
    );
    assert.ok(a.source.kind === "paired");
    assert.ok(a.binding !== null && !a.binding.ok);
    let thrown: unknown;
    try {
      pairedControl(DIR, rec, a.source.run);
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown instanceof Error);
    assert.equal(a.binding.refusal.message, thrown.message);
    assert.equal(
      a.binding.refusal.message,
      `cycle.json names an old_skill control, but ${DIR} has no configurations.json`,
    );
    assert.deepEqual(rowsOf(a), [
      ...expectedRows("with_skill", "missing"),
      ...expectedRows("old_skill", "missing"),
    ]);
  });

  test("negative: a failed leaf load is an unread source with its prefix and no cells", async () => {
    const a = await assess(
      currentTree({}, { "happy/claude.scorecard.json": "dir" }),
    );
    assert.ok(a.source.kind === "unread");
    assert.equal(a.source.prefix, "load cards");
    assert.equal(
      a.source.error.message,
      `${join(DIR, "happy", "claude.scorecard.json")}: packet input happy/claude.scorecard.json is not a regular file`,
    );
    assert.equal(a.binding, null);
    assert.deepEqual(a.cells, []);
  });

  test("negative: a failed run load is an unread source with its prefix and no cells", async () => {
    const tree = pairedTree(withControls());
    tree["configurations.json"] = Buffer.from("{");
    const a = await assess(tree, pairedInput());
    assert.ok(a.source.kind === "unread");
    assert.equal(a.source.prefix, "load paired run");
    assert.match(a.source.error.message, /^configuration manifest: /);
    assert.equal(a.binding, null);
    assert.deepEqual(a.cells, []);
  });

  test("negative: a throwing loader rejects the assessment with its error", async () => {
    const sentinel = new Error("loader fell over");
    const base = serve(currentTree()).environment;
    const same = (error: unknown) => error === sentinel;
    await assert.rejects(
      assess(
        currentTree(),
        {},
        {
          ...base,
          loadLeaf: async () => {
            throw sentinel;
          },
        },
      ),
      same,
    );
    await assert.rejects(
      assess(pairedTree(withControls()), pairedInput(), {
        ...base,
        loadRun: async () => {
          throw sentinel;
        },
      }),
      same,
    );
  });

  test("a record without scenarios loads the leaf with an empty selection and the run with null", async () => {
    const calls: { leaf: unknown[][]; run: unknown[][] } = {
      leaf: [],
      run: [],
    };
    const base = serve(currentTree()).environment;
    const environment: EvalRunEnvironment = {
      ...base,
      loadLeaf(...args) {
        calls.leaf.push(args);
        return base.loadLeaf(...args);
      },
      loadRun(...args) {
        calls.run.push(args);
        return base.loadRun(...args);
      },
    };
    const bare = { ...record(), scenarios: null };
    await assessCycleRun(hooks, DIR, bare, environment);
    const models = { claude: "claude-model", codex: "codex-model" };
    const efforts = {
      claude: { subject: undefined, grader: undefined },
      codex: { subject: undefined, grader: undefined },
    };
    assert.deepEqual(calls.leaf, [
      [
        hooks,
        DIR,
        [],
        PROVIDERS,
        "skills/x/SKILL.md",
        "with_skill",
        models,
        null,
        "",
        true,
        models,
        efforts,
        { claude: "claude", codex: "codex" },
      ],
    ]);
    assert.deepEqual(calls.run, []);
    const paired = { ...bare, control: defaultControl };
    await assessCycleRun(hooks, DIR, paired, environment);
    assert.equal(calls.leaf.length, 1);
    assert.deepEqual(calls.run, [
      [hooks, DIR, null, PROVIDERS, true, true, undefined, paired],
    ]);
  });

  test("an assessment opens no root", async () => {
    const current = serve(currentTree());
    await assessCycleRun(hooks, DIR, record(), current.environment);
    const paired = serve(pairedTree(withControls()));
    await assessCycleRun(hooks, DIR, record(pairedInput()), paired.environment);
    assert.deepEqual(current.opened, []);
    assert.deepEqual(paired.opened, []);
  });
});

describe("evalRunFrom", () => {
  const built = async (tree: Tree, input: CycleRecordInput = {}) => {
    const assessment = await assessCycleRun(
      hooks,
      DIR,
      record(input),
      serve(tree).environment,
    );
    return {
      run: evalRunFrom(assessment),
      loaded: await loadEvalRun(hooks, DIR, serve(tree).environment),
    };
  };

  test("equals the run loadEvalRun builds for a complete current-only run", async () => {
    const { run, loaded } = await built(currentTree());
    assert.deepEqual(run, loaded);
    assert.equal(run.Classification.Status, "passing");
    assert.equal(complete(run), true);
  });

  test("equals the run loadEvalRun builds for a paired run with a missing control card", async () => {
    const { run, loaded } = await built(
      pairedTree(withControls(), pairedInput(), ["old_skill/edge/codex"]),
      pairedInput(),
    );
    assert.deepEqual(run, loaded);
    assert.equal(run.ComparisonComplete, false);
    assert.deepEqual(
      run.Comparisons.map((c) => c.Complete),
      [true, false],
    );
  });

  test("equals the run loadEvalRun builds for a paired run with an incomplete comparison", async () => {
    const { run, loaded } = await built(
      pairedTree(withControls(), pairedInput(), [
        "with_skill/edge/claude",
        "old_skill/happy/claude",
      ]),
      pairedInput(),
    );
    assert.deepEqual(run, loaded);
    assert.equal(run.Classification.Status, "incomplete");
    assert.equal(run.Comparisons.length, 2);
    assert.equal(run.Comparisons[0]!.Complete, false);
    assert.equal(complete(run), false);
  });

  test("negative: rethrows an unread leaf source as load cards with the error as cause", async () => {
    const assessment = await assessCycleRun(
      hooks,
      DIR,
      record(),
      serve(currentTree({}, { "happy/claude.scorecard.json": "dir" }))
        .environment,
    );
    assert.ok(assessment.source.kind === "unread");
    const error = assessment.source.error;
    assert.throws(
      () => evalRunFrom(assessment),
      (thrown: Error) =>
        thrown.message === `load cards: ${error.message}` &&
        thrown.cause === error,
    );
  });

  test("negative: rethrows an unread run source as load paired run with the error as cause", async () => {
    const tree = pairedTree(withControls());
    tree["configurations.json"] = Buffer.from("{");
    const assessment = await assessCycleRun(
      hooks,
      DIR,
      record(pairedInput()),
      serve(tree).environment,
    );
    assert.ok(assessment.source.kind === "unread");
    const error = assessment.source.error;
    assert.throws(
      () => evalRunFrom(assessment),
      (thrown: Error) =>
        thrown.message === `load paired run: ${error.message}` &&
        thrown.cause === error,
    );
  });

  test("negative: rethrows a refused binding unprefixed with the refusal's message", async () => {
    const assessment = await assessCycleRun(
      hooks,
      DIR,
      record(pairedInput()),
      serve(currentTree(pairedInput())).environment,
    );
    assert.throws(() => evalRunFrom(assessment), {
      message: `cycle.json names an old_skill control, but ${DIR} has no configurations.json`,
    });
  });
});

describe("loadEvalRun through the assessment", () => {
  test("opens the run directory once and loads once", async () => {
    const current = serve(currentTree());
    await loadEvalRun(hooks, DIR, current.environment);
    assert.deepEqual(current.opened, [DIR]);
    assert.equal(current.leaves.length, 1);

    const paired = serve(pairedTree(withControls()));
    let runs = 0;
    await loadEvalRun(hooks, DIR, {
      ...paired.environment,
      loadRun(...args) {
        runs++;
        return paired.environment.loadRun(...args);
      },
    });
    assert.deepEqual(paired.opened, [DIR]);
    assert.equal(runs, 1);
  });

  test("negative: a same-model cycle.json rejects separate-provider-v1 cards graded by a different model", async () => {
    const tree = currentTree({ scenarios: SCENARIOS });
    tree["happy/claude.scorecard.json"] = cardOf(
      "with_skill",
      "claude",
      "happy",
      {
        graderModel: "claude-sonnet-5-5",
        grading: gradingFor("claude", "claude-sonnet-5-5"),
      },
    );
    for (const s of SCENARIOS.slice(1)) {
      tree[`${s}/claude.scorecard.json`] = cardOf("with_skill", "claude", s, {
        grading: gradingFor("claude"),
      });
    }
    for (const s of SCENARIOS) {
      tree[`${s}/codex.scorecard.json`] = cardOf("with_skill", "codex", s, {
        grading: gradingFor("codex"),
      });
    }
    const run = await loadEvalRun(hooks, DIR, serve(tree).environment);
    assert.equal(complete(run), false);
    const claude = run.Current.find((l) => l.Provider === "claude")!;
    assert.equal(claude.N, 3);
    assert.deepEqual(claude.Missing, ["happy"]);
    assert.ok(
      claude.Diagnostics?.some((d) =>
        d.includes(
          'grader_model mismatch: got "claude-sonnet-5-5", want "claude-model"',
        ),
      ),
      JSON.stringify(claude.Diagnostics),
    );
  });

  test("negative: cycle.json effort parity rejects explicit-effort cards under unspecified cycle.json and records LaneEfforts on match", async () => {
    const legacyTree = currentTree({ scenarios: SCENARIOS });
    legacyTree["happy/codex.scorecard.json"] = cardOf(
      "with_skill",
      "codex",
      "happy",
      {
        grading: {
          method: "separate-provider-v1",
          subject: {
            provider: "codex",
            requested_model: "codex-model",
            effort: "high",
          },
          grader: {
            provider: "codex",
            requested_model: "codex-model",
            effort: "high",
          },
        },
      },
    );
    for (const s of SCENARIOS.slice(1)) {
      legacyTree[`${s}/codex.scorecard.json`] = cardOf(
        "with_skill",
        "codex",
        s,
        { grading: gradingFor("codex") },
      );
    }
    for (const s of SCENARIOS) {
      legacyTree[`${s}/claude.scorecard.json`] = cardOf(
        "with_skill",
        "claude",
        s,
        { grading: gradingFor("claude") },
      );
    }
    const mismatched = await loadEvalRun(
      hooks,
      DIR,
      serve(legacyTree).environment,
    );
    assert.equal(complete(mismatched), false);
    const codex = mismatched.Current.find((l) => l.Provider === "codex")!;
    assert.equal(codex.N, 3);
    assert.deepEqual(codex.Missing, ["happy"]);
    assert.ok(
      codex.Diagnostics?.some((d) =>
        d.includes(
          "effort mismatch: codex subject effort differs (baseline unspecified/default, candidate high); codex grader effort differs (baseline unspecified/default, candidate high)",
        ),
      ),
      JSON.stringify(codex.Diagnostics),
    );

    const matchedTree = currentTree({
      scenarios: SCENARIOS,
      providers: [
        { name: "claude", requestedModel: "claude-model", effort: "medium" },
        {
          name: "codex",
          requestedModel: "codex-model",
          effort: "medium",
          graderEffort: "high",
        },
      ],
    });
    for (const s of SCENARIOS) {
      matchedTree[`${s}/claude.scorecard.json`] = cardOf(
        "with_skill",
        "claude",
        s,
        {
          grading: {
            method: "separate-provider-v1",
            subject: {
              provider: "claude",
              requested_model: "claude-model",
              effort: "medium",
            },
            grader: {
              provider: "claude",
              requested_model: "claude-model",
              effort: "medium",
            },
          },
        },
      );
      matchedTree[`${s}/codex.scorecard.json`] = cardOf(
        "with_skill",
        "codex",
        s,
        {
          grading: {
            method: "separate-provider-v1",
            subject: {
              provider: "codex",
              requested_model: "codex-model",
              effort: "medium",
            },
            grader: {
              provider: "codex",
              requested_model: "codex-model",
              effort: "high",
            },
          },
        },
      );
    }
    const matched = await loadEvalRun(
      hooks,
      DIR,
      serve(matchedTree).environment,
    );
    assert.equal(complete(matched), true);
    assert.deepEqual(matched.LaneEfforts, {
      claude: { subject: "medium", grader: "medium" },
      codex: { subject: "medium", grader: "high" },
    });
  });
});
