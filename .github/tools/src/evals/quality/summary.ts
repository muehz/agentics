import { compareBytes } from "../encoding/text.ts";
import type { ResolvedCohort, ResolvedSlot } from "./judgments.ts";

function primaryCounts(slots: readonly ResolvedSlot[]) {
  const dispositions = {
    pass: 0,
    fail: 0,
    withhold: 0,
    policy: 0,
    not_applicable: 0,
    missing_execution: 0,
    execution_error: 0,
    missing_primary: 0,
    grading_error: 0,
  };
  for (const slot of slots) dispositions[slot.disposition]++;
  const eligible = dispositions.pass + dispositions.fail;
  return {
    planned: slots.length,
    observed: slots.length - dispositions.missing_execution,
    eligible,
    dispositions,
    pass_rate:
      eligible === 0
        ? null
        : { numerator: dispositions.pass, denominator: eligible },
  };
}

function judgeCounts(slots: readonly ResolvedSlot[], readings: number) {
  const verdicts = {
    pass: 0,
    fail: 0,
    withhold: 0,
    policy: 0,
    not_applicable: 0,
    error: 0,
  };
  let planned = 0;
  let observed = 0;
  let unanimous = 0;
  let split = 0;
  for (const { judgments, response_sha256 } of slots) {
    if (response_sha256 === null) continue;
    planned += readings;
    observed += judgments.length;
    let passes = 0;
    let failures = 0;
    for (const { verdict } of judgments) {
      verdicts[verdict]++;
      if (verdict === "pass") passes++;
      if (verdict === "fail") failures++;
    }
    if (readings < 2 || passes + failures !== readings) continue;
    if (passes === 0 || failures === 0) unanimous++;
    else split++;
  }
  return {
    planned,
    observed,
    missing: planned - observed,
    nonbinary: observed - verdicts.pass - verdicts.fail,
    verdicts,
    unanimous,
    split,
  };
}

function grouped(
  cohort: ResolvedCohort,
  keyOf: (slot: ResolvedSlot) => string,
) {
  const groups = new Map<string, ResolvedSlot[]>();
  for (const slot of cohort.slots) {
    const key = keyOf(slot);
    const slots = groups.get(key);
    if (slots) slots.push(slot);
    else groups.set(key, [slot]);
  }
  return groups.values();
}

function repeatResult(slots: readonly ResolvedSlot[]) {
  const { eligible, planned, dispositions } = primaryCounts(slots);
  if (eligible !== planned) return "incomplete";
  if (planned === 1) return "single";
  if (dispositions.pass === planned) return "all_pass";
  if (dispositions.fail === planned) return "all_fail";
  return "mixed";
}

export function summarize(cohort: ResolvedCohort) {
  const strata = grouped(cohort, ({ group, configuration }) =>
    [group.stage, group.mode, configuration].join("/"),
  );
  const summary = Array.from(strata, (slots) => {
    const { group, configuration } = slots[0]!;
    return {
      stage: group.stage,
      mode: group.mode,
      configuration,
      primary: primaryCounts(slots),
      first_attempt: primaryCounts(slots.filter((slot) => slot.attempt === 1)),
      judge: judgeCounts(slots, cohort.readings),
    };
  }).sort(
    (a, b) =>
      compareBytes(a.stage, b.stage) ||
      compareBytes(a.mode, b.mode) ||
      compareBytes(a.configuration, b.configuration),
  );
  const cases = grouped(cohort, ({ case_id, configuration }) =>
    [case_id, configuration].join("/"),
  );
  const repeatability = Array.from(cases, (slots) => {
    const { case_id, configuration } = slots[0]!;
    return { case_id, configuration, result: repeatResult(slots) };
  }).sort(
    (a, b) =>
      compareBytes(a.case_id, b.case_id) ||
      compareBytes(a.configuration, b.configuration),
  );
  return { summary, repeatability };
}
