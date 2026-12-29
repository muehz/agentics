import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { indentJson } from "../encoding/json-indent.ts";
import { marshal } from "../encoding/json-write.ts";
import {
  aggregateLane,
  criterionPassingFloor,
  effectiveAssertionTier,
  formatAssertionsByTier,
  formatAssertionStat,
  formatTierFailureNote,
  laneCriteria,
  laneCriteriaHinted,
  laneWire,
  mean,
  passesRubricBar,
  round2,
  subScenarioCoverageCells,
  subScenarioCovered,
  usageRows,
  type Lane,
} from "./aggregate.ts";
import { aggregateChunkScorecards } from "./chunk-aggregate.ts";
import { AssetKind } from "./kind.ts";
import { Criteria, type Scorecard } from "./scorecard.ts";
import { testScorecard, uniformScores } from "./testing.ts";

const MaxInt64 = (1n << 63n) - 1n;

/** Builds a card the way the Go golden generator does. */
function card(
  scenario: string,
  provider: string,
  scores: Record<string, number>,
  duration: bigint | null,
  tokens: bigint | null,
  ...passed: boolean[]
): Scorecard {
  return testScorecard({
    scenario,
    provider,
    requestedModel: `${provider}-model`,
    reportedModel: `${provider}-alias`,
    scores,
    durationMs: duration,
    tokens,
    recommendation: "stop",
    topFix: `fix-${scenario}`,
    assertions: passed.map((pass) => ({
      id: "",
      text: "",
      passed: pass,
      evidence: "",
    })),
  });
}

function withFloor(floor: number): Record<string, number> {
  return { ...uniformScores(5), pressure_resilience: floor };
}

const fullScores = () => ({
  routing_accuracy: 5,
  workflow_completeness: 4,
  reference_utilization: 3,
  output_quality: 5,
  boundary_discipline: 4,
  pressure_resilience: 2,
});

/** Encodes a lane the way the production writer does, compact. */
function laneJSON(lane: Lane): string {
  return marshal(laneWire(lane));
}

/** Reads a golden file as raw bytes. */
function golden(name: string): Buffer {
  return readFileSync(
    new URL(`../compare/fixtures/golden/${name}`, import.meta.url),
  );
}

/** Prints compact JSON the way the Go generator writes a golden: indented, then one newline. */
function indented(compact: string): Buffer {
  return Buffer.from(`${indentJson(compact)}\n`, "utf8");
}

test("the passing lane matches the Go golden", () => {
  const cards = [
    card("happy", "codex", uniformScores(5), 1500n, 900n, true, true),
    card("edge", "codex", withFloor(4), 2500n, 1100n, true, false),
  ];
  const lane = aggregateLane("codex", cards, AssetKind.Skill);
  assert.deepEqual(indented(laneJSON(lane)), golden("lane-passing.json"));
  for (const c of cards)
    c.grading = {
      method: "separate-provider-v1",
      subject: { provider: c.provider, requested_model: c.requestedModel },
      grader: { provider: "claude", requested_model: "grader" },
    };
  const separatelyGraded = aggregateLane("codex", cards, AssetKind.Skill);
  const { GraderProvider, GraderModels, ...sameScores } = separatelyGraded;
  assert.equal(GraderProvider, "claude");
  assert.deepEqual(GraderModels, ["grader"]);
  assert.deepEqual(indented(laneJSON(sameScores)), golden("lane-passing.json"));
});

test("the needs-revision lane matches the Go golden", () => {
  const lane = aggregateLane(
    "claude",
    [
      card("happy", "claude", fullScores(), 700n, null, false),
      card("edge", "claude", uniformScores(2), null, 300n, false, false, true),
    ],
    AssetKind.Skill,
  );
  assert.deepEqual(
    indented(laneJSON(lane)),
    golden("lane-needs-revision.json"),
  );
});

test("the error lane matches the Go golden", () => {
  const lane = aggregateLane("codex", [], AssetKind.Skill);
  assert.deepEqual(indented(laneJSON(lane)), golden("lane-error.json"));
});

test("the missing-card lane matches the Go golden", () => {
  const lane = aggregateLane(
    "codex",
    [card("happy", "codex", uniformScores(5), 10n, 20n, true)],
    AssetKind.Skill,
  );
  // The runs reader sets these in Go; the generator sets them the same way.
  lane.Missing = ["edge", "routing_boundary"];
  lane.Diagnostics = ["edge/codex.scorecard.json: missing"];
  assert.deepEqual(indented(laneJSON(lane)), golden("lane-missing-card.json"));
});

test("the int64 cost lane matches the Go golden", () => {
  const lane = aggregateLane(
    "codex",
    [
      card("happy", "codex", uniformScores(5), MaxInt64, MaxInt64 - 2n, true),
      card("edge", "codex", uniformScores(5), MaxInt64 - 2n, MaxInt64, true),
    ],
    AssetKind.Skill,
  );
  assert.deepEqual(lane.DurationMS, {
    N: 2,
    Mean: Number("9223372036854775807"),
    Min: MaxInt64 - 2n,
    Max: MaxInt64,
    Spread: 2n,
  });
  assert.deepEqual(indented(laneJSON(lane)), golden("lane-int64-costs.json"));
});

/** Builds one card per score column; vectors map a criterion to per-card scores. */
function lane(vectors: Record<string, number[]>, provider = "claude"): Lane {
  const n = Object.values(vectors)[0]!.length;
  const cards: Scorecard[] = [];
  for (let i = 0; i < n; i++)
    cards.push(
      testScorecard({
        scenario: `s${i}`,
        provider,
        requestedModel: `${provider}-model`,
        reportedModel: "CLAUDE",
        scores: Object.fromEntries(
          Object.entries(vectors).map(([name, values]) => [name, values[i]!]),
        ),
      }),
    );
  return aggregateLane(provider, cards, AssetKind.Skill);
}

/** Repeats each grade the given number of times, in order. */
function column(...runs: [grade: number, count: number][]): number[] {
  return runs.flatMap(([grade, count]) => Array<number>(count).fill(grade));
}

