import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { retainedRunReader } from "../cli/retained-reader.ts";
import { cycleRecordText } from "../compare/results-fixtures/runs.ts";
import { canonicalTmpdir } from "../compare/testing/tmp.ts";
import type { ExcludedScorecard } from "../runs/aggregate.ts";
import { validateConfigurationManifest } from "../runs/assessment.ts";
import type { ConfigurationComparison } from "../results/comparison.ts";
import type { Lane } from "../results/aggregate.ts";
import { marshalNormalizedScorecard } from "../results/scorecard.ts";
import type { Scorecard } from "../results/scorecard.ts";
import { testScorecard } from "../results/testing.ts";
import {
  loadAggregateRunForReport,
  type AggregateRun,
} from "../runs/configuration-reader.ts";
import type { RunLoaderEnvironment } from "../runs/configuration-reader.ts";
import { MaxEvidenceBytes } from "../runs/reader.ts";
import { committedTree, served, type CommittedTree } from "../runs/testing.ts";
import type { Root } from "../storage/root.ts";
import { memoryRoot, type Tree } from "../storage/testing.ts";
import {
  attachAssertionAdjudication,
  prepare,
  selectObservedConfiguration,
  type RunLoader,
} from "./prepare.ts";
import {
  emptyAggregateRun,
  type Configuration,
  type Data,
  type Observation,
} from "./types.ts";

const text = (buffer: Buffer) => buffer.toString("utf8");
const labels = (o: Observation) => (o.Materials ?? []).map((m) => m.Label);
const material = (o: Observation, label: string) =>
  (o.Materials ?? []).find((m) => m.Label === label);

/** Serves an in-memory tree with no manifest assessment, counting root closes. */
function plain(tree: Tree, closes: { count: number } = { count: 0 }) {
  const environment: RunLoaderEnvironment = {
    checkRoot: () => {},
    openRoot: async () =>
      memoryRoot(tree, () => {
        closes.count++;
      }),
    validateManifest: async () => {},
  };
  return environment;
}

const run = (
  environment: RunLoaderEnvironment,
  scenarios: string[] | null = null,
  providers: string[] | null = null,
  explicitScenarios = false,
  explicitProviders = false,
  loadRun?: RunLoader,
) =>
  prepare(
    retainedRunReader,
    "committed",
    scenarios,
    providers,
    explicitScenarios,
    explicitProviders,
    environment,
    loadRun,
  );

const card = (scenario: string, over: Partial<Scorecard> = {}) =>
  marshalNormalizedScorecard(
    testScorecard({ provider: "codex", scenario, ...over }),
  );

/** A run without a manifest: two scenarios, one provider, historical packets. */
function legacyTree(
  over: Partial<Scorecard> = {},
  extra: Record<string, string | Buffer> = {},
): CommittedTree {
  const tree: CommittedTree = {};
  for (const s of ["edge", "happy"]) {
    tree[`${s}/codex.scorecard.json`] = card(s, over);
    tree[`${s}/codex.stdout`] = Buffer.from(`raw ${s}`);
    tree[`packets/${s}/prompt.md`] = Buffer.from("historical prompt");
    tree[`packets/${s}/evals/skills/x.md`] = Buffer.from("historical scenario");
  }
  for (const [name, data] of Object.entries(extra))
    tree[name] = Buffer.from(data);
  return tree;
}

const legacy = (
  tree: CommittedTree,
  closes?: { count: number },
  explicit = true,
) =>
  run(
    plain(tree, closes),
    explicit ? ["edge", "happy"] : null,
    explicit ? ["codex"] : null,
    explicit,
    explicit,
  );

const only = <T>(items: readonly T[] | null): T => {
  assert.equal(items?.length, 1);
  return items![0]!;
};

// ---- a committed manifest run ----

const pinned = () => committedTree("pinned-manifest");
const manifestRun = (
  tree: CommittedTree,
  loadRun?: RunLoader,
  scenarios: string[] | null = null,
  providers: string[] | null = null,
  explicitScenarios = false,
  explicitProviders = false,
) =>
  run(
    served(tree),
    scenarios,
    providers,
    explicitScenarios,
    explicitProviders,
    loadRun,
  );

test("the pinned manifest run is complete with two configurations and the manifest coverage", async () => {
  const d = await manifestRun(pinned());
  assert.equal(d.Complete, true);
  assert.equal(d.Diagnostics, null);
  assert.equal(d.Coverage, "manifest-selected matrix");
  assert.equal(d.Results, "committed");
  assert.deepEqual(
    d.Configurations!.map((c) => c.Name),
    ["with_skill", "without_skill"],
  );
  for (const c of d.Configurations!) {
    assert.deepEqual(
      c.Observations!.map((o) => `${o.Scenario}/${o.Provider}`),
      ["happy/codex", "edge/codex"],
    );
    assert.equal(c.Leaf.Lanes.length, 1);
  }
  assert.equal(d.Previous, null);
});

test("a mixed retained run keeps accepted observations and leaves the score reductions absent", async () => {
  const tree = pinned();
  const path = "happy/codex.scorecard.json";
  const grade = JSON.parse(tree[path]!.toString());
  grade.grading = {
    method: "separate-provider-v1",
    subject: { provider: "codex", requested_model: grade.requested_model },
    grader: { provider: "codex", requested_model: grade.requested_model },
  };
  tree[path] = Buffer.from(JSON.stringify(grade));

  const d = await manifestRun(tree);
  assert.equal(d.Complete, false);
  assert.deepEqual(d.Diagnostics, [
    "incompatible grading methods: separate-provider-v1 and self-graded-v1",
  ]);
  assert.equal(d.Run.Comparisons, null);
  assert.deepEqual(
    d.Configurations!.map((c) => c.Leaf.Lanes),
    [[], []],
  );
  const observations = d.Configurations!.flatMap((c) => c.Observations!);
  assert.equal(observations.length, 4);
  assert.ok(observations.every((o) => o.Card !== null && !o.Excluded));
  assert.deepEqual(observations[0]!.Card!.grading, grade.grading);
  assert.ok(material(observations[0]!, "Raw stdout")?.Available);
});

test("a manifest observation captures stdout, stderr, the prompt, the bank and the fixture, in that order", async () => {
  const d = await manifestRun(pinned());
  const o = d.Configurations![0]!.Observations![0]!;
  assert.deepEqual(labels(o), [
    "Raw stdout",
    "Stderr",
    "Captured prompt",
    "Captured bank",
    "Captured fixture",
  ]);
  assert.deepEqual(
    o.Materials!.map((m) => m.Path),
    [
      "happy/codex.stdout",
      "happy/codex.stderr",
      "packets/happy/prompt.md",
      "packets/happy/_eval/bank.md",
      "packets/happy/_eval/context.json",
    ],
  );
  assert.deepEqual(
    o.Materials!.map((m) => m.Available),
    [true, false, true, true, true],
  );
  assert.equal(o.RequestedModel, "codex-model");
  assert.equal(o.FeedbackKey, '["happy","with_skill","codex","codex-model"]');
  const control = d.Configurations![1]!.Observations![0]!;
  assert.equal(
    control.FeedbackKey,
    '["happy","without_skill","codex","codex-model"]',
  );
  assert.equal(
    control.Materials![0]!.Path,
    "controls/without_skill/happy/codex.stdout",
  );
});

test("negative: an absent stderr file is recorded unavailable but is not a diagnostic", async () => {
  const d = await manifestRun(pinned());
  const stderr = material(d.Configurations![0]!.Observations![0]!, "Stderr")!;
  assert.equal(stderr.Available, false);
  assert.match(text(stderr.Text), /^unavailable: /);
  assert.equal(d.Complete, true);
  assert.equal(d.Diagnostics, null);
});

