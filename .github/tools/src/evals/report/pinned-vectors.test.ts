import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { retainedRunReader } from "../cli/retained-reader.ts";
import { Criteria, marshalNormalizedScorecard } from "../results/scorecard.ts";
import type { Scorecard } from "../results/scorecard.ts";
import type { AssertionAdjudication } from "../results/adjudication.ts";
import type { Lane } from "../results/aggregate.ts";
import type { ConfigurationComparison } from "../results/comparison.ts";
import {
  loadAggregateRun,
  type RunLoaderEnvironment,
} from "../runs/configuration-reader.ts";
import { committedTree, served, type CommittedTree } from "../runs/testing.ts";
import { laneCard } from "../compare/results-fixtures/cards.ts";
import { memoryRoot } from "../storage/testing.ts";
import { renderViewHtml } from "./html/render.ts";
import { renderMarkdown } from "./markdown/render.ts";
import { prepare } from "./prepare.ts";
import {
  emptyAggregateRun,
  type Configuration,
  type Data,
  type Observation,
} from "./types.ts";

// Hashes the Go engine produces for the same inputs. The manifest report and
// view goldens are rendered by the TypeScript engine from the Go fixtures with
// the paging paragraph inserted in each prompt; that is their only difference from the Go output. Any other difference is a defect
// in a renderer or in report preparation, never a reason to change these.
const pinned = {
  markdownGolden:
    "4d6d58897bb5af01dd9fe6d1dbe0e4aa10a99bae34bb483c4b5e1017ad732eb3",
  manifestReport:
    "1e2f21f9f1306b410cff85174d8fc3ab7dfbe77aaf967910cf857aadc2a20f61",
  legacyReport:
    "220ccba9e159e1b72960450b05aab932f96f5900fad3ce3dc9bbe1bab43d0675",
  manifestView:
    "b7872837a50e12d71a91c198a3a312f23766d278d5a03bd1a223318b8a5c73a8",
  legacyView:
    "17578a2cabdc0475ee098652e759c27dc1018d41f646102704613e9544b00296",
};

const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/** Go leaves a nil map or slice here; the models type them as non-null. */
const nil = <T>(): T => null as unknown as T;

// ---- the prepared roots ----

/** Serves a tree with no manifest assessment, as a run without a manifest needs. */
function plain(tree: CommittedTree): RunLoaderEnvironment {
  return {
    checkRoot: () => {},
    openRoot: async () => memoryRoot(tree),
    validateManifest: async () => {},
  };
}

/**
 * A complete results root whose packets list no sub-scenarios and that has no
 * manifest: one scenario, one provider, every criterion scored 2.
 */
function legacyTree(): CommittedTree {
  const lane = {
    provider: "codex",
    vectors: Object.fromEntries(Criteria.map((c) => [c, [2]])),
    recommendations: ["revise-now"],
  };
  return {
    "happy/codex.scorecard.json": marshalNormalizedScorecard(
      laneCard(lane, ["happy"], 0),
    ),
    "happy/codex.stdout": Buffer.from("raw response"),
    "packets/happy/prompt.md": Buffer.from("historical prompt"),
    "packets/happy/evals/skills/gate.md": Buffer.from("historical scenario"),
  };
}

async function prepareManifest(tree: CommittedTree): Promise<Data> {
  return prepare(
    retainedRunReader,
    "committed",
    null,
    null,
    false,
    false,
    served(tree),
  );
}

async function prepareLegacy(tree: CommittedTree): Promise<Data> {
  return prepare(
    retainedRunReader,
    "committed",
    ["happy"],
    ["codex"],
    true,
    true,
    plain(tree),
  );
}

/** Prepares a root, requires it complete, and normalizes the host path as Go does. */
function completeWithPlaceholderResults(data: Data, name: string): Data {
  assert.equal(data.Complete, true, `${name}: ${data.Diagnostics}`);
  return { ...data, Results: "<results>" };
}

// ---- the five hashes ----

test("the manifest root renders to the pinned report and view hashes", async () => {
  const data = completeWithPlaceholderResults(
    await prepareManifest(committedTree("pinned-manifest")),
    "manifest",
  );
  assert.equal(sha256(renderMarkdown(data)), pinned.manifestReport);
  assert.equal(sha256(renderViewHtml(data)), pinned.manifestView);
});

test("the legacy root renders to the pinned report and view hashes", async () => {
  const data = completeWithPlaceholderResults(
    await prepareLegacy(legacyTree()),
    "legacy",
  );
  assert.equal(sha256(renderMarkdown(data)), pinned.legacyReport);
  assert.equal(sha256(renderViewHtml(data)), pinned.legacyView);
});

test("the committed report and view goldens (with the paging paragraph) hash to the manifest constants", () => {
  const tree = committedTree("golden");
  const golden = (name: string) => tree[`${name}.stdout`];
  assert.equal(sha256(golden("report")!), pinned.manifestReport);
  assert.equal(sha256(golden("view")!), pinned.manifestView);
});