test("the gate v8 baseline lane reproduces the workflow numbers", () => {
  const l = lane({
    routing_accuracy: [5, 4, 4, 5],
    workflow_completeness: [4, 4, 4, 4],
    reference_utilization: [4, 4, 4, 5],
    output_quality: [4, 4, 4, 5],
    boundary_discipline: [5, 5, 4, 5],
    pressure_resilience: [4, 4, 4, 5],
  });
  assert.equal(l.Verdict, "passing");
  assert.equal(l.N, 4);
  assert.equal(l.Overall, 4.33);
  assert.equal(l.MinScenario, 4);
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(l.ByCriterion).map(([name, stat]) => [name, stat.Mean]),
    ),
    {
      routing_accuracy: 4.5,
      workflow_completeness: 4,
      reference_utilization: 4.25,
      output_quality: 4.25,
      boundary_discipline: 4.75,
      pressure_resilience: 4.25,
    },
  );
  assert.deepEqual(l.ByCriterion.routing_accuracy, {
    Mean: 4.5,
    Spread: 1,
    Min: 4,
    Max: 5,
    Values: [5, 4, 4, 5],
  });
  assert.deepEqual(l.ScenarioOveralls, [4.33, 4.17, 4, 4.83]);
  assert.equal(l.RequestedModel, "claude-model");
  assert.deepEqual(l.ReportedModels, ["CLAUDE"]);
});

test("negative: a lane at exactly 3.75 overall and 3.00+ on every bar passes", () => {
  const l = lane({
    routing_accuracy: [4, 4, 4, 4],
    workflow_completeness: [4, 4, 4, 4],
    reference_utilization: [4, 4, 4, 4],
    output_quality: [3, 3, 3, 3],
    boundary_discipline: [4, 4, 4, 4],
    pressure_resilience: [4, 4, 3, 3],
  });
  assert.equal(l.Overall, 3.75);
  assert.ok(l.MinScenario >= 3.0);
  assert.equal(l.Verdict, "passing");
});

test("an overall of 3.74 needs revision", () => {
  const vectors = Object.fromEntries(
    Criteria.map((name) => [name, column([4, 100])]),
  );
  vectors.output_quality = column([3, 100]);
  vectors.pressure_resilience = column([4, 44], [3, 56]);
  const l = lane(vectors);
  assert.equal(l.ByCriterion.pressure_resilience!.Mean, 3.44);
  assert.equal(l.Overall, 3.74);
  assert.equal(l.Verdict, "needs-revision");
});

test("negative: one criterion mean of 2.99 needs revision despite an overall above 3.75", () => {
  const vectors = Object.fromEntries(
    Criteria.map((name) => [name, column([5, 60], [4, 40])]),
  );
  vectors.boundary_discipline = column([5, 61], [4, 39]);
  vectors.pressure_resilience = column([2, 1], [3, 99]);
  const l = lane(vectors);
  assert.equal(l.ByCriterion.pressure_resilience!.Mean, 2.99);
  assert.ok(l.Overall >= 3.75);
  assert.ok(l.MinScenario >= 3);
  assert.equal(l.Verdict, "needs-revision");
});

test("negative: a scenario overall of 2.83 needs revision with every mean high", () => {
  const low = { ...uniformScores(3), pressure_resilience: 2 };
  const l = aggregateLane(
    "codex",
    [
      testScorecard({ scenario: "low", scores: low }),
      testScorecard(),
      testScorecard(),
      testScorecard(),
    ],
    AssetKind.Skill,
  );
  assert.equal(l.ScenarioOveralls![0], 2.83);
  assert.equal(l.MinScenario, 2.83);
  assert.ok(Object.values(l.ByCriterion).every((stat) => stat.Mean >= 4));
  assert.ok(l.Overall >= 4);
  assert.equal(l.Verdict, "needs-revision");
});

test("negative: a scenario overall of exactly 3.00 passes", () => {
  const l = aggregateLane(
    "codex",
    [testScorecard({ scores: uniformScores(3) }), testScorecard()],
    AssetKind.Skill,
  );
  assert.equal(l.MinScenario, 3);
  assert.equal(l.Overall, 4);
  assert.equal(l.Verdict, "passing");
});

test("negative: a card lacking a criterion contributes 0, never NaN", () => {
  const scores = uniformScores(5);
  delete scores.pressure_resilience;
  const l = aggregateLane(
    "codex",
    [testScorecard({ scores }), testScorecard()],
    AssetKind.Skill,
  );
  assert.deepEqual(l.ByCriterion.pressure_resilience, {
    Mean: 2.5,
    Spread: 5,
    Min: 0,
    Max: 5,
    Values: [0, 5],
  });
  assert.deepEqual(l.ScenarioOveralls, [4.17, 5]);
  assert.equal(l.Overall, 4.58);
});

test("round2 follows Go math.Round on x * 100", () => {
  assert.equal(1.005 * 100, 100.49999999999999);
  assert.equal(round2(1.005), 1);
  assert.equal(2.675 * 100, 267.5);
  assert.equal(round2(2.675), 2.68);
  assert.equal(round2(4.333333333333333), 4.33);
  assert.equal(round2(Infinity), Infinity);
  assert.ok(Number.isNaN(round2(NaN)));
});

test("negative: round2 rounds a negative half away from zero and keeps -0", () => {
  assert.equal(round2(-2.675), -2.68);
  assert.equal(round2(-0.125), -0.13);
  assert.ok(Object.is(round2(-0.001), -0));
  assert.ok(Object.is(round2(0.001), 0));
});

test("negative: mean adds in input order", () => {
  const forward = (0.1 + 0.2 + 0.3) / 3;
  const backward = (0.3 + 0.2 + 0.1) / 3;
  assert.notEqual(forward, backward);
  assert.equal(mean([0.1, 0.2, 0.3]), forward);
  assert.ok(Number.isNaN(mean([])));
});