// oracle: TestPrepareMarksMissingAndFailedEvidenceIncomplete (missing stdout)
test("negative: a missing raw stdout file makes the report incomplete and the material unavailable", async () => {
  const tree = pinned();
  delete tree["happy/codex.stdout"];
  const d = await manifestRun(tree);
  assert.equal(d.Complete, false);
  assert.equal(d.Diagnostics!.length, 1);
  assert.match(d.Diagnostics![0]!, /^happy\/codex\.stdout: /);
  const stdout = material(
    d.Configurations![0]!.Observations![0]!,
    "Raw stdout",
  )!;
  assert.equal(stdout.Available, false);
  assert.match(text(stdout.Text), /^unavailable: /);
  assert.equal(
    material(d.Configurations![1]!.Observations![0]!, "Raw stdout")!.Available,
    true,
  );
});

test("negative: a broken failure sidecar makes the report incomplete and is shown as a launch failure", async () => {
  const tree = pinned();
  tree["happy/codex.failure.json"] = Buffer.from("{broken");
  const d = await manifestRun(tree);
  assert.equal(d.Complete, false);
  assert.deepEqual(d.Diagnostics, [
    "happy/codex.failure.json: execution failure sidecar observed",
  ]);
  const o = d.Configurations![0]!.Observations![0]!;
  assert.deepEqual(labels(o), [
    "Raw stdout",
    "Stderr",
    "Launch failure",
    "Captured prompt",
    "Captured bank",
    "Captured fixture",
  ]);
  const sidecar = material(o, "Launch failure")!;
  assert.equal(text(sidecar.Text), "{broken");
  assert.equal(sidecar.Available, true);
});

// oracle: TestPrepareMarksMissingAndFailedEvidenceIncomplete (launch failure)
test("negative: a failure sidecar that is valid JSON still makes the report incomplete", async () => {
  const tree = pinned();
  tree["happy/codex.failure.json"] = Buffer.from('{"error":"boom"}');
  const d = await manifestRun(tree);
  assert.equal(d.Complete, false);
  assert.deepEqual(d.Diagnostics, [
    "happy/codex.failure.json: execution failure sidecar observed",
  ]);
});

test("negative: an optional file that exists but cannot be read is a diagnostic", async () => {
  // A directory where the stderr file belongs is not a regular file.
  const tree: Tree = { ...pinned(), "happy/codex.stderr": "dir" };
  const d = await run(
    {
      checkRoot: () => {},
      openRoot: async () => memoryRoot(tree),
      validateManifest: served(pinned()).validateManifest,
    },
    null,
    null,
    false,
    false,
  );
  assert.equal(d.Complete, false);
  assert.equal(d.Diagnostics!.length, 1);
  assert.match(d.Diagnostics![0]!, /^happy\/codex\.stderr: /);
  const stderr = material(d.Configurations![0]!.Observations![0]!, "Stderr")!;
  assert.equal(stderr.Available, false);
});

test("negative: an invalid manifest stops before card loading and leaves no configurations", async () => {
  const tree = pinned();
  tree["configurations.json"] = Buffer.from("{");
  const d = await manifestRun(tree);
  assert.equal(d.Run.CardLoadingStarted, false);
  assert.equal(d.Run.Manifest, null);
  assert.equal(d.Complete, false);
  assert.equal(d.Configurations, null);
  assert.equal(d.Diagnostics!.length, 1);
  assert.match(d.Diagnostics![0]!, /^configuration manifest: /);
  assert.equal(d.Coverage, "selected matrix");
});

test("negative: a manifest file that cannot be read for another reason is refused with the manifest prefix", async () => {
  const d = await run({
    checkRoot: () => {},
    openRoot: async () => memoryRoot({ "configurations.json": "dir" }),
    validateManifest: async () => {},
  });
  assert.equal(d.Complete, false);
  assert.equal(d.Diagnostics!.length, 1);
  assert.match(d.Diagnostics![0]!, /^configuration manifest: /);
  assert.equal(d.Configurations, null);
  assert.equal(d.Run.CardLoadingStarted, false);
});

test("negative: a refused path check or root open is one diagnostic and an empty run", async () => {
  const refused = await run({
    checkRoot: () => {
      throw new Error("results path is a link");
    },
    openRoot: async () => memoryRoot({}),
    validateManifest: async () => {},
  });
  assert.deepEqual(refused.Diagnostics, ["results path is a link"]);
  assert.equal(refused.Complete, false);
  assert.deepEqual(refused.Run, emptyAggregateRun());
  const unopened = await run({
    checkRoot: () => {},
    openRoot: async () => {
      throw new Error("open failed");
    },
    validateManifest: async () => {},
  });
  assert.deepEqual(unopened.Diagnostics, ["open failed"]);
  assert.equal(unopened.Complete, false);
});

test("negative: prepare closes the root it opened after a complete run and after an early return", async () => {
  const closes = { count: 0 };
  // The stub loader opens no root, so the count is the preparation's own.
  const stub: RunLoader = async () => {
    const r = emptyAggregateRun();
    r.Scenarios = ["edge"];
    r.Providers = ["codex"];
    r.CardLoadingStarted = true;
    return { run: r, errors: [], error: null };
  };
  await run(plain(legacyTree(), closes), ["edge"], ["codex"], true, true, stub);
  assert.equal(closes.count, 1);
  await run(plain({}, closes));
  assert.equal(closes.count, 2);
});

// ---- runs without a manifest ----

// oracle: TestPrepareLegacyCoverageAndHistoricalFallback (explicit selected matrix)
test("a legacy run with explicit selections is complete when the historical bank exists", async () => {
  const d = await legacy(legacyTree());
  assert.equal(d.Coverage, "selected matrix");
  assert.equal(d.Complete, true);
  assert.equal(d.Diagnostics, null);
  assert.equal(d.Run.Manifest, null);
  const config = only(d.Configurations);
  assert.equal(config.Name, "with_skill");
  const o = config.Observations![0]!;
  assert.equal(o.Scenario, "edge");
  assert.deepEqual(labels(o), [
    "Raw stdout",
    "Stderr",
    "Captured prompt",
    "Captured scenario bank",
  ]);
  assert.equal(
    material(o, "Captured scenario bank")!.Path,
    "packets/edge/evals/skills/x.md",
  );
  assert.equal(
    text(material(o, "Captured scenario bank")!.Text),
    "historical scenario",
  );
  assert.equal(o.FeedbackKey, '["edge","with_skill","codex","codex-model"]');
});

// oracle: TestPrepareLegacyCoverageAndHistoricalFallback (inferred coverage)
test("a legacy run with no explicit selection infers the matrix, sorted, and is incomplete", async () => {
  const d = await legacy(legacyTree(), undefined, false);
  assert.equal(
    d.Coverage,
    "inferred observed coverage; intended matrix unavailable",
  );
  assert.equal(d.Complete, false);
  assert.deepEqual(d.Run.Scenarios, ["edge", "happy"]);
  assert.deepEqual(d.Run.Providers, ["codex"]);
  assert.deepEqual(
    only(d.Configurations).Observations!.map((o) => o.Scenario),
    ["edge", "happy"],
  );
  assert.equal(d.Diagnostics, null);
});

test("a current-only cycle run takes its intended matrix from cycle.json", async () => {
  const d = await legacy(
    legacyTree(
      {},
      {
        "cycle.json": cycleRecordText({
          providers: [{ name: "codex", requestedModel: "codex-model" }],
          scenarios: ["happy", "edge"],
        }),
      },
    ),
    undefined,
    false,
  );
  assert.equal(d.Coverage, "selected matrix");
  assert.equal(d.Complete, true);
  assert.equal(d.Diagnostics, null);
  // The record's order wins over the sorted order inference would give.
  assert.deepEqual(d.Run.Scenarios, ["happy", "edge"]);
  assert.deepEqual(d.Run.Providers, ["codex"]);
});

test("negative: a cycle.json lane with no card makes the cycle run incomplete", async () => {
  const d = await legacy(
    legacyTree(
      {},
      {
        "cycle.json": cycleRecordText({
          providers: [
            { name: "claude", requestedModel: "claude-model" },
            { name: "codex", requestedModel: "codex-model" },
          ],
          scenarios: ["edge", "happy"],
        }),
      },
    ),
    undefined,
    false,
  );
  assert.equal(d.Coverage, "selected matrix");
  assert.equal(d.Complete, false);
  assert.deepEqual(d.Run.Providers, ["claude", "codex"]);
});

