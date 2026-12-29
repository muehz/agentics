import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { decodeByteString } from "../../encoding/byte-string.ts";
import type { AssertionAdjudication } from "../../results/adjudication.ts";
import { aggregateLane, type Lane } from "../../results/aggregate.ts";
import {
  compareConfiguration,
  type ConfigurationComparison,
} from "../../results/comparison.ts";
import { AssetKind } from "../../results/kind.ts";
import { Criteria, type Scorecard } from "../../results/scorecard.ts";
import { testScorecard } from "../../results/testing.ts";
import {
  emptyAggregateRun,
  type Configuration,
  type Data,
  type Observation,
} from "../types.ts";
import {
  formatAssertions,
  formatCost,
  render,
  renderMarkdown,
} from "./render.ts";

/** Go leaves a nil map or slice here; the models type them as non-null. */
const nil = <T>(): T => null as unknown as T;

const goldenHash =
  "4d6d58897bb5af01dd9fe6d1dbe0e4aa10a99bae34bb483c4b5e1017ad732eb3";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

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

const evidenceHostile = '{"quote":"literal `</script>"}';

/** The prepared report of the Go golden test, field for field. */
function goldenData(): Data {
  const hostileAssertion = {
    id: "A1",
    text: "hostile <literal>",
    passed: false,
    evidence: evidenceHostile,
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

function text(data: Data): string {
  return renderMarkdown(data).toString("utf8");
}

// oracle: TestRenderPreparedReportGolden (hash)
test("the prepared report without observed usage renders to the Go golden bytes", () => {
  assert.equal(sha256(renderMarkdown(goldenData())), goldenHash);
});

test("a retained unscored card remains in the denominator of cost observations", () => {
  const cards = ["happy", "edge"].map((scenario) =>
    testScorecard({
      scenario,
      durationMs: 10n,
      observedUsage: { subject: { turns: 1n } },
    }),
  );
  const lane = aggregateLane("codex", cards, AssetKind.Skill, {
    happy: { gap: "Missing delivery receipt", assertions: [], feedback: [] },
  });
  const report = text(
    zeroData({
      Configurations: [
        configuration({
          Leaf: { Lanes: [lane], Cards: {}, ExcludedCards: {} },
        }),
      ],
    }),
  );
  assert.ok(report.includes("mean 10.00, spread 0 (2/2 present)"));
  assert.ok(report.includes("mean 1.00, spread 0 (2/2 present)"));
  assert.ok(!report.includes("2/1 present"));
});

test("observed usage shows lane costs and paired deltas separately from embedded statistics", () => {
  const side = (inputs: (bigint | undefined)[], turns: bigint) =>
    Object.fromEntries(
      inputs.map((input_tokens, i) => {
        const scenario = `case-${i}`;
        return [
          scenario,
          testScorecard({
            scenario,
            observedUsage: {
              subject: { input_tokens, output_tokens: 0n, turns },
              grader: { output_tokens: 9223372036854775807n, turns: 1n },
            },
          }),
        ];
      }),
    );
  const current = side([12n, 0n, 9n], 2n);
  const control = side([10n, 4n, undefined], 1n);
  const lane = aggregateLane("codex", Object.values(current), AssetKind.Skill);
  const comparison = compareConfiguration(
    "without_skill",
    "codex",
    Criteria,
    Object.keys(current),
    { codex: current },
    { codex: control },
  );
  const report = text(
    zeroData({
      Configurations: [
        configuration({
          Leaf: { Lanes: [lane], Cards: { codex: current }, ExcludedCards: {} },
        }),
      ],
      Run: { ...emptyAggregateRun(), Comparisons: [comparison] },
    }),
  );
  const blocks = [...report.matchAll(/^```\n(\{[\s\S]*?\n\})\n```$/gm)];
  assert.equal(blocks.length, 2);
  const [summary, paired] = blocks.map((block) => JSON.parse(block[1]!).Usage);
  assert.deepEqual(summary.Subject.InputTokens, {
    N: 3,
    Mean: 7,
    Min: 0,
    Max: 12,
    Spread: 12,
  });
  assert.deepEqual(paired.Subject.InputTokens, {
    N: 2,
    Current: 6,
    Control: 7,
    Delta: -1,
  });
  assert.equal(summary.Grader.InputTokens.N, 0);
  assert.equal(paired.Grader.OutputTokens.Delta, 0);

  const visible = report.replace(blocks[0]![0], "").replace(blocks[1]![0], "");
  const [lanes, comparisons] = visible.split("## Configuration comparisons\n");
  assert.ok(lanes && comparisons);
  let offset = 0;
  for (const [label, value] of [
    ["subject input tokens", "mean 7.00, spread 12 (3/3 present)"],
    ["subject output tokens", "mean 0.00, spread 0 (3/3 present)"],
    ["grader input tokens", "mean n/a, spread n/a (0/3 present)"],
    ["combined turns (sum across roles)", "mean 3.00, spread 0 (3/3 present)"],
  ]) {
    offset = lanes.indexOf(
      `Observed ${label}\n\n\`\`\`\n${value}\n\`\`\``,
      offset,
    );
    assert.ok(offset >= 0, label);
  }
  offset = 0;
  for (const row of [
    "Metric | Current | Control | Delta (current-minus-control) | Paired",
    "tokens | n/a | n/a | n/a | 0/3",
    "subject input tokens | 6.00 | 7.00 | -1.00 | 2/3",
    "subject output tokens | 0.00 | 0.00 | +0.00 | 3/3",
    "grader input tokens | n/a | n/a | n/a | 0/3",
    "grader output tokens | 9223372036854775808.00 | 9223372036854775808.00 | +0.00 | 3/3",
    "combined turns (sum across roles) | 3.00 | 2.00 | +1.00 | 3/3",
  ]) {
    offset = comparisons.indexOf(`\n${row}\n`, offset);
    assert.ok(offset >= 0, row);
  }
});

// oracle: TestRenderPreparedReportGolden (substrings)
test("the golden report carries the Go substrings", () => {
  const got = text(goldenData());
  for (const want of [
    "Execution completeness: incomplete",
    "mean 0.00, spread 0 (1/2 present)",
    "mean n/a, spread n/a (0/2 present)",
    "0/1 (0.00%)",
    "0 observed pairs",
    "Sub-scenario coverage (informational)",
    "edge 1/2",
    "Delta (current-minus-previous)",
    "| +1 | true",
    "\\u003cscript\\u003eevidence\\u003c/script\\u003e",
    "```````\n`````\n# injected",
    '"passed": false',
    '"duration_ms": 0',
    '"tokens": 0',
  ])
    assert.ok(got.includes(want), `rendered Markdown missing ${want}`);
});

test("an empty report is the header, two empty literals and the comparison heading", () => {
  assert.equal(
    text(zeroData()),
    [
      "# Evaluation report",
      "",
      "Execution completeness: incomplete",
      "",
      "Quality verdicts are independent of execution completeness.",
      "",
      "Results",
      "",
      "```",
      "",
      "```",
      "",
      "Coverage",
      "",
      "```",
      "",
      "```",
      "",
      "## Configuration comparisons",
      "",
      "",
    ].join("\n"),
  );
});

test("a complete report says so", () => {
  assert.ok(
    text(zeroData({ Complete: true })).includes(
      "Execution completeness: complete\n\nQuality verdicts",
    ),
  );
});

// oracle: TestRenderReturnsShortWrite
test("negative: a short write fails the render", () => {
  const sink = { write: (chunk: string | Uint8Array) => chunk.length / 2 };
  assert.throws(() => render(sink, zeroData()), { message: "short write" });
});

test("a writer that accepts every byte receives the whole body in one write", () => {
  const writes: Uint8Array[] = [];
  render(
    {
      write(chunk) {
        writes.push(Buffer.from(chunk));
        return Buffer.byteLength(Buffer.from(chunk));
      },
    },
    zeroData(),
  );
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], renderMarkdown(zeroData()));
});