/** The `script-src` hash the page declares, with attribute escaping undone. */
function declaredScriptHash(page: string): string {
  const match = /script-src '(sha256-[^']+)'/.exec(page);
  assert.ok(match, "the page declares a script-src hash");
  return match[1]!.replaceAll("&#43;", "+");
}

/** The hash of the script text the page actually carries. */
function emittedScriptHash(page: string): string {
  const open = page.indexOf("<script>");
  const close = page.indexOf("</script>", open);
  assert.ok(open >= 0 && close > open, "the page carries one script element");
  const script = page.slice(open + "<script>".length, close);
  return `sha256-${createHash("sha256").update(script, "latin1").digest("base64")}`;
}

for (const [name, build] of [
  ["manifest", async () => prepareManifest(committedTree("pinned-manifest"))],
  ["legacy", async () => prepareLegacy(legacyTree())],
] as const) {
  test(`the ${name} page declares the hash of the script it emits`, async () => {
    const data = completeWithPlaceholderResults(await build(), name);
    const page = renderViewHtml(data).toString("latin1");
    assert.equal(declaredScriptHash(page), emittedScriptHash(page));
  });
}

test("negative: a script hash that does not match the emitted script is detected", async () => {
  const page = renderViewHtml(
    completeWithPlaceholderResults(await prepareLegacy(legacyTree()), "legacy"),
  ).toString("latin1");
  const altered = page.replace("<script>", "<script> ");
  assert.notEqual(declaredScriptHash(altered), emittedScriptHash(altered));
});

// ---- the Markdown golden of the Go renderer test ----

/** A card with every field at its Go zero value except the ones given. */
function zeroCard(overrides: Partial<Scorecard> = {}): Scorecard {
  return {
    artifacts: [],
    observation: null,
    assertions: [],
    claims: [],
    bankFeedback: null,
    durationMs: null,
    tokens: null,
    configuration: "",
    provider: "",
    requestedModel: "",
    reportedModel: "",
    asset: "",
    scenario: "",
    scores: nil(),
    evidence: "",
    highestRisk: "",
    topFix: "",
    recommendation: "",
    ...overrides,
  };
}

function zeroObservation(overrides: Partial<Observation> = {}): Observation {
  return {
    Adjudication: null,
    AdjudicationStatus: "",
    AdjudicatedAssertions: { Passed: 0, Total: 0 },
    AdjudicatedRows: null,
    Excluded: false,
    SemanticStatus: "",
    Scenario: "",
    Provider: "",
    RequestedModel: "",
    FeedbackKey: "",
    PreviousStatus: "",
    PreviousCard: null,
    PreviousCriteria: null,
    Card: null,
    Materials: null,
    ...overrides,
  };
}

function zeroData(overrides: Partial<Data> = {}): Data {
  return {
    Results: "",
    Coverage: "",
    Complete: false,
    Run: emptyAggregateRun(),
    Diagnostics: null,
    Configurations: null,
    Previous: null,
    ...overrides,
  };
}

const zeroCost = { N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n };

function zeroLane(overrides: Partial<Lane> = {}): Lane {
  return {
    Provider: "",
    RequestedModel: "",
    ReportedModels: null,
    N: 0,
    Overall: 0,
    MinScenario: 0,
    Verdict: "",
    ByCriterion: {},
    ScenarioOveralls: null,
    Recommendations: null,
    TopFixes: null,
    Missing: null,
    Diagnostics: null,
    Assertions: { Passed: 0, Total: 0 },
    ScenarioAssertions: null,
    AdjudicatedAssertions: { Passed: 0, Total: 0 },
    DurationMS: zeroCost,
    Tokens: zeroCost,
    ...overrides,
  };
}

function configuration(overrides: Partial<Configuration> = {}): Configuration {
  return {
    Name: "with_skill",
    Leaf: { Lanes: [], Cards: {}, ExcludedCards: {} },
    Observations: null,
    SubScenarioCoverage: null,
    ...overrides,
  };
}