test("negative: explicit scenarios and providers do not infer the matrix", async () => {
  const d = await legacy(legacyTree());
  assert.notEqual(
    d.Coverage,
    "inferred observed coverage; intended matrix unavailable",
  );
  assert.equal(d.Complete, true);
});

test("one explicit list keeps its names and only the other list is inferred", async () => {
  const d = await run(plain(legacyTree()), ["happy"], null, true, false);
  assert.equal(
    d.Coverage,
    "inferred observed coverage; intended matrix unavailable",
  );
  assert.equal(d.Complete, false);
  assert.deepEqual(d.Run.Scenarios, ["happy"]);
  assert.deepEqual(d.Run.Providers, ["codex"]);
  const other = await run(plain(legacyTree()), null, ["codex"], false, true);
  assert.deepEqual(other.Run.Scenarios, ["edge", "happy"]);
  assert.deepEqual(other.Run.Providers, ["codex"]);
});

test("a card that fails discovery parsing adds its diagnostic and still contributes its names", async () => {
  const tree = legacyTree();
  tree["happy/codex.scorecard.json"] = Buffer.from("{not json");
  const d = await legacy(tree, undefined, false);
  assert.ok(
    d.Diagnostics!.some((m) => m.startsWith("happy/codex.scorecard.json: ")),
  );
  assert.deepEqual(d.Run.Scenarios, ["edge", "happy"]);
  assert.equal(d.Complete, false);
});

test("a root with no cards has no discoverable matrix", async () => {
  const d = await legacy({}, undefined, false);
  assert.deepEqual(d.Diagnostics, ["no discoverable scorecard matrix"]);
  assert.equal(d.Complete, false);
  assert.equal(d.Configurations, null);
  assert.equal(d.Run.CardLoadingStarted, false);
  const explicit = await run(plain({}), [], [], true, true);
  assert.deepEqual(explicit.Diagnostics, ["no discoverable scorecard matrix"]);
});

test("negative: a legacy asset that is not a skill target has no historical bank", async () => {
  const d = await legacy(legacyTree({ asset: "other/x/SKILL.md" }));
  assert.equal(d.Complete, false);
  assert.deepEqual(d.Diagnostics, [
    'historical scenario material unavailable for asset "other/x/SKILL.md"',
    'historical scenario material unavailable for asset "other/x/SKILL.md"',
  ]);
  for (const o of only(d.Configurations).Observations!)
    assert.deepEqual(labels(o), ["Raw stdout", "Stderr", "Captured prompt"]);
});

test("negative: an asset that is not the canonical skill path has no historical bank even when its skill name is safe", async () => {
  const d = await legacy(legacyTree({ asset: "x/SKILL.md" }));
  assert.equal(d.Complete, false);
  assert.deepEqual(d.Diagnostics, [
    'historical scenario material unavailable for asset "x/SKILL.md"',
    'historical scenario material unavailable for asset "x/SKILL.md"',
  ]);
  for (const o of only(d.Configurations).Observations!)
    assert.deepEqual(labels(o), ["Raw stdout", "Stderr", "Captured prompt"]);
});

test("negative: a skill name that is not a single safe directory has no historical bank", async () => {
  const d = await legacy(legacyTree({ asset: "skills/a/b/SKILL.md" }));
  assert.equal(d.Complete, false);
  assert.equal(
    d.Diagnostics![0],
    'historical scenario material unavailable for asset "skills/a/b/SKILL.md"',
  );
});

// oracle: TestPrepareLegacyCoverageAndHistoricalFallback (historical bank fallback)
test("the historical bank falls back to the dot-claude path and records the fallback path", async () => {
  const tree = legacyTree();
  for (const s of ["edge", "happy"]) {
    delete tree[`packets/${s}/evals/skills/x.md`];
    tree[`packets/${s}/.claude/evals/skills/x.md`] = Buffer.from("claude copy");
  }
  const d = await legacy(tree);
  assert.equal(d.Complete, true);
  const bank = material(
    only(d.Configurations).Observations![0]!,
    "Captured scenario bank",
  )!;
  assert.equal(bank.Path, "packets/edge/.claude/evals/skills/x.md");
  assert.equal(text(bank.Text), "claude copy");
});

test("negative: a missing historical bank is a required material", async () => {
  const tree = legacyTree();
  for (const s of ["edge", "happy"])
    delete tree[`packets/${s}/evals/skills/x.md`];
  const d = await legacy(tree);
  assert.equal(d.Complete, false);
  assert.match(
    d.Diagnostics![0]!,
    /^packets\/edge\/\.claude\/evals\/skills\/x\.md: /,
  );
  const bank = material(
    only(d.Configurations).Observations![0]!,
    "Captured scenario bank",
  )!;
  assert.equal(bank.Available, false);
});

test("negative: an observation with no card has no asset identity to find a historical bank", async () => {
  const tree = legacyTree();
  delete tree["edge/codex.scorecard.json"];
  const d = await legacy(tree);
  assert.equal(d.Complete, false);
  assert.ok(
    d.Diagnostics!.includes(
      "edge/codex: historical scenario material unavailable without valid asset identity",
    ),
  );
  const edge = only(d.Configurations).Observations![0]!;
  assert.equal(edge.Card, null);
  assert.deepEqual(labels(edge), ["Raw stdout", "Stderr", "Captured prompt"]);
});

test("sub-scenario coverage cells come from the packet prompt of each configuration", async () => {
  const tree = legacyTree(
    {},
    {
      "packets/happy/prompt.md":
        "Sub-scenarios under this heading:\n- s1: lead\n- s2: more\n",
    },
  );
  tree["happy/codex.scorecard.json"] = card("happy", {
    assertions: [{ id: "s1-a", text: "t", passed: true, evidence: '"e"' }],
  });
  const d = await legacy(tree);
  assert.deepEqual(only(d.Configurations).SubScenarioCoverage, {
    codex: "happy 1/2",
  });
  const none = await legacy(legacyTree());
  assert.equal(only(none.Configurations).SubScenarioCoverage, null);
});

test("sub-scenario coverage counts explicit ids from the packet's pinned bank", async () => {
  const tree = legacyTree(
    {},
    {
      "packets/happy/prompt.md":
        "Pinned scenario bank: _eval/bank.md\n\nSub-scenarios under this heading:\n- s1: one\n- s2: two\n",
      "packets/happy/_eval/bank.md":
        "## happy\n\n### one\n\nAssertions:\n\n- **DOCS-B1:** a\n\n### two\n\nAssertions:\n\n- **DOCS-X1:** b\n",
    },
  );
  tree["happy/codex.scorecard.json"] = card("happy", {
    assertions: ["DOCS-B1", "DOCS-X1"].map((id) => ({
      id,
      text: "t",
      passed: true,
      evidence: '"e"',
    })),
  });
  const d = await legacy(tree);
  assert.deepEqual(only(d.Configurations).SubScenarioCoverage, {
    codex: "happy 2/2",
  });
});

const coverageBound = 1 << 20;

/** `head` (ASCII) followed by filler on a later line, `size` bytes in all. */
const sizedTo = (head: string, size: number) =>
  Buffer.concat([
    Buffer.from(head),
    Buffer.alloc(size - Buffer.byteLength(head), 0x78),
  ]);

const assertionsOf = (...ids: string[]): Partial<Scorecard> => ({
  assertions: ids.map((id) => ({
    id,
    text: "t",
    passed: true,
    evidence: '"e"',
  })),
});

const pinnedBankPrompt =
  "Pinned scenario bank: _eval/bank.md\n\nSub-scenarios under this heading:\n- s1: one\n- s2: two\n";
const pinnedBank =
  "## happy\n\n### one\n\nAssertions:\n\n- **DOCS-B1:** a\n\n### two\n\nAssertions:\n\n- **DOCS-X1:** b\n";