test("a writer that fails surfaces its error", () => {
  const sink = {
    write() {
      throw new Error("disk full");
    },
  };
  assert.throws(() => render(sink, zeroData()), { message: "disk full" });
});

test("negative: a value that cannot be written as JSON fails the render before any write", () => {
  const writes: unknown[] = [];
  const data = zeroData({
    Configurations: [
      configuration({
        Observations: [
          zeroObservation({
            Card: zeroCard({ evidence: "{not json", scores: {} }),
          }),
        ],
      }),
    ],
  });
  assert.throws(
    () => render({ write: (chunk) => writes.push(chunk) }, data),
    /json: error calling MarshalJSON/,
  );
  assert.equal(writes.length, 0);
});

test("evidence bytes that are not valid UTF-8 appear unchanged", () => {
  const data = zeroData({
    Diagnostics: [decodeByteString(Buffer.from([0xff, 0x41]))],
    Configurations: [
      configuration({
        Observations: [
          zeroObservation({
            Materials: [
              {
                Label: "Raw stdout",
                Path: "p",
                Text: Buffer.from([0x61, 0xff, 0xfe, 0x62]),
                Available: true,
              },
            ],
          }),
        ],
      }),
    ],
  });
  const out = renderMarkdown(data);
  assert.ok(out.includes(Buffer.from("```\n")));
  assert.ok(out.includes(Buffer.from([0x0a, 0xff, 0x41, 0x0a])));
  assert.ok(out.includes(Buffer.from([0x0a, 0x61, 0xff, 0xfe, 0x62, 0x0a])));
});

