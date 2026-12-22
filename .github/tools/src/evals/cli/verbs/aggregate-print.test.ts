import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  aggregateLane,
  type CostStat,
  type Lane,
} from "../../results/aggregate.ts";
import {
  compareConfiguration,
  type ComparisonMean,
  type ConfigurationComparison,
} from "../../results/comparison.ts";
import { AssetKind } from "../../results/kind.ts";
import { Criteria, type Scorecard } from "../../results/scorecard.ts";
import { testScorecard } from "../../results/testing.ts";
import type { Writer } from "../io.ts";
import {
  printComparison,
  printComparisonMean,
  printLanes,
  printSubScenarioCoverage,
  scenarioRow,
} from "./aggregate.ts";

const fixtureRoot = fileURLToPath(
  new URL("../../compare/fixtures/", import.meta.url),
);
const scenarios = ["happy", "edge", "routing_boundary", "adversarial"];

function sink(): { writer: Writer; text: () => string } {
  const chunks: string[] = [];
  return {
    writer: { write: (chunk) => chunks.push(String(chunk)) },
    text: () => chunks.join(""),
  };
}

const noCost = (): CostStat => ({
  N: 0,
  Mean: 0,
  Min: 0n,
  Max: 0n,
  Spread: 0n,
});

/** A passing lane with every rubric criterion at 4.33 and spread 1. */
function lane(overrides: Partial<Lane> = {}): Lane {
  return {
    Provider: "claude",
    RequestedModel: "opus",
    ReportedModels: ["opus-4"],
    N: 4,
    Overall: 4.33,
    MinScenario: 4,
    Verdict: "passing",
    ByCriterion: Object.fromEntries(
      Criteria.map((name) => [
        name,
        { Mean: 4.33, Spread: 1, Min: 4, Max: 5, Values: [4, 4, 5, 4] },
      ]),
    ),
    ScenarioOveralls: [4, 4.5, 4.33, 4],
    Recommendations: ["stop", "stop", "stop", "stop"],
    TopFixes: ["fix one", "fix two"],
    Missing: null,
    Diagnostics: null,
    Assertions: { Passed: 0, Total: 0 },
    ScenarioAssertions: null,
    AdjudicatedAssertions: { Passed: 0, Total: 0 },
    DurationMS: noCost(),
    Tokens: noCost(),
    ...overrides,
  };
}

const errorLane = (provider: string, missing: string[]): Lane =>
  lane({
    Provider: provider,
    RequestedModel: "",
    ReportedModels: null,
    N: 0,
    Overall: 0,
    MinScenario: 0,
    Verdict: "error",
    ByCriterion: {},
    ScenarioOveralls: null,
    Recommendations: null,
    TopFixes: null,
    Missing: missing,
  });

async function lanesText(
  lanes: Lane[],
  names: readonly string[] = scenarios,
  hint: readonly string[] | null = null,
): Promise<string> {
  const out = sink();
  assert.equal(await printLanes(out.writer, lanes, names, hint), null);
  return out.text();
}

const row = (
  name: string,
  n: string,
  a: string,
  b: string,
  v: string,
  m: string,
) =>
  `${name.padEnd(26)} ${n.padStart(2)} ${a.padStart(8)} ${b.padStart(8)} ${v.padEnd(15)} ${m}`;

const criterionRows = (cell: string) =>
  Criteria.map((name) => `${name.padEnd(26)} ${cell.padEnd(24)}`).join("\n");

function pinnedCard(
  configuration: string,
  scenario: string,
  overrides: Partial<Scorecard> = {},
): Scorecard {
  return testScorecard({
    configuration,
    provider: "codex",
    requestedModel: "codex-model",
    reportedModel: "alias",
    scenario,
    assertions: [
      { id: "a", text: "check", passed: true, evidence: '"observed"' },
    ],
    topFix: "fix",
    recommendation: "stop",
    ...overrides,
  });
}

test("reproduces the pinned-manifest aggregate golden without observed usage", async () => {
  const pinned = join(fixtureRoot, "pinned-manifest");
  const current = Object.fromEntries(
    ["happy", "edge"].map((s) => [s, pinnedCard("with_skill", s)]),
  );
  const control = Object.fromEntries(
    ["happy", "edge"].map((s) => [s, pinnedCard("without_skill", s)]),
  );
  const names = ["happy", "edge"];
  const cards = { codex: current };
  const laneResult = aggregateLane(
    "codex",
    Object.values(current),
    AssetKind.Skill,
  );
  const comparison = compareConfiguration(
    "without_skill",
    "codex",
    Criteria,
    names,
    cards,
    { codex: control },
  );
  const out = sink();
  assert.equal(await printLanes(out.writer, [laneResult], names), null);
  await printSubScenarioCoverage(out.writer, names, ["codex"], cards, (s) =>
    readFile(join(pinned, "packets", s, "prompt.md")),
  );
  await printComparison(out.writer, comparison);
  assert.equal(
    out.text(),
    readFileSync(join(fixtureRoot, "golden", "aggregate.stdout"), "utf8"),
  );
});

