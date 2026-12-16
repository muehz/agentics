import assert from "node:assert/strict";
import { test } from "node:test";
import type { Configuration } from "./cohort.ts";
import { sha256 } from "./input.ts";
import type { Disposition, ResolvedCohort, ResolvedSlot } from "./judgments.ts";
import type { Group } from "./suite.ts";
import { compareOutcomes } from "./transitions.ts";

function example(
  control: "old_skill" | "without_skill" | null = "old_skill",
): ResolvedCohort {
  const ab: Group = {
    group: "AB",
    case_ids: ["A", "B"],
    skill: "schedule",
    mode: "Timing",
    stage: "development",
    protocol: "text",
    disposition: "development",
  };
  const cd: Group = { ...ab, group: "CD", case_ids: ["C", "D"] };
  const actor = { provider: "test", model: "test", effort: null };
  const slots: ResolvedSlot[] = [];
  function add(configuration: Configuration, results: ("pass" | "fail")[]) {
    for (const [index, disposition] of results.entries()) {
      const group = index < 2 ? ab : cd;
      const case_id = group.case_ids[index % 2]!;
      slots.push({
        group,
        case_id,
        configuration,
        attempt: 1,
        execution_id: configuration + "_" + case_id,
        disposition,
        response_sha256: sha256("answer"),
        reading: 1,
        judgments: [{ reading: 1, verdict: disposition }],
      });
    }
  }
  add("with_skill", ["pass", "fail", "pass", "fail"]);
  if (control) add(control, ["fail", "pass", "pass", "fail"]);
  const with_skill = sha256("current");
  return {
    suite_sha256: sha256("suite"),
    evidence_sha256: sha256("evidence"),
    engine: "unit",
    environment: "offline",
    method: "blind",
    subject: actor,
    grader: actor,
    skill: ab.skill,
    configurations:
      control === "old_skill"
        ? { with_skill, old_skill: sha256("old") }
        : control === "without_skill"
          ? { with_skill, without_skill: null }
          : { with_skill },
    attempts: 1,
    readings: 2,
    groups: [ab, cd],
    slots,
  };
}

test("two current contrasts each fail one member despite opposite changes in AB", () => {
  const { contrasts } = compareOutcomes(example());
  assert.deepEqual(
    contrasts.map((c) => c.configuration),
    ["old_skill", "with_skill"],
  );
  assert.deepEqual(contrasts[1]!.counts, {
    both_pass: 0,
    one_fail: 2,
    both_fail: 0,
    incomplete: 0,
  });
  assert.deepEqual(contrasts[1]!.rows, [
    {
      group: "AB",
      attempt: 1,
      case_ids: ["A", "B"],
      execution_ids: ["with_skill_A", "with_skill_B"],
      outcome: "one_fail",
    },
    {
      group: "CD",
      attempt: 1,
      case_ids: ["C", "D"],
      execution_ids: ["with_skill_C", "with_skill_D"],
      outcome: "one_fail",
    },
  ]);
});

for (const control of ["old_skill", "without_skill"] as const) {
  test("keeps one of each binary transition against " + control, () => {
    const { transitions } = compareOutcomes(example(control));
    assert.equal(transitions!.length, 1);
    const result = transitions![0]!;
    assert.equal(result.control, control);
    assert.deepEqual(result.counts, {
      fixed: 1,
      regressed: 1,
      both_pass: 1,
      both_fail: 1,
      excluded: 0,
    });
    assert.deepEqual(
      result.rows,
      ["fixed", "regressed", "both_pass", "both_fail"].map((outcome, i) => {
        const case_id = "ABCD"[i]!;
        return {
          group: i < 2 ? "AB" : "CD",
          case_id,
          attempt: 1,
          current_execution_id: "with_skill_" + case_id,
          control_execution_id: control + "_" + case_id,
          outcome,
        };
      }),
    );
  });
}

test("an omitted control configuration makes no improvement claims", () => {
  const report = compareOutcomes(example(null));
  assert.equal(Object.hasOwn(report, "transitions"), false);
  assert.deepEqual(
    report.contrasts.map((c) => c.configuration),
    ["with_skill"],
  );
});

