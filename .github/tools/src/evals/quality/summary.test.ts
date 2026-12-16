import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseStrict } from "../encoding/json-read.ts";
import { bindCohort, type Configuration } from "./cohort.ts";
import { sha256 } from "./input.ts";
import { resolveJudgments, type Verdict } from "./judgments.ts";
import { publicView } from "./preview.ts";
import { readSuite } from "./suite.ts";
import { summarize } from "./summary.ts";

const exampleSuite = fileURLToPath(
  new URL("../fixtures/quality/example", import.meta.url),
);
const suite = await readSuite(exampleSuite, ".");
const actor = { provider: "test", model: "demo", effort: null };
const response = "answer";

function row(
  case_id: string,
  attempt: number,
  readings: (Verdict | null)[] | "crash",
  configuration: Configuration = "with_skill",
) {
  const slot = {
    case_id,
    configuration,
    attempt,
    execution_id: [case_id, configuration, attempt].join("_"),
    view_sha256: sha256(publicView(suite.cases.get(case_id)!)),
  };
  if (readings === "crash")
    return { ...slot, status: "error", reason: "crash" };
  return {
    ...slot,
    status: "ok",
    response,
    response_sha256: sha256(response),
    judgments: readings
      .map((verdict, index) => ({
        reading: index + 1,
        verdict,
        reason: "review",
        quote: verdict === "pass" || verdict === "fail" ? response : undefined,
      }))
      .filter((j) => j.verdict !== null),
  };
}

function resolve(
  attempts: number,
  readings: number,
  rows: ReturnType<typeof row>[],
) {
  const bytes = JSON.stringify({
    version: 1,
    suite_sha256: suite.sha256,
    skill: "schedule",
    subject: actor,
    grader: actor,
    engine: "unit",
    environment: "offline",
    method: "blind",
    configurations: {
      with_skill: sha256("current"),
      old_skill: rows.some((r) => r.configuration === "old_skill")
        ? sha256("old")
        : undefined,
    },
    attempts,
    readings,
    rows,
  });
  return resolveJudgments(
    bindCohort(suite, {
      value: parseStrict(bytes, { foldCase: false }),
      sha256: sha256(bytes),
    }),
  );
}

test("first-attempt rates exclude missing and ungradeable primaries but count observed errors", () => {
  const cohort = resolve(5, 1, [
    row("A", 1, "crash"),
    row("A", 2, ["pass"]),
    row("A", 3, ["fail"]),
    row("A", 4, ["withhold"]),
    row("A", 5, ["policy"]),
    row("B", 2, ["error"]),
    row("B", 3, []),
    row("B", 4, ["not_applicable"]),
    row("B", 5, ["pass"]),
  ]);
  const { summary } = summarize(cohort);
  assert.equal(summary.length, 2);
  const deadline = summary[1]!;
  assert.deepEqual(deadline.primary, {
    planned: 10,
    observed: 9,
    eligible: 3,
    dispositions: {
      pass: 2,
      fail: 1,
      withhold: 1,
      policy: 1,
      not_applicable: 1,
      missing_execution: 1,
      execution_error: 1,
      missing_primary: 1,
      grading_error: 1,
    },
    pass_rate: { numerator: 2, denominator: 3 },
  });
  assert.deepEqual(deadline.first_attempt, {
    planned: 2,
    observed: 1,
    eligible: 0,
    dispositions: {
      pass: 0,
      fail: 0,
      withhold: 0,
      policy: 0,
      not_applicable: 0,
      missing_execution: 1,
      execution_error: 1,
      missing_primary: 0,
      grading_error: 0,
    },
    pass_rate: null,
  });
  assert.equal(summary[0]!.primary.pass_rate, null);
});

test("two attempts distinguish mixed, all-pass, all-fail and incomplete cases", () => {
  const cohort = resolve(2, 1, [
    row("D", 2, ["pass"]),
    row("C", 1, ["fail"]),
    row("C", 2, ["fail"]),
    row("B", 1, ["pass"]),
    row("B", 2, ["pass"]),
    row("A", 2, ["fail"]),
    row("A", 1, ["pass"]),
  ]);
  const { repeatability, summary } = summarize(cohort);
  assert.deepEqual(repeatability, [
    { case_id: "A", configuration: "with_skill", result: "mixed" },
    { case_id: "B", configuration: "with_skill", result: "all_pass" },
    { case_id: "C", configuration: "with_skill", result: "all_fail" },
    { case_id: "D", configuration: "with_skill", result: "incomplete" },
  ]);
  assert.deepEqual(summary[1]!.primary.pass_rate, {
    numerator: 3,
    denominator: 4,
  });
  assert.deepEqual(summary[1]!.first_attempt.pass_rate, {
    numerator: 2,
    denominator: 2,
  });
});

