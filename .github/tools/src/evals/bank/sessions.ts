/**
 * The conversations an evaluation subject is run in: one per case, or per
 * independent conversation inside a case, each holding the text of its user
 * turns. Category leads, case headings, case labels and turn numbers are
 * structure of the bank and are never part of a message.
 */
import { quoteDiagnostic, trimSpace } from "../encoding/text.ts";
import type { DispatchScript } from "../standin/script.ts";
import { servedScenarioTurns } from "./served.ts";
import { sliceBankSubScenarios } from "./structure.ts";
import { sliceSubjectInput, type SubjectInput } from "./subject-input.ts";
import type { ParsedScenarioTurns } from "./subject.ts";

/** One subject conversation and the message each of its turns is sent. */
export interface CaseSession {
  /**
   * The grading key's name for the conversation: `s2` for the second `###`
   * case, `s2.3` for that case's third independent conversation, `s0` for a
   * scenario without `###` cases.
   */
  id: string;
  messages: string[];
  /**
   * Files the case supplies, as byte strings by path in the conversation's
   * working directory, by the index of the message they arrive with. Absent
   * when the case supplies none.
   */
  files?: readonly ReadonlyMap<string, string>[];
  /**
   * The results the conversation's `Agent` and `ScheduleWakeup` calls get,
   * when the case opts into the dispatch stand-in. Absent when it has no such
   * tools.
   */
  dispatch?: DispatchScript;
}

/** Rejects scenarios that would send only the engine's opening to the subject. */
export function requireSubjectText(
  scenario: string,
  sessions: readonly CaseSession[],
): void {
  if (
    sessions.every((session) =>
      session.messages.every((message) => trimSpace(message) === ""),
    )
  )
    throw new Error(
      `_eval/bank.md: scenario ${quoteDiagnostic(scenario)} has no text to send a subject`,
    );
}

interface MessageParts {
  notes: string[];
  message: string;
}

// Banks introduce setup prose with a label that tells a reader it is test
// data. The prose is served; the label is not.
const setupLabel = /^(?:shared )?fixture(?: facts)?:[ \t]*/gim;

const fencedBlock = /^(`{3,}|~{3,})([^\n`]*)\n([\s\S]*?)\n\1[ \t]*$/gm;

// Declared turn text holds the user's words in a `text` fence with fixture
// prose around it. Anything less regular is sent as written, because guessing
// which part is the message could drop text the case depends on.
function splitDeclared(text: string): MessageParts {
  const blocks = [...text.matchAll(fencedBlock)];
  const only = blocks.length === 1 ? blocks[0]! : undefined;
  if (only === undefined || only[2]!.trim() !== "text")
    return { notes: [], message: text };
  const before = text.slice(0, only.index).trim();
  const after = text.slice(only.index + only[0].length).trim();
  return {
    notes: [before, after].filter((part) => part !== ""),
    message: only[3]!,
  };
}

// A file is no use to a subject that doesn't know it is there.
function withFiles(
  parts: MessageParts,
  files: ReadonlyMap<string, string> | undefined,
): MessageParts {
  if (!files?.size) return parts;
  const paths = [...files.keys()].map((path) => `\`${path}\``).join(", ");
  return {
    ...parts,
    notes: [...parts.notes, `Files in the working directory: ${paths}`],
  };
}

function render({ notes, message }: MessageParts): string {
  if (notes.length === 0) return message;
  const facts = notes.join("\n\n").replace(setupLabel, "").trim();
  const context = `<context>\n${facts}\n</context>`;
  return message === "" ? context : `${context}\n\n${message}`;
}

/**
 * Splits parsed scenario turns into subject conversations. `caseNumber` maps a
 * unit's 1-based position to the case number the grading key uses, which
 * differs when `parsed` was read from one chunk of a scenario.
 */
export function caseSessions(
  parsed: ParsedScenarioTurns,
  caseNumber: (position: number) => number = (position) => position,
): CaseSession[] {
  const sessions: CaseSession[] = [];
  for (const unit of parsed.units) {
    const base = `s${unit.subIndex === 0 ? 0 : caseNumber(unit.subIndex)}`;
    for (const conversation of unit.cases) {
      const setup = [unit.sharedSetup, conversation.sharedSetup].filter(
        (part) => part.trim() !== "",
      );
      const turns = conversation.turns.map((turn): MessageParts =>
        turn.text !== undefined
          ? splitDeclared(turn.text)
          : {
              notes: [turn.fixtureBefore, turn.fixtureAfter].filter(
                (part) => part !== "",
              ),
              message: turn.userPrompt,
            },
      );
      let messages: string[];
      if (turns.length === 0) {
        if (setup.length === 0) continue;
        messages = [
          render(
            withFiles(
              splitDeclared(setup.join("\n\n")),
              conversation.files?.[0],
            ),
          ),
        ];
      } else {
        messages = turns.map((turn, index) =>
          render(
            withFiles(
              index === 0
                ? { notes: [...setup, ...turn.notes], message: turn.message }
                : turn,
              conversation.files?.[index],
            ),
          ),
        );
      }
      sessions.push({
        id: unit.cases.length > 1 ? `${base}.${conversation.caseIndex}` : base,
        messages,
        ...(conversation.files && { files: conversation.files }),
        ...(conversation.dispatch && { dispatch: conversation.dispatch }),
      });
    }
  }
  return sessions;
}

/** One subject call group: the conversations that are run and graded together. */
export interface ServedSessions {
  /** Titles of the `###` cases in this group. Empty when the scenario is not chunked. */
  cases: string[];
  sessions: CaseSession[];
}

/**
 * Returns the conversations a run holds for `scenario`, grouped the way a run
 * grades them, or null when the bank has no such scenario. Each scenario
 * present in the bank requires declared subject input.
 */
export function servedSessions(
  bank: string,
  scenario: string,
  chunkSize: number,
  input: SubjectInput | null,
): ServedSessions[] | null {
  // A positional slice alone cannot detect a missing or extra declaration
  // outside the chunk.
  const full = servedScenarioTurns(bank, scenario, input);
  if (full === null) return null;
  const chunks = sliceBankSubScenarios(bank, scenario, chunkSize);
  if (chunks === null) return [{ cases: [], sessions: caseSessions(full) }];
  return chunks.map((chunk) => {
    const indices = chunk.subScenarios.map((sub) => sub.index);
    const parsed = servedScenarioTurns(
      chunk.bankText,
      scenario,
      input && sliceSubjectInput(input, scenario, indices),
    );
    return {
      cases: chunk.subScenarios.map((sub) => sub.title),
      sessions:
        parsed === null
          ? []
          : caseSessions(parsed, (position) => indices[position - 1]!),
    };
  });
}