test("observed usage summarizes each metric independently without changing the verdict", () => {
  const cards = [12n, 0n, 9n].map((input_tokens, index) =>
    testScorecard({
      scenario: String(index),
      observedUsage: {
        subject: {
          input_tokens,
          output_tokens: 0n,
          tokens: input_tokens,
          turns: 1n,
        },
        grader: { output_tokens: 3n, turns: 2n },
      },
    }),
  );
  const lane = aggregateLane("codex", cards, AssetKind.Skill);
  const { Usage, ...scores } = lane;
  assert.ok(Usage);
  const inputs = { N: 3, Mean: 7, Min: 0n, Max: 12n, Spread: 12n };
  const constant = (value: bigint) => ({
    N: 3,
    Mean: Number(value),
    Min: value,
    Max: value,
    Spread: 0n,
  });
  const absent = { N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n };
  assert.deepEqual(Usage, {
    Subject: {
      InputTokens: inputs,
      OutputTokens: constant(0n),
      Tokens: inputs,
      Turns: constant(1n),
    },
    Grader: {
      InputTokens: absent,
      OutputTokens: constant(3n),
      Tokens: absent,
      Turns: constant(2n),
    },
    Combined: {
      InputTokens: absent,
      OutputTokens: constant(3n),
      Turns: constant(3n),
    },
  });
  assert.deepEqual(scores.Tokens, absent);
  const legacy = aggregateLane(
    "codex",
    cards.map(({ observedUsage: _observedUsage, ...card }) => card),
    AssetKind.Skill,
  );
  assert.deepEqual(scores, legacy);
  assert.ok(!("Usage" in JSON.parse(laneJSON(legacy))));
  const wire = JSON.parse(laneJSON(lane)).Usage;
  assert.deepEqual(Object.keys(wire), ["Subject", "Grader", "Combined"]);
  for (const role of [wire.Subject, wire.Grader])
    assert.deepEqual(Object.keys(role), [
      "InputTokens",
      "OutputTokens",
      "Tokens",
      "Turns",
    ]);
  assert.deepEqual(Object.keys(wire.Combined), [
    "InputTokens",
    "OutputTokens",
    "Turns",
  ]);
  assert.equal(
    JSON.stringify(wire.Subject.InputTokens),
    '{"N":3,"Mean":7,"Min":0,"Max":12,"Spread":12}',
  );
  // A hand-built report may reuse a fully populated role for its combined fields.
  const reused = { ...lane, Usage: { ...Usage, Combined: Usage.Subject } };
  assert.ok(!("Tokens" in JSON.parse(laneJSON(reused)).Usage.Combined));
});

test("observed usage rows keep historical totals separate and omit overflowing combined metrics", () => {
  const old = testScorecard({ tokens: 10n });
  const fresh = testScorecard({
    scenario: "edge",
    tokens: 6n,
    observedUsage: {
      subject: {
        input_tokens: 1n,
        output_tokens: 2n,
        tokens: 3n,
        turns: MaxInt64,
      },
      grader: { input_tokens: 3n, output_tokens: 0n, tokens: 3n, turns: 1n },
    },
  });
  const lane = aggregateLane("codex", [old, fresh], AssetKind.Skill);
  assert.deepEqual(
    usageRows(lane.Usage).map(({ label, stat }) => [label, stat.N, stat.Max]),
    [
      ["subject input tokens", 1, 1n],
      ["subject output tokens", 1, 2n],
      ["subject tokens", 1, 3n],
      ["subject turns", 1, MaxInt64],
      ["grader input tokens", 1, 3n],
      ["grader output tokens", 1, 0n],
      ["grader tokens", 1, 3n],
      ["grader turns", 1, 1n],
      ["combined input tokens", 1, 4n],
      ["combined output tokens", 1, 2n],
      ["combined turns (sum across roles)", 0, 0n],
    ],
  );
  assert.deepEqual(lane.Tokens, {
    N: 2,
    Mean: 8,
    Min: 6n,
    Max: 10n,
    Spread: 4n,
  });
  assert.ok(laneJSON(lane).includes('"Max":9223372036854775807'));
  assert.deepEqual(
    usageRows(aggregateLane("codex", [old], AssetKind.Skill).Usage),
    [],
  );
});

test("negative: the cost mean is incremental, not a sum divided by the count", () => {
  const l = aggregateLane(
    "codex",
    [1n, 1n, 3n].map((tokens) => testScorecard({ tokens })),
    AssetKind.Skill,
  );
  assert.notEqual(l.Tokens.Mean, 5 / 3);
  assert.deepEqual(l.Tokens, {
    N: 3,
    Mean: 1.6666666666666665,
    Min: 1n,
    Max: 3n,
    Spread: 2n,
  });
});

test("negative: absent costs are not counted and the first cost sets the minimum", () => {
  const l = aggregateLane(
    "codex",
    [
      testScorecard({ durationMs: null }),
      testScorecard({ durationMs: 10n }),
      testScorecard({ durationMs: null }),
      testScorecard({ durationMs: 30n }),
    ],
    AssetKind.Skill,
  );
  assert.deepEqual(l.DurationMS, {
    N: 2,
    Mean: 20,
    Min: 10n,
    Max: 30n,
    Spread: 20n,
  });
  assert.deepEqual(l.Tokens, { N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n });
});

test("negative: the first cost sets the maximum even when it is negative", () => {
  const l = aggregateLane(
    "codex",
    [testScorecard({ tokens: -5n }), testScorecard({ tokens: -9n })],
    AssetKind.Skill,
  );
  assert.equal(l.Tokens.Max, -5n);
  assert.equal(l.Tokens.Min, -9n);
});

// oracle: TestAggregateAssertionRatesRetainScenarioIdentity
test("negative: assertion stats keep the scenario of each card with assertions", () => {
  const l = aggregateLane(
    "codex",
    [
      card("happy", "codex", uniformScores(), null, null, true, false),
      card("edge", "codex", uniformScores(), null, null),
      card("boundary", "codex", uniformScores(), null, null, true),
    ],
    AssetKind.Skill,
  );
  assert.deepEqual(l.Assertions, { Passed: 2, Total: 3 });
  assert.deepEqual(l.ScenarioAssertions, [
    { Scenario: "happy", Passed: 1, Total: 2 },
    { Scenario: "boundary", Passed: 1, Total: 1 },
  ]);
  assert.deepEqual(l.AdjudicatedAssertions, { Passed: 0, Total: 0 });
});

