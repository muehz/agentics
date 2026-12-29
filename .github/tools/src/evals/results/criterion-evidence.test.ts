import assert from "node:assert/strict";
import { test } from "node:test";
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