test("a prompt of exactly the bound is read and one byte over is not", async () => {
  const head = "Sub-scenarios under this heading:\n- s1: one\n";
  const build = (size: number) => {
    const tree = legacyTree(assertionsOf("s1-a"), {
      "packets/edge/prompt.md": head,
    });
    tree["packets/happy/prompt.md"] = sizedTo(head, size);
    return tree;
  };
  const at = await legacy(build(coverageBound));
  assert.deepEqual(only(at.Configurations).SubScenarioCoverage, {
    codex: "edge 1/1  happy 1/1",
  });
  const over = await legacy(build(coverageBound + 1));
  assert.deepEqual(only(over.Configurations).SubScenarioCoverage, {
    codex: "edge 1/1",
  });
});

test("negative: an oversize pinned bank counts prefixes only", async () => {
  const build = (size: number) => {
    const tree = legacyTree(assertionsOf("DOCS-B1", "DOCS-X1", "s1-a"), {
      "packets/happy/prompt.md": pinnedBankPrompt,
    });
    tree["packets/happy/_eval/bank.md"] = sizedTo(pinnedBank, size);
    return tree;
  };
  const at = await legacy(build(coverageBound));
  assert.deepEqual(only(at.Configurations).SubScenarioCoverage, {
    codex: "happy 2/2",
  });
  const over = await legacy(build(coverageBound + 1));
  assert.deepEqual(only(over.Configurations).SubScenarioCoverage, {
    codex: "happy 1/2",
  });
});

test("negative: a pinned bank path that leaves the packet folder declares nothing", async () => {
  for (const [path, file] of [
    ["../bank.md", "packets/bank.md"],
    ["../../bank.md", "bank.md"],
  ] as const) {
    const tree = legacyTree(assertionsOf("DOCS-B1", "DOCS-X1"), {
      "packets/happy/prompt.md": pinnedBankPrompt.replace(
        "_eval/bank.md",
        path,
      ),
      [file]: pinnedBank,
    });
    const d = await legacy(tree);
    assert.deepEqual(
      only(d.Configurations).SubScenarioCoverage,
      { codex: "happy 0/2" },
      path,
    );
  }
});

test("negative: an unreadable prompt gives that scenario no cell", async () => {
  const head = "Sub-scenarios under this heading:\n- s1: one\n";
  const tree: Tree = {
    ...legacyTree(assertionsOf("s1-a"), { "packets/edge/prompt.md": head }),
    "packets/happy/prompt.md": "dir",
  };
  const d = await run(plain(tree), ["edge", "happy"], ["codex"], true, true);
  assert.deepEqual(only(d.Configurations).SubScenarioCoverage, {
    codex: "edge 1/1",
  });
});

test("the coverage keys follow the run's provider order", async () => {
  const tree = legacyTree(
    {},
    {
      "packets/happy/prompt.md":
        "Sub-scenarios under this heading:\n- s1: one\n- s2: two\n",
    },
  );
  tree["happy/claude.scorecard.json"] = card("happy", {
    provider: "claude",
    ...assertionsOf("s1-a"),
  });
  tree["happy/codex.scorecard.json"] = card(
    "happy",
    assertionsOf("s1-a", "s2-a"),
  );
  const cells: Record<string, string> = {
    claude: "happy 1/2",
    codex: "happy 2/2",
  };
  for (const providers of [
    ["claude", "codex"],
    ["codex", "claude"],
    ["codex", "copilot", "claude"],
  ] as const) {
    const d = await run(plain(tree), ["happy"], [...providers], true, true);
    const coverage = only(d.Configurations).SubScenarioCoverage!;
    const expected = providers.filter((p) => p !== "copilot");
    assert.deepEqual(Object.keys(coverage), expected, providers.join());
    for (const p of expected)
      assert.equal(coverage[p], cells[p], `${providers.join()} ${p}`);
  }
});

// ---- the run's own results ----

/** Loads for real, then lets the caller adjust the loaded run. */
function adjusted(change: (run: AggregateRun) => void): RunLoader {
  return async (...args) => {
    const loaded = await (
      await import("../runs/configuration-reader.ts")
    ).loadAggregateRunForReport(...args);
    change(loaded.run);
    return loaded;
  };
}

const lane = (over: Partial<Lane> = {}): Lane => ({
  Provider: "codex",
  RequestedModel: "",
  ReportedModels: null,
  N: 2,
  Overall: 5,
  MinScenario: 5,
  Verdict: "passing",
  ByCriterion: {},
  ScenarioOveralls: null,
  Recommendations: null,
  TopFixes: null,
  Missing: null,
  Diagnostics: null,
  Assertions: { Passed: 0, Total: 0 },
  ScenarioAssertions: null,
  AdjudicatedAssertions: { Passed: 0, Total: 0 },
  DurationMS: { N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n },
  Tokens: { N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n },
  ...over,
});

const laneFaults: [string, Partial<Lane>][] = [
  ["a lane with a missing scenario", { Missing: ["edge"] }],
  [
    "a lane with a diagnostic",
    { Diagnostics: ["happy/codex.scorecard.json: bad"] },
  ],
  ["a lane whose verdict is an error", { Verdict: "error" }],
];

for (const [name, change] of laneFaults)
  test(`negative: ${name} makes the report incomplete`, async () => {
    const d = await legacy2((r) => {
      r.Current.Lanes = [lane(change)];
    });
    assert.equal(d.Complete, false);
  });

test("negative: a passing lane keeps the report complete", async () => {
  const d = await legacy2((r) => {
    r.Current.Lanes = [lane()];
  });
  assert.equal(d.Complete, true);
});

test("negative: an incomplete configuration comparison makes the report incomplete", async () => {
  const comparison = { Complete: false } as unknown as ConfigurationComparison;
  const d = await legacy2((r) => {
    r.Comparisons = [comparison];
  });
  assert.equal(d.Complete, false);
  const complete = await legacy2((r) => {
    r.Comparisons = [{ ...comparison, Complete: true }];
  });
  assert.equal(complete.Complete, true);
});

function legacy2(change: (run: AggregateRun) => void) {
  return run(
    plain(legacyTree()),
    ["edge", "happy"],
    ["codex"],
    true,
    true,
    adjusted(change),
  );
}

test("the requested model comes from the card, then the lane, then the manifest provider", async () => {
  const cardOnly = await legacy2(() => {});
  assert.equal(
    only(cardOnly.Configurations).Observations![0]!.RequestedModel,
    "codex-model",
  );
  const laneWins = await legacy2((r) => {
    r.Current.Lanes = [lane({ RequestedModel: "lane-model" })];
  });
  assert.equal(
    only(laneWins.Configurations).Observations![0]!.RequestedModel,
    "lane-model",
  );
  const blankLane = await legacy2((r) => {
    r.Current.Lanes = [lane({ RequestedModel: "" })];
  });
  assert.equal(
    only(blankLane.Configurations).Observations![0]!.RequestedModel,
    "codex-model",
  );
  const otherLane = await legacy2((r) => {
    r.Current.Lanes = [lane({ Provider: "claude", RequestedModel: "other" })];
  });
  assert.equal(
    only(otherLane.Configurations).Observations![0]!.RequestedModel,
    "codex-model",
  );
  const manifest = await manifestRun(
    pinned(),
    adjusted((r) => {
      r.Current.Lanes = [lane({ RequestedModel: "lane-model" })];
      r.Manifest!.providers![0]!.requestedModel = "manifest-model";
    }),
  );
  for (const c of manifest.Configurations!)
    for (const o of c.Observations!)
      assert.equal(o.RequestedModel, "manifest-model");
});

test("the feedback key escapes HTML characters as Go's encoder does", async () => {
  const d = await legacy2((r) => {
    r.Current.Lanes = [lane({ RequestedModel: "a<b>&c" })];
  });
  assert.equal(
    only(d.Configurations).Observations![0]!.FeedbackKey,
    '["edge","with_skill","codex","a\\u003cb\\u003e\\u0026c"]',
  );
});

// ---- crafted runs: observed cards, excluded cards, manifest records ----