/** The data of the Go renderer's golden test, field for field. */
function goldenData(): Data {
  const hostileEvidence = '{"quote":"literal `</script>"}';
  const hostileAssertion = {
    id: "A1",
    text: "hostile <literal>",
    passed: false,
    evidence: hostileEvidence,
  };
  const adjudication: AssertionAdjudication = {
    version: 0,
    scorecardSha256: "",
    graderPromptSha256: "",
    graderStdoutSha256: "",
    sourceReviewSha256: "",
    reviewer: "reviewer",
    reviewerKind: "independent",
    independent: false,
    summary: "",
    assertions: [
      {
        id: "A1",
        passed: false,
        reason: "literal <reason>",
        evidence: '{"text":"<script>evidence</script>"}',
      },
    ],
  };
  const comparison: ConfigurationComparison = {
    Configuration: "without_skill",
    Provider: "codex",
    Rubric: null,
    Complete: false,
    Pairs: 0,
    Expected: 0,
    Criteria: nil(),
    DurationMS: { N: 0, Current: 0, Control: 0, Delta: 0 },
    Tokens: { N: 0, Current: 0, Control: 0, Delta: 0 },
    Flags: null,
    Missing: null,
  };
  return zeroData({
    Results: "/runs/current",
    Coverage: "manifest-selected matrix",
    Complete: false,
    Diagnostics: ["captured `\n<script>diagnostic</script>"],
    Previous: zeroData({
      Results: "/runs/previous",
      Diagnostics: ["previous read warning"],
    }),
    Run: { ...emptyAggregateRun(), Comparisons: [comparison] },
    Configurations: [
      configuration({
        Leaf: {
          Lanes: [
            zeroLane({
              Provider: "codex",
              RequestedModel: "agent-model",
              N: 2,
              Verdict: "needs-revision",
              ByCriterion: {
                task_success: {
                  Mean: 4.5,
                  Spread: 1,
                  Min: 0,
                  Max: 0,
                  Values: nil(),
                },
              },
              DurationMS: { N: 1, Mean: 0, Min: 0n, Max: 0n, Spread: 0n },
            }),
          ],
          Cards: {},
          ExcludedCards: {},
        },
        SubScenarioCoverage: { codex: "edge 1/2" },
        Observations: [
          zeroObservation({
            Scenario: "edge",
            Provider: "codex",
            PreviousStatus: "compatible",
            PreviousCard: zeroCard({
              provider: "codex",
              scenario: "edge",
              durationMs: 0n,
              tokens: 0n,
              assertions: [hostileAssertion],
            }),
            PreviousCriteria: [
              {
                Name: "task_success",
                Current: 4,
                Previous: 3,
                Delta: 1,
                Highlight: true,
              },
            ],
            Adjudication: adjudication,
            AdjudicatedAssertions: { Passed: 0, Total: 1 },
            AdjudicatedRows: [
              {
                ID: "A1",
                Text: "hostile <literal>",
                OriginalPassed: false,
                FinalPassed: false,
                Reason: "literal <reason>",
                Evidence: "<script>evidence</script>",
              },
            ],
            Card: zeroCard({
              provider: "codex",
              scenario: "edge",
              durationMs: 0n,
              tokens: 0n,
              assertions: [hostileAssertion],
            }),
            Materials: [
              {
                Label: "Raw stdout",
                Path: "edge/codex.stdout",
                Text: Buffer.from(
                  "`````\n# injected\n<script>alert(1)</script>\n[link](https://example.invalid)\n``````",
                ),
                Available: true,
              },
            ],
          }),
        ],
      }),
    ],
  });
}

test("the Go renderer golden data renders to the pinned hash", () => {
  assert.equal(sha256(renderMarkdown(goldenData())), pinned.markdownGolden);
});

// ---- the hashes depend on the validated packet ----

/** The roster the happy packet of the committed run was built with. */
const rosterContext = "packets/happy/_eval/context.json";

function withChangedRoster(): CommittedTree {
  const tree = committedTree("pinned-manifest");
  const original = tree[rosterContext]!.toString("utf8");
  const changed = original.replace("does y", "does z");
  assert.notEqual(
    changed,
    original,
    "the fixture roster has the text to change",
  );
  tree[rosterContext] = Buffer.from(changed, "utf8");
  return tree;
}

const strictLoad = (tree: CommittedTree) =>
  loadAggregateRun(
    retainedRunReader,
    "committed",
    null,
    null,
    false,
    false,
    served(tree),
  );

test("the unchanged roster passes strict identity validation", async () => {
  const loaded = await strictLoad(committedTree("pinned-manifest"));
  assert.equal(loaded.error, null);
  assert.notEqual(loaded.run.Manifest, null);
});

test("negative: a one-byte roster change fails strict identity validation", async () => {
  const loaded = await strictLoad(withChangedRoster());
  assert.equal(loaded.run.Manifest, null);
  assert.ok(
    loaded.error?.message.startsWith("configuration manifest:"),
    `error: ${loaded.error?.message}`,
  );
});

// A report tolerates missing inputs and so skips the identity check: the
// changed roster is not refused there, but the report still stops matching the
// pinned bytes because it prints the captured fixture.
test("negative: a one-byte roster change no longer renders the pinned report", async () => {
  const data = await prepareManifest(withChangedRoster());
  assert.notEqual(
    sha256(renderMarkdown({ ...data, Results: "<results>" })),
    pinned.manifestReport,
  );
  assert.notEqual(
    sha256(renderViewHtml({ ...data, Results: "<results>" })),
    pinned.manifestView,
  );
});