function fenceOf(value: string, label = "Results"): string {
  const out = text(zeroData({ Results: value }));
  const start = out.indexOf(`${label}\n\n`) + label.length + 2;
  return out.slice(start, out.indexOf("\n", start));
}

test("negative: a literal block is fenced by more backticks than any run inside it", () => {
  assert.equal(fenceOf("plain"), "```");
  assert.equal(fenceOf("a``b"), "```");
  assert.equal(fenceOf("a```b"), "````");
  assert.equal(fenceOf("``````"), "```````");
  assert.equal(fenceOf("`` ``` ````` ``"), "``````");
});

test("negative: hostile evidence cannot close its fence", () => {
  const hostile = "`````\n# injected\n``````";
  const out = text(zeroData({ Results: hostile }));
  assert.ok(out.includes("```````\n`````\n# injected\n``````\n```````\n\n"));
});

// oracle: TestFormatAssertionsZeroCount
test("a zero assertion count prints NaN percent", () => {
  assert.equal(formatAssertions({ Passed: 0, Total: 0 }), "0/0 (NaN%)");
  assert.equal(formatAssertions({ Passed: 1, Total: 3 }), "1/3 (33.33%)");
  assert.equal(formatAssertions({ Passed: 2, Total: 2 }), "2/2 (100.00%)");
});

test("negative: a cost with no measurements prints n/a and one with measurements prints the mean", () => {
  assert.equal(
    formatCost({ N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n }, 3),
    "mean n/a, spread n/a (0/3 present)",
  );
  assert.equal(
    formatCost(
      {
        N: 2,
        Mean: 1234.5,
        Min: 1n,
        Max: 9007199254740993n,
        Spread: 9007199254740992n,
      },
      4,
    ),
    "mean 1234.50, spread 9007199254740992 (2/4 present)",
  );
});

function observationText(
  observation: Observation,
  data: Partial<Data> = {},
): string {
  return text(
    zeroData({
      ...data,
      Configurations: [configuration({ Observations: [observation] })],
    }),
  );
}

const binding = {
  rubric_sha256: "",
  inputs_sha256: "",
  case_sha256: "",
  transcript_sha256: "",
  bank_sha256: "",
};

test("negative: behavioral evidence follows the observed record and the exclusion", () => {
  const unverified = observationText(zeroObservation({ Card: zeroCard() }));
  assert.ok(
    unverified.includes("unverified: no validated observed-subject record"),
  );
  assert.ok(!unverified.includes("observed messages with validated"));

  const observed = zeroCard({ observation: binding });
  const accepted = observationText(zeroObservation({ Card: observed }));
  assert.ok(
    accepted.includes("observed messages with validated assertion citations"),
  );
  assert.ok(
    accepted.includes(
      "accepted independent review attestation; reviewer identity is not authenticated",
    ),
  );
  const excluded = observationText(
    zeroObservation({
      Card: observed,
      Excluded: true,
      SemanticStatus: "semantic review rejected",
    }),
  );
  assert.ok(
    excluded.includes(
      "semantic review rejected; excluded from aggregate and comparisons",
    ),
  );
  assert.ok(!excluded.includes("accepted independent review attestation"));
  assert.ok(
    !observationText(zeroObservation({ Card: null })).includes(
      "observed messages with validated",
    ),
  );
});