test("prints the header, lane row, criterion rows with spread and values, and the sections", async () => {
  const text = await lanesText([lane()]);
  assert.equal(
    text,
    [
      "cards: 4/4 present",
      "",
      "lane                        n  overall   minScn verdict         reported model",
      row("claude/opus", "4", "4.33", "4.00", "passing", "opus-4"),
      "",
      `${"criterion mean (spread)".padEnd(26)} ${"claude".padEnd(24)}`,
      criterionRows("4.33 (1) [4 4 5 4]"),
      "",
      "per-scenario overall (happy, edge, routing_boundary, adversarial)",
      `${"claude".padEnd(26)} 4.00, 4.50, 4.33, 4.00`,
      "",
      "recommendations",
      `${"claude".padEnd(26)} stop  stop  stop  stop`,
      "",
      "top fixes",
      "-- claude",
      "   fix one",
      "   fix two",
      "",
      "claude duration_ms: mean n/a, spread n/a (0/4 present)",
      "claude tokens: mean n/a, spread n/a (0/4 present)",
      "",
    ].join("\n"),
  );
});

test("a lane with a missing card lists it and prints - in the scenario row", async () => {
  const text = await lanesText([
    lane({
      Provider: "codex",
      RequestedModel: "gpt",
      ReportedModels: ["gpt-5", "gpt-5-b"],
      N: 3,
      Missing: ["edge"],
      ScenarioOveralls: [5, 4.25, 3],
      Recommendations: ["stop", "revise-now", "stop"],
      TopFixes: ["a", "b", "c"],
    }),
  ]);
  assert.match(
    text,
    /^cards: 3\/4 present\n {2}missing edge\/codex\.scorecard\.json\n\n/,
  );
  assert.ok(
    text.includes(
      row("codex/gpt", "3", "4.33", "4.00", "passing", "gpt-5,gpt-5-b") + "\n",
    ),
  );
  assert.ok(text.includes(`${"codex".padEnd(26)} 5.00, -, 4.25, 3.00\n`));
});

// oracle: TestRunAggregateAlignsScenarioOverallsWithHeader
test("negative: a missing scenario is skipped without consuming a value", () => {
  assert.deepEqual(
    scenarioRow(
      lane({ Missing: ["edge"], ScenarioOveralls: [5, 4.25, 3] }),
      scenarios,
    ),
    ["5.00", "-", "4.25", "3.00"],
  );
  assert.deepEqual(
    scenarioRow(
      lane({ Missing: ["happy", "adversarial"], ScenarioOveralls: [1, 2] }),
      scenarios,
    ),
    ["-", "1.00", "2.00", "-"],
  );
});

test("scenarioRow prints - once the values run out and for no values at all", () => {
  assert.deepEqual(scenarioRow(lane({ ScenarioOveralls: [5, 4] }), scenarios), [
    "5.00",
    "4.00",
    "-",
    "-",
  ]);
  assert.deepEqual(scenarioRow(lane({ ScenarioOveralls: null }), ["a", "b"]), [
    "-",
    "-",
  ]);
  assert.deepEqual(scenarioRow(lane(), []), []);
});

test("the error lane prints - columns and no cards, and no scenario row", async () => {
  const text = await lanesText([errorLane("codex", scenarios)]);
  assert.equal(
    text,
    [
      "cards: 0/4 present",
      ...scenarios.map((s) => `  missing ${s}/codex.scorecard.json`),
      "",
      "lane                        n  overall   minScn verdict         reported model",
      `${"codex".padEnd(26)}  0        -        - ${"error".padEnd(15)} no cards`,
      "",
      `${"criterion mean (spread)".padEnd(26)} ${"codex".padEnd(24)}`,
      criterionRows("-"),
      "",
      "per-scenario overall (happy, edge, routing_boundary, adversarial)",
      "",
      "recommendations",
      `${"codex".padEnd(26)} `,
      "",
      "top fixes",
      "-- codex",
      "",
      "codex duration_ms: mean n/a, spread n/a (0/0 present)",
      "codex tokens: mean n/a, spread n/a (0/0 present)",
      "",
    ].join("\n"),
  );
});

test("prints lanes side by side and sums the card counts", async () => {
  const text = await lanesText([
    lane(),
    errorLane("codex", scenarios),
    lane({
      Provider: "copilot",
      RequestedModel: "",
      N: 2,
      Missing: ["a", "b"],
    }),
  ]);
  assert.match(text, /^cards: 6\/12 present\n/);
  const header = text.split("\n").find((l) => l.startsWith("criterion mean"));
  assert.equal(
    header,
    `${"criterion mean (spread)".padEnd(26)} ${"claude".padEnd(24)} ${"codex".padEnd(24)} ${"copilot".padEnd(24)}`,
  );
  assert.ok(
    text.includes(
      `${"routing_accuracy".padEnd(26)} ${"4.33 (1) [4 4 5 4]".padEnd(24)} ${"-".padEnd(24)} ${"4.33 (1) [4 4 5 4]".padEnd(24)}\n`,
    ),
  );
  assert.ok(
    text.includes(
      row("copilot", "2", "4.33", "4.00", "passing", "opus-4") + "\n",
    ),
  );
});

test("negative: padding counts runes, not UTF-16 units or UTF-8 bytes", async () => {
  // "é" is one rune, two UTF-8 bytes; the emoji is one rune, two UTF-16 units.
  for (const model of ["mé", "m\u{1f600}", "mé\u{1f600}x"]) {
    const text = await lanesText([lane({ RequestedModel: model })]);
    const line = text.split("\n").find((l) => l.startsWith("claude/"))!;
    const name = `claude/${model}`;
    const padding = " ".repeat(26 - Array.from(name).length);
    assert.equal(
      line,
      `${name}${padding}  4     4.33     4.00 ${"passing".padEnd(15)} opus-4`,
    );
  }
});

