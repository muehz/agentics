import assert from "node:assert/strict";
import { test } from "node:test";
import type { FleetAttempt } from "./execute.ts";
import { aggregateFleet, encodeFleetResults } from "./fleet-results.ts";
import type { FleetPlan, FleetQuery } from "./preflight.ts";

const providers = [
  { name: "codex", model: "model-1" },
  { name: "claude", model: "model-2" },
];
const queries: FleetQuery[] = [
  {
    id: "p1",
    shouldTrigger: true,
    query: "private one",
    split: "development",
    position: 2,
  },
  {
    id: "p2",
    shouldTrigger: true,
    query: "private two",
    split: "development",
    position: 4,
  },
  {
    id: "n",
    shouldTrigger: false,
    query: "private three",
    split: "development",
    position: 5,
  },
];
const plan: FleetPlan = {
  config: {
    repoRoot: "unused",
    outputDir: "unused",
    skill: "",
    providers,
    timeout: 1n,
    baseline: "",
    baselineSet: false,
    ref: "",
    outputDefaulted: false,
  },
  providers,
  roster: ["z", "m", "a"].map((name) => ({
    name,
    description: "private description",
  })),
  split: "development",
  banks: [
    { skill: "z", version: 9223372036854775807n, queries },
    { skill: "a", version: 2n, queries },
  ],
  missingBanks: ["m"],
};

test("no started attempts retains all planned lanes, banks and selection columns", () => {
  const report = aggregateFleet(plan, {
    attempts: [],
    cancelled: true,
    error: new Error("cancelled"),
  });
  const zero = {
    selections: [0, 0, 0, 0],
    positiveFailures: 0,
    falsePositives: 0,
    correctNegatives: 0,
    negativeFailures: 0,
  };
  const empty = {
    expectedAttempts: 18,
    attempts: 0,
    failures: 0,
    rows: [
      { skill: "z", ...zero },
      { skill: "a", ...zero },
    ],
    collisions: [],
  };
  assert.deepEqual(report, {
    version: 1,
    split: "development",
    roster: ["z", "m", "a"],
    banks: [
      { skill: "z", querySetVersion: 9223372036854775807n },
      { skill: "a", querySetVersion: 2n },
    ],
    missingBanks: ["m"],
    expectedAttempts: 36,
    complete: false,
    cancelled: true,
    attempts: [],
    lanes: [
      { provider: "codex", requestedModel: "model-1", ...empty },
      { provider: "claude", requestedModel: "model-2", ...empty },
    ],
  });
});

function observation(
  provider: "codex" | "claude",
  skill: "z" | "a",
  queryId: "p1" | "p2" | "n",
  attempt: number,
  observedSelection: string,
  outcome: FleetAttempt["outcome"],
): FleetAttempt {
  const position = { p1: 2, p2: 4, n: 5 }[queryId];
  const path = `${provider}/bank-${skill === "z" ? 1 : 2}/query-${position}/attempt-${attempt}`;
  return {
    skill,
    shouldTrigger: queryId !== "n",
    queryId,
    split: "development",
    provider,
    requestedModel: provider === "codex" ? "model-1" : "model-2",
    attempt,
    observedSelection,
    outcome,
    error: outcome === "failed" ? "transport failed" : "",
    stdoutPath: `${path}/stdout.txt`,
    stderrPath: `${path}/stderr.txt`,
  };
}

test("all failed attempts count toward completion independently of final cancellation", () => {
  const oneBank = {
    ...plan,
    providers: providers.slice(0, 1),
    banks: plan.banks.slice(0, 1),
    missingBanks: ["m", "a"],
  };
  const attempts = (["p1", "p2", "n"] as const).flatMap((id) =>
    [1, 2, 3].map((i) => observation("codex", "z", id, i, "", "failed")),
  );
  for (const cancelled of [false, true]) {
    const report = aggregateFleet(oneBank, {
      attempts,
      cancelled,
      error: new Error("transport failed"),
    });
    assert.equal(report.cancelled, cancelled);
    assert.equal(report.complete, true);
    assert.equal(report.expectedAttempts, 9);
    assert.deepEqual(report.lanes, [
      {
        provider: "codex",
        requestedModel: "model-1",
        expectedAttempts: 9,
        attempts: 9,
        failures: 9,
        rows: [
          {
            skill: "z",
            selections: [0, 0, 0, 0],
            positiveFailures: 6,
            falsePositives: 0,
            correctNegatives: 0,
            negativeFailures: 3,
          },
        ],
        collisions: [],
      },
    ]);
  }
});

