import { compareBytes } from "../encoding/text.ts";
import type { LabelJoin } from "./labels.ts";

type Observation = LabelJoin["slots"][number];

function rate(numerator: number, denominator: number) {
  return denominator ? { numerator, denominator } : null;
}

function counts({ split, slot }: Observation) {
  return {
    split,
    mode: slot.group.mode,
    configuration: slot.configuration,
    planned: 0,
    missing_execution: 0,
    execution_error: 0,
    exclusions: {
      unlabelled: 0,
      non_independent: 0,
      unresolved: 0,
      ungradeable: 0,
    },
    eligible: { pass: 0, fail: 0 },
    excluded: { pass: 0, fail: 0 },
    confusion: {
      correct_passes: 0,
      false_passes: 0,
      correct_failures: 0,
      false_failures: 0,
    },
  };
}

type Counts = ReturnType<typeof counts>;

/** A resolved slot has one effective disposition, regardless of reading count. */
function tally(row: Counts, { slot: { disposition }, label }: Observation) {
  row.planned++;
  if (disposition === "missing_execution" || disposition === "execution_error")
    row[disposition]++;
  else if (!label) row.exclusions.unlabelled++;
  else if (!label.independent) row.exclusions.non_independent++;
  else if (label.verdict === "unresolved") row.exclusions.unresolved++;
  else if (disposition !== "pass" && disposition !== "fail") {
    row.exclusions.ungradeable++;
    row.excluded[label.verdict]++;
  } else {
    row.eligible[label.verdict]++;
    if (disposition === "pass") {
      if (label.verdict === "pass") row.confusion.correct_passes++;
      else row.confusion.false_passes++;
    } else {
      if (label.verdict === "fail") row.confusion.correct_failures++;
      else row.confusion.false_failures++;
    }
  }
}

function withRates(row: Counts) {
  const { correct_passes, correct_failures } = row.confusion;
  const { pass, fail } = row.eligible;
  return {
    ...row,
    failure_detection: rate(correct_failures, fail),
    pass_recognition: rate(correct_passes, pass),
    agreement: rate(correct_passes + correct_failures, pass + fail),
  };
}

export function calibrate({ slots }: LabelJoin) {
  const rows = new Map<string, Counts>();
  for (const observation of slots) {
    const { split, slot } = observation;
    const key = [split, slot.group.mode, slot.configuration].join("/");
    let row = rows.get(key);
    if (!row) {
      row = counts(observation);
      rows.set(key, row);
    }
    tally(row, observation);
  }
  return Array.from(rows.values(), withRates).sort(
    (a, b) =>
      compareBytes(a.split, b.split) ||
      compareBytes(a.mode, b.mode) ||
      compareBytes(a.configuration, b.configuration),
  );
}
