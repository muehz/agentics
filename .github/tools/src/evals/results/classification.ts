import { quoteDiagnostic, terminalLiteral } from "../encoding/text.ts";
import type { Lane } from "./aggregate.ts";

/** Combines independent lane verdicts without combining their scores. */
export interface CycleClassification {
  Status: string;
  Reason: string;
  RetestRecommended: boolean;
}

/**
 * Requires complete, unique provider lanes before combining their verdicts.
 * The retest recommendation is computed first, so it is set even when the
 * lanes are incomplete.
 */
export function classifyLanes(
  lanes: readonly Lane[],
  cardsPerLane: number,
): CycleClassification {
  const classification: CycleClassification = {
    Status: "",
    Reason: "",
    RetestRecommended: criterionSpreadNeedsRetest(lanes),
  };

  if (cardsPerLane <= 0) {
    classification.Status = "incomplete";
    classification.Reason = "cards per lane must be positive";
    return classification;
  }

  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const lane of lanes) {
    if (lane.Provider === "") continue;
    if (seen.has(lane.Provider)) duplicates.add(lane.Provider);
    else seen.add(lane.Provider);
  }

  const issues: string[] = [];
  if (lanes.length === 0) issues.push("at least one provider lane is required");
  for (const lane of lanes) {
    const provider = lane.Provider;
    if (provider === "") {
      issues.push("provider name is empty");
      continue;
    }
    // Every lane carrying a duplicated provider reports it, the first included.
    if (duplicates.has(provider))
      issues.push(`${provider} provider appears more than once`);
    if (lane.N !== cardsPerLane)
      issues.push(`${provider} has ${lane.N} cards, want ${cardsPerLane}`);
    if (lane.Missing !== null && lane.Missing.length > 0)
      issues.push(
        `${provider} lane has missing cards: ${lane.Missing.join(", ")}`,
      );
    if (lane.InvalidAssertions !== undefined) {
      const invalid = lane.InvalidAssertions;
      // A grader chooses the id when the bank declares no inventory, and decide
      // and stamp print this reason to a terminal.
      const ids = invalid
        .map((a) => `${a.Scenario}/${terminalLiteral(a.ID)}`)
        .join(", ");
      issues.push(
        `${provider} lane needs bank review: the grader marked ${invalid.length} ${invalid.length === 1 ? "assertion" : "assertions"} invalid (${ids})`,
      );
    } else if (lane.Verdict !== "passing" && lane.Verdict !== "needs-revision")
      issues.push(
        `${provider} lane has invalid or incomplete verdict ${quoteDiagnostic(lane.Verdict)}`,
      );
  }
  if (issues.length > 0) {
    classification.Status = "incomplete";
    classification.Reason = issues.join("; ");
    return classification;
  }

  classification.Status = lanes[0]!.Verdict;
  const reasons: string[] = [];
  for (const lane of lanes) {
    reasons.push(`${lane.Provider} verdict is ${lane.Verdict}`);
    if (lane.Verdict !== classification.Status)
      classification.Status = "provider-divergent";
  }
  classification.Reason = reasons.join("; ");
  return classification;
}

/** Reports rubric spreads that warrant a retest: any criterion spread of 2 or more. */
export function criterionSpreadNeedsRetest(lanes: readonly Lane[]): boolean {
  for (const lane of lanes)
    for (const stat of Object.values(lane.ByCriterion))
      if (stat.Spread >= 2) return true;
  return false;
}
