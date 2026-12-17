import assert from "node:assert/strict";
import { test } from "node:test";
import type { CriterionStat, Lane } from "./aggregate.ts";
import { classifyLanes, criterionSpreadNeedsRetest } from "./classification.ts";

function stat(spread: number): CriterionStat {
  return { Mean: 5, Spread: spread, Min: 5 - spread, Max: 5, Values: [] };
}

/** Builds a complete lane of four cards with the given verdict and no spread. */
function lane(
  provider: string,
  verdict: string,
  overrides: Partial<Lane> = {},
): Lane {
  const cost = { N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n };
  return {
    Provider: provider,
    RequestedModel: "",
    ReportedModels: null,
    N: 4,
    Overall: 5,
    MinScenario: 5,
    Verdict: verdict,
    ByCriterion: { routing_accuracy: stat(0), output_quality: stat(1) },
    ScenarioOveralls: null,
    Recommendations: null,
    TopFixes: null,
    Missing: null,
    Diagnostics: null,
    Assertions: { Passed: 0, Total: 0 },
    ScenarioAssertions: null,
    AdjudicatedAssertions: { Passed: 0, Total: 0 },
    DurationMS: { ...cost },
    Tokens: { ...cost },
    ...overrides,
  };
}

// oracle: TestClassifyLanesPassing
test("two passing lanes classify passing with each verdict in lane order", () => {
  assert.deepEqual(
    classifyLanes([lane("claude", "passing"), lane("codex", "passing")], 4),
    {
      Status: "passing",
      Reason: "claude verdict is passing; codex verdict is passing",
      RetestRecommended: false,
    },
  );
});

// oracle: TestClassifyLanesAllFailingNeedsRevision
test("two needs-revision lanes keep the shared verdict", () => {
  assert.deepEqual(
    classifyLanes(
      [lane("claude", "needs-revision"), lane("codex", "needs-revision")],
      4,
    ),
    {
      Status: "needs-revision",
      Reason:
        "claude verdict is needs-revision; codex verdict is needs-revision",
      RetestRecommended: false,
    },
  );
});

// oracle: TestClassifyLanesProviderDivergenceNamesBothVerdicts
test("negative: differing verdicts are provider-divergent", () => {
  assert.deepEqual(
    classifyLanes(
      [
        lane("claude", "passing"),
        lane("codex", "needs-revision"),
        lane("gemini", "passing"),
      ],
      4,
    ),
    {
      Status: "provider-divergent",
      Reason:
        "claude verdict is passing; codex verdict is needs-revision; gemini verdict is passing",
      RetestRecommended: false,
    },
  );
});

test("negative: a short lane with a missing card is incomplete, issues in order", () => {
  const result = classifyLanes(
    [
      lane("claude", "passing", { N: 3, Missing: ["edge"] }),
      lane("codex", "passing"),
    ],
    4,
  );
  assert.deepEqual(result, {
    Status: "incomplete",
    Reason: "claude has 3 cards, want 4; claude lane has missing cards: edge",
    RetestRecommended: false,
  });
});

test("negative: several missing cards are joined with a comma", () => {
  assert.equal(
    classifyLanes(
      [lane("codex", "passing", { Missing: ["edge", "routing_boundary"] })],
      4,
    ).Reason,
    "codex lane has missing cards: edge, routing_boundary",
  );
});

test("an empty missing list is not an issue", () => {
  assert.equal(
    classifyLanes([lane("codex", "passing", { Missing: [] })], 4).Status,
    "passing",
  );
});

test("negative: an error verdict is quoted as Go's %q quotes it", () => {
  assert.deepEqual(classifyLanes([lane("codex", "error")], 4), {
    Status: "incomplete",
    Reason: 'codex lane has invalid or incomplete verdict "error"',
    RetestRecommended: false,
  });
  assert.equal(
    classifyLanes([lane("codex", 'a"b\n')], 4).Reason,
    'codex lane has invalid or incomplete verdict "a\\"b\\n"',
  );
  assert.equal(
    classifyLanes([lane("codex", "")], 4).Reason,
    'codex lane has invalid or incomplete verdict ""',
  );
});

test("negative: a verdict with non-printable runes is quoted with Go's escapes, not JSON's", () => {
  // Each expectation is what Go's %q prints; JSON.stringify leaves DEL and
  // U+2028 raw and spells the control characters \u0000 and \u001b.
  for (const [verdict, quoted] of [
    ["\x7f", '"\\x7f"'],
    ["\x00", '"\\x00"'],
    ["\x1b", '"\\x1b"'],
    ["\x07", '"\\a"'],
    [" ", '"\\u2028"'],
  ] as const)
    assert.equal(
      classifyLanes([lane("codex", verdict)], 4).Reason,
      `codex lane has invalid or incomplete verdict ${quoted}`,
      JSON.stringify(verdict),
    );
});

test("negative: a duplicated provider is reported once per lane carrying it", () => {
  assert.deepEqual(
    classifyLanes(
      [
        lane("claude", "passing"),
        lane("claude", "error", { N: 2 }),
        lane("codex", "passing"),
      ],
      4,
    ),
    {
      Status: "incomplete",
      Reason:
        "claude provider appears more than once; claude provider appears more than once; claude has 2 cards, want 4; " +
        'claude lane has invalid or incomplete verdict "error"',
      RetestRecommended: false,
    },
  );
});

test("negative: an empty provider name is reported and its other issues skipped", () => {
  assert.deepEqual(
    classifyLanes(
      [
        lane("", "error", { N: 1 }),
        lane("", "passing"),
        lane("codex", "passing"),
      ],
      4,
    ),
    {
      Status: "incomplete",
      Reason: "provider name is empty; provider name is empty",
      RetestRecommended: false,
    },
  );
});

