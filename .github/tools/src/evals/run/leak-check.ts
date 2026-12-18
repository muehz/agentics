/**
 * Checks a grader's leak flags against the text the subject was served. The
 * grader holds the answer key beside the served turns, so it can quote the key
 * as if it had been served.
 */

import { oneLine, trimSpace } from "../encoding/text.ts";
import type { Scorecard, ScorecardAssertion } from "../results/scorecard.ts";

/** The served bank text of each subject call, or why a quote cannot be checked against it. */
export type ServedText = { turns: readonly string[] } | { unavailable: string };

// Graders unwrap hard-wrapped lines, drop Markdown markers, and change quote
// and dash styles when they copy text. None of that changes what was served.
// A `-` or `+` is a list bullet only at the start of a line, or after the
// literal \n a grader writes for a line break, so it is dropped only there.
function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/(^|\n|\\n)[ \t]*[-+][ \t]+/g, "$1")
    .replace(/\\[nrt]/g, " ")
    .replace(/[*_`#>\\]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** The passages of a quote, split where the grader elided text. Empty when nothing can be searched for. */
function passages(quote: string): string[] {
  return normalize(quote)
    .replace(/^["' ]+|["' ]+$/g, "")
    .split(/\[?\.{3,}\]?/)
    .map((passage) => passage.trim())
    .filter((passage) => /[\p{L}\p{N}]/u.test(passage));
}

function containsInOrder(text: string, parts: readonly string[]): boolean {
  let from = 0;
  for (const part of parts) {
    const at = text.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return true;
}

// A flag that also calls the assertion unexercised stays invalid whatever
// becomes of its quote.
function isLeakFlag(reason: string, leakedText: string | undefined): boolean {
  if (/\bUNEXERCISED\b/i.test(reason)) return false;
  return leakedText !== undefined || /^\s*LEAK/i.test(reason);
}

function notChecked(reason: string, why: string): string {
  return `${reason} [leak not checked: ${why}]`;
}

/**
 * Decides each leak flag on a freshly parsed grader card:
 *
 * - The quoted text is in a served turn: the assertion stays invalid.
 * - The quoted text is in no served turn: the flag is discarded. The grader's
 *   own pass or fail counts, and the flag's reason moves to `rejectedLeak`.
 * - Nothing can be searched for, or there is no served text to search: the
 *   assertion stays invalid and its reason says the leak was not checked.
 *
 * Other invalid assertions are unchanged. Each discarded flag adds a warning.
 */
export function checkLeakFlags(
  card: Scorecard,
  served: ServedText,
): { card: Scorecard; warnings: string[] } {
  const texts = "turns" in served ? served.turns.map(normalize) : [];
  const warnings: string[] = [];
  const assertions = card.assertions.map((graded): ScorecardAssertion => {
    // `rejectedLeak` is the engine's to set, whatever the grader returned.
    const {
      invalid,
      leakedText,
      judgedPassed,
      rejectedLeak: _ignored,
      ...rest
    } = graded;
    if (invalid === undefined) return rest;
    if (!isLeakFlag(invalid, leakedText))
      return { ...rest, passed: false, invalid };
    const flagged = {
      ...rest,
      passed: false,
      ...(leakedText !== undefined && { leakedText }),
    };
    if ("unavailable" in served)
      return { ...flagged, invalid: notChecked(invalid, served.unavailable) };
    if (texts.length === 0)
      return {
        ...flagged,
        invalid: notChecked(invalid, "no served turns were recorded"),
      };
    const parts = leakedText === undefined ? [] : passages(leakedText);
    if (leakedText === undefined || parts.length === 0)
      return {
        ...flagged,
        invalid: notChecked(invalid, "the grader quoted no text"),
      };
    if (texts.some((text) => containsInOrder(text, parts)))
      return { ...flagged, invalid };
    const quoted = trimSpace(oneLine(leakedText));
    warnings.push(
      `leak flag on ${rest.id} rejected, its quoted text is in no served turn: ${JSON.stringify(
        quoted.length > 200 ? `${quoted.slice(0, 200)}…` : quoted,
      )}`,
    );
    return {
      ...rest,
      passed: judgedPassed === true,
      leakedText,
      rejectedLeak: invalid,
    };
  });
  return { card: { ...card, assertions }, warnings };
}