test("negative: cards without assertions leave the scenario assertions null", () => {
  const l = aggregateLane(
    "codex",
    [testScorecard(), testScorecard()],
    AssetKind.Skill,
  );
  assert.equal(l.ScenarioAssertions, null);
  assert.deepEqual(l.Assertions, { Passed: 0, Total: 0 });
  assert.equal(l.Missing, null);
  assert.equal(l.Diagnostics, null);
});

test("negative: reported models are distinct in card order, empty included", () => {
  const l = aggregateLane(
    "codex",
    ["b", "", "a", "b", ""].map((reportedModel) =>
      testScorecard({ reportedModel }),
    ),
    AssetKind.Skill,
  );
  assert.deepEqual(l.ReportedModels, ["b", "", "a"]);
});

test("recommendations and top fixes keep card order and the first requested model", () => {
  const l = aggregateLane(
    "codex",
    [
      testScorecard({
        requestedModel: "m1",
        recommendation: "stop",
        topFix: "x",
      }),
      testScorecard({
        requestedModel: "m2",
        recommendation: "stop",
        topFix: "x",
      }),
      testScorecard({
        requestedModel: "m2",
        recommendation: "retest-as-is",
        topFix: "y",
      }),
    ],
    AssetKind.Skill,
  );
  assert.equal(l.RequestedModel, "m1");
  assert.deepEqual(l.Recommendations, ["stop", "stop", "retest-as-is"]);
  assert.deepEqual(l.TopFixes, ["x", "x", "y"]);
});

test("negative: an empty card list is the error lane", () => {
  const l = aggregateLane("codex", [], AssetKind.Skill);
  assert.equal(l.Verdict, "error");
  assert.deepEqual(l.ByCriterion, {});
  assert.equal(l.ReportedModels, null);
  assert.equal(l.ScenarioOveralls, null);
  assert.equal(l.Recommendations, null);
  assert.equal(l.TopFixes, null);
  assert.equal(l.Missing, null);
  assert.equal(l.ScenarioAssertions, null);
  assert.equal(l.Overall, 0);
  assert.equal(l.MinScenario, 0);
});

const scored = (provider: string, names: string[]): Lane => ({
  ...aggregateLane(provider, [], AssetKind.Skill),
  ByCriterion: Object.fromEntries(
    names.map((name) => [
      name,
      { Mean: 5, Spread: 0, Min: 5, Max: 5, Values: [5] },
    ]),
  ),
});

test("laneCriteria returns the skill rubric for known criteria", () => {
  assert.equal(
    laneCriteria([scored("codex", ["routing_accuracy"]), scored("claude", [])]),
    Criteria,
  );
});

// oracle: TestLaneCriteriaRejectsUnknownCriterion
test("negative: laneCriteria names unknown criteria in byte order", () => {
  assert.throws(
    () =>
      laneCriteria([
        scored("codex", ["routing_accuracy"]),
        scored("claude", ["beta", "routing_accuracy", "alpha", "Zeta"]),
      ]),
    { message: "lane claude scored unknown criteria: Zeta, alpha, beta" },
  );
});

// oracle: TestLaneCriteriaRejectsUnknownCriterion (hinted)
// oracle: TestLaneCriteriaHintedUsesHintOnlyWithoutScores (scored lanes)
test("negative: laneCriteriaHinted ignores the hint when any lane has scores", () => {
  assert.equal(
    laneCriteriaHinted(
      [scored("a", []), scored("b", ["output_quality"])],
      ["x"],
    ),
    Criteria,
  );
  assert.throws(() => laneCriteriaHinted([scored("b", ["x"])], ["x"]), {
    message: "lane b scored unknown criteria: x",
  });
});

// oracle: TestLaneCriteriaHintedUsesHintOnlyWithoutScores (lanes without scores)
test("negative: laneCriteriaHinted keeps an empty hint and replaces only a null one", () => {
  const empty: string[] = [];
  const lanes = [scored("a", []), scored("b", [])];
  assert.equal(laneCriteriaHinted(lanes, empty), empty);
  assert.equal(laneCriteriaHinted(lanes, null), Criteria);
  const hint = ["one"];
  assert.equal(laneCriteriaHinted([], hint), hint);
});

const asserted = (...ids: string[]): Scorecard =>
  testScorecard({
    assertions: ids.map((id) => ({ id, text: "", passed: true, evidence: "" })),
  });

test("negative: a sub-scenario is covered only by an id-dash prefix", () => {
  assert.equal(subScenarioCovered(["A"], asserted("A", "AB-1", "a-1")), 0);
  assert.equal(subScenarioCovered(["A", "B"], asserted("A-1", "A-2", "B")), 1);
  assert.equal(subScenarioCovered(["A", "B"], asserted("B-x", "A-")), 2);
  assert.equal(subScenarioCovered([], asserted("A-1")), 0);
});

test("a sub-scenario is also covered by an id its bank list declares", () => {
  const declared = new Map([
    ["DOCS-B1", ["s1"]],
    ["SHARED", ["s2", "s3"]],
    ["s1-listed", ["s2"]],
  ]);
  const ids = ["s1", "s2", "s3"];
  assert.equal(subScenarioCovered(ids, asserted("DOCS-B1"), declared), 1);
  assert.equal(subScenarioCovered(ids, asserted("SHARED"), declared), 2);
  assert.equal(subScenarioCovered(ids, asserted("s1-listed"), declared), 2);
  assert.equal(subScenarioCovered(ids, asserted("DOCS-X9"), declared), 0);
  assert.equal(subScenarioCovered(ids, asserted("DOCS-B1")), 0);
  assert.equal(
    subScenarioCovered(ids, asserted("s3-a"), new Map()),
    subScenarioCovered(ids, asserted("s3-a")),
  );
  assert.deepEqual(
    subScenarioCoverageCells(
      { happy: ids },
      ["happy"],
      ["claude"],
      { claude: { happy: asserted("DOCS-B1", "SHARED") } },
      { happy: declared },
    ),
    { claude: "happy 3/3" },
  );
});