test("negative: zero lanes are incomplete", () => {
  assert.deepEqual(classifyLanes([], 4), {
    Status: "incomplete",
    Reason: "at least one provider lane is required",
    RetestRecommended: false,
  });
});

test("negative: a non-positive cards-per-lane is incomplete before any lane check", () => {
  for (const cardsPerLane of [0, -1])
    assert.deepEqual(classifyLanes([lane("codex", "error")], cardsPerLane), {
      Status: "incomplete",
      Reason: "cards per lane must be positive",
      RetestRecommended: false,
    });
});

// oracle: TestClassifyLanesCriterionSpreadRecommendsRetest (complete passing lanes)
test("the retest recommendation is set even when the lanes are incomplete", () => {
  const spread = lane("codex", "passing", {
    ByCriterion: { routing_accuracy: stat(2) },
  });
  assert.equal(classifyLanes([spread], 0).RetestRecommended, true);
  assert.equal(
    classifyLanes([spread, lane("claude", "error")], 4).RetestRecommended,
    true,
  );
  const complete = classifyLanes([spread, lane("claude", "passing")], 4);
  assert.equal(complete.Status, "passing");
  assert.equal(complete.RetestRecommended, true);
});

// oracle: TestClassifyLanesCriterionSpreadRecommendsRetest
test("negative: a criterion spread of 2 or more recommends a retest", () => {
  assert.equal(criterionSpreadNeedsRetest([]), false);
  assert.equal(criterionSpreadNeedsRetest([lane("codex", "passing")]), false);
  assert.equal(
    criterionSpreadNeedsRetest([
      lane("codex", "passing", {
        ByCriterion: { a: stat(1.99), b: stat(1) },
      }),
    ]),
    false,
  );
  assert.equal(
    criterionSpreadNeedsRetest([
      lane("claude", "passing"),
      lane("codex", "passing", { ByCriterion: { a: stat(1), b: stat(2) } }),
    ]),
    true,
  );
  assert.equal(
    criterionSpreadNeedsRetest([
      lane("codex", "passing", { ByCriterion: { a: stat(3) } }),
    ]),
    true,
  );
});

// oracle: TestClassifyLanesSingleLaneUsesItsVerdict
test("a single complete lane takes its own verdict and is never divergent", () => {
  for (const verdict of ["passing", "needs-revision"])
    assert.deepEqual(classifyLanes([lane("copilot", verdict)], 4), {
      Status: verdict,
      Reason: `copilot verdict is ${verdict}`,
      RetestRecommended: false,
    });
});

// oracle: TestClassifyLanesIncompleteInputs
test("negative: each incomplete input classifies the lanes incomplete", () => {
  const cases: [string, Lane[]][] = [
    [
      "missing card",
      [
        lane("claude", "passing", { N: 3, Missing: ["adversarial"] }),
        lane("codex", "passing"),
      ],
    ],
    ["invalid lane", [lane("claude", "error"), lane("codex", "passing")]],
    ["empty provider", [lane("", "passing"), lane("codex", "passing")]],
    [
      "duplicate provider",
      [lane("claude", "passing"), lane("claude", "passing")],
    ],
    ["timed out lane", [lane("claude", "timeout"), lane("codex", "passing")]],
  ];
  for (const [name, lanes] of cases)
    assert.equal(classifyLanes(lanes, 4).Status, "incomplete", name);
  assert.equal(
    classifyLanes([lane("claude", "timeout"), lane("codex", "passing")], 4)
      .Reason,
    'claude lane has invalid or incomplete verdict "timeout"',
  );
});

// oracle: TestClassifyLanesRejectsWrongCardCount
test("negative: a lane with more cards than expected is incomplete", () => {
  assert.deepEqual(
    classifyLanes(
      [
        lane("claude", "needs-revision", { N: 8 }),
        lane("codex", "needs-revision"),
      ],
      4,
    ),
    {
      Status: "incomplete",
      Reason: "claude has 8 cards, want 4",
      RetestRecommended: false,
    },
  );
});

// oracle: TestClassifyLanesDoesNotAverageProviderVerdicts
test("negative: differing verdicts stay divergent when one lane's criterion means are low", () => {
  const codex = lane("codex", "needs-revision", {
    ByCriterion: {
      routing_accuracy: { Mean: 1, Spread: 2, Min: 0, Max: 2, Values: [] },
      output_quality: stat(0),
    },
  });
  const result = classifyLanes([lane("claude", "passing"), codex], 4);
  assert.equal(result.Status, "provider-divergent");
  assert.equal(
    result.Reason,
    "claude verdict is passing; codex verdict is needs-revision",
  );
});

test("negative: control characters in a flagged assertion's id are escaped in the reason", () => {
  const held = lane("claude", "bank-review", {
    InvalidAssertions: [
      { Scenario: "happy", ID: "H-2\x1b[2J\x07\n\x9b", Reason: "Not shown." },
    ],
  });
  assert.equal(
    classifyLanes([held], 4).Reason,
    "claude lane needs bank review: the grader marked 1 assertion invalid (happy/H-2\\x1b[2J\\a\\n\\u009b)",
  );
});

test("negative: a lane held for bank review is incomplete and names the flagged assertions", () => {
  const held = lane("claude", "bank-review", {
    InvalidAssertions: [
      { Scenario: "happy", ID: "H-2", Reason: "Not shown." },
      { Scenario: "edge", ID: "E-3", Reason: "Answer leaked." },
    ],
  });
  assert.deepEqual(classifyLanes([held, lane("codex", "passing")], 4), {
    Status: "incomplete",
    Reason:
      "claude lane needs bank review: the grader marked 2 assertions invalid (happy/H-2, edge/E-3)",
    RetestRecommended: false,
  });
});
