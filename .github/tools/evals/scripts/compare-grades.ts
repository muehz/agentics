/** Offline only. Each column grades the same fixed response, original first. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rejectDuplicateProperties } from "../src/encoding/json-read.ts";
import { Criteria } from "../src/results/scorecard.ts";

function object(value: unknown): asserts value is Record<string, unknown> {
  assert(
    value !== null && typeof value === "object" && !Array.isArray(value),
    "expected an object",
  );
}

function index(values: unknown, key: "sha" | "id") {
  assert(Array.isArray(values), "expected an array");
  const result = new Map<string, Record<string, unknown>>();
  for (const value of values) {
    object(value);
    const id = value[key];
    assert(
      typeof id === "string" && id.trim() !== "" && !result.has(id),
      "invalid or duplicate " + key,
    );
    if (key === "sha")
      assert(/^[a-f0-9]{64}$/.test(id), "expected response SHA-256");
    result.set(id, value);
  }
  return result;
}

const stability = () => ({
  stable: 0,
  total: 0,
  repeatStable: 0,
  repeatTotal: 0,
});
const agreement = () => ({ matched: 0, total: 0 });
function byCriterion<T>(create: () => T) {
  return Object.fromEntries(Criteria.map((key) => [key, create()]));
}
function validScore(value: unknown) {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 5
  );
}
function checkScores(
  scores: unknown,
): asserts scores is Record<string, unknown> {
  object(scores);
  assert(
    Object.keys(scores).length === Criteria.length &&
      Criteria.every((k) => Object.hasOwn(scores, k)),
    "criterion inventory mismatch",
  );
}

export function compareGrades(grades: unknown, labels?: unknown) {
  object(grades);
  const rows = index(grades.rows, "sha");
  assert(rows.size > 0, "empty grade set");
  let references: ReturnType<typeof index> | undefined;
  if (labels !== undefined) {
    object(labels);
    references = index(labels.rows, "sha");
    assert.equal(references.size, rows.size, "response count mismatch");
  }
  const report = {
    responses: rows.size,
    criteria: stability(),
    byCriterion: byCriterion(stability),
    assertions: stability(),
    agreement: references
      ? {
          criteria: agreement(),
          byCriterion: byCriterion(agreement),
          assertions: agreement(),
        }
      : null,
  };
  for (const [sha, row] of rows) {
    const label: Record<string, unknown> | undefined = references?.get(sha);
    const expectedScores = label?.scores;
    if (references) {
      assert(label, "response digest mismatch");
      assert(
        typeof label.reviewer === "string" && label.reviewer.trim(),
        "missing reviewer",
      );
      checkScores(expectedScores);
    }
    checkScores(row.scores);
    const checks = index(row.assertions, "id");
    const answers = label && index(label.assertions, "id");
    if (answers)
      assert.equal(checks.size, answers.size, "assertion inventory mismatch");
    let width: number | undefined;
    function tally(values: unknown, expected: unknown, key?: string) {
      assert(
        Array.isArray(values) && values.length >= 2,
        "supply original and at least one repeat",
      );
      width ??= values.length;
      assert.equal(values.length, width, "unaligned grade columns");
      const valid =
        key === undefined ? (v: unknown) => typeof v === "boolean" : validScore;
      assert(values.every(valid), "invalid grade");
      const counts =
        key === undefined
          ? [report.assertions]
          : [report.criteria, report.byCriterion[key]!];
      for (const count of counts) {
        count.total++;
        if (new Set(values).size === 1) count.stable++;
        if (values.length > 2) {
          count.repeatTotal++;
          if (new Set(values.slice(1)).size === 1) count.repeatStable++;
        }
      }
      const ref = report.agreement;
      if (ref) {
        assert(valid(expected), "missing or invalid adjudicated label");
        for (const count of key === undefined
          ? [ref.assertions]
          : [ref.criteria, ref.byCriterion[key]!]) {
          count.total += values.length;
          count.matched += values.filter((v) => v === expected).length;
        }
      }
    }
    for (const key of Criteria)
      tally(
        row.scores[key],
        (expectedScores as Record<string, unknown> | undefined)?.[key],
        key,
      );
    for (const [id, check] of checks)
      tally(check.passed, answers?.get(id)?.passed);
  }
  return report;
}

function read(file: string) {
  const bytes = readFileSync(file);
  assert.equal(
    rejectDuplicateProperties(bytes),
    null,
    "invalid JSON or duplicate field",
  );
  return JSON.parse(bytes.toString("utf8")) as unknown;
}
if (import.meta.main) {
  const [file, labels, ...extra] = process.argv.slice(2);
  try {
    assert(
      file && !extra.length,
      "usage: node scripts/compare-grades.ts grades.json [labels.json]",
    );
    console.log(
      JSON.stringify(
        compareGrades(
          read(file),
          labels === undefined ? undefined : read(labels),
        ),
        null,
        2,
      ),
    );
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "invalid comparison",
    );
    process.exitCode = 1;
  }
}
