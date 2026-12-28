import {
  quoteCharacter,
  scanStringFast,
  type StringScanFlags,
} from "../encoding/json-lex.ts";
import { parseStrictSpanned } from "../encoding/json-read.ts";
import { toLower } from "../encoding/text.ts";
import type { AssetKind } from "./kind.ts";
import {
  decodeRawScorecardSpanned,
  validateScorecard,
  type RawScorecard,
} from "./scorecard-parse.ts";
import { Recommendations, type Scorecard } from "./scorecard.ts";

/**
 * The largest edit distance from a canonical recommendation that can still
 * resolve unambiguously. The three normalized values are 7 or 8 edits apart,
 * while every observed corruption was 1 or 2 edits from its target.
 */
const RecommendationTolerance = 2;

function hasAnotherCandidate(out: Uint8Array, from: number): boolean {
  for (let i = from; i < out.length;) {
    const start = out.indexOf(0x7b, i);
    if (start < 0) return false;
    if (looksLikeObject(out, start)) return true;
    i = start + 1;
  }
  return false;
}

/** Selects a validated rubric identity after decoding the response once. */
export function parseScorecardForAsset(
  provider: string,
  requestedModel: string,
  kindForAsset: (asset: string) => AssetKind,
  stdout: Uint8Array,
  deliveryVersion?: 1,
): Scorecard {
  let rawDecoded: RawScorecard | undefined;

  // Fast single-pass path when stdout contains a single candidate JSON object.
  let firstCandidate: Uint8Array | null = null;
  let afterFirst = 0;
  for (let i = 0; i < stdout.length;) {
    const start = stdout.indexOf(0x7b, i);
    if (start < 0) break;
    if (!looksLikeObject(stdout, start)) {
      i = start + 1;
      continue;
    }
    const end = matchBrace(stdout, start);
    afterFirst = end >= 0 ? end + 1 : stdout.length;
    firstCandidate = stdout.subarray(start, afterFirst);
    break;
  }

  if (firstCandidate !== null && !hasAnotherCandidate(stdout, afterFirst)) {
    try {
      const parsed = parseStrictSpanned(firstCandidate, { foldCase: true });
      rawDecoded = decodeRawScorecardSpanned(
        parsed.bytes,
        parsed.root,
        "results.RawScorecard",
        "RawScorecard",
      );
    } catch (cause) {
      const msg = (cause as Error).message;
      if (
        msg.startsWith("json: cannot unmarshal ") ||
        (msg.startsWith("duplicate JSON property ") &&
          syntaxError(firstCandidate) === null)
      ) {
        throw new Error(`invalid JSON: ${msg}`, { cause });
      }
      // Fall through to extractObject for exact json.Unmarshal syntax wording.
    }
  }

  if (rawDecoded === undefined) {
    const body = extractObject(stdout);
    try {
      const parsed = parseStrictSpanned(body, { foldCase: true });
      rawDecoded = decodeRawScorecardSpanned(
        parsed.bytes,
        parsed.root,
        "results.RawScorecard",
        "RawScorecard",
      );
    } catch (cause) {
      throw new Error(`invalid JSON: ${(cause as Error).message}`, { cause });
    }
  }

  // Evaluators occasionally splice an invisible zero-width character into an
  // identifier they otherwise got right, and the JSON still parses. No value
  // this schema accepts carries one, so strip them before matching rather than
  // failing on a difference nobody can see.
  const raw = {
    ...rawDecoded,
    provider: stripFormatChars(rawDecoded.provider),
    model: stripFormatChars(rawDecoded.model),
    asset: stripFormatChars(rawDecoded.asset),
    scenario: stripFormatChars(rawDecoded.scenario),
    recommendation: stripFormatChars(rawDecoded.recommendation),
  };
  const [recommendation, matched] = matchRecommendation(raw.recommendation);
  if (matched) raw.recommendation = recommendation;
  return validateScorecard(
    raw,
    provider,
    requestedModel,
    kindForAsset(raw.asset),
    deliveryVersion,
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
  let cur = Array.from({ length: rb.length + 1 }, () => 0);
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
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) >= 0x80) return value.replace(/\p{Cf}/gu, "");
  }
  return value;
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
function matchBrace(out: Uint8Array, start: number): number {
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
function looksLikeObject(out: Uint8Array, start: number): boolean {
  let i = start + 1;
  while (
    i < out.length &&
    (out[i] === 0x20 || out[i] === 0x09 || out[i] === 0x0d || out[i] === 0x0a)
  )
    i++;
  return i < out.length && (out[i] === 0x22 || out[i] === 0x7d);
}

/** Returns json.Unmarshal's syntax diagnostic for one value, or null, in one byte scan. */
function syntaxError(bytes: Uint8Array): string | null {
  const len = bytes.length;
  let pos = 0;
  const flags: StringScanFlags = { hasEscape: false, hasNonAscii: false };
  const skipWs = () => {
    while (pos < len) {
      const b = bytes[pos]!;
      if (b === 32 || b === 9 || b === 10 || b === 13) pos++;
      else break;
    }
  };
  function fail(message: string): never {
    throw new SyntaxError(message);
  }
  function truncated(): never {
    return fail("unexpected end of JSON input");
  }
  function invalid(context: string, at = pos): never {
    if (at >= len) return truncated();
    return fail(
      `invalid character ${quoteCharacter(bytes, at, len)} ${context}`,
    );
  }
  // Stack entries: 0=objFirst, 1=objComma, 2=arrFirst, 3=arrComma.
  const stack: number[] = [];

  const scanValue = () => {
    skipWs();
    if (pos >= len) truncated();
    const b = bytes[pos]!;
    if (b === 123) {
      if (stack.length >= 10000) fail("exceeded max depth");
      stack.push(0);
      pos++;
    } else if (b === 91) {
      if (stack.length >= 10000) fail("exceeded max depth");
      stack.push(2);
      pos++;
    } else if (b === 34) {
      pos = scanStringFast(bytes, pos, truncated, fail, flags);
    } else if (b === 116 || b === 102 || b === 110) {
      const lit = b === 116 ? "true" : b === 102 ? "false" : "null";
      for (let i = 1; i < lit.length; i++) {
        const at = pos + i;
        if (at >= len) truncated();
        if (bytes[at] !== lit.charCodeAt(i))
          invalid(`in literal ${lit} (expecting '${lit[i]}')`, at);
      }
      pos += lit.length;
    } else if (b === 45 || (b >= 48 && b <= 57)) {
      if (b === 45) pos++;
      if (pos >= len) truncated();
      const first = bytes[pos]!;
      if (first === 48) {
        pos++;
      } else if (first >= 49 && first <= 57) {
        pos++;
        while (pos < len && bytes[pos]! >= 48 && bytes[pos]! <= 57) pos++;
      } else {
        invalid("in numeric literal");
      }
      if (pos < len && bytes[pos] === 46) {
        pos++;
        if (pos >= len) truncated();
        if (bytes[pos]! < 48 || bytes[pos]! > 57) invalid("in numeric literal");
        pos++;
        while (pos < len && bytes[pos]! >= 48 && bytes[pos]! <= 57) pos++;
      }
      if (pos < len && (bytes[pos] === 101 || bytes[pos] === 69)) {
        pos++;
        if (pos < len && (bytes[pos] === 43 || bytes[pos] === 45)) pos++;
        if (pos >= len) truncated();
        if (bytes[pos]! < 48 || bytes[pos]! > 57) invalid("in numeric literal");
        pos++;
        while (pos < len && bytes[pos]! >= 48 && bytes[pos]! <= 57) pos++;
      }
    } else {
      invalid("looking for beginning of value");
    }
  };

  try {
    scanValue();
    while (stack.length > 0) {
      skipWs();
      if (pos >= len) truncated();
      const top = stack.length - 1;
      const state = stack[top]!;
      const b = bytes[pos]!;
      if (state === 0) {
        if (b === 125) {
          pos++;
          stack.pop();
          continue;
        }
        if (b !== 34) invalid("looking for beginning of object key string");
        pos = scanStringFast(bytes, pos, truncated, fail, flags);
        skipWs();
        if (pos >= len) truncated();
        if (bytes[pos] !== 58) invalid("after object key");
        pos++;
        stack[top] = 1;
        scanValue();
      } else if (state === 1) {
        if (b === 125) {
          pos++;
          stack.pop();
          continue;
        }
        if (b !== 44) invalid("after object key:value pair");
        pos++;
        skipWs();
        if (pos >= len) truncated();
        if (bytes[pos] !== 34)
          invalid("looking for beginning of object key string");
        pos = scanStringFast(bytes, pos, truncated, fail, flags);
        skipWs();
        if (pos >= len) truncated();
        if (bytes[pos] !== 58) invalid("after object key");
        pos++;
        scanValue();
      } else if (state === 2) {
        if (b === 93) {
          pos++;
          stack.pop();
          continue;
        }
        stack[top] = 3;
        scanValue();
      } else {
        if (b === 93) {
          pos++;
          stack.pop();
          continue;
        }
        if (b !== 44) invalid("after array element");
        pos++;
        scanValue();
      }
    }
    skipWs();
    if (pos < len) invalid("after top-level value");
    return null;
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause);
  }
}