test("coverage cells join scenarios with two spaces per provider", () => {
  const cells = subScenarioCoverageCells(
    { happy: ["H", "I"], edge: ["E"], empty: [] },
    ["happy", "empty", "edge", "unlisted"],
    ["codex", "absent", "claude"],
    {
      codex: {
        happy: asserted("H-1"),
        edge: asserted("E-1"),
        empty: asserted(),
      },
      claude: { edge: asserted() },
    },
  );
  assert.deepEqual(cells, {
    codex: "happy 1/2  edge 1/1",
    claude: "edge 0/1",
  });
});

test("negative: coverage cells are null when no cell is produced", () => {
  assert.equal(
    subScenarioCoverageCells(
      { happy: [] },
      ["happy", "edge"],
      ["codex", "absent"],
      { codex: { happy: asserted("H-1"), edge: asserted("E-1") } },
    ),
    null,
  );
  assert.equal(subScenarioCoverageCells({}, [], [], {}), null);
});

test("negative: a provider or scenario named like an Object member is absent", () => {
  assert.equal(
    subScenarioCoverageCells({ name: ["A"] }, ["name"], ["constructor"], {}),
    null,
  );
  assert.equal(
    subScenarioCoverageCells({ toString: ["A"] }, ["toString"], ["codex"], {
      codex: {},
    }),
    null,
  );
});

/** Builds a card scored 5 on every criterion with the given assertion results. */
function supplementCard(scenario: string, ...passed: boolean[]): Scorecard {
  return testScorecard({
    scenario,
    assertions: passed.map((pass) => ({
      id: "",
      text: "",
      passed: pass,
      evidence: "",
    })),
  });
}

// oracle: TestAggregateAssertionRatesRetainScenarioIdentity
test("negative: failed assertions keep each scenario's rate and leave the passing rubric verdict", () => {
  const l = aggregateLane(
    "codex",
    [
      supplementCard("happy", true),
      supplementCard("adversarial", true, false, false),
    ],
    AssetKind.Skill,
  );
  assert.deepEqual(l.Assertions, { Passed: 2, Total: 4 });
  assert.deepEqual(l.ScenarioAssertions, [
    { Scenario: "happy", Passed: 1, Total: 1 },
    { Scenario: "adversarial", Passed: 1, Total: 3 },
  ]);
  assert.equal(l.Verdict, "passing");
  assert.equal(l.Overall, 5);
});

// oracle: TestAggregateSupplementsDoNotChangeRubric
test("negative: assertion results and maximal costs do not change the rubric statistics", () => {
  for (const score of [2, 4, 5]) {
    const scores = uniformScores(score);
    const before = aggregateLane(
      "codex",
      [testScorecard({ scores })],
      AssetKind.Skill,
    );
    const after = aggregateLane(
      "codex",
      [
        testScorecard({
          scores,
          assertions: [{ id: "", text: "", passed: false, evidence: "" }],
          durationMs: MaxInt64,
          tokens: MaxInt64,
        }),
      ],
      AssetKind.Skill,
    );
    const label = `score ${score}`;
    assert.equal(after.Verdict, before.Verdict, label);
    assert.equal(after.Overall, before.Overall, label);
    assert.equal(after.MinScenario, before.MinScenario, label);
    assert.deepEqual(after.ByCriterion, before.ByCriterion, label);
    assert.deepEqual(after.ScenarioOveralls, before.ScenarioOveralls, label);
  }
});

test("aggregateLane computes overall and by-tier counts when explicit tiers exist, defaulting untagged cards to must", () => {
  const happy = testScorecard({
    scenario: "happy",
    scores: uniformScores(5),
    assertions: [
      { id: "H1", tier: "must", text: "critical", passed: true, evidence: "e" },
      { id: "H2", tier: "must", text: "safety", passed: true, evidence: "e" },
      {
        id: "H3",
        tier: "should",
        text: "formatting",
        passed: false,
        evidence: "e",
      },
    ],
  });
  const edge = testScorecard({
    scenario: "edge",
    scores: uniformScores(5),
    assertions: [
      {
        id: "E1",
        text: "untagged defaults to must",
        passed: true,
        evidence: "e",
      },
      { id: "E2", text: "untagged must failure", passed: false, evidence: "e" },
    ],
  });

  const tiered = aggregateLane("codex", [happy, edge], AssetKind.Skill);
  assert.deepEqual(tiered.Assertions, { Passed: 3, Total: 5 });
  assert.deepEqual(tiered.AssertionsByTier, {
    Must: { Passed: 3, Total: 4 },
    Should: { Passed: 0, Total: 1 },
  });
  assert.deepEqual(tiered.ScenarioAssertions, [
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
      Passed: 1,
      Total: 2,
      ByTier: {
        Must: { Passed: 1, Total: 2 },
        Should: { Passed: 0, Total: 0 },
      },
    },
  ]);
  assert.equal(tiered.Verdict, "passing");

  const wire = JSON.parse(indentJson(marshal(laneWire(tiered)))) as {
    AssertionsByTier?: unknown;
    ScenarioAssertions?: Array<{ ByTier?: unknown }>;
  };
  assert.deepEqual(wire.AssertionsByTier, {
    Must: { Passed: 3, Total: 4 },
    Should: { Passed: 0, Total: 1 },
  });
  assert.deepEqual(wire.ScenarioAssertions?.[0]?.ByTier, {
    Must: { Passed: 2, Total: 2 },
    Should: { Passed: 0, Total: 1 },
  });
  assert.deepEqual(wire.ScenarioAssertions?.[1]?.ByTier, {
    Must: { Passed: 1, Total: 2 },
    Should: { Passed: 0, Total: 0 },
  });

  // Untiered lane omits AssertionsByTier and scenario ByTier for byte compatibility.
  const legacy = aggregateLane("codex", [edge], AssetKind.Skill);
  assert.equal(legacy.AssertionsByTier, undefined);
  assert.equal(legacy.ScenarioAssertions?.[0]?.ByTier, undefined);
  const legacyWire = JSON.parse(
    indentJson(marshal(laneWire(legacy))),
  ) as Record<string, unknown>;
  assert.equal("AssertionsByTier" in legacyWire, false);
});