test("negative: a missing card prints the unavailable line instead of a scorecard block", () => {
  const out = observationText(zeroObservation());
  assert.ok(out.includes("Scorecard: unavailable or invalid\n\n"));
  assert.ok(!out.includes("Validated scorecard"));
  assert.ok(
    observationText(
      zeroObservation({ Card: zeroCard({ scores: {} }) }),
    ).includes("Validated scorecard\n\n```\n{"),
  );
});

test("negative: the previous comparison appears only when a previous run exists", () => {
  const observation = zeroObservation({
    PreviousStatus: "compatible",
    PreviousCard: zeroCard({ scores: {} }),
    PreviousCriteria: [
      { Name: "a", Current: 3, Previous: 5, Delta: -2, Highlight: true },
      { Name: "b", Current: 4, Previous: 4, Delta: 0, Highlight: false },
    ],
  });
  const without = observationText(observation);
  assert.ok(!without.includes("Previous comparison status"));
  assert.ok(!without.includes("Previous validated scorecard"));

  const withPrevious = observationText(observation, {
    Previous: zeroData({ Results: "/p" }),
  });
  assert.ok(
    withPrevious.includes("Previous comparison status\n\n```\ncompatible\n```"),
  );
  assert.ok(withPrevious.includes("Previous validated scorecard"));
  assert.ok(
    withPrevious.includes(
      "Criterion | Current | Previous | Delta (current-minus-previous) | Highlight\n--- | --- | --- | --- | ---\na | 3 | 5 | -2 | true\nb | 4 | 4 | +0 | false\n\n",
    ),
  );
});

test("a previous status without a previous card prints only the status", () => {
  const out = observationText(
    zeroObservation({
      PreviousStatus: "unavailable: previous observation absent or invalid",
    }),
    { Previous: zeroData() },
  );
  assert.ok(
    out.includes("unavailable: previous observation absent or invalid"),
  );
  assert.ok(!out.includes("Criterion | Current"));
});

test("an incompatible method shows both cards without the previous criterion table", () => {
  const out = observationText(
    zeroObservation({
      Card: zeroCard({ topFix: "current fix" }),
      PreviousCard: zeroCard({ topFix: "previous fix" }),
      PreviousStatus:
        "incompatible grading methods: self-graded-v1 and separate-provider-v1",
    }),
    { Previous: zeroData() },
  );
  assert.match(out, /"top_fix": "current fix"/);
  assert.match(out, /"top_fix": "previous fix"/);
  assert.doesNotMatch(out, /Criterion \| Current|current-minus-previous/);
});

test("negative: adjudication sections follow the receipt and the status", () => {
  const plain = observationText(zeroObservation());
  assert.ok(!plain.includes("Adjudication unavailable"));
  assert.ok(!plain.includes("Adjudicated assertions"));

  const unavailable = observationText(
    zeroObservation({ AdjudicationStatus: "adjudication receipt unavailable" }),
  );
  assert.ok(
    unavailable.includes(
      "Adjudication unavailable\n\n```\nadjudication receipt unavailable\n```",
    ),
  );

  const receipt: AssertionAdjudication = {
    version: 1,
    scorecardSha256: "",
    graderPromptSha256: "",
    graderStdoutSha256: "",
    sourceReviewSha256: "",
    reviewer: "Rae",
    reviewerKind: "human",
    independent: true,
    summary: "s",
    assertions: [],
  };
  const adjudicated = observationText(
    zeroObservation({
      Adjudication: receipt,
      AdjudicatedAssertions: { Passed: 1, Total: 4 },
      AdjudicatedRows: [],
    }),
  );
  assert.ok(
    adjudicated.includes(
      "1/4 (25.00%); separate from grader scores and comparisons",
    ),
  );
  assert.ok(
    adjudicated.includes(
      "Rae (human); independent attestation, not authenticated identity",
    ),
  );
  assert.ok(
    adjudicated.includes(
      "Original and final assertion decisions\n\n```\n[]\n```",
    ),
  );
  assert.ok(adjudicated.includes('"reviewer_kind": "human"'));
});

