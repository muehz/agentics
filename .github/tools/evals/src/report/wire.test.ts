import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssertionAdjudication } from "../results/adjudication.ts";
import type { Lane } from "../results/aggregate.ts";
import { aggregateLane } from "../results/aggregate.ts";
import { AssetKind } from "../results/kind.ts";
import type { ConfigurationComparison } from "../results/comparison.ts";
import { testScorecard } from "../results/testing.ts";
import {
  adjudicationJson,
  adjudicatedRowsJson,
  comparisonJson,
  laneJson,
  scorecardJson,
} from "./wire.ts";
import type { ReportAdjudicatedAssertion } from "./types.ts";

const zeroCost = { N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n };

function lane(overrides: Partial<Lane> = {}): Lane {
  return {
    Provider: "codex",
    RequestedModel: "m",
    ReportedModels: null,
    N: 0,
    Overall: 0,
    MinScenario: 0,
    Verdict: "error",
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

test("a lane is indented with two spaces, no trailing newline, in declaration order", () => {
  const text = laneJson(
    aggregateLane(
      "codex",
      [testScorecard({ durationMs: 7n, tokens: 9n })],
      AssetKind.Skill,
    ),
  );
  assert.ok(text.startsWith('{\n  "Provider": "codex",\n  "RequestedModel"'));
  assert.ok(text.endsWith("\n}"));
  assert.ok(text.indexOf('"Verdict"') < text.indexOf('"ByCriterion"'));
  assert.ok(text.indexOf('"Tokens"') > text.indexOf('"DurationMS"'));
  assert.match(text, /"Min": 7,\n/);
});

test("negative: a nil criterion Values slice prints null and an empty one prints []", () => {
  const nil = laneJson({
    ...lane(),
    ByCriterion: {
      task_success: { Mean: 4.5, Spread: 1, Min: 0, Max: 0, Values: null },
    },
  });
  assert.match(nil, /"Values": null/);
  const empty = laneJson({
    ...lane(),
    ByCriterion: {
      task_success: { Mean: 4.5, Spread: 1, Min: 0, Max: 0, Values: [] },
    },
  });
  assert.match(empty, /"Values": \[\]/);
});

test("negative: a nil Go slice in a lane prints null, not []", () => {
  assert.match(laneJson(lane()), /"ReportedModels": null/);
  assert.match(
    laneJson(lane({ ReportedModels: [] })),
    /"ReportedModels": \[\]/,
  );
});

function comparison(
  criteria: ConfigurationComparison["Criteria"] | null,
): Parameters<typeof comparisonJson>[0] {
  const mean = { N: 0, Current: 0, Control: 0, Delta: 0 };
  return {
    Configuration: "without_skill",
    Provider: "codex",
    Rubric: null,
    Complete: false,
    Pairs: 0,
    Expected: 0,
    Criteria: criteria,
    DurationMS: mean,
    Tokens: mean,
    Flags: null,
    Missing: null,
  };
}

test("negative: a nil comparison Criteria map prints null and an empty one prints {}", () => {
  assert.match(comparisonJson(comparison(null)), /"Criteria": null/);
  assert.match(comparisonJson(comparison({})), /"Criteria": \{\}/);
});

test("a comparison keeps Go field order and the int counts as integers", () => {
  const text = comparisonJson(comparison({}));
  assert.ok(text.startsWith('{\n  "Configuration": "without_skill",'));
  assert.ok(text.indexOf('"Rubric"') < text.indexOf('"Complete"'));
  assert.match(text, /"DurationMS": \{\n    "N": 0,\n    "Current": 0,/);
});

test("negative: a nil scorecard Scores map prints null and an empty one prints {}", () => {
  const card = testScorecard({ evidence: "" });
  assert.match(scorecardJson({ ...card, scores: null }), /"scores": null/);
  assert.match(scorecardJson({ ...card, scores: {} }), /"scores": \{\}/);
});

test("a scorecard keeps raw evidence compact and HTML-safe, and an empty one is null", () => {
  const card = testScorecard({
    scores: {},
    evidence: '{ "quote": "a<b>&c" }',
    assertions: [{ id: "A1", text: "t", passed: false, evidence: '{"x" : 1}' }],
  });
  const text = scorecardJson(card);
  assert.match(
    text,
    /"evidence": \{\n {4}"quote": "a\\u003cb\\u003e\\u0026c"\n {2}\}/,
  );
  assert.match(text, /"evidence": \{\n {8}"x": 1\n {6}\}/);
  assert.match(
    scorecardJson({ ...card, evidence: "" }),
    /\n {2}"evidence": null,/,
  );
});

test("a scorecard has no trailing newline", () => {
  assert.ok(!scorecardJson(testScorecard()).endsWith("\n"));
});

function adjudication(
  overrides: Partial<AssertionAdjudication> = {},
): AssertionAdjudication {
  return {
    version: 1,
    scorecardSha256: "a",
    graderPromptSha256: "b",
    graderStdoutSha256: "c",
    sourceReviewSha256: "d",
    reviewer: "reviewer",
    reviewerKind: "human",
    independent: true,
    summary: "s <ok>",
    assertions: [
      { id: "A1", passed: false, reason: "r", evidence: '{ "k" : "<v>" }' },
    ],
    ...overrides,
  };
}

test("an adjudication receipt uses the snake_case Go tags in declaration order", () => {
  const text = adjudicationJson(adjudication());
  const keys = [
    "version",
    "scorecard_sha256",
    "grader_prompt_sha256",
    "grader_stdout_sha256",
    "source_review_sha256",
    "reviewer",
    "reviewer_kind",
    "independent",
    "summary",
    "assertions",
  ];
  let at = -1;
  for (const key of keys) {
    const next = text.indexOf(`"${key}":`);
    assert.ok(next > at, `${key} out of order`);
    at = next;
  }
  assert.match(text, /"summary": "s \\u003cok\\u003e"/);
  assert.match(text, /"evidence": \{\n {8}"k": "\\u003cv\\u003e"\n {6}\}/);
  assert.match(text, /"independent": true/);
});

test("negative: a false or absent attestation and a nil decision list print as Go does", () => {
  assert.match(
    adjudicationJson(adjudication({ independent: false })),
    /"independent": false/,
  );
  assert.match(
    adjudicationJson(adjudication({ independent: null })),
    /"independent": null/,
  );
  assert.match(
    adjudicationJson(adjudication({ assertions: null })),
    /"assertions": null/,
  );
  assert.match(
    adjudicationJson(
      adjudication({
        assertions: [{ id: "A", passed: null, reason: "", evidence: "" }],
      }),
    ),
    /"passed": null,\n {6}"reason": "",\n {6}"evidence": null/,
  );
});

test("a bigint version prints as an integer", () => {
  assert.match(
    adjudicationJson(adjudication({ version: 2n })),
    /"version": 2,/,
  );
});

test("an adjudication with invalid raw evidence fails before returning text", () => {
  assert.throws(
    () =>
      adjudicationJson(
        adjudication({
          assertions: [{ id: "A", passed: true, reason: "r", evidence: "{" }],
        }),
      ),
    /json: error calling MarshalJSON/,
  );
});

test("adjudicated rows keep the untagged Go names and escape HTML", () => {
  const row: ReportAdjudicatedAssertion = {
    ID: "A1",
    Text: "hostile <literal>",
    OriginalPassed: false,
    FinalPassed: true,
    Reason: "r",
    Evidence: "<script>e</script>",
  };
  const text = adjudicatedRowsJson([row]);
  assert.equal(
    text,
    [
      "[",
      "  {",
      '    "ID": "A1",',
      '    "Text": "hostile \\u003cliteral\\u003e",',
      '    "OriginalPassed": false,',
      '    "FinalPassed": true,',
      '    "Reason": "r",',
      '    "Evidence": "\\u003cscript\\u003ee\\u003c/script\\u003e"',
      "  }",
      "]",
    ].join("\n"),
  );
});

test("negative: nil adjudicated rows print null and no rows print []", () => {
  assert.equal(adjudicatedRowsJson(null), "null");
  assert.equal(adjudicatedRowsJson([]), "[]");
});
