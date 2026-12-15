import assert from "node:assert/strict";
import { test } from "node:test";
import { Criteria } from "../src/results/scorecard.ts";
import { compareGrades } from "./compare-grades.ts";

function sample() {
  const sha = "a".repeat(64);
  const scores = Object.fromEntries(
    Criteria.map((k) => [k, k === "output_quality" ? [3, 4, 4] : [4, 4, 4]]),
  );
  const grades = {
    rows: [
      {
        sha,
        scores,
        assertions: [
          { id: "A", passed: [true, false, true] },
          { id: "B", passed: [false, false, false] },
        ],
      },
    ],
  };
  const labels = {
    rows: [
      {
        sha,
        reviewer: "Reviewer",
        scores: Object.fromEntries(Criteria.map((k) => [k, 3])),
        assertions: [
          { id: "B", passed: true },
          { id: "A", passed: true },
        ],
      },
    ],
  };
  return { grades, labels };
}

test("fixed response agreement is separate from independently supplied labels", () => {
  const { grades, labels } = sample();
  const original = structuredClone(grades);
  const observed = compareGrades(grades);
  assert.equal(observed.agreement, null);
  assert.equal(observed.criteria.stable, 5);
  assert.equal(observed.criteria.repeatStable, 6);
  assert.equal(observed.assertions.stable, 1);
  const result = compareGrades(grades, labels);
  assert.deepEqual(result.agreement?.criteria, { matched: 1, total: 18 });
  assert.deepEqual(result.agreement?.assertions, { matched: 2, total: 6 });
  assert.equal(result.byCriterion["output_quality"]!.stable, 0);
  assert.deepEqual(result.agreement?.byCriterion["output_quality"], {
    matched: 1,
    total: 3,
  });
  assert.deepEqual(grades, original);
});

test("reject mismatched identities, incomplete inventories, invalid scores and missing attribution", () => {
  const { grades, labels } = sample();
  const row = labels.rows[0]!;
  for (const invalid of [
    { ...row, sha: "b".repeat(64) },
    { ...row, reviewer: " " },
    { ...row, scores: { ...row.scores, output_quality: 3.5 } },
    { ...row, assertions: row.assertions.slice(1) },
    { ...row, assertions: [row.assertions[0], row.assertions[0]] },
    { ...row, assertions: [row.assertions[0], { id: "Z", passed: true }] },
  ])
    assert.throws(() => compareGrades(grades, { rows: [invalid] }));
  assert.throws(() => compareGrades(grades, { rows: [row, row] }));
  assert.throws(() =>
    compareGrades({ rows: [...grades.rows, ...grades.rows] }),
  );
  const scores = grades.rows[0]!.scores;
  for (const invalid of [
    [3, 4],
    [3, 4, 6],
    [3, 4, "4"],
  ])
    assert.throws(() =>
      compareGrades({
        rows: [
          { ...grades.rows[0], scores: { ...scores, output_quality: invalid } },
        ],
      }),
    );
  grades.rows[0]!.assertions[0]!.passed.pop();
  assert.throws(() => compareGrades(grades));
});