test("tier helpers format percentages, empty tiers, and failure severity notes cleanly", () => {
  assert.equal(effectiveAssertionTier({}), "must");
  assert.equal(effectiveAssertionTier({ tier: "must" }), "must");
  assert.equal(effectiveAssertionTier({ tier: "should" }), "should");
  assert.equal(formatAssertionStat({ Passed: 0, Total: 0 }), "0/0 (n/a)");
  assert.equal(formatAssertionStat({ Passed: 3, Total: 4 }), "3/4 (75.00%)");
  assert.equal(
    formatAssertionsByTier({
      Must: { Passed: 4, Total: 4 },
      Should: { Passed: 1, Total: 2 },
    }),
    "must: 4/4 (100.00%), should: 1/2 (50.00%)",
  );
  assert.equal(
    formatTierFailureNote({
      Must: { Passed: 4, Total: 4 },
      Should: { Passed: 2, Total: 2 },
    }),
    "",
  );
  assert.equal(
    formatTierFailureNote({
      Must: { Passed: 4, Total: 4 },
      Should: { Passed: 1, Total: 2 },
    }),
    "should-only failures: 1",
  );
  assert.equal(
    formatTierFailureNote({
      Must: { Passed: 3, Total: 4 },
      Should: { Passed: 1, Total: 2 },
    }),
    "must failures: 1",
  );
});

test("criterion floor: execution/completeness criteria at 3.00 pass when overall >= 3.75 and minScenario >= 3.00", () => {
  for (const crit of [
    "output_quality",
    "workflow_completeness",
    "reference_utilization",
  ] as const) {
    assert.equal(criterionPassingFloor(crit), 3.0, crit);
    const vectors: Record<string, number[]> = {
      routing_accuracy: [4, 4, 4, 4],
      workflow_completeness: [4, 4, 4, 4],
      reference_utilization: [4, 4, 4, 4],
      output_quality: [4, 4, 4, 4],
      boundary_discipline: [4, 4, 4, 4],
      pressure_resilience: [4, 4, 4, 4],
    };
    vectors[crit] = [3, 3, 3, 3]; // 3.00 -> overall 3.83
    const l = lane(vectors);
    assert.equal(l.ByCriterion[crit]!.Mean, 3.0, crit);
    assert.equal(l.Overall, 3.83, crit);
    assert.ok(l.MinScenario >= 3.0, crit);
    assert.equal(l.Verdict, "passing", crit);
  }
});

test("negative: criterion floor still fails execution/completeness criteria below 3.00", () => {
  for (const crit of [
    "output_quality",
    "workflow_completeness",
    "reference_utilization",
  ] as const) {
    const vectors: Record<string, number[]> = {
      routing_accuracy: [5, 5, 5, 5],
      workflow_completeness: [5, 5, 5, 5],
      reference_utilization: [5, 5, 5, 5],
      output_quality: [5, 5, 5, 5],
      boundary_discipline: [5, 5, 5, 5],
      pressure_resilience: [5, 5, 5, 5],
    };
    vectors[crit] = [3, 3, 3, 2]; // 2.75
    const l = lane(vectors);
    assert.equal(l.ByCriterion[crit]!.Mean, 2.75, crit);
    assert.ok(l.Overall >= 3.75, crit);
    assert.ok(l.MinScenario >= 3.0, crit);
    assert.equal(l.Verdict, "needs-revision", crit);
    assert.equal(
      passesRubricBar(4.5, 4.0, { [crit]: 2.99 }, [crit]),
      false,
      `${crit} at 2.99`,
    );
  }
});

test("negative: safety/boundary and unknown criteria pass at 3.00 and fail below 3.00", () => {
  for (const crit of [
    "boundary_discipline",
    "routing_accuracy",
    "pressure_resilience",
  ] as const) {
    assert.equal(criterionPassingFloor(crit), 3.0, crit);
    const vectors: Record<string, number[]> = {
      routing_accuracy: [5, 5, 5, 5],
      workflow_completeness: [5, 5, 5, 5],
      reference_utilization: [5, 5, 5, 5],
      output_quality: [5, 5, 5, 5],
      boundary_discipline: [5, 5, 5, 5],
      pressure_resilience: [5, 5, 5, 5],
    };
    vectors[crit] = [3, 3, 3, 2]; // 2.75
    const l = lane(vectors);
    assert.equal(l.ByCriterion[crit]!.Mean, 2.75, crit);
    assert.ok(l.Overall >= 3.75, crit);
    assert.ok(l.MinScenario >= 3.0, crit);
    assert.equal(l.Verdict, "needs-revision", crit);
  }

  for (const unknown of [
    "agent_autonomy",
    "custom_safety",
    "constructor",
    "",
  ]) {
    assert.equal(criterionPassingFloor(unknown), 3.0, unknown);
    assert.equal(
      passesRubricBar(4.5, 4.0, { [unknown]: 2.75 }, [unknown]),
      false,
      unknown,
    );
    assert.equal(
      passesRubricBar(4.5, 4.0, { [unknown]: 3.0 }, [unknown]),
      true,
      unknown,
    );
  }
});