// oracle: TestAggregateTopFixTerminalEscaping
// oracle: TestAggregateRequestedModelTerminalEscaping
test("negative: control characters in model names and fixes print as escapes", async () => {
  const text = await lanesText([
    lane({
      RequestedModel: "m\u0007",
      ReportedModels: ["r\u0007", "s\t"],
      TopFixes: ["fix\u0007\nnext", "x\u001b"],
    }),
  ]);
  assert.ok(text.includes(`${"claude/m\\a".padEnd(26)} `));
  assert.ok(text.includes(" r\\a,s\\t\n"));
  assert.ok(text.includes("   fix\\a\\nnext\n   x\\x1b\n"));
  assert.ok(!text.includes("\u0007"));
  assert.ok(!text.includes("\u001b"));
});

// oracle: TestTerminalLiteralPreservesOrdinaryAndFormatCharacters
// oracle: TestAggregateStoredTerminalEscaping
test("negative: C0, DEL and C1 controls print as escapes while ordinary and format characters stay", async () => {
  const text = await lanesText([
    lane({
      RequestedModel: "model/β 'quoted' \\",
      ReportedModels: ["format\u202e\u200d"],
      TopFixes: ["\u0000\t\n\u001f\u007f\u0085\u009f"],
    }),
  ]);
  assert.ok(text.includes("claude/model/β 'quoted' \\ "));
  assert.ok(text.includes(" format\u202e\u200d\n"));
  assert.ok(text.includes("   \\x00\\t\\n\\x1f\\x7f\\u0085\\u009f\n"));
  assert.ok(
    ![0x00, 0x1f, 0x7f, 0x85, 0x9f].some((code) =>
      text.includes(String.fromCharCode(code)),
    ),
  );
});

test("a model name without control characters passes through unchanged", async () => {
  const text = await lanesText([lane({ RequestedModel: "weird-é-\u{1f600}" })]);
  assert.ok(text.includes("claude/weird-é-\u{1f600}"));
});

test("integer value lists print as [4 4 5] and an empty list as []", async () => {
  const stat = (values: number[]) => ({
    Mean: 4.33,
    Spread: 1,
    Min: 4,
    Max: 5,
    Values: values,
  });
  const text = await lanesText([
    lane({
      ByCriterion: {
        routing_accuracy: stat([4, 4, 5]),
        output_quality: stat([]),
      },
    }),
  ]);
  assert.ok(
    text.includes(
      `${"routing_accuracy".padEnd(26)} ${"4.33 (1) [4 4 5]".padEnd(24)}\n`,
    ),
  );
  assert.ok(
    text.includes(
      `${"output_quality".padEnd(26)} ${"4.33 (1) []".padEnd(24)}\n`,
    ),
  );
  assert.ok(
    text.includes(`${"workflow_completeness".padEnd(26)} ${"-".padEnd(24)}\n`),
  );
});

test("a longer cell is not truncated", async () => {
  const text = await lanesText([
    lane({
      ByCriterion: {
        routing_accuracy: {
          Mean: 4.33,
          Spread: 1,
          Min: 1,
          Max: 5,
          Values: [1, 2, 3, 4, 5, 1, 2, 3, 4, 5],
        },
      },
    }),
  ]);
  assert.ok(
    text.includes(
      `${"routing_accuracy".padEnd(26)} 4.33 (1) [1 2 3 4 5 1 2 3 4 5]\n`,
    ),
  );
});

// oracle: TestAggregateCostPresentValues
test("cost lines print mean, spread and the present count, or n/a for no samples", async () => {
  const text = await lanesText([
    lane({
      DurationMS: { N: 2, Mean: 1500.5, Min: 1000n, Max: 2001n, Spread: 1001n },
      Tokens: {
        N: 1,
        Mean: Number("9223372036854775807"),
        Min: 0n,
        Max: 9223372036854775807n,
        Spread: 9223372036854775807n,
      },
    }),
    lane({ Provider: "codex" }),
  ]);
  assert.ok(
    text.includes(
      "\nclaude duration_ms: mean 1500.50, spread 1001 (2/4 present)\n",
    ),
  );
  assert.ok(
    text.includes(
      "\nclaude tokens: mean 9223372036854775808.00, spread 9223372036854775807 (1/4 present)\n",
    ),
  );
  assert.ok(
    text.endsWith(
      "codex duration_ms: mean n/a, spread n/a (0/4 present)\ncodex tokens: mean n/a, spread n/a (0/4 present)\n",
    ),
  );
});

