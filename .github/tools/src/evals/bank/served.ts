/**
 * The bank text an evaluation subject is served for one scenario, split the
 * way a run splits it: one entry per subject call, and within a call one text
 * per turn.
 */
import { sliceBankSubScenarios } from "./structure.ts";
import {
  parseScenarioTurns,
  renderSubjectBankForTurn,
  stripBankForSubject,
} from "./subject.ts";

/** One subject call and the bank text each of its turns is served. */
export interface ServedCall {
  /** Titles of the `###` cases in this call. Empty when the scenario is not chunked. */
  cases: string[];
  turns: string[];
}

/**
 * Returns the calls a run makes for `scenario`, or null when the bank has no
 * such scenario. `bank` is the whole bank file as a byte string.
 */
export function servedCalls(
  bank: string,
  scenario: string,
  chunkSize: number,
): ServedCall[] | null {
  if (stripBankForSubject(bank, scenario) === null) return null;
  const chunks = sliceBankSubScenarios(bank, scenario, chunkSize);
  const calls = chunks?.map((chunk) => ({
    cases: chunk.subScenarios.map((sub) => sub.title),
    text: chunk.bankText,
  })) ?? [{ cases: [], text: bank }];
  return calls.map(({ cases, text }) => {
    const parsed = parseScenarioTurns(text, scenario);
    // The reader strips whatever file it serves, so strip each staged text too.
    const read = (staged: string) =>
      stripBankForSubject(staged, scenario) ?? staged;
    if (parsed !== null && parsed.maxTurns >= 2)
      return {
        cases,
        turns: Array.from({ length: parsed.maxTurns }, (_, turn) =>
          read(renderSubjectBankForTurn(parsed, turn + 1)),
        ),
      };
    return {
      cases,
      turns: [read(stripBankForSubject(text, scenario) ?? text)],
    };
  });
}