test("partial lanes rank only positive off-diagonal cells, breaking ties by roster positions", () => {
  const attempts = [
    observation("codex", "z", "p1", 1, "a", "miss"),
    observation("codex", "z", "p1", 2, "a", "miss"),
    observation("codex", "z", "p1", 3, "NONE", "miss"),
    observation("codex", "z", "p2", 1, "m", "miss"),
    observation("codex", "z", "p2", 2, "z", "hit"),
    observation("codex", "z", "p2", 3, "", "failed"),
    observation("codex", "z", "n", 1, "z", "false_positive"),
    observation("codex", "z", "n", 2, "a", "correct_negative"),
    observation("codex", "z", "n", 3, "", "failed"),
    observation("codex", "a", "p1", 1, "m", "miss"),
    observation("codex", "a", "p1", 2, "z", "miss"),
    observation("codex", "a", "p1", 3, "a", "hit"),
    observation("codex", "a", "n", 1, "NONE", "correct_negative"),
    observation("claude", "z", "p1", 1, "z", "hit"),
    observation("claude", "a", "p1", 1, "m", "miss"),
    observation("claude", "a", "p1", 2, "m", "miss"),
    observation("claude", "a", "p1", 3, "z", "miss"),
  ];
  const report = aggregateFleet(plan, {
    attempts,
    cancelled: true,
    error: new Error("cancelled"),
  });
  assert.equal(report.complete, false);
  assert.equal(report.expectedAttempts, 36);
  assert.equal(report.attempts.length, 17);
  assert.deepEqual(report.lanes, [
    {
      provider: "codex",
      requestedModel: "model-1",
      expectedAttempts: 18,
      attempts: 13,
      failures: 2,
      rows: [
        {
          skill: "z",
          selections: [1, 1, 2, 1],
          positiveFailures: 1,
          falsePositives: 1,
          correctNegatives: 1,
          negativeFailures: 1,
        },
        {
          skill: "a",
          selections: [1, 1, 1, 0],
          positiveFailures: 0,
          falsePositives: 0,
          correctNegatives: 1,
          negativeFailures: 0,
        },
      ],
      collisions: [
        { expected: "z", selected: "a", count: 2 },
        { expected: "z", selected: "m", count: 1 },
        { expected: "a", selected: "z", count: 1 },
        { expected: "a", selected: "m", count: 1 },
      ],
    },
    {
      provider: "claude",
      requestedModel: "model-2",
      expectedAttempts: 18,
      attempts: 4,
      failures: 0,
      rows: [
        {
          skill: "z",
          selections: [1, 0, 0, 0],
          positiveFailures: 0,
          falsePositives: 0,
          correctNegatives: 0,
          negativeFailures: 0,
        },
        {
          skill: "a",
          selections: [1, 2, 0, 0],
          positiveFailures: 0,
          falsePositives: 0,
          correctNegatives: 0,
          negativeFailures: 0,
        },
      ],
      collisions: [
        { expected: "a", selected: "m", count: 2 },
        { expected: "a", selected: "z", count: 1 },
      ],
    },
  ]);
});

test("version 1 JSON preserves int64 versions, bank-qualified records, optional errors and row counts", () => {
  const report = aggregateFleet(
    { ...plan, providers: providers.slice(0, 1) },
    {
      attempts: [
        observation("codex", "z", "p1", 1, "a", "miss"),
        observation("codex", "a", "p1", 1, "", "failed"),
      ],
      cancelled: true,
      error: new Error("cancelled"),
    },
  );
  const expected = [
    '{"version":1,"split":"development","roster":["z","m","a"],',
    '"banks":[{"skill":"z","query_set_version":9223372036854775807},{"skill":"a","query_set_version":2}],',
    '"missing_banks":["m"],"expected_attempts":18,"complete":false,"cancelled":true,',
    '"attempts":[{"skill":"z","should_trigger":true,"query_id":"p1","split":"development",',
    '"provider":"codex","requested_model":"model-1","attempt":1,"observed_selection":"a","outcome":"miss",',
    '"stdout_path":"codex/bank-1/query-2/attempt-1/stdout.txt","stderr_path":"codex/bank-1/query-2/attempt-1/stderr.txt"},',
    '{"skill":"a","should_trigger":true,"query_id":"p1","split":"development",',
    '"provider":"codex","requested_model":"model-1","attempt":1,"observed_selection":"","outcome":"failed","error":"transport failed",',
    '"stdout_path":"codex/bank-2/query-2/attempt-1/stdout.txt","stderr_path":"codex/bank-2/query-2/attempt-1/stderr.txt"}],',
    '"lanes":[{"provider":"codex","requested_model":"model-1","expected_attempts":18,"attempts":2,"failures":1,',
    '"rows":[{"skill":"z","selections":[0,0,1,0],"positive_failures":0,"false_positives":0,"correct_negatives":0,"negative_failures":0},',
    '{"skill":"a","selections":[0,0,0,0],"positive_failures":1,"false_positives":0,"correct_negatives":0,"negative_failures":0}],',
    '"collisions":[{"expected":"z","selected":"a","count":1}]}]}\n',
  ].join("");
  assert.equal(encodeFleetResults(report), expected);
});
