import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCriterionEvidence } from "./criterion-evidence.ts";
import { AssetKind } from "./kind.ts";
import { parseOutput } from "./output.ts";
import { Criteria } from "./scorecard.ts";

const grade = {
  provider: "codex",
  model: "grader",
  asset: "skills/x/SKILL.md",
  scenario: "happy",
  configuration: "with_skill",
  scores: Object.fromEntries(Criteria.map((name) => [name, 4])),
  evidence: "Subject followed the instructions.",
  highest_risk: "Minor omissions.",
  top_fix: "List the steps.",
  recommendation: "retest-as-is",
  assertions: [
    { id: "A1", text: "Select a workflow", passed: true, evidence: "Planning" },
  ],
};

const decode = (json: string) =>
  parseOutput(
    grade.provider,
    grade.model,
    grade.configuration,
    () => AssetKind.Skill,
    Buffer.from(json),
    new Map([["A1", "Select a workflow"]]),
    new Map([["A1", "should"]]),
    1,
  );

const observation = {
  case: "happy",
  turn: 1,
  source: "_eval/subject-response.txt",
  quote: " Planning ",
};
const rubric = {
  kind: "rubric",
  source: "rubric.md",
  quote: "Select a workflow",
};
const routing = {
  basis: "skill",
  reason: "Planning was the requested workflow.",
  observation,
  rules: [
    rubric,
    { kind: "guidance", source: "SKILL.md", quote: "Plan first" },
  ],
};
const others = Object.fromEntries(
  Criteria.slice(1).map((name) => [
    name,
    {
      basis: "rubric",
      reason: "Evidence for " + name,
      observation,
      rules: [rubric],
    },
  ]),
);
const complete = { routing_accuracy: routing, ...others };
const assess = (criterion_evidence: unknown) =>
  parseCriterionEvidence(
    Buffer.from(JSON.stringify({ ...grade, criterion_evidence })),
  );

test("six independent records preserve exact excerpts and typed standards", () => {
  const records = {
    ...complete,
    output_quality: {
      ...routing,
      basis: "bank",
      rules: [
        rubric,
        { kind: "bank", source: "bank.md", quote: "Select a workflow" },
      ],
    },
  };
  assert.deepEqual(assess(records), { records, gaps: [] });
});

test("a generic paragraph leaves all six records unsupported", () => {
  for (const evidence of [undefined, grade.evidence]) {
    assert.deepEqual(assess(evidence), {
      records: {},
      gaps: Criteria.map((criterion) => ({
        criterion,
        code: "missing_criterion",
      })),
    });
  }
});

test("missing routing and unknown criteria have separate gaps without reflecting arbitrary keys", () => {
  assert.deepEqual(assess(others), {
    records: others,
    gaps: [{ criterion: "routing_accuracy", code: "missing_criterion" }],
  });
  assert.deepEqual(assess({ ...complete, ROUTING_ACCURACY: routing }), {
    records: complete,
    gaps: [{ criterion: null, code: "unknown_criterion" }],
  });
});

test("an unresolved criterion preserves the reason for missing proof", () => {
  const records = {
    ...others,
    routing_accuracy: {
      ...routing,
      basis: "unresolved",
      reason: "Dispatch was unobserved.",
    },
  };
  assert.deepEqual(assess(records), {
    records,
    gaps: [{ criterion: "routing_accuracy", code: "unresolved" }],
  });
});

test("malformed records identify only the affected criterion and field", () => {
  for (const [edit, code] of [
    [{ extra: true }, "invalid_criterion"],
    [{ basis: "other" }, "invalid_basis"],
    [{ reason: undefined }, "invalid_reason"],
    [{ reason: " \t" }, "invalid_reason"],
    [{ observation: grade.assertions[0] }, "invalid_observation"],
    [{ observation: { ...observation, id: "A1" } }, "invalid_observation"],
    ...["case", "source", "quote"].map(
      (field) =>
        [
          { observation: { ...observation, [field]: " " } },
          "invalid_observation",
        ] as const,
    ),
    ...[0, 1.25, "1", { text: "1" }, 1e16].map(
      (turn) =>
        [
          { observation: { ...observation, turn } },
          "invalid_observation",
        ] as const,
    ),
    [{ rules: [] }, "invalid_rules"],
    [{ rules: [rubric, { ...rubric, kind: "assertion" }] }, "invalid_rules"],
    [{ rules: [{ ...rubric, id: "A1" }] }, "invalid_rules"],
    [{ rules: [{ ...rubric, source: "" }] }, "invalid_rules"],
    [{ rules: [{ ...rubric, quote: " " }] }, "invalid_rules"],
    [{ rules: Array(21).fill(rubric) }, "invalid_rules"],
  ] as const) {
    assert.deepEqual(
      assess({ ...others, routing_accuracy: { ...routing, ...edit } }),
      {
        records: others,
        gaps: [{ criterion: "routing_accuracy", code }],
      },
      JSON.stringify(edit),
    );
  }
});

test("a criterion can cite as many as 20 rules", () => {
  const routing_accuracy = { ...routing, rules: Array(20).fill(rubric) };
  assert.deepEqual(assess({ ...others, routing_accuracy }).gaps, []);
});

test("turn numbers retain their integer spelling through strict decoding", () => {
  const json = JSON.stringify({ ...grade, criterion_evidence: complete });
  const exponent = json.replace('"turn":1', '"turn":1e0');
  assert.deepEqual(parseCriterionEvidence(Buffer.from(exponent)), {
    records: others,
    gaps: [{ criterion: "routing_accuracy", code: "invalid_observation" }],
  });
});

test("duplicate criterion keys fail strict output decoding before key folding", () => {
  const json = JSON.stringify(grade);
  for (const key of ["routing_accuracy", "routing\\u005faccuracy"]) {
    const duplicate =
      json.slice(0, -1) +
      ',"criterion_evidence":{"routing_accuracy":{},"' +
      key +
      '":{}}}';
    assert.throws(
      () => decode(duplicate),
      /duplicate JSON property "routing_accuracy"/i,
    );
    assert.throws(
      () => parseCriterionEvidence(Buffer.from(duplicate)),
      /duplicate JSON property "routing_accuracy"/i,
    );
  }
});

test("criterion defects do not relax score validation or change assertion tiers", () => {
  const response = { ...grade, criterion_evidence: {} };
  assert.equal(decode(JSON.stringify(response)).assertions[0]?.tier, "should");
  const scores = { ...grade.scores, routing_accuracy: 4.5 };
  assert.throws(() => decode(JSON.stringify({ ...response, scores })), {
    message:
      "invalid scorecard: scores.routing_accuracy = 4.5, want an integer",
  });
});