const binding = {
  rubric_sha256: "r",
  inputs_sha256: "i",
  case_sha256: "c",
  transcript_sha256: "t",
  bank_sha256: "b",
};

const transcript = (artifacts: unknown[] | null) =>
  JSON.stringify({
    inputs_sha256: "i",
    version: 1,
    provider: "codex",
    requested_model: "codex-model",
    configuration: "with_skill",
    asset: "skills/x/SKILL.md",
    scenario: "happy",
    case_sha256: "c",
    bank_sha256: "b",
    turns: [
      {
        user: "u",
        assistant: "a",
        raw_output: "r",
        duration_ms: 1,
        artifacts,
      },
    ],
  });

const artifact = (file: string, path: string, present: boolean | null) => ({
  file,
  source: "s",
  path,
  assertion_id: "a",
  present,
  bytes: 1,
  sha256: "x",
  matches: present,
});

/** Serves a crafted run built from one card and the given files. */
function crafted(
  cardOver: Partial<Scorecard>,
  files: Record<string, string>,
  build: (run: AggregateRun, card: Scorecard) => void = () => {},
) {
  const c = testScorecard({
    provider: "codex",
    scenario: "happy",
    observation: binding,
    configuration: "with_skill",
    ...cardOver,
  });
  const tree: Tree = {};
  for (const [name, data] of Object.entries(files))
    tree[name] = Buffer.from(data);
  const loadRun: RunLoader = async () => {
    const r = emptyAggregateRun();
    r.Scenarios = ["happy"];
    r.Providers = ["codex"];
    r.CardLoadingStarted = true;
    r.Current = {
      Lanes: [],
      Cards: { codex: { happy: c } },
      ExcludedCards: {},
    };
    build(r, c);
    return { run: r, errors: [], error: null };
  };
  return run(plain(tree), ["happy"], ["codex"], true, true, loadRun);
}

const observedFiles = (artifacts: unknown[] | null = null) => ({
  "happy/codex.stdout": "out",
  "happy/codex.review.json": "review",
  "happy/codex.transcript.json": transcript(artifacts),
  "happy/art.txt": "artifact bytes",
  "happy/codex.prompt.txt": "grader prompt",
  "happy/observation.bank.md": "bank",
  "happy/observation.case.json": "case",
  "happy/observation.inputs.json": "inputs",
});

test("an observed card captures its review, transcript, preserved artifacts, grader prompt, bank, case and inputs in order", async () => {
  const d = await crafted(
    {},
    observedFiles([
      artifact("art.txt", "out/a.txt", true),
      artifact("gone.txt", "out/g.txt", false),
      artifact("unknown.txt", "out/u.txt", null),
    ]),
  );
  assert.equal(d.Complete, true);
  assert.equal(d.Diagnostics, null);
  const o = only(d.Configurations).Observations![0]!;
  assert.deepEqual(labels(o), [
    "Raw stdout",
    "Stderr",
    "Semantic review",
    "Observed subject transcript",
    "Preserved artifact out/a.txt",
    "Observed grader prompt",
    "Captured scenario bank",
    "Observed case",
    "Observed inputs",
  ]);
  assert.equal(
    text(material(o, "Preserved artifact out/a.txt")!.Text),
    "artifact bytes",
  );
  assert.equal(o.FeedbackKey, '["happy","with_skill","codex","codex-model"]');
});

test("negative: only a present artifact is captured from the transcript", async () => {
  const d = await crafted(
    {},
    observedFiles([
      artifact("gone.txt", "out/g.txt", false),
      artifact("unknown.txt", "out/u.txt", null),
    ]),
  );
  assert.equal(d.Complete, true);
  const o = only(d.Configurations).Observations![0]!;
  assert.equal(
    labels(o).some((l) => l.startsWith("Preserved artifact")),
    false,
  );
});

test("negative: a preserved artifact that cannot be read is a required material", async () => {
  const files: Record<string, string> = observedFiles([
    artifact("art.txt", "out/a.txt", true),
  ]);
  delete files["happy/art.txt"];
  const d = await crafted({}, files);
  assert.equal(d.Complete, false);
  assert.match(d.Diagnostics![0]!, /^happy\/art\.txt: /);
  const o = only(d.Configurations).Observations![0]!;
  assert.equal(material(o, "Preserved artifact out/a.txt")!.Available, false);
});

test("a transcript that does not decode contributes no artifacts and no diagnostic", async () => {
  const files = {
    ...observedFiles(),
    "happy/codex.transcript.json": "{not json",
  };
  const d = await crafted({}, files);
  assert.equal(d.Complete, true);
  const o = only(d.Configurations).Observations![0]!;
  assert.equal(material(o, "Observed subject transcript")!.Available, true);
  assert.equal(labels(o).length, 8);
});

test("negative: a missing observed transcript is required and yields no artifacts", async () => {
  const files: Record<string, string> = observedFiles([
    artifact("art.txt", "out/a.txt", true),
  ]);
  delete files["happy/codex.transcript.json"];
  const d = await crafted({}, files);
  assert.equal(d.Complete, false);
  assert.match(d.Diagnostics![0]!, /^happy\/codex\.transcript\.json: /);
  assert.equal(
    labels(only(d.Configurations).Observations![0]!).some((l) =>
      l.startsWith("Preserved artifact"),
    ),
    false,
  );
});

test("a missing semantic review is optional but a missing grader prompt is required", async () => {
  const files: Record<string, string> = observedFiles();
  delete files["happy/codex.review.json"];
  const optional = await crafted({}, files);
  assert.equal(optional.Complete, true);
  assert.equal(
    material(
      only(optional.Configurations).Observations![0]!,
      "Semantic review",
    )!.Available,
    false,
  );
  delete files["happy/codex.prompt.txt"];
  const required = await crafted({}, files);
  assert.equal(required.Complete, false);
  assert.match(required.Diagnostics![0]!, /^happy\/codex\.prompt\.txt: /);
});

test("a manifest-less observed card names its configuration section and feedback key", async () => {
  const d = await crafted({ configuration: "old_skill" }, observedFiles());
  const config = only(d.Configurations);
  assert.equal(config.Name, "old_skill");
  assert.equal(
    only(config.Observations).FeedbackKey,
    '["happy","old_skill","codex","codex-model"]',
  );
});

// oracle: TestSelectObservedConfigurationKeepsFirstSectionAndRejectsMix
test("negative: two different observed configurations in one section refuse the second observation", async () => {
  const config = { Name: "with_skill" } as Configuration;
  const selected = { name: "" };
  selectObservedConfiguration(config, selected, "old_skill", "happy", "codex");
  assert.equal(config.Name, "old_skill");
  selectObservedConfiguration(config, selected, "old_skill", "edge", "codex");
  assert.throws(
    () =>
      selectObservedConfiguration(
        config,
        selected,
        "new_skill",
        "edge",
        "claude",
      ),
    {
      message:
        "edge/claude: mixed observed configurations: new_skill excluded from the old_skill section",
    },
  );
  assert.equal(config.Name, "old_skill");
});

test("negative: a refused mixed observation is dropped from the section with a diagnostic", async () => {
  const first = testScorecard({
    provider: "codex",
    scenario: "happy",
    observation: binding,
    configuration: "old_skill",
  });
  const second = testScorecard({
    provider: "codex",
    scenario: "edge",
    observation: binding,
    configuration: "new_skill",
  });
  const tree: Tree = {};
  for (const [name, data] of Object.entries({
    ...observedFiles(),
    "edge/codex.stdout": "out",
  }))
    tree[name] = Buffer.from(data);
  const d = await run(
    plain(tree),
    ["happy", "edge"],
    ["codex"],
    true,
    true,
    async () => {
      const r = emptyAggregateRun();
      r.Scenarios = ["happy", "edge"];
      r.Providers = ["codex"];
      r.CardLoadingStarted = true;
      r.Current = {
        Lanes: [],
        Cards: { codex: { happy: first, edge: second } },
        ExcludedCards: {},
      };
      return { run: r, errors: [], error: null };
    },
  );
  assert.equal(d.Complete, false);
  assert.deepEqual(d.Diagnostics, [
    "edge/codex: mixed observed configurations: new_skill excluded from the old_skill section",
  ]);
  assert.deepEqual(
    only(d.Configurations).Observations!.map((o) => o.Scenario),
    ["happy"],
  );
});