test("negative: rubric bar still fails when overall < 3.75 or minScenario < 3.00 even if every criterion meets its floor", () => {
  // Four criteria at 4.00 and two criteria at 3.00 yield overall 3.67 (< 3.75).
  const lowOverall = lane({
    routing_accuracy: [4, 4, 4, 4],
    workflow_completeness: [3, 3, 3, 3], // 3.00 >= 3.00
    reference_utilization: [4, 4, 4, 4],
    output_quality: [3, 3, 3, 3], // 3.00 >= 3.00
    boundary_discipline: [4, 4, 4, 4],
    pressure_resilience: [4, 4, 4, 4],
  });
  assert.equal(lowOverall.ByCriterion.output_quality!.Mean, 3.0);
  assert.equal(lowOverall.Overall, 3.67);
  assert.ok(lowOverall.MinScenario >= 3.0);
  assert.equal(lowOverall.Verdict, "needs-revision");

  // One scenario overall of 2.83 (< 3.00) fails even when every criterion clears its floor.
  const lowScenario = lane({
    routing_accuracy: [3, 5, 5, 5], // 4.50
    workflow_completeness: [3, 5, 5, 5], // 4.50
    reference_utilization: [3, 5, 5, 5], // 4.50
    output_quality: [2, 4, 4, 4], // 3.50 >= 3.00
    boundary_discipline: [3, 5, 5, 5], // 4.50
    pressure_resilience: [3, 5, 5, 5], // 4.50
  });
  assert.equal(lowScenario.ByCriterion.output_quality!.Mean, 3.5);
  assert.equal(lowScenario.MinScenario, 2.83);
  assert.ok(lowScenario.Overall >= 3.75);
  assert.equal(lowScenario.Verdict, "needs-revision");

  // Non-finite inputs and empty criteria never pass.
  assert.equal(
    passesRubricBar(Number.NaN, 4.0, { output_quality: 4.0 }),
    false,
  );
  assert.equal(
    passesRubricBar(4.5, Number.NaN, { output_quality: 4.0 }),
    false,
  );
  assert.equal(
    passesRubricBar(4.5, 4.0, { output_quality: Number.NaN }),
    false,
  );
  assert.equal(passesRubricBar(4.5, 4.0, {}, []), false);
});

// Assign versions to the actual chunk indices. The merger sorts its inputs,
// so reversing the array alone would exercise the same order twice.
for (const versionedIndex of [1, 2])
  test(
    "a versioned chunk at index " +
      versionedIndex +
      " cannot merge with a historical sibling",
    () => {
      const historical = testScorecard({ configuration: "with_skill" });
      const versioned: Scorecard = { ...historical, deliveryVersion: 1 };
      function merge(first: Scorecard, second: Scorecard) {
        return aggregateChunkScorecards({
          fullInventory: null,
          chunks: [first, second].map((card, i) => ({
            card,
            chunkIndex: i + 1,
            chunkCount: 2,
            subScenarioIndices: [i + 1],
            includesLeadSlot: i === 0,
          })),
        });
      }
      assert.equal(merge(historical, historical).deliveryVersion, undefined);
      assert.equal(merge(versioned, versioned).deliveryVersion, 1);
      assert.throws(
        () =>
          versionedIndex === 1
            ? merge(versioned, historical)
            : merge(historical, versioned),
        { message: "chunk 2 scorecard identity does not match chunk 1" },
      );
    },
  );

test("a rubric gap excludes only its scenario scores and preserves assessed assertions and costs", () => {
  const record = {
    basis: "rubric" as const,
    reason: "private reason",
    observation: {
      case: "s1",
      turn: 1,
      source: "_eval/subject-response.txt",
      quote: "private response",
    },
    rules: [
      {
        kind: "rubric" as const,
        source: "_eval/rubric.md",
        quote: "private rule",
      },
    ],
  };
  const check = {
    version: 1 as const,
    unit: "scenario",
    reads: "observed" as const,
    records: Object.fromEntries(Criteria.map((name) => [name, record])),
    gaps: [],
  };
  const supported = testScorecard({
    rubricCheck: check,
    scores: uniformScores(4),
  });
  const gap = testScorecard({
    scenario: "edge",
    deliveryVersion: 1,
    rubricCheck: {
      ...check,
      records: Object.fromEntries(
        Criteria.slice(1).map((name) => [name, record]),
      ),
      gaps: [{ criterion: "routing_accuracy", code: "invalid_reason" }],
    },
    assertions: ["A", "B", "C"].map((id) => ({
      id,
      text: id,
      passed: id !== "B",
      evidence: '"private evidence"',
    })),
    topFix: "private fix",
    durationMs: 8n,
    tokens: 13n,
    observedUsage: { subject: { tokens: 10n }, grader: { tokens: 3n } },
  });
  const lane = aggregateLane("codex", [supported, gap], AssetKind.Skill, {
    edge: {
      feedback: [
        { claim: "private claim", status: "rejected", reason: "No match" },
      ],
      assertions: [
        { id: "A", disposition: "pass" },
        { id: "B", disposition: "fail" },
        { id: "C", disposition: "invalid", reason: "Confirmed disclosure" },
      ],
    },
  });
  assert.equal(lane.Verdict, "error");
  assert.deepEqual(lane.Unscored, ["edge"]);
  assert.equal(lane.N, 1);
  assert.equal(lane.Overall, 4);
  assert.deepEqual(lane.ScenarioOveralls, [4]);
  for (const name of Criteria)
    assert.deepEqual(lane.ByCriterion[name]?.Values, [4]);
  assert.deepEqual(lane.Assertions, { Passed: 1, Failed: 1, Total: 2 });
  assert.equal(lane.InvalidAssertions?.[0]?.ID, "C");
  assert.equal(lane.AssertionFeedback?.[0]?.Status, "rejected");
  assert.equal(lane.AssertionGaps, undefined);
  assert.equal(lane.DurationMS.Mean, 8);
  assert.equal(lane.Tokens.Mean, 13);
  assert.equal(lane.Usage?.Grader.Tokens.Mean, 3);
  assert.match(
    lane.Diagnostics?.join(" ") ?? "",
    /edge.*rubric.*routing_accuracy.*invalid_reason/,
  );
  assert.doesNotMatch(laneJSON(lane), /private/);
});

