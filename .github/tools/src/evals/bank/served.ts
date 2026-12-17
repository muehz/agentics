/**
 * The bank text an evaluation subject is served for one scenario, split the
 * way a run splits it: one entry per subject call, and within a call one text
 * per turn.
 */
import { scanBank, sliceBankSubScenarios } from "./structure.ts";
import {
  declaredScenarioFiles,
  declaredScenarioTurns,
  declaredTitleMap,
  sliceSubjectInput,
  type SubjectInput,
} from "./subject-input.ts";
import {
  parseScenarioTurns,
  renderSubjectBankForTurn,
  stripBankForSubject,
  subjectTitleMap,
  type ParsedScenarioTurns,
} from "./subject.ts";

/**
 * Returns the turns a subject is served for `scenario`: from `input` when the
 * bank declares its subject input, otherwise derived from the bank text.
 */
export function servedScenarioTurns(
  bank: string,
  scenario: string,
  input: SubjectInput | null,
): ParsedScenarioTurns | null {
  return input === null
    ? parseScenarioTurns(bank, scenario)
    : declaredScenarioTurns(bank, scenario, input);
}

/** Returns the bank file a subject's first call for `scenario` is staged with. */
export function servedFirstTurn(
  bank: string,
  scenario: string,
  input: SubjectInput | null,
): string {
  const parsed = servedScenarioTurns(bank, scenario, input);
  if (input !== null)
    return parsed === null ? "" : renderSubjectBankForTurn(parsed, 1);
  if (parsed !== null && parsed.maxTurns >= 2)
    return renderSubjectBankForTurn(parsed, 1);
  return stripBankForSubject(bank, scenario) ?? bank;
}

/** Maps bank case titles to the titles the subject's case roster shows. */
export function servedTitleMap(
  bank: string,
  scenario: string,
  input: SubjectInput | null,
): ReadonlyMap<string, string> {
  return input === null
    ? subjectTitleMap(
        scanBank(bank, { carriageReturns: "all-trailing" }),
        scenario,
      )
    : declaredTitleMap(bank, scenario, input);
}

/** One subject call and the bank text each of its turns is served. */
export interface ServedCall {
  /** Titles of the `###` cases in this call. Empty when the scenario is not chunked. */
  cases: string[];
  turns: string[];
  /** Files the call's cases supply on any turn, as byte strings by packet path. */
  files?: ReadonlyMap<string, string>;
}

/**
 * Returns the calls a run makes for `scenario`, or null when the bank has no
 * such scenario. `bank` is the whole bank file as a byte string, and `input`
 * its declared subject input, if it has one.
 */
export function servedCalls(
  bank: string,
  scenario: string,
  chunkSize: number,
  input: SubjectInput | null,
): ServedCall[] | null {
  if (stripBankForSubject(bank, scenario) === null) return null;
  const chunks = sliceBankSubScenarios(bank, scenario, chunkSize);
  const calls = chunks?.map((chunk) => ({
    cases: chunk.subScenarios.map((sub) => sub.title),
    text: chunk.bankText,
    input:
      input &&
      sliceSubjectInput(
        input,
        scenario,
        chunk.subScenarios.map((sub) => sub.index),
      ),
  })) ?? [{ cases: [], text: bank, input }];
  return calls.map(({ cases, text, input: callInput }) => {
    const parsed = servedScenarioTurns(text, scenario, callInput);
    const supplied =
      callInput === null
        ? null
        : declaredScenarioFiles(callInput, scenario, Infinity);
    const files = supplied?.size ? { files: supplied } : {};
    // The reader strips a derived bank file again before serving it. Declared
    // input is served as staged.
    const read = (staged: string) =>
      callInput === null
        ? (stripBankForSubject(staged, scenario) ?? staged)
        : staged;
    if (parsed !== null && parsed.maxTurns >= 2)
      return {
        cases,
        ...files,
        turns: Array.from({ length: parsed.maxTurns }, (_, turn) =>
          read(renderSubjectBankForTurn(parsed, turn + 1)),
        ),
      };
    return {
      cases,
      ...files,
      turns: [read(servedFirstTurn(text, scenario, callInput))],
    };
  });
}