test("missing old A excludes only comparison A and its old contrast", () => {
  const cohort = example();
  const current = compareOutcomes(cohort).contrasts[1];
  cohort.slots = cohort.slots.map((s) =>
    s.execution_id === "old_skill_A"
      ? {
          ...s,
          execution_id: null,
          disposition: "missing_execution",
          response_sha256: null,
          reading: null,
          judgments: [],
        }
      : s,
  );
  const report = compareOutcomes(cohort);
  assert.deepEqual(report.contrasts[1], current);
  assert.equal(report.contrasts[0]!.counts.incomplete, 1);
  const changes = report.transitions![0]!;
  assert.deepEqual(changes.counts, {
    fixed: 0,
    regressed: 1,
    both_pass: 1,
    both_fail: 1,
    excluded: 1,
  });
  assert.equal(changes.rows[0]!.control_execution_id, null);
  assert.equal(changes.rows[0]!.outcome, "excluded");
});

test("withheld current repeat overrides a primary pass for both joins", () => {
  const cohort = example();
  cohort.slots = cohort.slots.map((s) =>
    s.execution_id === "with_skill_C"
      ? {
          ...s,
          disposition: "withhold",
          reading: 2,
          judgments: [...s.judgments, { reading: 2, verdict: "withhold" }],
        }
      : s,
  );
  const report = compareOutcomes(cohort);
  assert.equal(report.contrasts[1]!.rows[1]!.outcome, "incomplete");
  assert.equal(report.transitions![0]!.rows[2]!.outcome, "excluded");
});

test("pairs and controls never cross attempts, even in reverse order", () => {
  const cohort = example();
  cohort.attempts = 2;
  cohort.slots.push(
    ...cohort.slots.map((s): ResolvedSlot => {
      const disposition: Disposition = s.group.group === "AB" ? "pass" : "fail";
      return {
        ...s,
        attempt: 2,
        execution_id: s.execution_id + "_2",
        disposition,
        judgments: [{ reading: 1, verdict: disposition }],
      };
    }),
  );
  const report = compareOutcomes(cohort);
  assert.deepEqual(report.contrasts[1]!.counts, {
    both_pass: 1,
    one_fail: 2,
    both_fail: 1,
    incomplete: 0,
  });
  assert.deepEqual(report.transitions![0]!.counts, {
    fixed: 1,
    regressed: 1,
    both_pass: 3,
    both_fail: 3,
    excluded: 0,
  });
  cohort.slots.reverse();
  assert.deepEqual(compareOutcomes(cohort), report);
});

test("separates local comparisons from development in the same mode", () => {
  const cohort = example();
  const local: Group = {
    ...cohort.groups[1]!,
    stage: "local",
    disposition: "local",
  };
  cohort.groups[1] = local;
  cohort.slots = cohort.slots.map((s) =>
    s.group.group === "CD" ? { ...s, group: local } : s,
  );
  const report = compareOutcomes(cohort);
  assert.deepEqual(
    report.contrasts.map((c) => [c.stage, c.counts.one_fail]),
    [
      ["development", 1],
      ["development", 1],
      ["local", 1],
      ["local", 1],
    ],
  );
  assert.deepEqual(
    report.transitions!.map((t) => [
      t.stage,
      t.counts.fixed,
      t.counts.both_pass,
    ]),
    [
      ["development", 1, 0],
      ["local", 0, 1],
    ],
  );
});

test("orders separate modes bytewise when one ID prefixes another", () => {
  const cohort = example();
  const later: Group = { ...cohort.groups[0]!, mode: "Timing-A" };
  cohort.groups[0] = later;
  cohort.slots = cohort.slots.map((s) =>
    s.group.group === "AB" ? { ...s, group: later } : s,
  );
  const report = compareOutcomes(cohort);
  assert.deepEqual(
    report.contrasts.map((c) => c.mode),
    ["Timing", "Timing", "Timing-A", "Timing-A"],
  );
  assert.deepEqual(
    report.transitions!.map((t) => [t.mode, t.counts.fixed]),
    [
      ["Timing", 0],
      ["Timing-A", 1],
    ],
  );
});