test("an excluded card is shown with its semantic status and its adjudication", async () => {
  const d = await crafted({}, observedFiles(), (r, c) => {
    r.Current.Cards = {};
    r.Current.ExcludedCards = {
      codex: {
        happy: {
          Card: c,
          Diagnostic: "semantic review failed",
          Adjudication: null,
          AdjudicationDiagnostic: "",
        },
      },
    };
  });
  const o = only(only(d.Configurations).Observations);
  assert.equal(o.Excluded, true);
  assert.equal(o.SemanticStatus, "semantic review failed");
  assert.equal(o.AdjudicationStatus, "adjudication receipt unavailable");
  assert.equal(o.Card!.scenario, "happy");
});

const excludedWith = (
  card: Scorecard,
  over: Partial<ExcludedScorecard> = {},
): ExcludedScorecard => ({
  Card: card,
  Diagnostic: "",
  Adjudication: null,
  AdjudicationDiagnostic: "",
  ...over,
});

const blankObservation = (card: Scorecard): Observation => ({
  Adjudication: null,
  AdjudicationStatus: "",
  AdjudicatedAssertions: { Passed: 0, Total: 0 },
  AdjudicatedRows: null,
  Excluded: true,
  SemanticStatus: "",
  Scenario: "happy",
  Provider: "codex",
  RequestedModel: "",
  FeedbackKey: "",
  PreviousStatus: "",
  PreviousCard: null,
  PreviousCriteria: null,
  Card: card,
  Materials: null,
});

const receipt = (assertions: { id: string; passed: boolean | null }[]) => ({
  version: 1,
  scorecardSha256: "",
  graderPromptSha256: "",
  graderStdoutSha256: "",
  sourceReviewSha256: "",
  reviewer: "r",
  reviewerKind: "human",
  independent: true,
  summary: "s",
  assertions: assertions.map((a) => ({
    ...a,
    reason: `reason ${a.id}`,
    evidence: '"proof"',
  })),
});

// oracle: TestAttachAssertionAdjudicationMarksMissingReceiptAndPreservesDiagnostics
test("an adjudication without a receipt keeps the loader's reason or reports the receipt unavailable", () => {
  const c = testScorecard();
  const reason = blankObservation(c);
  attachAssertionAdjudication(
    reason,
    excludedWith(c, { AdjudicationDiagnostic: "receipt invalid" }),
  );
  assert.equal(reason.AdjudicationStatus, "receipt invalid");
  assert.equal(reason.Adjudication, null);
  const none = blankObservation(c);
  attachAssertionAdjudication(none, excludedWith(c));
  assert.equal(none.AdjudicationStatus, "adjudication receipt unavailable");
  assert.equal(none.AdjudicatedRows, null);
});

// oracle: TestAttachAssertionAdjudicationKeepsRawCardAndSeparateRows (separate rows and counts)
test("an adjudication receipt becomes rows with the original and final result and the counts", () => {
  const c = testScorecard({
    assertions: [
      { id: "a", text: "first", passed: false, evidence: '"e"' },
      { id: "b", text: "second", passed: true, evidence: '"e"' },
    ],
  });
  const o = blankObservation(c);
  attachAssertionAdjudication(
    o,
    excludedWith(c, {
      Adjudication: receipt([
        { id: "a", passed: true },
        { id: "b", passed: false },
        { id: "zz", passed: true },
      ]),
    }),
  );
  assert.equal(o.AdjudicationStatus, "");
  assert.deepEqual(o.AdjudicatedRows, [
    {
      ID: "a",
      Text: "first",
      OriginalPassed: false,
      FinalPassed: true,
      Reason: "reason a",
      Evidence: "proof",
    },
    {
      ID: "b",
      Text: "second",
      OriginalPassed: true,
      FinalPassed: false,
      Reason: "reason b",
      Evidence: "proof",
    },
    {
      ID: "zz",
      Text: "",
      OriginalPassed: false,
      FinalPassed: true,
      Reason: "reason zz",
      Evidence: "proof",
    },
  ]);
  assert.deepEqual(o.AdjudicatedAssertions, { Passed: 2, Total: 3 });
});

// ---- manifest records ----

test("negative: a captured packet that cannot be decoded is reported and its inputs are skipped", async () => {
  const d = await manifestRun(
    pinned(),
    adjusted((r) => {
      r.Manifest!.configurations![0]!.packets!.set(
        "happy",
        Buffer.from('{"identity":'),
      );
    }),
  );
  assert.equal(d.Complete, false);
  assert.equal(d.Diagnostics!.length, 1);
  assert.match(d.Diagnostics![0]!, /^configuration packet with_skill\/happy: /);
  const o = d.Configurations![0]!.Observations![0]!;
  assert.deepEqual(labels(o), ["Raw stdout", "Stderr", "Captured prompt"]);
  assert.equal(d.Configurations![1]!.Observations!.length, 2);
});

test("a missing packet payload is the empty packet and captures only the prompt", async () => {
  const d = await manifestRun(
    pinned(),
    adjusted((r) => {
      r.Manifest!.configurations![0]!.packets!.delete("happy");
    }),
  );
  assert.equal(d.Complete, true);
  assert.deepEqual(labels(d.Configurations![0]!.Observations![0]!), [
    "Raw stdout",
    "Stderr",
    "Captured prompt",
  ]);
});

test("a run stopped by the loader before card loading returns early with its error", async () => {
  const stopped: RunLoader = async () => ({
    run: emptyAggregateRun(),
    errors: [new Error("empty aggregate selection")],
    error: new Error("empty aggregate selection"),
  });
  const d = await run(
    plain(legacyTree()),
    ["edge"],
    ["codex"],
    true,
    true,
    stopped,
  );
  assert.deepEqual(d.Diagnostics, ["empty aggregate selection"]);
  assert.equal(d.Complete, false);
  assert.equal(d.Configurations, null);
  const partial: RunLoader = async () => {
    const r = emptyAggregateRun();
    r.Scenarios = ["edge"];
    r.Providers = ["codex"];
    r.CardLoadingStarted = true;
    return {
      run: r,
      errors: [new Error("read error")],
      error: new Error("read error"),
    };
  };
  const after = await run(
    plain(legacyTree()),
    ["edge"],
    ["codex"],
    true,
    true,
    partial,
  );
  assert.deepEqual(after.Diagnostics, [
    "read error",
    "edge/codex: historical scenario material unavailable without valid asset identity",
  ]);
  assert.equal(only(after.Configurations).Observations!.length, 1);
});

test("the data a finished preparation returns matches the model's collections", async () => {
  const d: Data = await legacy(legacyTree());
  assert.equal(d.Previous, null);
  assert.deepEqual(only(d.Configurations).Leaf.Lanes.length, 1);
  assert.equal(only(d.Configurations).Observations!.length, 2);
});

// ---- selections and leaves ----

test("negative: an unreadable failure sidecar is a diagnostic and an unavailable launch failure", async () => {
  const tree: Tree = { ...pinned(), "happy/codex.failure.json": "dir" };
  const d = await run(
    {
      checkRoot: () => {},
      openRoot: async () => memoryRoot(tree),
      validateManifest: served(pinned()).validateManifest,
    },
    null,
    null,
    false,
    false,
  );
  assert.equal(d.Complete, false);
  assert.deepEqual(d.Diagnostics, [
    "happy/codex.failure.json: execution failure sidecar observed",
  ]);
  const sidecar = material(
    d.Configurations![0]!.Observations![0]!,
    "Launch failure",
  )!;
  assert.equal(sidecar.Available, false);
  assert.match(text(sidecar.Text), /^unavailable: /);
});

