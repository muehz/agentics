/**
 * Converts a bank's derived subject view into declared subject input, and
 * measures whether the conversion changes anything a subject is served. This
 * module goes away with the parser in `subject.ts`, once every bank declares
 * its input.
 */
import { servedCalls } from "./served.ts";
import { scanBank } from "./structure.ts";
import type {
  SubjectInput,
  SubjectInputCase,
  SubjectInputScenario,
} from "./subject-input.ts";
import {
  parseScenarioTurns,
  renderTurnText,
  stripBankForSubject,
} from "./subject.ts";

function scenarioNames(bank: string): string[] {
  return [
    ...new Set(
      scanBank(bank, { carriageReturns: "all-trailing" }).flatMap((line) =>
        line.kind === "section" ? [line.name.trim()] : [],
      ),
    ),
  ];
}

const trimBlank = (lines: readonly string[]): string =>
  lines
    .join("\n")
    .replace(/^(?:[ \t]*\n)+/, "")
    .trimEnd();

// A scenario with no multi-turn case is served as stripped bank text, so its
// cases are copied from that text verbatim.
function singleTurnScenario(stripped: string): SubjectInputScenario {
  const scanned = scanBank(stripped, { carriageReturns: "all-trailing" });
  const lines = stripped.split("\n");
  const section = scanned.find((line) => line.kind === "section")?.index ?? 0;
  const subs = scanned.flatMap((line) =>
    line.kind === "sub" ? [line.index] : [],
  );
  if (subs.length === 0) {
    const body = trimBlank(lines.slice(section + 1));
    return {
      lead: "",
      cases: [{ heading: null, setup: body, conversations: [], alone: "" }],
    };
  }
  return {
    lead: trimBlank(lines.slice(section + 1, subs[0])),
    cases: subs.map((start, position) => ({
      heading: lines[start]!.replace(/\r+$/, ""),
      setup: trimBlank(lines.slice(start + 1, subs[position + 1])),
      conversations: [],
      alone: "",
    })),
  };
}

/** Returns the declared subject input equivalent to what `bank` serves today. */
export function deriveSubjectInput(bank: string): SubjectInput {
  const input = new Map<string, SubjectInputScenario>();
  for (const scenario of scenarioNames(bank)) {
    const parsed = parseScenarioTurns(bank, scenario);
    const stripped = stripBankForSubject(bank, scenario);
    if (parsed === null || stripped === null) continue;
    if (parsed.maxTurns < 2) {
      input.set(scenario, singleTurnScenario(stripped));
      continue;
    }
    // A call holding none of the multi-turn cases is served as stripped text,
    // so single-turn cases keep that text as their alternative.
    const whole = singleTurnScenario(stripped).cases.filter(
      (unit) => unit.heading !== null,
    );
    input.set(scenario, {
      lead: parsed.categoryLead,
      cases: parsed.units.map((unit): SubjectInputCase => {
        const conversations = unit.cases.map((item) => ({
          setup: [item.label ?? "", item.sharedSetup]
            .filter((part) => part !== "")
            .join("\n\n"),
          turns: item.turns.map(renderTurnText),
        }));
        const empty = conversations.every((item) => item.turns.length === 0);
        const singleTurn = conversations.every(
          (item) => item.turns.length <= 1,
        );
        return {
          alone:
            singleTurn && unit.subIndex > 0
              ? (whole[unit.subIndex - 1]?.setup ?? "")
              : "",
          heading: unit.heading,
          setup: empty ? "" : unit.sharedSetup,
          conversations: empty
            ? [{ setup: unit.sharedSetup, turns: [] }]
            : conversations,
        };
      }),
    });
  }
  return input;
}

/** One served view that a conversion would change, located without its text. */
interface ServedDifference {
  scenario: string;
  chunkSize: number;
  /** 1-based call and turn. */
  call: number;
  turn: number;
}

export interface ServedComparison {
  identical: number;
  /** Views that differ only in blank lines or a `text` label on a code fence. */
  formatting: ServedDifference[];
  /** Views whose words differ. */
  changed: ServedDifference[];
}

const withoutFormatting = (text: string): string =>
  text
    .replace(/^(\s*`{3,})text[ \t]*$/gm, "$1")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{2,}/g, "\n")
    .trim();

/**
 * Compares what `bank` serves today with what it serves from `input`, for
 * every scenario, call and turn at each of `chunkSizes`.
 */
export function compareServedInput(
  bank: string,
  input: SubjectInput,
  chunkSizes: readonly number[],
): ServedComparison {
  const result: ServedComparison = {
    identical: 0,
    formatting: [],
    changed: [],
  };
  for (const scenario of scenarioNames(bank)) {
    for (const chunkSize of chunkSizes) {
      const before = servedCalls(bank, scenario, chunkSize, null) ?? [];
      const after = servedCalls(bank, scenario, chunkSize, input) ?? [];
      const calls = Math.max(before.length, after.length);
      for (let call = 0; call < calls; call++) {
        const turns = Math.max(
          before[call]?.turns.length ?? 0,
          after[call]?.turns.length ?? 0,
        );
        for (let turn = 0; turn < turns; turn++) {
          const was = before[call]?.turns[turn];
          const is = after[call]?.turns[turn];
          const at = { scenario, chunkSize, call: call + 1, turn: turn + 1 };
          if (was === is) result.identical++;
          else if (
            was !== undefined &&
            is !== undefined &&
            withoutFormatting(was) === withoutFormatting(is)
          )
            result.formatting.push(at);
          else result.changed.push(at);
        }
      }
    }
  }
  return result;
}
