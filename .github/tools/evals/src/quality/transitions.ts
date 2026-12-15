import { compareBytes } from "../encoding/text.ts";
import type { Configuration } from "./cohort.ts";
import type { Disposition, ResolvedCohort, ResolvedSlot } from "./judgments.ts";

function binary(value: Disposition) {
  return value === "pass" || value === "fail";
}

function contrast(a: Disposition, b: Disposition) {
  if (!binary(a) || !binary(b)) return "incomplete";
  if (a !== b) return "one_fail";
  return a === "pass" ? "both_pass" : "both_fail";
}

function transition(current: Disposition, control: Disposition) {
  if (!binary(current) || !binary(control)) return "excluded";
  if (current !== control) return current === "pass" ? "fixed" : "regressed";
  return current === "pass" ? "both_pass" : "both_fail";
}

function key(id: string, configuration: Configuration, attempt: number) {
  return [id, configuration, attempt].join("/");
}

function contrastsFor(slots: ResolvedSlot[], index: Map<string, ResolvedSlot>) {
  const { stage, mode } = slots[0]!.group;
  const configuration = slots[0]!.configuration;
  const counts = { both_pass: 0, one_fail: 0, both_fail: 0, incomplete: 0 };
  const rows = [];
  for (const a of slots) {
    const { group, case_ids } = a.group;
    if (a.case_id !== case_ids[0]) continue;
    const b = index.get(key(case_ids[1], configuration, a.attempt))!;
    const outcome = contrast(a.disposition, b.disposition);
    counts[outcome]++;
    rows.push({
      group,
      attempt: a.attempt,
      case_ids,
      execution_ids: [a.execution_id, b.execution_id],
      outcome,
    });
  }
  rows.sort((a, b) => compareBytes(a.group, b.group) || a.attempt - b.attempt);
  return { stage, mode, configuration, counts, rows };
}

function transitionsFor(
  slots: ResolvedSlot[],
  control: "old_skill" | "without_skill",
  index: Map<string, ResolvedSlot>,
) {
  const { stage, mode } = slots[0]!.group;
  const counts = {
    fixed: 0,
    regressed: 0,
    both_pass: 0,
    both_fail: 0,
    excluded: 0,
  };
  const rows = slots.map((current) => {
    const { case_id, attempt } = current;
    const other = index.get(key(case_id, control, attempt))!;
    const outcome = transition(current.disposition, other.disposition);
    counts[outcome]++;
    return {
      group: current.group.group,
      case_id,
      attempt,
      current_execution_id: current.execution_id,
      control_execution_id: other.execution_id,
      outcome,
    };
  });
  rows.sort(
    (a, b) => compareBytes(a.case_id, b.case_id) || a.attempt - b.attempt,
  );
  return { stage, mode, control, counts, rows };
}

/** The bound matrix includes a slot for every missing execution. */
export function compareOutcomes(cohort: ResolvedCohort) {
  const index = new Map<string, ResolvedSlot>();
  const strata = new Map<string, ResolvedSlot[]>();
  for (const slot of cohort.slots) {
    const { group, configuration, attempt, case_id } = slot;
    index.set(key(case_id, configuration, attempt), slot);
    const id = [group.stage, group.mode, configuration].join("\0");
    const slots = strata.get(id);
    if (slots) slots.push(slot);
    else strata.set(id, [slot]);
  }
  const control =
    cohort.configurations.old_skill !== undefined
      ? "old_skill"
      : cohort.configurations.without_skill === null
        ? "without_skill"
        : null;
  const contrasts = [];
  const transitions = [];
  for (const [, slots] of [...strata].sort(([a], [b]) => compareBytes(a, b))) {
    contrasts.push(contrastsFor(slots, index));
    if (control && slots[0]!.configuration === "with_skill") {
      transitions.push(transitionsFor(slots, control, index));
    }
  }
  return { contrasts, ...(control ? { transitions } : {}) };
}