test("negative: an explicit list keeps names that have no card when the other list is inferred", async () => {
  const scenarios = await run(
    plain(legacyTree()),
    ["happy", "ghost"],
    null,
    true,
    false,
  );
  assert.deepEqual(scenarios.Run.Scenarios, ["happy", "ghost"]);
  assert.deepEqual(scenarios.Run.Providers, ["codex"]);
  const providers = await run(
    plain(legacyTree()),
    null,
    ["codex", "ghost"],
    false,
    true,
  );
  assert.deepEqual(providers.Run.Scenarios, ["edge", "happy"]);
  assert.deepEqual(providers.Run.Providers, ["codex", "ghost"]);
});

test("negative: an explicitly empty provider list leaves no matrix to report", async () => {
  const d = await run(plain(legacyTree()), ["happy"], [], true, true);
  assert.deepEqual(d.Diagnostics, ["no discoverable scorecard matrix"]);
  assert.equal(d.Configurations, null);
  const scenarios = await run(plain(legacyTree()), [], ["codex"], true, true);
  assert.deepEqual(scenarios.Diagnostics, ["no discoverable scorecard matrix"]);
});

test("negative: a manifest that cannot be read never reaches the run loader", async () => {
  let calls = 0;
  const loader: RunLoader = async () => {
    calls++;
    const r = emptyAggregateRun();
    r.CardLoadingStarted = true;
    return { run: r, errors: [], error: null };
  };
  const d = await run(
    {
      checkRoot: () => {},
      openRoot: async () => memoryRoot({ "configurations.json": "dir" }),
      validateManifest: async () => {},
    },
    null,
    null,
    false,
    false,
    loader,
  );
  assert.equal(calls, 0);
  assert.match(d.Diagnostics![0]!, /^configuration manifest: /);
});

test("each configuration reads its own leaf and a control the run lacks reads an empty one", async () => {
  const d = await manifestRun(pinned());
  const [current, control] = d.Configurations!;
  assert.equal(current!.Leaf, d.Run.Current);
  assert.equal(control!.Leaf, d.Run.Controls["without_skill"]);
  assert.notEqual(control!.Leaf, d.Run.Current);
  assert.equal(
    control!.Observations![0]!.Card,
    d.Run.Controls["without_skill"]!.Cards["codex"]!["happy"],
  );
  const missing = await manifestRun(
    pinned(),
    adjusted((r) => {
      delete r.Controls["without_skill"];
    }),
  );
  const empty = missing.Configurations![1]!;
  assert.deepEqual(empty.Leaf, { Lanes: [], Cards: {}, ExcludedCards: {} });
  assert.equal(empty.Observations![0]!.Card, null);
});

// ---- the prepared run and the shared loader ----

// oracle: TestPrepareUsesConfiguredReaderForLegacyRun
test("an inferred legacy run is the run the shared report loader returns", async () => {
  const d = await legacy(legacyTree(), undefined, false);
  assert.equal(
    d.Coverage,
    "inferred observed coverage; intended matrix unavailable",
  );
  const o = only(d.Configurations).Observations![0]!;
  assert.notEqual(o.Card, null);
  assert.equal(o.RequestedModel, "codex-model");
  assert.ok(o.Materials!.length >= 3);
  const shared = await loadAggregateRunForReport(
    retainedRunReader,
    "committed",
    ["edge", "happy"],
    ["codex"],
    false,
    false,
    plain(legacyTree()),
  );
  assert.equal(shared.error, null);
  assert.deepEqual(d.Run, shared.run);
});

/** The pinned run with the happy card of both configurations removed. */
function withoutHappyCards(): CommittedTree {
  const tree = pinned();
  delete tree["happy/codex.scorecard.json"];
  delete tree["controls/without_skill/happy/codex.scorecard.json"];
  return tree;
}

// oracle: TestPrepareManifestSelectionMatchesSharedRunModel
test("a manifest run with a missing card is the run the shared report loader returns", async () => {
  const tree = withoutHappyCards();
  const d = await manifestRun(tree);
  assert.equal(d.Complete, false);
  assert.equal(d.Coverage, "manifest-selected matrix");
  const shared = await loadAggregateRunForReport(
    retainedRunReader,
    "committed",
    null,
    null,
    false,
    false,
    served(tree),
  );
  assert.deepEqual(d.Run, shared.run);
});

// oracle: TestFeedbackKeyUsesManifestModelWhenCardIsMissing
test("negative: an observation whose card is missing takes its feedback model from the manifest", async () => {
  const d = await manifestRun(withoutHappyCards());
  assert.equal(d.Configurations!.length, 2);
  for (const config of d.Configurations!) {
    const o = config.Observations!.find((x) => x.Scenario === "happy")!;
    assert.equal(o.Card, null);
    assert.equal(o.RequestedModel, "codex-model");
    assert.deepEqual(JSON.parse(o.FeedbackKey), [
      "happy",
      config.Name,
      "codex",
      "codex-model",
    ]);
  }
});

// oracle: TestPrepareRetainsPartialEvidenceWhenScorecardIsUnreadable
test("negative: an unreadable scorecard leaves the observation without a card but keeps its stdout", async () => {
  const tree: Tree = { ...legacyTree(), "happy/codex.scorecard.json": "dir" };
  const d = await run(plain(tree), ["edge", "happy"], ["codex"], true, true);
  assert.equal(d.Complete, false);
  const happy = only(d.Configurations).Observations!.find(
    (o) => o.Scenario === "happy",
  )!;
  assert.equal(happy.Card, null);
  assert.equal(text(material(happy, "Raw stdout")!.Text), "raw happy");
});

// oracle: TestSubScenarioIDsFromRootUsesConfigurationRootedBoundedRead
test("a control's sub-scenario ids come from the prompt under its own configuration root", async () => {
  const tree: Tree = {
    ...pinned(),
    "controls/without_skill/packets/happy/prompt.md": Buffer.from(
      "Sub-scenarios under this heading:\n- s0: first\n- s1: second\n",
    ),
  };
  const d = await run(plain(tree));
  const [current, control] = d.Configurations!;
  assert.equal(control!.Name, "without_skill");
  assert.deepEqual(control!.SubScenarioCoverage, { codex: "happy 0/2" });
  assert.equal(current!.SubScenarioCoverage, null);
});

test("a control's pinned bank is read under its own configuration root", async () => {
  const withCard = (tree: Tree, file: string, ids: string[]) => {
    const body = JSON.parse(text(tree[file] as Buffer));
    body.assertions = assertionsOf(...ids).assertions;
    tree[file] = Buffer.from(JSON.stringify(body));
  };
  const tree: Tree = {
    ...pinned(),
    "controls/without_skill/packets/happy/prompt.md":
      Buffer.from(pinnedBankPrompt),
    "controls/without_skill/packets/happy/_eval/bank.md":
      Buffer.from(pinnedBank),
  };
  // The control's card carries the ids its own bank declares; the current
  // configuration's card carries none of them, so counting the wrong leaf's
  // cards would change the control's cell.
  withCard(tree, "controls/without_skill/happy/codex.scorecard.json", [
    "DOCS-B1",
    "DOCS-X1",
  ]);
  withCard(tree, "happy/codex.scorecard.json", ["unrelated"]);
  const d = await run(plain(tree));
  const [current, control] = d.Configurations!;
  assert.equal(control!.Name, "without_skill");
  assert.deepEqual(control!.SubScenarioCoverage, { codex: "happy 2/2" });
  assert.equal(current!.SubScenarioCoverage, null);
});

// oracle: TestPrepareDoesNotHideLaterConfigurationErrorAfterMissingPacketInput
test("negative: a tolerated missing packet input does not hide a later unsafe configuration root", async (t) => {
  // The assessment reads an empty run root, so every input of the with_skill
  // packet is missing before the control's root is checked. One scenario
  // keeps the host reads few. The run root itself must be a safe
  // configuration root, so it may not inherit a linked ancestor from the
  // temporary directory (/var on macOS).
  const empty = await mkdtemp(join(canonicalTmpdir(), "report-prepare-"));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const tree = pinned();
  const manifest = JSON.parse(tree["configurations.json"]!.toString("utf8"));
  manifest.scenarios = ["happy"];
  for (const c of manifest.configurations) delete c.packets.edge;
  manifest.configurations.at(-1).root = "../escape";
  tree["configurations.json"] = Buffer.from(JSON.stringify(manifest));
  const d = await run({
    checkRoot: () => {},
    openRoot: async () => memoryRoot(tree),
    validateManifest: (hooks, _results, m, allowMissingInputs) =>
      validateConfigurationManifest(hooks, empty, m, allowMissingInputs),
  });
  assert.equal(d.Run.Manifest, null);
  assert.equal(d.Run.CardLoadingStarted, false);
  assert.equal(d.Diagnostics!.length, 1);
  assert.match(
    d.Diagnostics![0]!,
    /invalid, duplicate, or unsafe configuration root/,
  );
});