test("one attempt is single only for gradeable cases, independently per configuration", () => {
  const cohort = resolve(1, 1, [
    row("A", 1, ["policy"], "old_skill"),
    row("A", 1, ["pass"]),
    row("B", 1, ["fail"], "old_skill"),
  ]);
  const { repeatability, summary } = summarize(cohort);
  assert.deepEqual(repeatability.slice(0, 4), [
    { case_id: "A", configuration: "old_skill", result: "incomplete" },
    { case_id: "A", configuration: "with_skill", result: "single" },
    { case_id: "B", configuration: "old_skill", result: "single" },
    { case_id: "B", configuration: "with_skill", result: "incomplete" },
  ]);
  assert.deepEqual(
    summary.map(({ mode, configuration, primary }) => [
      mode,
      configuration,
      primary.pass_rate,
    ]),
    [
      ["Capacity", "old_skill", null],
      ["Capacity", "with_skill", null],
      ["Deadline", "old_skill", { numerator: 0, denominator: 1 }],
      ["Deadline", "with_skill", { numerator: 1, denominator: 1 }],
    ],
  );
});

test("complete binary repeats add unanimous and split sets without changing primary rates", () => {
  const single = summarize(
    resolve(1, 1, [row("A", 1, ["pass"]), row("B", 1, ["fail"])]),
  );
  const repeated = summarize(
    resolve(1, 3, [
      row("A", 1, ["pass", "fail", "fail"]),
      row("B", 1, ["fail", "fail", "fail"]),
    ]),
  );
  const baseline = single.summary[1]!;
  const deadline = repeated.summary[1]!;
  assert.deepEqual(deadline.primary, baseline.primary);
  assert.deepEqual(repeated.repeatability, single.repeatability);
  assert.deepEqual(deadline.judge, {
    planned: 6,
    observed: 6,
    missing: 0,
    nonbinary: 0,
    verdicts: {
      pass: 1,
      fail: 5,
      error: 0,
      policy: 0,
      withhold: 0,
      not_applicable: 0,
    },
    unanimous: 1,
    split: 1,
  });
  assert.equal(baseline.judge.unanimous, 0);
  assert.equal(baseline.judge.split, 0);
});

test("judge counts exclude failed and absent executions and retain raw readings under holds", () => {
  const cohort = resolve(4, 3, [
    row("A", 1, ["pass", "error", "not_applicable"]),
    row("A", 2, ["pass", "withhold", "pass"]),
    row("A", 3, "crash"),
    row("B", 1, [null, "withhold"]),
    row("B", 2, ["fail", "policy", "fail"]),
    row("B", 3, ["pass", "pass"]),
    row("B", 4, []),
  ]);
  const { summary, repeatability } = summarize(cohort);
  const deadline = summary[1]!;
  assert.deepEqual(deadline.judge, {
    planned: 18,
    observed: 12,
    missing: 6,
    nonbinary: 5,
    verdicts: {
      pass: 5,
      fail: 2,
      error: 1,
      policy: 1,
      withhold: 2,
      not_applicable: 1,
    },
    unanimous: 0,
    split: 0,
  });
  assert.deepEqual(deadline.primary.pass_rate, {
    numerator: 2,
    denominator: 2,
  });
  assert.equal(deadline.primary.dispositions.policy, 1);
  assert.equal(deadline.primary.dispositions.withhold, 2);
  assert.equal(repeatability[0]!.result, "incomplete");
  assert.equal(summary[0]!.judge.planned, 0);
});

test("local cases stay separate from the same development mode regardless of slot order", () => {
  const cohort = resolve(1, 1, [row("A", 1, ["pass"]), row("C", 1, ["fail"])]);
  const slots = cohort.slots.map((slot) =>
    slot.group.group === "CD"
      ? {
          ...slot,
          group: {
            ...slot.group,
            stage: "local" as const,
            disposition: "local" as const,
            mode: "Deadline",
          },
        }
      : slot,
  );
  const report = summarize({ ...cohort, slots });
  assert.deepEqual(
    report.summary.map(({ stage, mode, primary }) => [
      stage,
      mode,
      primary.pass_rate,
    ]),
    [
      ["development", "Deadline", { numerator: 1, denominator: 1 }],
      ["local", "Deadline", { numerator: 0, denominator: 1 }],
    ],
  );
  assert.deepEqual(summarize({ ...cohort, slots: slots.toReversed() }), report);
});