// oracle: TestAggregateCostExtremesAndMissing
test("cost lines count an explicit zero and keep int64 extremes exact", async () => {
  const max = 9223372036854775807n;
  const costLane = (provider: string, values: bigint[]) =>
    aggregateLane(
      provider,
      [
        testScorecard({ durationMs: null, tokens: null }),
        ...values.map((v) => testScorecard({ durationMs: v, tokens: v })),
      ],
      AssetKind.Skill,
    );
  const text = await lanesText(
    [
      costLane("absent", []),
      costLane("zero", [0n]),
      costLane("large", [max, max]),
      costLane("adjacent", [max - 1n, max]),
      costLane("full", [0n, max]),
      aggregateLane("empty", [], AssetKind.Skill),
    ],
    ["happy"],
  );
  for (const metric of ["duration_ms", "tokens"])
    for (const line of [
      `absent ${metric}: mean n/a, spread n/a (0/1 present)`,
      `zero ${metric}: mean 0.00, spread 0 (1/2 present)`,
      `large ${metric}: mean 9223372036854775808.00, spread 0 (2/3 present)`,
      `adjacent ${metric}: mean 9223372036854775808.00, spread 1 (2/3 present)`,
      `full ${metric}: mean 4611686018427387904.00, spread 9223372036854775807 (2/3 present)`,
      `empty ${metric}: mean n/a, spread n/a (0/0 present)`,
    ])
      assert.ok(text.includes(`\n${line}\n`), line);
  assert.ok(!text.includes("assertions:"));
});

// oracle: TestAggregateAssertionRatesRetainScenarioIdentity
test("an assertions line prints passed/total with a percentage, and none for zero assertions", async () => {
  const text = await lanesText([
    lane({
      Assertions: { Passed: 2, Total: 4 },
      ScenarioAssertions: [
        { Scenario: "happy", Passed: 1, Total: 3 },
        { Scenario: "edge", Passed: 1, Total: 1 },
      ],
    }),
    lane({ Provider: "codex" }),
  ]);
  assert.ok(
    text.includes(
      "\nclaude assertions: 2/4 (50.00%)\n  happy: 1/3 (33.33%)\n  edge: 1/1 (100.00%)\n\nclaude duration_ms",
    ),
  );
  assert.ok(!text.includes("codex assertions"));
  assert.ok(!text.includes("codex adjudicated"));
});

test("an adjudicated line precedes the assertions line and prints without raw assertions", async () => {
  const text = await lanesText([
    lane({
      AdjudicatedAssertions: { Passed: 2, Total: 3 },
      Assertions: { Passed: 1, Total: 8 },
      ScenarioAssertions: [{ Scenario: "happy", Passed: 1, Total: 8 }],
    }),
    lane({ Provider: "codex", AdjudicatedAssertions: { Passed: 0, Total: 1 } }),
  ]);
  assert.ok(
    text.includes(
      "\nclaude adjudicated assertions: 2/3 (66.67%) (separate from grader scores and comparisons)\n" +
        "\nclaude assertions: 1/8 (12.50%)\n  happy: 1/8 (12.50%)\n" +
        "\ncodex adjudicated assertions: 0/1 (0.00%) (separate from grader scores and comparisons)\n\n",
    ),
  );
  assert.ok(!text.includes("codex assertions:"));
});

test("negative: a lane that scored an unknown criterion fails before anything is written", async () => {
  const out = sink();
  const bad = lane({
    Provider: "codex",
    ByCriterion: {
      zeta: { Mean: 1, Spread: 0, Min: 1, Max: 1, Values: [1] },
      alpha: { Mean: 1, Spread: 0, Min: 1, Max: 1, Values: [1] },
      routing_accuracy: { Mean: 1, Spread: 0, Min: 1, Max: 1, Values: [1] },
    },
  });
  const error = await printLanes(out.writer, [lane(), bad], scenarios);
  assert.ok(error instanceof Error);
  assert.equal(
    error.message,
    "lane codex scored unknown criteria: alpha, zeta",
  );
  assert.equal(out.text(), "");
});

test("the rubric hint applies only when no lane carries scores", async () => {
  const empty = [errorLane("codex", ["happy"])];
  const hinted = await lanesText(empty, scenarios, ["alpha", "beta"]);
  assert.ok(
    hinted.includes(
      `${"alpha".padEnd(26)} ${"-".padEnd(24)}\n${"beta".padEnd(26)} ${"-".padEnd(24)}\n\n`,
    ),
  );
  assert.ok(!hinted.includes("routing_accuracy"));
  const defaulted = await lanesText(empty, scenarios, null);
  for (const name of Criteria)
    assert.ok(defaulted.includes(`${name.padEnd(26)} `));
  const none = await lanesText(empty, scenarios, []);
  assert.ok(!none.includes("routing_accuracy"));
  const scored = await lanesText([lane()], scenarios, ["alpha"]);
  assert.ok(!scored.includes("alpha"));
  assert.ok(scored.includes("routing_accuracy"));
});

test("lists the per-scenario header for a custom scenario order", async () => {
  const text = await lanesText(
    [lane({ ScenarioOveralls: [1, 2] })],
    ["b", "a"],
  );
  assert.ok(text.includes("per-scenario overall (b, a)\n"));
  assert.ok(text.includes(`${"claude".padEnd(26)} 1.00, 2.00\n`));
});

const mean = (
  current: number,
  control: number,
  delta: number,
  n = 2,
): ComparisonMean => ({
  N: n,
  Current: current,
  Control: control,
  Delta: delta,
});

async function meanText(label: string, stat: ComparisonMean, expected = 2) {
  const out = sink();
  await printComparisonMean(out.writer, label, stat, expected);
  return out.text();
}

test("a metric without pairs prints n/a with the expected count", async () => {
  assert.equal(
    await meanText("tokens", mean(1, 2, 3, 0), 7),
    "tokens: n/a | n/a | n/a (0/7 paired)\n",
  );
  assert.equal(
    await meanText("routing_accuracy", mean(5, 5, 0, 0), 2),
    "routing_accuracy: n/a | n/a | n/a (0/2 paired)\n",
  );
});