// oracle: TestAttachAssertionAdjudicationKeepsRawCardAndSeparateRows (raw card kept)
test("negative: an adjudication leaves the raw card and the exclusion untouched", () => {
  const c = testScorecard({
    assertions: [
      { id: "A1", text: "assertion", passed: true, evidence: '"e"' },
    ],
  });
  const before = structuredClone(c);
  const o = blankObservation(c);
  attachAssertionAdjudication(
    o,
    excludedWith(c, { Adjudication: receipt([{ id: "A1", passed: false }]) }),
  );
  assert.equal(o.Card, c);
  assert.deepEqual(c, before);
  assert.equal(o.Excluded, true);
  assert.deepEqual(o.AdjudicatedAssertions, { Passed: 0, Total: 1 });
  assert.equal(o.AdjudicatedRows!.length, 1);
  assert.equal(o.AdjudicatedRows![0]!.OriginalPassed, true);
  assert.equal(o.AdjudicatedRows![0]!.FinalPassed, false);
});

// ---- the manifest read, its bound and the legacy decision ----

/**
 * Serves an in-memory tree and counts each `open` of a file by its slash path.
 * A file absent from its directory listing is refused before any open, so it
 * is never counted. The counter is shared by every root the environment opens.
 */
function counting(tree: Tree) {
  const opens = new Map<string, number>();
  const wrap = (inner: Root): Root => ({
    open: async (name, flags) => {
      const file = await inner.open(name, flags);
      const key = name.replaceAll("\\", "/");
      opens.set(key, (opens.get(key) ?? 0) + 1);
      return file;
    },
    lstat: (name) => inner.lstat(name),
    stat: (name) => inner.stat(name),
    readDir: (name, options) => inner.readDir(name, options),
    readlink: (name) => inner.readlink(name),
    close: () => inner.close(),
  });
  const environment: RunLoaderEnvironment = {
    checkRoot: () => {},
    openRoot: async () => wrap(memoryRoot(tree)),
    validateManifest: async () => {},
  };
  return { opens, environment };
}

const oversizeManifestError = `configuration manifest: read configurations.json: input exceeds ${MaxEvidenceBytes}-byte limit`;

test("negative: an oversize manifest never reaches the run loader", async () => {
  const tree: Tree = {
    "configurations.json": Buffer.alloc(MaxEvidenceBytes + 1),
  };
  const environment = plain(tree);
  let calls = 0;
  const loader: RunLoader = async () => {
    calls++;
    const r = emptyAggregateRun();
    r.CardLoadingStarted = true;
    return { run: r, errors: [], error: null };
  };
  const d = await run(environment, null, null, false, false, loader);
  assert.equal(calls, 0);
  assert.deepEqual(d.Diagnostics, [oversizeManifestError]);
  assert.equal(d.Complete, false);
  assert.deepEqual(d.Run, emptyAggregateRun());
  assert.equal(d.Configurations, null);
  const shared = await loadAggregateRunForReport(
    retainedRunReader,
    "committed",
    null,
    null,
    false,
    false,
    environment,
  );
  assert.deepEqual(d.Diagnostics, [shared.error!.message]);
});

// Whatever the fixture yields: this documents that cycle.json handling is the
// reader's own, today two opens when the file leaves a list unset.
test("an unset list with no manifest reads cycle.json as today (count pinned)", async () => {
  const named = counting(
    legacyTree(
      {},
      {
        "cycle.json": cycleRecordText({
          providers: [{ name: "codex", requestedModel: "codex-model" }],
          scenarios: ["happy", "edge"],
        }),
      },
    ),
  );
  const both = await run(named.environment);
  assert.equal(both.Coverage, "selected matrix");
  assert.equal(named.opens.get("cycle.json"), 1);
  const unset = counting(
    legacyTree(
      {},
      {
        "cycle.json": cycleRecordText({
          providers: [{ name: "codex", requestedModel: "codex-model" }],
          scenarios: [],
        }),
      },
    ),
  );
  const one = await run(unset.environment);
  assert.equal(
    one.Coverage,
    "inferred observed coverage; intended matrix unavailable",
  );
  assert.equal(unset.opens.get("cycle.json"), 2);
});

test("an absent manifest is the legacy run and a present one is the manifest run", async () => {
  const absent = await legacy(legacyTree(), undefined, false);
  assert.equal(absent.Run.Manifest, null);
  assert.equal(
    absent.Coverage,
    "inferred observed coverage; intended matrix unavailable",
  );
  const present = await manifestRun(pinned());
  assert.notEqual(present.Run.Manifest, null);
  assert.equal(present.Coverage, "manifest-selected matrix");
});

// ---- one read of the manifest ----

/**
 * Like `counting`, but a path in `later` serves its second version on every
 * open after its first. A memory tree cannot be rewritten in place, so a
 * second tree holds the second versions. Every root the environment opens is
 * wrapped, and one count map is shared by `prepare`'s root and the loader's.
 */
function rewriting(tree: CommittedTree, later: Tree) {
  const opens = new Map<string, number>();
  const second = memoryRoot(later);
  const wrap = (inner: Root): Root => ({
    open: async (name, flags) => {
      const key = name.replaceAll("\\", "/");
      const before = opens.get(key) ?? 0;
      opens.set(key, before + 1);
      const from = before > 0 && key in later ? second : inner;
      return from.open(name, flags);
    },
    lstat: (name) => inner.lstat(name),
    stat: (name) => inner.stat(name),
    readDir: (name, options) => inner.readDir(name, options),
    readlink: (name) => inner.readlink(name),
    close: () => inner.close(),
  });
  const environment: RunLoaderEnvironment = {
    ...served(tree),
    openRoot: async () => wrap(memoryRoot(tree)),
  };
  return { opens, environment };
}

test("a manifest run opens configurations.json once", async () => {
  const counted = rewriting(pinned(), {});
  const d = await run(counted.environment);
  assert.equal(d.Complete, true);
  assert.equal(d.Diagnostics, null);
  assert.notEqual(d.Run.Manifest, null);
  assert.equal(counted.opens.get("configurations.json"), 1);
});

test("a manifest replaced after the first read is read once", async () => {
  const tree = pinned();
  const counted = rewriting(tree, { "configurations.json": Buffer.from("{") });
  const d = await run(counted.environment);
  assert.equal(d.Diagnostics, null);
  assert.equal(d.Complete, true);
  assert.equal(counted.opens.get("configurations.json"), 1);
  const shared = await loadAggregateRunForReport(
    retainedRunReader,
    "committed",
    null,
    null,
    false,
    false,
    served(tree),
  );
  assert.equal(shared.error, null);
  assert.deepEqual(d.Run, shared.run);
});

test("the run loader receives the manifest read result", async () => {
  const seen: unknown[] = [];
  const recording: RunLoader = async (...args) => {
    seen.push(args[7]);
    return loadAggregateRunForReport(...args);
  };
  const tree = pinned();
  await manifestRun(tree, recording);
  assert.deepEqual(seen, [
    { kind: "manifest", bytes: tree["configurations.json"] },
  ]);
  // A run with no manifest is decided here, not by counting opens.
  seen.length = 0;
  await run(
    plain(legacyTree()),
    ["edge", "happy"],
    ["codex"],
    true,
    true,
    recording,
  );
  assert.deepEqual(seen, [{ kind: "legacy" }]);
});
