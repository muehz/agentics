import type { JSONValue } from "../encoding/json-read.ts";
import type { QualityInput } from "./input.ts";
import type { ResolvedCohort, ResolvedSlot } from "./judgments.ts";
import { closed, identifier, oneOf, QualityError, version1 } from "./suite.ts";

export type Split = "development" | "qualification";

interface JoinedSlot {
  slot: ResolvedSlot;
  split: Split;
  label: {
    independent: boolean;
    verdict: "pass" | "fail" | "unresolved";
  } | null;
}

export interface LabelJoin {
  readonly labels_sha256: string;
  readonly slots: readonly Readonly<JoinedSlot>[];
}

/** Check every response for split overlap, even when neither execution has a label. */
function assignSplits(cohort: ResolvedCohort, value: JSONValue | undefined) {
  const ids = cohort.groups
    .filter((g) => g.disposition === "development")
    .map((g) => g.group);
  const assignments = closed(value, "labels.splits", ids);
  const splits = new Map<string, Split>();
  for (const id of ids) {
    splits.set(
      id,
      oneOf(assignments[id], "labels.splits." + id, [
        "development",
        "qualification",
      ]),
    );
  }
  const slots: JoinedSlot[] = [];
  const successful = new Map<string, JoinedSlot>();
  const responses = new Map<string, Split>();
  for (const slot of cohort.slots) {
    const split = splits.get(slot.group.group);
    if (!split) continue;
    const joined: JoinedSlot = { slot, split, label: null };
    slots.push(joined);
    if (slot.execution_id !== null && slot.response_sha256 !== null) {
      const previous = responses.get(slot.response_sha256);
      if (previous && previous !== split)
        throw new QualityError(
          "evidence.rows." +
            slot.execution_id +
            ".response_sha256: shared across splits",
        );
      responses.set(slot.response_sha256, split);
      successful.set(slot.execution_id, joined);
    }
  }
  return { slots, successful };
}

export function bindLabels(
  cohort: ResolvedCohort,
  labels: QualityInput,
): LabelJoin {
  const file = closed(labels.value, "labels", [
    "version",
    "suite_sha256",
    "evidence_sha256",
    "splits",
    "rows",
  ]);
  version1(file.version, "labels.version");
  if (file.suite_sha256 !== cohort.suite_sha256)
    throw new QualityError("labels.suite_sha256: mismatch");
  if (file.evidence_sha256 !== cohort.evidence_sha256)
    throw new QualityError("labels.evidence_sha256: mismatch");
  if (!Array.isArray(file.rows))
    throw new QualityError("labels.rows: expected array");

  const { slots, successful } = assignSplits(cohort, file.splits);
  for (const [index, item] of file.rows.entries()) {
    const source = "labels.rows[" + index + "]";
    const row = closed(item, source, [
      "execution_id",
      "response_sha256",
      "reviewer",
      "independent",
      "verdict",
    ]);
    const id = identifier(row.execution_id, source + ".execution_id");
    const at = source + "." + id;
    const joined = successful.get(id);
    if (!joined)
      throw new QualityError(
        at + ".execution_id: expected successful execution in a mapped group",
      );
    if (joined.label) throw new QualityError(at + ".execution_id: duplicate");
    if (row.response_sha256 !== joined.slot.response_sha256)
      throw new QualityError(at + ".response_sha256: mismatch");
    identifier(row.reviewer, at + ".reviewer");
    if (typeof row.independent !== "boolean")
      throw new QualityError(at + ".independent: expected boolean");
    const verdict = oneOf(row.verdict, at + ".verdict", [
      "pass",
      "fail",
      "unresolved",
    ]);
    joined.label = { independent: row.independent, verdict };
  }
  return { labels_sha256: labels.sha256, slots };
}