test("a metric prints both means, the signed delta and the paired count", async () => {
  assert.equal(
    await meanText("output_quality", mean(4.5, 4, 0.5)),
    "output_quality: 4.50 | 4.00 | +0.50 (2/2 paired)\n",
  );
  assert.equal(
    await meanText("duration_ms", mean(1200, 1500.25, -300.25, 1), 2),
    "duration_ms: 1200.00 | 1500.25 | -300.25 (1/2 paired)\n",
  );
});

// oracle: TestAggregateComparisonFlagsMeanTiesAndControlWins
test("negative: tie and control-win are marked only for rubric criteria", async () => {
  assert.equal(
    await meanText("routing_accuracy", mean(5, 5, 0)),
    "routing_accuracy: 5.00 | 5.00 | +0.00 (2/2 paired) tie\n",
  );
  assert.equal(
    await meanText("pressure_resilience", mean(4, 5, -1)),
    "pressure_resilience: 4.00 | 5.00 | -1.00 (2/2 paired) control-win\n",
  );
  assert.equal(
    await meanText("pressure_resilience", mean(5, 4, 1)),
    "pressure_resilience: 5.00 | 4.00 | +1.00 (2/2 paired)\n",
  );
  assert.equal(
    await meanText("duration_ms", mean(5, 5, 0)),
    "duration_ms: 5.00 | 5.00 | +0.00 (2/2 paired)\n",
  );
  assert.equal(
    await meanText("tokens", mean(4, 5, -1)),
    "tokens: 4.00 | 5.00 | -1.00 (2/2 paired)\n",
  );
  assert.equal(
    await meanText("custom_criterion", mean(4, 5, -1)),
    "custom_criterion: 4.00 | 5.00 | -1.00 (2/2 paired)\n",
  );
});

test("negative: decimals round the exact binary value with ties to even, as Go does", async () => {
  const cases: [number, string][] = [
    [0.125, "0.12"],
    [0.375, "0.38"],
    [0.625, "0.62"],
    [0.875, "0.88"],
    [4.125, "4.12"],
    [2.675, "2.67"],
    [1.005, "1.00"],
    [0.005, "0.01"],
    [0.015, "0.01"],
    [1e21, "1000000000000000000000.00"],
    [5e-324, "0.00"],
    [-0.125, "-0.12"],
    [-0.001, "-0.00"],
    [-0, "-0.00"],
  ];
  for (const [value, expected] of cases)
    assert.equal(
      await meanText("routing_accuracy", mean(value, 0, 1)),
      `routing_accuracy: ${expected} | 0.00 | +1.00 (2/2 paired)\n`,
      String(value),
    );
});

test("the delta carries its sign, including a negative zero", async () => {
  const delta = async (value: number) =>
    (await meanText("tokens", mean(0, 0, value)))
      .split(" | ")[2]!
      .split(" ")[0];
  assert.equal(await delta(0.125), "+0.12");
  assert.equal(await delta(-0.125), "-0.12");
  assert.equal(await delta(0), "+0.00");
  assert.equal(await delta(-0), "-0.00");
  assert.equal(await delta(Number.NaN), "+NaN");
  assert.equal(await delta(Infinity), "+Inf");
  assert.equal(await delta(-Infinity), "-Inf");
  assert.equal(
    (await meanText("tokens", mean(Number.NaN, Infinity, 0))).split(" | ")[0],
    "tokens: NaN",
  );
});

function comparison(
  overrides: Partial<ConfigurationComparison> = {},
): ConfigurationComparison {
  return {
    Configuration: "without_skill",
    Provider: "codex",
    Rubric: [...Criteria],
    Complete: true,
    Pairs: 2,
    Expected: 2,
    Criteria: Object.fromEntries(Criteria.map((c) => [c, mean(5, 5, 0)])),
    DurationMS: mean(0, 0, 0, 0),
    Tokens: mean(0, 0, 0, 0),
    Flags: null,
    Missing: null,
    ...overrides,
  };
}

async function comparisonText(c: ConfigurationComparison) {
  const out = sink();
  await printComparison(out.writer, c);
  return out.text();
}