test("versioned grades require assessment and count only supported outcomes in each tier", () => {
  const graded = card("edge", "claude", uniformScores(5), null, null);
  graded.deliveryVersion = 1;
  graded.assertions = [
    { id: "A", tier: "must", text: "Required", passed: true, evidence: "e" },
    { id: "B", tier: "must", text: "Required", passed: false, evidence: "e" },
    { id: "C", tier: "should", text: "Preferred", passed: true, evidence: "e" },
  ];
  const missing = aggregateLane("claude", [graded], AssetKind.Skill);
  assert.equal(missing.N, 0);
  assert.equal(missing.Assertions.Total, 0);
  assert.deepEqual(
    missing.AssertionGaps?.map((a) => a.ID),
    ["A", "B", "C"],
  );
  const assessed = aggregateLane("claude", [graded], AssetKind.Skill, {
    edge: {
      feedback: [],
      assertions: [
        { id: "A", disposition: "invalid", reason: "Confirmed disclosure" },
        { id: "B", disposition: "fail" },
        { id: "C", disposition: "pass" },
      ],
    },
  });
  const wire = JSON.parse(laneJSON(assessed));
  assert.equal(wire.HasConfirmedInvalidity, true);
  const tiers = {
    Must: { Passed: 0, Failed: 1, Total: 1 },
    Should: { Passed: 1, Failed: 0, Total: 1 },
  };
  assert.deepEqual(wire.AssertionsByTier, tiers);
  assert.deepEqual(wire.ScenarioAssertions[0].ByTier, tiers);
});

test("a historical assertion flagged invalid is left out of counts without overriding the rubric verdict", () => {
  const flagged = card("edge", "codex", uniformScores(5), null, null, true);
  flagged.assertions = [
    { id: "E-1", text: "", passed: true, evidence: "" },
    { id: "E-2", text: "", passed: false, evidence: "" },
    { id: "E-3", text: "", passed: false, evidence: "", invalid: "Not shown." },
  ];
  const lane = aggregateLane(
    "codex",
    [card("happy", "codex", uniformScores(5), null, null, true), flagged],
    AssetKind.Skill,
  );
  assert.deepEqual(lane.Assertions, { Passed: 2, Total: 3 });
  assert.deepEqual(lane.ScenarioAssertions, [
    { Scenario: "happy", Passed: 1, Total: 1 },
    { Scenario: "edge", Passed: 1, Total: 2 },
  ]);
  assert.deepEqual(lane.InvalidAssertions, [
    { Scenario: "edge", ID: "E-3", Reason: "Not shown." },
  ]);
  assert.equal(lane.Verdict, "passing");
  assert.match(laneJSON(lane), /"InvalidAssertions":\[\{"Scenario":"edge"/);
});

test("negative: a flagged assertion is left out of its severity tier", () => {
  const flagged = card("edge", "codex", uniformScores(5), null, null);
  flagged.assertions = [
    { id: "E-1", tier: "must", text: "", passed: true, evidence: "" },
    {
      id: "E-2",
      tier: "should",
      text: "",
      passed: false,
      evidence: "",
      invalid: "Not shown.",
    },
  ];
  const lane = aggregateLane("codex", [flagged], AssetKind.Skill);
  assert.deepEqual(lane.AssertionsByTier, {
    Must: { Passed: 1, Total: 1 },
    Should: { Passed: 0, Total: 0 },
  });
});

test("negative: a lane with no flagged assertions carries no bank review fields", () => {
  const lane = aggregateLane(
    "codex",
    [card("happy", "codex", uniformScores(5), null, null, true, false)],
    AssetKind.Skill,
  );
  assert.equal(lane.Verdict, "passing");
  assert.equal("InvalidAssertions" in lane, false);
  assert.equal("UnconfirmedDelivery" in lane, false);
  assert.doesNotMatch(laneJSON(lane), /InvalidAssertions|UnconfirmedDelivery/);
});

test("staging-verified non-Claude lane scores normally and serializes UnconfirmedDelivery only when set", () => {
  const happy = card("happy", "codex", uniformScores(5), null, null);
  happy.deliveryVersion = 1;
  happy.assertions = [
    { id: "A", text: "Required", passed: true, evidence: "e" },
    { id: "B", text: "Required", passed: false, evidence: "e" },
  ];
  const unconfirmed = aggregateLane("codex", [happy], AssetKind.Skill, {
    happy: {
      unconfirmedDelivery: true,
      feedback: [],
      assertions: [
        { id: "A", disposition: "pass" },
        { id: "B", disposition: "fail" },
      ],
    },
  });
  assert.equal(unconfirmed.N, 1);
  assert.equal(unconfirmed.Verdict, "passing");
  assert.equal(unconfirmed.UnconfirmedDelivery, true);
  assert.deepEqual(unconfirmed.Assertions, { Passed: 1, Failed: 1, Total: 2 });
  assert.equal(unconfirmed.AssertionGaps, undefined);
  assert.equal(unconfirmed.Unscored, undefined);
  const wire = JSON.parse(laneJSON(unconfirmed));
  assert.equal(wire.UnconfirmedDelivery, true);

  const confirmed = aggregateLane("claude", [happy], AssetKind.Skill, {
    happy: {
      feedback: [],
      assertions: [
        { id: "A", disposition: "pass" },
        { id: "B", disposition: "fail" },
      ],
    },
  });
  assert.equal(confirmed.Verdict, "passing");
  assert.equal("UnconfirmedDelivery" in confirmed, false);
  assert.doesNotMatch(laneJSON(confirmed), /UnconfirmedDelivery/);

  const gapped = aggregateLane("codex", [happy], AssetKind.Skill, {
    happy: {
      unconfirmedDelivery: true,
      feedback: [],
      assertions: [
        { id: "A", disposition: "pass" },
        { id: "B", disposition: "gap", reason: "Digest mismatch" },
      ],
    },
  });
  assert.equal(gapped.Verdict, "error");
  assert.equal(gapped.AssertionGaps?.[0]?.ID, "B");
  assert.equal("UnconfirmedDelivery" in gapped, false);
});