test("negative: a lane prints its coverage cell only when the provider has one", () => {
  const lane = zeroLane({ Provider: "codex", N: 3 });
  const leaf = { Lanes: [lane], Cards: {}, ExcludedCards: {} };
  const without = text(
    zeroData({
      Configurations: [
        configuration({ Leaf: leaf, SubScenarioCoverage: { claude: "x 1/1" } }),
      ],
    }),
  );
  assert.ok(!without.includes("Sub-scenario coverage"));
  assert.ok(
    without.includes(
      "Observed duration_ms\n\n```\nmean n/a, spread n/a (0/3 present)\n```",
    ),
  );
  assert.ok(
    without.includes(
      "Observed tokens\n\n```\nmean n/a, spread n/a (0/3 present)\n```",
    ),
  );
  const withCell = text(
    zeroData({
      Configurations: [
        configuration({ Leaf: leaf, SubScenarioCoverage: { codex: "x 1/1" } }),
      ],
    }),
  );
  assert.ok(
    withCell.includes(
      "Sub-scenario coverage (informational)\n\n```\nx 1/1\n```",
    ),
  );
});

test("negative: previous run sections appear only when a previous run exists", () => {
  assert.ok(!text(zeroData()).includes("Previous run comparison"));
  const out = text(
    zeroData({
      Previous: zeroData({ Results: "/p", Diagnostics: ["w1", "w2"] }),
      Diagnostics: ["d1"],
    }),
  );
  assert.ok(out.includes("Previous run comparison\n\n```\n/p\n```"));
  assert.ok(out.includes("Previous diagnostic\n\n```\nw1\n```"));
  assert.ok(out.includes("Previous diagnostic\n\n```\nw2\n```"));
  assert.ok(
    out.indexOf("Previous diagnostic") < out.indexOf("Diagnostic\n\n```\nd1"),
  );
});

test("negative: comparisons print the unavailable cost lines only for zero pairs", () => {
  const mean = (n: number) => ({ N: n, Current: 0, Control: 0, Delta: 0 });
  const comparison = (d: number, t: number): ConfigurationComparison => ({
    Configuration: "without_skill",
    Provider: "codex",
    Rubric: null,
    Complete: true,
    Pairs: 1,
    Expected: 1,
    Criteria: {},
    DurationMS: mean(d),
    Tokens: mean(t),
    Flags: null,
    Missing: null,
  });
  const render1 = (c: ConfigurationComparison) =>
    text(zeroData({ Run: { ...emptyAggregateRun(), Comparisons: [c] } }));
  const both = render1(comparison(0, 0));
  assert.ok(both.includes("duration_ms: unavailable (0 observed pairs)\n\n"));
  assert.ok(both.includes("tokens: unavailable (0 observed pairs)\n\n"));
  const durationOnly = render1(comparison(0, 2));
  assert.ok(durationOnly.includes("duration_ms: unavailable"));
  assert.ok(!durationOnly.includes("tokens: unavailable"));
  const tokensOnly = render1(comparison(2, 0));
  assert.ok(!tokensOnly.includes("duration_ms: unavailable"));
  assert.ok(tokensOnly.includes("tokens: unavailable"));
  assert.ok(
    both.includes(
      'Shared paired statistics and deltas\n\n```\n{\n  "Configuration": "without_skill"',
    ),
  );
});

test("materials print a path block and a text block under their label", () => {
  const out = observationText(
    zeroObservation({
      Materials: [
        {
          Label: "Raw stdout",
          Path: "a/b.stdout",
          Text: Buffer.from("out"),
          Available: true,
        },
        {
          Label: "Stderr",
          Path: "a/b.stderr",
          Text: Buffer.from("unavailable: gone"),
          Available: false,
        },
      ],
    }),
  );
  assert.ok(
    out.includes(
      "Raw stdout path\n\n```\na/b.stdout\n```\n\nRaw stdout\n\n```\nout\n```\n\n",
    ),
  );
  assert.ok(
    out.includes(
      "Stderr path\n\n```\na/b.stderr\n```\n\nStderr\n\n```\nunavailable: gone\n```\n\n",
    ),
  );
});

