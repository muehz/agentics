/**
 * The bank text an evaluation subject is served for one scenario, split the
 * way a run splits it: one entry per subject call, and within a call one text
 * per turn.
 */
import { trimSpace } from "../encoding/text.ts";
import { scanBank, sliceBankSubScenariosFromScan } from "./structure.ts";
import {
  declaredScenarioTurns,
  sliceSubjectInput,
  type SubjectInput,
} from "./subject-input.ts";
import {
  parseScenarioTurnsFromStripped,
  renderSubjectBankForTurn,
  stripBankForSubject,
  stripBankForSubjectFromScan,
  type ParsedScenarioTurns,
} from "./subject.ts";

/**
 * Returns declared turns, or null if the bank has no such scenario. Treat a
 * missing subject file as having no declarations so an existing scenario
 * fails the same check as a missing entry in a present file.
 */
export function servedScenarioTurns(
  bank: string,
  scenario: string,
  input: SubjectInput | null,
): ParsedScenarioTurns | null {
  return declaredScenarioTurns(bank, scenario, input ?? new Map());
}

/** One subject call and the bank text each of its turns is served. */
export interface ServedCall {
  /** Titles of the `###` cases in this call. Empty when the scenario is not chunked. */
  cases: string[];
  turns: string[];
}

/**
 * Reconstructs calls for offline migration comparisons. A null input selects
 * the historical rendering from mixed bank text. Live runs must use
 * servedScenarioTurns, which requires explicit input.
 */
export function servedCalls(
  bank: string,
  scenario: string,
  chunkSize: number,
  input: SubjectInput | null,
): ServedCall[] | null {
  const target = trimSpace(scenario);
  if (target === "") return null;
  const scanned = scanBank(bank, { carriageReturns: "all-trailing" });
  const hasScenario = scanned.some(
    (line) => line.kind === "section" && trimSpace(line.name) === target,
  );
  if (!hasScenario) return null;

  const rawLines = bank.split("\n");
  const chunks = sliceBankSubScenariosFromScan(
    rawLines,
    scanned,
    target,
    chunkSize,
  );
  const calls = chunks?.map((chunk) => ({
    cases: chunk.subScenarios.map((sub) => sub.title),
    text: chunk.bankText,
    wholeBank: false,
    input:
      input &&
      sliceSubjectInput(
        input,
        scenario,
        chunk.subScenarios.map((sub) => sub.index),
      ),
  })) ?? [{ cases: [], text: bank, wholeBank: true, input }];

  return calls.map(({ cases, text, wholeBank, input: callInput }) => {
    if (callInput !== null) {
      const parsed = declaredScenarioTurns(text, scenario, callInput);
      if (parsed !== null && parsed.maxTurns >= 2) {
        return {
          cases,
          turns: Array.from({ length: parsed.maxTurns }, (_, turn) =>
            renderSubjectBankForTurn(parsed, turn + 1),
          ),
        };
      }
      return {
        cases,
        turns: [parsed === null ? "" : renderSubjectBankForTurn(parsed, 1)],
      };
    }

    const stripped = wholeBank
      ? stripBankForSubjectFromScan(rawLines, scanned, target)
      : stripBankForSubject(text, target);
    const parsed =
      stripped === null
        ? null
        : parseScenarioTurnsFromStripped(stripped, target);
    // The reader strips a derived bank file again before serving it.
    const read = (staged: string) =>
      stripBankForSubject(staged, scenario) ?? staged;
    if (parsed !== null && parsed.maxTurns >= 2) {
      return {
        cases,
        turns: Array.from({ length: parsed.maxTurns }, (_, turn) =>
          read(renderSubjectBankForTurn(parsed, turn + 1)),
        ),
      };
    }
    return { cases, turns: [read(stripped ?? text)] };
  });
}
