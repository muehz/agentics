import { message } from "../platform/error-message.ts";
import { oneLine, terminalLiteral } from "../encoding/text.ts";
import {
  formatAssertionsByTier,
  formatAssertionStat,
  formatTierFailureNote,
  type Lane,
} from "../results/aggregate.ts";
import type { CycleClassification } from "../results/classification.ts";
import {
  cycleScenarios,
  subject,
  type Config,
  type Failure,
  type Warning,
} from "./config.ts";

/** What one cycle report is built from; a null list reads as empty. */
export interface VerdictInput {
  config: Config;
  lanes: readonly Lane[] | null;
  aggregateErr: Error | null;
  failures: readonly Failure[] | null;
  warnings: readonly Warning[] | null;
  classification: CycleClassification;
  /** The cards still on disk after an aggregate error; null reads as zero. */
  retainedCards: number | null;
}

export interface VerdictText {
  /** Everything through the provider lines. */
  head: string;
  /** The classification and retest lines. */
  tail: string;
}

/**
 * The lines of the cycle report around its coverage block. After an aggregate
 * error no lane verdict is trusted and the card count is `retainedCards`, but
 * every lane's diagnostics still print. `failureText` supplies the raw text
 * of a failure, which is collapsed to one line here.
 */
export function verdictText(
  input: VerdictInput,
  failureText: (failure: Failure) => string,
): VerdictText {
  const { config, aggregateErr } = input;
  const byProvider = new Map<string, Lane>();
  if (aggregateErr === null)
    for (const lane of input.lanes ?? []) byProvider.set(lane.Provider, lane);
  let valid = 0;
  for (const provider of config.providers)
    valid += byProvider.get(provider.name)?.N ?? 0;
  if (aggregateErr !== null) valid = input.retainedCards ?? 0;

  let head = "";
  if (aggregateErr !== null) head += `aggregate: ${message(aggregateErr)}\n`;
  for (const lane of input.lanes ?? [])
    for (const diagnostic of lane.Diagnostics ?? []) head += `${diagnostic}\n`;
  const scenarios = cycleScenarios(config);
  head += `bank: ${subject(config).name} structurally valid\n`;
  head += `cards: ${valid}/${scenarios.length * config.providers.length} present\n`;
  for (const selected of config.providers) {
    let verdict = "incomplete";
    const lane = byProvider.get(selected.name);
    if (
      lane !== undefined &&
      lane.N === scenarios.length &&
      (lane.Missing?.length ?? 0) === 0 &&
      (lane.Verdict === "passing" || lane.Verdict === "needs-revision")
    )
      verdict = lane.Verdict;
    head += `${selected.name}/${terminalLiteral(selected.model)}: ${verdict}\n`;
    if (selected.graderProvider)
      head +=
        "  grader: " +
        selected.graderProvider +
        "/" +
        terminalLiteral(selected.graderModel ?? selected.model) +
        "\n";
    else if (
      selected.graderModel !== undefined &&
      selected.graderModel !== "" &&
      selected.graderModel !== selected.model
    )
      head += `  grader: ${terminalLiteral(selected.graderModel)}\n`;
    if (selected.effort !== undefined) {
      if (
        selected.graderEffort !== undefined &&
        selected.graderEffort !== selected.effort
      )
        head += `  effort: ${selected.effort} (grader: ${selected.graderEffort})\n`;
      else head += `  effort: ${selected.effort}\n`;
    } else if (selected.graderEffort !== undefined) {
      head += `  grader effort: ${selected.graderEffort}\n`;
    }
    if (
      lane !== undefined &&
      lane.Assertions !== undefined &&
      lane.Assertions.Total > 0 &&
      lane.AssertionsByTier !== undefined
    ) {
      const note = formatTierFailureNote(lane.AssertionsByTier);
      const suffix = note !== "" ? ` (${note})` : "";
      head += `  assertions: ${formatAssertionStat(lane.Assertions)} [${formatAssertionsByTier(lane.AssertionsByTier)}]${suffix}\n`;
    }
    for (const item of lane?.InvalidAssertions ?? [])
      head += `  ${item.Scenario}: bank review: ${terminalLiteral(item.ID)}: ${terminalLiteral(oneLine(item.Reason))}\n`;
    for (const failure of input.failures ?? [])
      if (failure.provider === selected.name) {
        const label = failure.kind === "" ? "unknown" : failure.kind;
        head += `  ${failure.scenario}: failed: ${label}: ${oneLine(failureText(failure))}\n`;
      }
    for (const warning of input.warnings ?? [])
      if (warning.provider === selected.name)
        head += `  ${warning.scenario}: warning: ${terminalLiteral(warning.message)}\n`;
  }

  const tail =
    `classification: ${input.classification.Status}\n` +
    (input.classification.RetestRecommended
      ? "retest: recommended\n"
      : "retest: not-needed\n");
  return { head, tail };
}