test("an observation prints its scenario and provider", () => {
  const out = observationText(
    zeroObservation({ Scenario: "edge", Provider: "claude" }),
  );
  assert.ok(
    out.includes(
      "### Scenario observation\n\nScenario\n\n```\nedge\n```\n\nProvider\n\n```\nclaude\n```\n\n",
    ),
  );
});

test("separate grader models print in Markdown lanes and observations when distinct", () => {
  const out = text(
    zeroData({
      Configurations: [
        configuration({
          Leaf: {
            Lanes: [
              zeroLane({
                Provider: "claude",
                RequestedModel: "claude-haiku-5-5",
                GraderModels: ["claude-sonnet-5-6"],
                ReportedModels: ["claude-sonnet-5-6"],
                N: 1,
                Overall: 4.5,
                Verdict: "passing",
              }),
            ],
            Cards: {},
            ExcludedCards: {},
          },
          Observations: [
            zeroObservation({
              Scenario: "happy",
              Provider: "claude",
              RequestedModel: "claude-haiku-5-5",
              GraderModel: "claude-sonnet-5-6",
            }),
          ],
        }),
      ],
    }),
  );
  assert.ok(out.includes('"GraderModels": [\n    "claude-sonnet-5-6"\n  ]'));
  assert.equal(
    out.split("Grader model\n\n```\nclaude-sonnet-5-6\n```\n\n").length - 1,
    2,
  );
});

test("tiered assertions render in Markdown lane summary, lane JSON, and scorecard JSON", () => {
  const out = text(
    zeroData({
      Configurations: [
        configuration({
          Leaf: {
            Lanes: [
              zeroLane({
                Provider: "claude",
                RequestedModel: "claude-haiku-5-5",
                N: 1,
                Overall: 4.5,
                Verdict: "passing",
                Assertions: { Passed: 2, Total: 3 },
                AssertionsByTier: {
                  Must: { Passed: 2, Total: 2 },
                  Should: { Passed: 0, Total: 1 },
                },
                ScenarioAssertions: [
                  {
                    Scenario: "happy",
                    Passed: 2,
                    Total: 3,
                    ByTier: {
                      Must: { Passed: 2, Total: 2 },
                      Should: { Passed: 0, Total: 1 },
                    },
                  },
                ],
              }),
            ],
            Cards: {},
            ExcludedCards: {},
          },
          Observations: [
            zeroObservation({
              Scenario: "happy",
              Provider: "claude",
              Card: zeroCard({
                provider: "claude",
                scenario: "happy",
                assertions: [
                  {
                    id: "A1",
                    tier: "must",
                    text: "Critical check",
                    passed: true,
                    evidence: '"ok"',
                  },
                  {
                    id: "A2",
                    tier: "should",
                    text: "Minor formatting check",
                    passed: false,
                    evidence: '"missing colon"',
                  },
                ],
              }),
            }),
          ],
        }),
      ],
    }),
  );
  assert.ok(
    out.includes(
      "Assertions by tier\n\n```\noverall: 2/3 (66.67%); must: 2/2 (100.00%), should: 0/1 (0.00%) (should-only failures: 1)\n```",
    ),
    out,
  );
  assert.ok(out.includes('"AssertionsByTier": {'));
  assert.ok(out.includes('"ByTier": {'));
  assert.ok(out.includes('"tier": "should"'));
});

test("literal fence scanning handles backtick-free inputs and runs at start, middle, and end", () => {
  assert.equal(fenceOf("x".repeat(4096)), "```");
  assert.equal(fenceOf("````start"), "`````");
  assert.equal(fenceOf("end`````"), "``````");
  assert.equal(fenceOf("`a``b```c`````````d``"), "``````````");
  const trailing = "payload```";
  const rendered = text(zeroData({ Results: trailing }));
  assert.ok(rendered.includes("````\npayload```\n````\n\n"));
});
