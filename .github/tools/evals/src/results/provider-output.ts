import {
  decodeValues,
  formatJsonSyntaxError,
} from "../evidence/json-stream.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { rejectDuplicateProperties } from "../encoding/json-read.ts";
import { quoteDiagnostic, toLower } from "../encoding/text.ts";
import type { AssetKind } from "./kind.ts";
import { decodeRawScorecard, validateScorecard } from "./scorecard-parse.ts";
import { Recommendations, type Scorecard } from "./scorecard.ts";

/**
 * The largest edit distance from a canonical recommendation that can still
 * resolve unambiguously. The three normalized values are 7 or 8 edits apart,
 * while every observed corruption was 1 or 2 edits from its target.
 */
export const RecommendationTolerance = 2;

/** Selects a validated rubric identity after decoding the response once. */
export function parseScorecardForAsset(
  provider: string,
  requestedModel: string,
  kindForAsset: (asset: string) => AssetKind,
  stdout: Uint8Array,
): Scorecard {
  const body = extractObject(stdout);
  const duplicate = rejectDuplicateProperties(body);
  if (duplicate !== null) throw new Error(`invalid JSON: ${duplicate}`);
  let decoded: ReturnType<typeof decodeRawScorecard>;
  try {
    decoded = decodeRawScorecard(body, "results.RawScorecard", "RawScorecard");
  } catch (cause) {
    throw new Error(`invalid JSON: ${(cause as Error).message}`, { cause });
  }
  // Evaluators occasionally splice an invisible zero-width character into an
  // identifier they otherwise got right, and the JSON still parses. No value
  // this schema accepts carries one, so strip them before matching rather than
  // failing on a difference nobody can see.
  const raw = {
    ...decoded.raw,
    provider: stripFormatChars(decoded.raw.provider),
    model: stripFormatChars(decoded.raw.model),
    asset: stripFormatChars(decoded.raw.asset),
    scenario: stripFormatChars(decoded.raw.scenario),
    recommendation: stripFormatChars(decoded.raw.recommendation),
  };
  const [recommendation, matched] = matchRecommendation(raw.recommendation);
  if (matched) raw.recommendation = recommendation;
  return validateScorecard(
    raw,
    provider,
    requestedModel,
    kindForAsset(raw.asset),
  );
}

const dropped = /[\p{White_Space}\p{P}]/gu;

/**
 * Resolves an evaluator's recommendation to one of the canonical values, or
 * reports that it matched none. Case is folded, format characters are
 * stripped, and whitespace and punctuation are dropped; every other code point
 * costs one edit, so "stop123" stays distinct.
 *
 * `candidatesForTest` exists only so tests can reach the tie refusal, which no
 * input can trigger against the canonical values; production callers omit it.
 */
export function matchRecommendation(
  value: string,
  candidatesForTest: readonly string[] = Recommendations,
): [string, boolean] {
  const norm = (s: string) => toLower(stripFormatChars(s)).replace(dropped, "");
  const got = norm(value);
  if (got === "") return ["", false];
  let best = "";
  let bestDist = -1;
  let tied = false;
  for (const want of candidatesForTest) {
    const d = editDistance(got, norm(want));
    if (bestDist === -1 || d < bestDist) {
      best = want;
      bestDist = d;
      tied = false;
    } else if (d === bestDist) tied = true;
  }
  if (bestDist > RecommendationTolerance || tied) return ["", false];
  return [best, true];
}

/** Counts Levenshtein edits in code points. */
export function editDistance(a: string, b: string): number {
  const ra = Array.from(a);
  const rb = Array.from(b);
  let prev = Array.from({ length: rb.length + 1 }, (_, j) => j);
  let cur = new Array<number>(rb.length + 1).fill(0);
  for (let i = 1; i <= ra.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= rb.length; j++) {
      const cost = ra[i - 1] === rb[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[rb.length]!;
}

/** Removes invisible format characters (category Cf) from identifier values. */
export function stripFormatChars(value: string): string {
  return value.replace(/\p{Cf}/gu, "");
}

/**
 * Finds exactly one valid top-level object amid fences or prose. Validity is
 * json.Unmarshal's syntax check alone, so a candidate with a duplicate
 * property still counts here and is refused later.
 */
export function extractObject(out: Uint8Array): Uint8Array {
  let found: Uint8Array | null = null;
  let decodeError: string | null = null;
  for (let i = 0; i < out.length;) {
    const start = out.indexOf(0x7b, i);
    if (start < 0) break;
    // Reject prose before scanning its suffix for a matching brace.
    if (!looksLikeObject(out, start)) {
      i = start + 1;
      continue;
    }
    const end = matchBrace(out, start);
    const next = end >= 0 ? end + 1 : out.length;
    const candidate = out.subarray(start, next);
    const error = syntaxError(candidate);
    if (error !== null) {
      decodeError ??= error;
      i = next;
      continue;
    }
    if (found !== null) throw new Error("more than one JSON object in output");
    found = candidate;
    i = next;
  }
  if (found !== null) return found;
  if (decodeError !== null) throw new Error(`invalid JSON: ${decodeError}`);
  throw new Error("no JSON object in output");
}

/** Finds the brace matching `start`, ignoring quoted characters, or -1. */
export function matchBrace(out: Uint8Array, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < out.length; i++) {
    const c = out[i];
    if (inString) {
      if (c === 0x5c) i++;
      else if (c === 0x22) inString = false;
      continue;
    }
    if (c === 0x22) inString = true;
    else if (c === 0x7b) depth++;
    else if (c === 0x7d && --depth === 0) return i;
  }
  return -1;
}

/** Distinguishes a possible JSON object at `start` from a prose brace. */
export function looksLikeObject(out: Uint8Array, start: number): boolean {
  let i = start + 1;
  while (
    i < out.length &&
    (out[i] === 0x20 || out[i] === 0x09 || out[i] === 0x0d || out[i] === 0x0a)
  )
    i++;
  return i < out.length && (out[i] === 0x22 || out[i] === 0x7d);
}

/** Returns json.Unmarshal's syntax diagnostic for one value, or null. */
function syntaxError(candidate: Uint8Array): string | null {
  const text = decodeByteString(candidate);
  try {
    const first = decodeValues(text).next();
    if (first.done) return "unexpected end of JSON input";
    const suffix = text
      .replace(/^[ \r\n\t]*/, "")
      .slice(first.value.raw.length)
      .replace(/^[ \r\n\t]*/, "");
    if (suffix !== "") {
      const character = String.fromCodePoint(suffix.codePointAt(0)!);
      const quoted =
        character === "'"
          ? "\\'"
          : character === '"'
            ? '"'
            : quoteDiagnostic(character).slice(1, -1);
      return `invalid character '${quoted}' after top-level value`;
    }
    return null;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return message === "unexpected EOF"
      ? "unexpected end of JSON input"
      : formatJsonSyntaxError(text, message);
  }
}