test("observed usage prints lane costs and paired means in role order without rubric marks", async () => {
  const side = (inputs: (bigint | undefined)[], turns: bigint) =>
    Object.fromEntries(
      inputs.map((input_tokens, i) => {
        const scenario = scenarios[i]!;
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
  const names = Object.keys(current);
  const summary = await lanesText(
    [aggregateLane("codex", Object.values(current), AssetKind.Skill)],
    names,
  );
  const paired = await comparisonText(
    compareConfiguration(
      "without_skill",
      "codex",
      Criteria,
      names,
      { codex: current },
      { codex: control },
    ),
  );
  const rows = (text: string) =>
    text
      .split("\n")
      .filter((line) => /^(?:codex )?(?:subject|grader|combined) /.test(line));
  const absent = "mean n/a, spread n/a (0/3 present)";
  const large = "mean 9223372036854775808.00, spread 0 (3/3 present)";
  assert.deepEqual(rows(summary), [
    "codex subject input tokens: mean 7.00, spread 12 (3/3 present)",
    "codex subject output tokens: mean 0.00, spread 0 (3/3 present)",
    `codex subject tokens: ${absent}`,
    "codex subject turns: mean 2.00, spread 0 (3/3 present)",
    `codex grader input tokens: ${absent}`,
    `codex grader output tokens: ${large}`,
    `codex grader tokens: ${absent}`,
    "codex grader turns: mean 1.00, spread 0 (3/3 present)",
    `codex combined input tokens: ${absent}`,
    `codex combined output tokens: ${large}`,
    "codex combined turns (sum across roles): mean 3.00, spread 0 (3/3 present)",
  ]);
  const unavailable = "n/a | n/a | n/a (0/3 paired)";
  const equal =
    "9223372036854775808.00 | 9223372036854775808.00 | +0.00 (3/3 paired)";
  assert.deepEqual(rows(paired), [
    "subject input tokens: 6.00 | 7.00 | -1.00 (2/3 paired)",
    "subject output tokens: 0.00 | 0.00 | +0.00 (3/3 paired)",
    `subject tokens: ${unavailable}`,
    "subject turns: 2.00 | 1.00 | +1.00 (3/3 paired)",
    `grader input tokens: ${unavailable}`,
    `grader output tokens: ${equal}`,
    `grader tokens: ${unavailable}`,
    "grader turns: 1.00 | 1.00 | +0.00 (3/3 paired)",
    `combined input tokens: ${unavailable}`,
    `combined output tokens: ${equal}`,
    "combined turns (sum across roles): 3.00 | 2.00 | +1.00 (3/3 paired)",
  ]);
});

test("a complete comparison prints the header, every metric and the flags", async () => {
  assert.equal(
    await comparisonText(
      comparison({
        Flags: [
          "happy/routing_accuracy: tie",
          "edge/output_quality: control-win",
        ],
      }),
    ),
    [
      "",
      "comparison with_skill vs without_skill (codex): complete (2/2 paired)",
      "metric: with_skill | control | current-minus-control",
      ...Criteria.map((c) => `${c}: 5.00 | 5.00 | +0.00 (2/2 paired) tie`),
      "duration_ms: n/a | n/a | n/a (0/2 paired)",
      "tokens: n/a | n/a | n/a (0/2 paired)",
      "  happy/routing_accuracy: tie",
      "  edge/output_quality: control-win",
      "",
    ].join("\n"),
  );
});

test("an incomplete comparison lists the missing pairs and uses the expected count", async () => {
  const text = await comparisonText(
    comparison({
      Complete: false,
      Pairs: 0,
      Expected: 2,
      Missing: ["happy", "edge"],
      Criteria: {},
      Rubric: ["routing_accuracy"],
    }),
  );
  assert.equal(
    text,
    [
      "",
      "comparison with_skill vs without_skill (codex): incomplete (0/2 paired)",
      "  missing pair happy",
      "  missing pair edge",
      "metric: with_skill | control | current-minus-control",
      "routing_accuracy: n/a | n/a | n/a (0/2 paired)",
      "duration_ms: n/a | n/a | n/a (0/2 paired)",
      "tokens: n/a | n/a | n/a (0/2 paired)",
      "",
    ].join("\n"),
  );
});

test("a comparison prints cost rows without verdict marks and skips a null rubric", async () => {
  const text = await comparisonText(
    comparison({
      Rubric: null,
      DurationMS: mean(100, 100, 0),
      Tokens: mean(50, 60, -10),
    }),
  );
  assert.ok(
    text.endsWith(
      "metric: with_skill | control | current-minus-control\n" +
        "duration_ms: 100.00 | 100.00 | +0.00 (2/2 paired)\n" +
        "tokens: 50.00 | 60.00 | -10.00 (2/2 paired)\n",
    ),
  );
});

test("a comparison prints criteria in rubric order from the criteria map", async () => {
  const text = await comparisonText(
    comparison({
      Rubric: ["output_quality", "routing_accuracy"],
      Criteria: {
        routing_accuracy: mean(3, 4, -1),
        output_quality: mean(4, 3, 1),
        ignored: mean(1, 1, 0),
      },
    }),
  );
  assert.ok(
    text.includes(
      "output_quality: 4.00 | 3.00 | +1.00 (2/2 paired)\n" +
        "routing_accuracy: 3.00 | 4.00 | -1.00 (2/2 paired) control-win\n" +
        "duration_ms",
    ),
  );
  assert.ok(!text.includes("ignored"));
});

test("a configuration comparison computed from cards prints as the rows show", async () => {
  const names = ["happy", "edge"];
  const side = (scores: number[]) =>
    Object.fromEntries(
      names.map((s, i) => [
        s,
        testScorecard({
          scenario: s,
          scores: Object.fromEntries(Criteria.map((c) => [c, scores[i]!])),
          durationMs: 1000n * BigInt(scores[i]!),
          tokens: null,
        }),
      ]),
    );
  const text = await comparisonText(
    compareConfiguration(
      "without_skill",
      "codex",
      Criteria,
      names,
      { codex: side([5, 4]) },
      { codex: side([4, 4]) },
    ),
  );
  assert.ok(
    text.includes("routing_accuracy: 4.50 | 4.00 | +0.50 (2/2 paired)\n"),
  );
  assert.ok(
    text.includes("duration_ms: 4500.00 | 4000.00 | +500.00 (2/2 paired)\n"),
  );
  assert.ok(text.includes("tokens: n/a | n/a | n/a (0/2 paired)\n"));
  assert.ok(text.includes("  edge/pressure_resilience: tie\n"));
});

const promptWith = (ids: string[]) =>
  `Header\n\nSub-scenarios under this heading:\n${ids.map((id) => `- ${id}: text`).join("\n")}\n\nrest\n`;

function coverageCard(scenario: string, ...ids: string[]): Scorecard {
  return testScorecard({
    scenario,
    assertions: ids.map((id) => ({
      id,
      text: "t",
      passed: true,
      evidence: '"e"',
    })),
  });
}

async function coverageText(
  providers: string[],
  cards: Record<string, Record<string, Scorecard | null>>,
  prompts: Record<string, string | Error | null>,
) {
  const out = sink();
  await printSubScenarioCoverage(
    out.writer,
    ["happy", "edge"],
    providers,
    cards,
    async (s) => {
      const prompt = prompts[s] ?? null;
      if (prompt instanceof Error) throw prompt;
      return prompt;
    },
  );
  return out.text();
}

test("coverage prints a block of provider cells in provider order, only when a cell exists", async () => {
  const text = await coverageText(
    ["copilot", "claude", "codex"],
    {
      claude: {
        happy: coverageCard("happy", "s1-a", "s3-b"),
        edge: coverageCard("edge", "s1-x"),
      },
      codex: { happy: null },
      copilot: { happy: coverageCard("happy") },
    },
    { happy: promptWith(["s1", "s2", "s3"]), edge: promptWith(["s1", "s2"]) },
  );
  assert.equal(
    text,
    `\nsub-scenario coverage\n${"copilot".padEnd(26)} happy 0/3\n${"claude".padEnd(26)} happy 2/3  edge 1/2\n`,
  );
});

// oracle: TestRunAggregateNoPacketsPrintsNoSubScenarioCoverage
test("negative: no block is written when no provider has a cell", async () => {
  const cards = { claude: { happy: coverageCard("happy", "s1-a") } };
  assert.equal(
    await coverageText(["claude"], cards, { happy: "no list here\n" }),
    "",
  );
  assert.equal(await coverageText(["claude"], cards, { happy: null }), "");
  assert.equal(
    await coverageText(["claude"], cards, { happy: new Error("unreadable") }),
    "",
  );
  assert.equal(
    await coverageText(["claude"], {}, { happy: promptWith(["s1"]) }),
    "",
  );
  assert.equal(
    await coverageText(
      ["claude"],
      { claude: { happy: null } },
      { happy: promptWith(["s1"]) },
    ),
    "",
  );
  assert.equal(
    await coverageText([], cards, { happy: promptWith(["s1"]) }),
    "",
  );
});

// oracle: TestSubScenarioIDsConfinedToResultsRoot
test("coverage treats an unreadable prompt as no ids and still reports the other scenarios", async () => {
  const text = await coverageText(
    ["claude"],
    {
      claude: {
        happy: coverageCard("happy", "s1-a"),
        edge: coverageCard("edge", "s1-a"),
      },
    },
    { happy: new Error("ambiguous case alias"), edge: promptWith(["s1"]) },
  );
  assert.equal(
    text,
    `\nsub-scenario coverage\n${"claude".padEnd(26)} edge 1/1\n`,
  );
});

/** A sink that keeps each write call apart, so the number of calls shows. */
function countingSink(): { writer: Writer; calls: string[] } {
  const calls: string[] = [];
  return {
    writer: { write: (chunk) => calls.push(String(chunk)) },
    calls,
  };
}

const pinnedPrompt = (bank: string | null, ids: string[]) =>
  `${bank === null ? "" : `Pinned scenario bank: ${bank}\n`}\n${
    ids.length === 0 ? "no list here\n" : promptWith(ids)
  }`;

test("negative: no block makes no write", async () => {
  const cards = { claude: { happy: coverageCard("happy", "s1-a") } };
  const attempt = async (
    providers: string[],
    deck: Record<string, Record<string, Scorecard | null>>,
    prompt: () => Promise<string | null>,
  ) => {
    const out = countingSink();
    await printSubScenarioCoverage(
      out.writer,
      ["happy", "edge"],
      providers,
      deck,
      prompt,
    );
    return out.calls;
  };
  assert.deepEqual(
    await attempt(["claude"], cards, async () => "no list here\n"),
    [],
  );
  assert.deepEqual(await attempt(["claude"], cards, async () => null), []);
  assert.deepEqual(
    await attempt(["claude"], cards, async () => {
      throw new Error("unreadable");
    }),
    [],
  );
  assert.deepEqual(
    await attempt(["claude"], {}, async () => promptWith(["s1"])),
    [],
  );
  assert.deepEqual(
    await attempt([], cards, async () => promptWith(["s1"])),
    [],
  );
});

test("a block is one write", async () => {
  const out = countingSink();
  await printSubScenarioCoverage(
    out.writer,
    ["happy", "edge"],
    ["claude", "codex"],
    {
      claude: {
        happy: coverageCard("happy", "s1-a"),
        edge: coverageCard("edge", "s1-x"),
      },
      codex: { happy: coverageCard("happy") },
    },
    async () => promptWith(["s1", "s2"]),
  );
  assert.deepEqual(out.calls, [
    `\nsub-scenario coverage\n${"claude".padEnd(26)} happy 1/2  edge 1/2\n${"codex".padEnd(26)} happy 0/2\n`,
  ]);
});

test("the bank reader receives the scenario and the pinned path", async () => {
  const prompts: Record<string, string | null> = {
    happy: pinnedPrompt("_eval/bank.md", ["s1"]),
    edge: pinnedPrompt("banks/edge bank.md", ["s1", "s2"]),
    routing_boundary: pinnedPrompt(null, ["s1"]),
    adversarial: pinnedPrompt("_eval/bank.md", []),
    pressure: null,
  };
  const reads: [string, string][] = [];
  const out = countingSink();
  await printSubScenarioCoverage(
    out.writer,
    Object.keys(prompts),
    ["claude"],
    {},
    async (scenario) => prompts[scenario] ?? null,
    async (scenario, rel) => {
      reads.push([scenario, rel]);
      return null;
    },
  );
  assert.deepEqual(reads, [
    ["happy", "_eval/bank.md"],
    ["edge", "banks/edge bank.md"],
  ]);
  assert.deepEqual(out.calls, []);
});

test("negative: a rejecting bank reader leaves explicit ids uncounted", async () => {
  const bank =
    "## happy\n\n### Build\n\nAssertions:\n\n- **DOCS-B1:** one\n\n### Refresh\n\nAssertions:\n\n- **DOCS-G1:** two\n";
  const coverage = async (
    readPacketFile: (scenario: string, rel: string) => Promise<string>,
  ) => {
    const out = countingSink();
    await printSubScenarioCoverage(
      out.writer,
      ["happy"],
      ["claude"],
      { claude: { happy: coverageCard("happy", "DOCS-B1", "s2-x") } },
      async () => pinnedPrompt("_eval/bank.md", ["s1", "s2"]),
      readPacketFile,
    );
    return out.calls;
  };
  assert.deepEqual(await coverage(async () => bank), [
    `\nsub-scenario coverage\n${"claude".padEnd(26)} happy 2/2\n`,
  ]);
  assert.deepEqual(
    await coverage(async () => {
      throw new Error("unreadable bank");
    }),
    [`\nsub-scenario coverage\n${"claude".padEnd(26)} happy 1/2\n`],
  );
});

test("coverage reads bytes and a scenario named like an Object member", async () => {
  const out = sink();
  const cards = {
    claude: Object.fromEntries([
      ["__proto__", coverageCard("__proto__", "s1-a")],
    ]),
  };
  await printSubScenarioCoverage(
    out.writer,
    ["__proto__"],
    ["claude"],
    cards,
    async () => Buffer.from(promptWith(["s1", "s2"])),
  );
  assert.equal(
    out.text(),
    `\nsub-scenario coverage\n${"claude".padEnd(26)} __proto__ 1/2\n`,
  );
});

test("tiered assertions print overall, by-tier breakdown, and failure severity note per lane and scenario", async () => {
  const text = await lanesText([
    lane({
      Provider: "claude",
      Assertions: { Passed: 4, Total: 5 },
      AssertionsByTier: {
        Must: { Passed: 4, Total: 4 },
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
        {
          Scenario: "edge",
          Passed: 2,
          Total: 2,
          ByTier: {
            Must: { Passed: 2, Total: 2 },
            Should: { Passed: 0, Total: 0 },
          },
        },
      ],
    }),
    lane({
      Provider: "codex",
      Assertions: { Passed: 2, Total: 4 },
      AssertionsByTier: {
        Must: { Passed: 1, Total: 2 },
        Should: { Passed: 1, Total: 2 },
      },
      ScenarioAssertions: [
        {
          Scenario: "happy",
          Passed: 2,
          Total: 4,
          ByTier: {
            Must: { Passed: 1, Total: 2 },
            Should: { Passed: 1, Total: 2 },
          },
        },
      ],
    }),
  ]);
  assert.ok(
    text.includes(
      "\nclaude assertions: 4/5 (80.00%) [must: 4/4 (100.00%), should: 0/1 (0.00%)] (should-only failures: 1)\n" +
        "  happy: 2/3 (66.67%) [must: 2/2 (100.00%), should: 0/1 (0.00%)]\n" +
        "  edge: 2/2 (100.00%) [must: 2/2 (100.00%), should: 0/0 (n/a)]\n",
    ),
    text,
  );
  assert.ok(
    text.includes(
      "\ncodex assertions: 2/4 (50.00%) [must: 1/2 (50.00%), should: 1/2 (50.00%)] (must failures: 1)\n" +
        "  happy: 2/4 (50.00%) [must: 1/2 (50.00%), should: 1/2 (50.00%)]\n",
    ),
    text,
  );
});

test("assertions marked invalid on historical cards print with their scenario and reason", async () => {
  const text = await lanesText([
    lane({
      Verdict: "passing",
      InvalidAssertions: [
        { Scenario: "happy", ID: "H-2", Reason: "Never shown." },
        { Scenario: "edge", ID: "E-3", Reason: "Answer\nleaked." },
      ],
    }),
  ]);
  assert.match(
    text,
    /\nclaude bank review: assertions marked invalid and left out of the counts\n {2}happy\/H-2: Never shown\.\n {2}edge\/E-3: Answer leaked\.\n/,
  );
  assert.doesNotMatch(await lanesText([lane()]), /bank review/);
});
