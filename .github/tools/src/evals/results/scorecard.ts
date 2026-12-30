import type { AssertionTier } from "../bank/structure.ts";
import { indentJson } from "../encoding/json-indent.ts";
import { int64, marshal, sortedMap } from "../encoding/json-write.ts";
import { trimSpace } from "../encoding/text.ts";
import { toWire, type Artifact, type Binding } from "../evidence/bindings.ts";
import type { CriterionDeclarations } from "./criterion-evidence.ts";
import { MaxNormalizedScorecardBytes, type AssetKind } from "./kind.ts";
import {
  combinedUsage,
  type ObservedUsage,
  type UsageCounts,
} from "./usage.ts";

/** Lists the skill rubric in grading order. */
export const Criteria: readonly string[] = Object.freeze([
  "routing_accuracy",
  "workflow_completeness",
  "reference_utilization",
  "output_quality",
  "boundary_discipline",
  "pressure_resilience",
]);

/** Lists accepted normalized recommendations. */
export const Recommendations: readonly string[] = Object.freeze([
  "revise-now",
  "retest-as-is",
  "stop",
]);

/** Selects the rubric for a caller-validated asset kind. */
export function criteriaForAsset(_kind: AssetKind): readonly string[] {
  return Criteria;
}

/** Records one assertion grade and its cited evidence (raw JSON text). */
export interface ScorecardAssertion {
  id: string;
  /** Optional severity tier (`"must"` or `"should"`); omitted on untagged/legacy cards and defaults to `"must"`. */
  tier?: AssertionTier;
  text: string;
  passed: boolean;
  evidence: string;
  /**
   * The grader's advisory objection. Delivery-versioned cards keep the
   * underlying judgment. Older cards normalize flagged grades to false,
   * which cannot be used as a judgment.
   */
  invalid?: string;
  /** The text a grader quoted as having shown the subject this assertion's answer. */
  leakedText?: string;
  /**
   * The grader's reason for a leak flag the engine discarded because
   * `leakedText` is in none of the served turns. The assertion is not invalid,
   * and `passed` is the grader's own judgment.
   */
  rejectedLeak?: string;
  /**
   * The grader's own pass judgment on a flagged assertion that quotes text,
   * held until the engine has checked the quote. Never written.
   */
  judgedPassed?: boolean;
}

/** Records an evaluator claim and its verification judgment. */
export interface ScorecardClaim {
  text: string;
  verified: boolean;
  evidence: string;
}

/** Retains evaluator feedback on the assertion bank; empty lists are omitted when written. */
export interface ScorecardBankFeedback {
  couldPassWrongOutput: string[];
  uncoveredOutcomes: string[];
  unverifiableAssertions: string[];
}

/** Records the engine's model selection, optional effort level, and any identity reported by the runtime. */
export interface GradingStage {
  provider: string;
  requested_model: string;
  resolved_model?: string;
  effort?: string;
}

/** Identifies the two invocations that produced a separately graded result. */
export interface ScorecardGrading {
  method: "separate-provider-v1";
  subject: GradingStage;
  grader: GradingStage;
}

/** The runner's private evidence for a single graded scenario or chunk. */
interface RubricUnit extends CriterionDeclarations {
  unit: string;
  reads: "observed" | "unobserved";
}

/** Versioned assessment kept separately from assertion and delivery evidence. */
export type RubricCheck = { version: 1 } & (
  RubricUnit | { chunk_count: number; chunks: RubricSummary[] }
);

type RubricSummary = Omit<RubricUnit, "records"> & { supported: string[] };

/** Expose each unit's gaps independently of the private citation format. */
export function rubricUnits(
  check: RubricCheck,
): readonly Pick<RubricUnit, "unit" | "reads" | "gaps">[] {
  return "chunks" in check ? check.chunks : [check];
}

/** Matches the runner's one-based, zero-padded chunk directory identity. */
export function rubricChunkName(index: number, count: number): string {
  const width = Math.max(2, String(count).length);
  return `chunk-${String(index).padStart(width, "0")}`;
}

/**
 * Retains validated grades and attributed evaluator identity. An empty array
 * stands for an omitted or nil slice, an empty configuration for an omitted
 * one, and null for an absent pointer. Nested artifact and observation
 * records keep the evidence module's wire names.
 */
export interface Scorecard {
  artifacts: Artifact[];
  observation: Binding | null;
  assertions: ScorecardAssertion[];
  claims: ScorecardClaim[];
  bankFeedback: ScorecardBankFeedback | null;
  grading?: ScorecardGrading;
  /** The writer requires delivery proof and retains flagged pass/fail judgments. */
  deliveryVersion?: 1;
  /** Omitted on historical cards. Private citations never enter report cards. */
  rubricCheck?: RubricCheck;
  durationMs: bigint | null;
  tokens: bigint | null;
  observedUsage?: ObservedUsage;
  configuration: string;
  provider: string;
  requestedModel: string;
  /** Separate model requested for grading when distinct from `requestedModel`. */
  graderModel?: string;
  reportedModel: string;
  asset: string;
  scenario: string;
  scores: Record<string, number>;
  /** Raw JSON text, compacted and re-indented when written. */
  evidence: string;
  highestRisk: string;
  topFix: string;
  recommendation: string;
}

/** Display only. Comparisons use the original fields, since model IDs may contain slashes. */
export function graderLabel(
  provider: string | undefined,
  model: string,
): string {
  return provider ? provider + "/" + model : model;
}

/** Validates the same provenance shape at the two retention boundaries. */
export function validateScorecardGrading(value: unknown): ScorecardGrading {
  const grading = checkedObject(value, "grading", [
    "method",
    "subject",
    "grader",
  ]);
  if (grading.method !== "separate-provider-v1")
    throw new Error('grading.method must be "separate-provider-v1"');
  return {
    method: grading.method,
    subject: gradingStage(grading.subject, "grading.subject"),
    grader: gradingStage(grading.grader, "grading.grader"),
  };
}

function checkedObject(
  value: unknown,
  name: string,
  allowed: readonly string[],
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${name} must be an object`);
  for (const key of Object.keys(value))
    if (!allowed.includes(key))
      throw new Error(`${name} has unknown field ${JSON.stringify(key)}`);
  return value as Record<string, unknown>;
}

function gradingStage(value: unknown, name: string): GradingStage {
  const { provider, requested_model, resolved_model, effort } = checkedObject(
    value,
    name,
    ["provider", "requested_model", "resolved_model", "effort"],
  );
  if (typeof provider !== "string" || trimSpace(provider) === "")
    throw new Error(`${name}.provider must be a nonempty string`);
  if (typeof requested_model !== "string" || trimSpace(requested_model) === "")
    throw new Error(`${name}.requested_model must be a nonempty string`);
  const stage: GradingStage = { provider, requested_model };
  if (resolved_model !== undefined) {
    if (typeof resolved_model !== "string" || trimSpace(resolved_model) === "")
      throw new Error(`${name}.resolved_model must be a nonempty string`);
    stage.resolved_model = resolved_model;
  }
  if (effort !== undefined) {
    if (typeof effort !== "string" || trimSpace(effort) === "")
      throw new Error(`${name}.effort must be a nonempty string`);
    stage.effort = effort;
  }
  return stage;
}

type Entry = readonly [string, string];

function object(entries: readonly Entry[]): string {
  const len = entries.length;
  if (len === 0) return "{}";
  let out = "{";
  for (let i = 0; i < len; i++) {
    const [key, value] = entries[i]!;
    out += (i === 0 ? '"' : ',"') + key + '":' + value;
  }
  return out + "}";
}

function array(items: readonly string[]): string {
  return `[${items.join(",")}]`;
}

const strings = (values: readonly string[]) => array(values.map(marshal));

// 1 for unescaped printable ASCII string characters that need no HTML escaping.
const SAFE_RAW_CHAR = (() => {
  const table = new Uint8Array(128);
  for (let i = 0x20; i <= 0x7f; i++) table[i] = 1;
  table[34] = 0; // "
  table[38] = 0; // &
  table[60] = 0; // <
  table[62] = 0; // >
  table[92] = 0; // \
  return table;
})();

const rawHtmlPattern = /[<>&\u2028\u2029]/g;
const rawHtmlEscapes: Readonly<Record<string, string>> = {
  "<": "\\u003c",
  ">": "\\u003e",
  "&": "\\u0026",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029",
};

function isHexCode(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
}

function rawMarshalError(detail: string): never {
  throw new Error(
    `json: error calling MarshalJSON for type json.RawMessage: ${detail}`,
  );
}

/**
 * Compacts raw JSON text for embedding. Insignificant
 * whitespace is dropped and `<`, `>`, `&`, U+2028 and U+2029 inside strings are
 * escaped. Empty text encodes as null.
 */
export function compactRaw(raw: string): string {
  const len = raw.length;
  if (len === 0) return "null";

  // Fast path: bare JSON string literal (common for assertion/claim evidence).
  if (raw.charCodeAt(0) === 34 && raw.charCodeAt(len - 1) === 34 && len >= 2) {
    let pos = 1;
    let needsEscape = false;
    let validBare = true;
    while (pos < len) {
      while (pos < len) {
        const ch = raw.charCodeAt(pos);
        if (ch < 128 && SAFE_RAW_CHAR[ch] === 1) pos++;
        else break;
      }
      if (pos >= len) break;
      const c = raw.charCodeAt(pos++);
      if (c === 34) {
        if (pos === len) {
          return needsEscape
            ? raw.replace(rawHtmlPattern, (ch) => rawHtmlEscapes[ch]!)
            : raw;
        }
        validBare = false;
        break;
      }
      if (c < 32) rawMarshalError("invalid control character in string");
      if (c === 92) {
        if (pos >= len) rawMarshalError("unexpected end of JSON input");
        const esc = raw.charCodeAt(pos++);
        if (esc === 117) {
          if (
            pos + 4 > len ||
            !isHexCode(raw.charCodeAt(pos)) ||
            !isHexCode(raw.charCodeAt(pos + 1)) ||
            !isHexCode(raw.charCodeAt(pos + 2)) ||
            !isHexCode(raw.charCodeAt(pos + 3))
          )
            rawMarshalError("invalid unicode escape");
          pos += 4;
        } else if (
          esc !== 34 &&
          esc !== 92 &&
          esc !== 47 &&
          esc !== 98 &&
          esc !== 102 &&
          esc !== 110 &&
          esc !== 114 &&
          esc !== 116
        ) {
          rawMarshalError("invalid escape sequence");
        }
      } else if (c === 60 || c === 62 || c === 38 || c === 8232 || c === 8233) {
        needsEscape = true;
      }
    }
    if (validBare) rawMarshalError("unexpected end of JSON input");
  }

  let pos = 0;
  const parts: string[] = [];
  let chunkStart = 0;
  let dirty = false;

  const flush = (end: number) => {
    if (end > chunkStart) parts.push(raw.slice(chunkStart, end));
  };

  const skipWs = () => {
    const start = pos;
    while (pos < len) {
      const c = raw.charCodeAt(pos);
      if (c === 32 || c === 9 || c === 10 || c === 13) pos++;
      else break;
    }
    if (pos > start) {
      flush(start);
      chunkStart = pos;
      dirty = true;
    }
  };

  const scanString = () => {
    pos++;
    while (pos < len) {
      const c = raw.charCodeAt(pos++);
      if (c === 34) return;
      if (c < 32) rawMarshalError("invalid control character in string");
      if (c === 92) {
        if (pos >= len) rawMarshalError("unexpected end of JSON input");
        const esc = raw.charCodeAt(pos++);
        if (esc === 117) {
          if (
            pos + 4 > len ||
            !isHexCode(raw.charCodeAt(pos)) ||
            !isHexCode(raw.charCodeAt(pos + 1)) ||
            !isHexCode(raw.charCodeAt(pos + 2)) ||
            !isHexCode(raw.charCodeAt(pos + 3))
          )
            rawMarshalError("invalid unicode escape");
          pos += 4;
        } else if (
          esc !== 34 &&
          esc !== 92 &&
          esc !== 47 &&
          esc !== 98 &&
          esc !== 102 &&
          esc !== 110 &&
          esc !== 114 &&
          esc !== 116
        ) {
          rawMarshalError("invalid escape sequence");
        }
      } else if (c === 60 || c === 62 || c === 38 || c === 8232 || c === 8233) {
        flush(pos - 1);
        parts.push(
          c === 60
            ? "\\u003c"
            : c === 62
              ? "\\u003e"
              : c === 38
                ? "\\u0026"
                : c === 8232
                  ? "\\u2028"
                  : "\\u2029",
        );
        chunkStart = pos;
        dirty = true;
      }
    }
    rawMarshalError("unexpected end of JSON input");
  };

  const scanNumber = () => {
    if (raw.charCodeAt(pos) === 45) pos++;
    if (pos >= len) rawMarshalError("unexpected end of JSON input");
    const first = raw.charCodeAt(pos);
    if (first === 48) {
      pos++;
    } else if (first >= 49 && first <= 57) {
      pos++;
      while (pos < len) {
        const d = raw.charCodeAt(pos);
        if (d >= 48 && d <= 57) pos++;
        else break;
      }
    } else {
      rawMarshalError("invalid number");
    }
    if (pos < len && raw.charCodeAt(pos) === 46) {
      pos++;
      const d0 = pos < len ? raw.charCodeAt(pos) : -1;
      if (d0 < 48 || d0 > 57) rawMarshalError("invalid number");
      pos++;
      while (pos < len) {
        const d = raw.charCodeAt(pos);
        if (d >= 48 && d <= 57) pos++;
        else break;
      }
    }
    if (pos < len) {
      const e = raw.charCodeAt(pos);
      if (e === 101 || e === 69) {
        pos++;
        if (pos < len) {
          const sign = raw.charCodeAt(pos);
          if (sign === 43 || sign === 45) pos++;
        }
        const d0 = pos < len ? raw.charCodeAt(pos) : -1;
        if (d0 < 48 || d0 > 57) rawMarshalError("invalid number");
        pos++;
        while (pos < len) {
          const d = raw.charCodeAt(pos);
          if (d >= 48 && d <= 57) pos++;
          else break;
        }
      }
    }
  };

  // Iterative state machine matching RFC 8259 JSON syntax.
  // Stack entries: 0 = object first, 1 = object comma/end, 2 = array first, 3 = array comma/end.
  const stack: number[] = [];

  const scanValue = () => {
    skipWs();
    if (pos >= len) rawMarshalError("unexpected end of JSON input");
    const c = raw.charCodeAt(pos);
    if (c === 34) {
      scanString();
    } else if (c === 123) {
      pos++;
      stack.push(0);
    } else if (c === 91) {
      pos++;
      stack.push(2);
    } else if (c === 116) {
      if (
        raw.charCodeAt(pos + 1) !== 114 ||
        raw.charCodeAt(pos + 2) !== 117 ||
        raw.charCodeAt(pos + 3) !== 101
      )
        rawMarshalError("invalid literal");
      pos += 4;
    } else if (c === 102) {
      if (
        raw.charCodeAt(pos + 1) !== 97 ||
        raw.charCodeAt(pos + 2) !== 108 ||
        raw.charCodeAt(pos + 3) !== 115 ||
        raw.charCodeAt(pos + 4) !== 101
      )
        rawMarshalError("invalid literal");
      pos += 5;
    } else if (c === 110) {
      if (
        raw.charCodeAt(pos + 1) !== 117 ||
        raw.charCodeAt(pos + 2) !== 108 ||
        raw.charCodeAt(pos + 3) !== 108
      )
        rawMarshalError("invalid literal");
      pos += 4;
    } else if (c === 45 || (c >= 48 && c <= 57)) {
      scanNumber();
    } else {
      rawMarshalError("unexpected token");
    }
  };

  scanValue();
  while (stack.length > 0) {
    skipWs();
    if (pos >= len) rawMarshalError("unexpected end of JSON input");
    const topIdx = stack.length - 1;
    const state = stack[topIdx]!;
    const c = raw.charCodeAt(pos);
    if (state === 0) {
      if (c === 125) {
        pos++;
        stack.pop();
        continue;
      }
      if (c !== 34) rawMarshalError("expected object key");
      scanString();
      skipWs();
      if (pos >= len || raw.charCodeAt(pos) !== 58)
        rawMarshalError("expected colon");
      pos++;
      stack[topIdx] = 1;
      scanValue();
    } else if (state === 1) {
      if (c === 125) {
        pos++;
        stack.pop();
        continue;
      }
      if (c !== 44) rawMarshalError("expected comma or }");
      pos++;
      skipWs();
      if (pos >= len || raw.charCodeAt(pos) !== 34)
        rawMarshalError("expected object key");
      scanString();
      skipWs();
      if (pos >= len || raw.charCodeAt(pos) !== 58)
        rawMarshalError("expected colon");
      pos++;
      scanValue();
    } else if (state === 2) {
      if (c === 93) {
        pos++;
        stack.pop();
        continue;
      }
      stack[topIdx] = 3;
      scanValue();
    } else {
      if (c === 93) {
        pos++;
        stack.pop();
        continue;
      }
      if (c !== 44) rawMarshalError("expected comma or ]");
      pos++;
      scanValue();
    }
  }
  skipWs();
  if (pos !== len) rawMarshalError("unexpected trailing token");
  if (!dirty) return raw;
  flush(len);
  return parts.join("");
}

/**
 * A card as the writers accept it. Reports built by hand may supply `null`
 * for `Scores`, which is rendered as JSON null.
 */
export type ScorecardWireInput = Omit<Scorecard, "scores"> & {
  scores: Record<string, number> | null;
};

const usageRoles = ["subject", "grader"] as const;
const usageMetrics = [
  "input_tokens",
  "output_tokens",
  "tokens",
  "turns",
] as const;

/** Both the normalized writer and retained reader require consistent role and lane totals. */
export function validateObservedUsage(
  value: unknown,
  total: bigint | null,
): ObservedUsage {
  const roles = checkedObject(value, "observed_usage", usageRoles);
  const usage: ObservedUsage = {};
  for (const name of usageRoles) {
    if (!Object.hasOwn(roles, name)) continue;
    const path = `observed_usage.${name}`;
    const role = checkedObject(roles[name], path, usageMetrics);
    const counts: UsageCounts = {};
    for (const key of usageMetrics) {
      if (!Object.hasOwn(role, key)) continue;
      const count = role[key];
      if (typeof count !== "bigint" || count < 0n || count >= 1n << 63n)
        throw new Error(`${path}.${key} must be a nonnegative int64`);
      counts[key] = count;
    }
    if (!Object.keys(counts).length)
      throw new Error(`${path} must not be empty`);
    const { input_tokens: input, output_tokens: output, tokens } = counts;
    if (
      tokens !== undefined &&
      ((input !== undefined && tokens < input) ||
        (output !== undefined && tokens < output) ||
        (input !== undefined &&
          output !== undefined &&
          tokens !== input + output))
    )
      throw new Error(`${path}.tokens conflicts with observed components`);
    usage[name] = counts;
  }
  if (!usage.subject && !usage.grader)
    throw new Error("observed_usage must not be empty");
  if (total !== (combinedUsage(usage)?.tokens ?? null))
    throw new Error("tokens does not match observed_usage role totals");
  return usage;
}

function compactUsage(usage: ObservedUsage): string {
  const roles: Entry[] = [];
  for (const name of usageRoles) {
    const role = usage[name];
    if (role === undefined) continue;
    const counts: Entry[] = [];
    for (const key of usageMetrics) {
      const value = role[key];
      if (value !== undefined) counts.push([key, marshal(int64(value))]);
    }
    roles.push([name, object(counts)]);
  }
  return object(roles);
}

function compactCard(card: ScorecardWireInput, retained = false): string {
  const entries: Entry[] = [];
  if (card.artifacts.length > 0)
    entries.push([
      "artifacts",
      array(card.artifacts.map((item) => marshal(toWire("Artifact", item)))),
    ]);
  if (card.observation !== null)
    entries.push(["observation", marshal(toWire("Binding", card.observation))]);
  if (card.assertions.length > 0)
    entries.push([
      "assertions",
      array(
        card.assertions.map((item) =>
          object([
            ["id", marshal(item.id)],
            ...(item.tier !== undefined
              ? ([["tier", marshal(item.tier)]] as const)
              : []),
            ["text", marshal(item.text)],
            ["passed", marshal(item.passed)],
            ...(item.invalid !== undefined
              ? ([["invalid", marshal(item.invalid)]] as const)
              : []),
            ...(item.leakedText !== undefined
              ? ([["leaked_text", marshal(item.leakedText)]] as const)
              : []),
            ...(item.rejectedLeak !== undefined
              ? ([["rejected_leak", marshal(item.rejectedLeak)]] as const)
              : []),
            ["evidence", compactRaw(item.evidence)],
          ]),
        ),
      ),
    ]);
  if (card.claims.length > 0)
    entries.push([
      "claims",
      array(
        card.claims.map((item) =>
          object([
            ["text", marshal(item.text)],
            ["verified", marshal(item.verified)],
            ["evidence", compactRaw(item.evidence)],
          ]),
        ),
      ),
    ]);
  if (card.bankFeedback !== null) {
    const feedback: Entry[] = [];
    const lists: readonly (readonly [string, readonly string[]])[] = [
      ["could_pass_wrong_output", card.bankFeedback.couldPassWrongOutput],
      ["uncovered_outcomes", card.bankFeedback.uncoveredOutcomes],
      ["unverifiable_assertions", card.bankFeedback.unverifiableAssertions],
    ];
    for (const [name, list] of lists)
      if (list.length > 0) feedback.push([name, strings(list)]);
    entries.push(["bank_feedback", object(feedback)]);
  }
  if (card.durationMs !== null)
    entries.push(["duration_ms", marshal(int64(card.durationMs))]);
  if (card.tokens !== null)
    entries.push(["tokens", marshal(int64(card.tokens))]);
  if (card.observedUsage !== undefined) {
    const usage = validateObservedUsage(card.observedUsage, card.tokens);
    entries.push(["observed_usage", compactUsage(usage)]);
  }
  if (card.configuration !== "")
    entries.push(["configuration", marshal(card.configuration)]);
  if (card.grading !== undefined)
    entries.push(["grading", marshal(validateScorecardGrading(card.grading))]);
  if (card.deliveryVersion !== undefined)
    entries.push(["delivery_version", marshal(card.deliveryVersion)]);
  if (retained && card.rubricCheck !== undefined)
    entries.push(["rubric_check", marshal(card.rubricCheck)]);
  entries.push(
    ["provider", marshal(card.provider)],
    ["requested_model", marshal(card.requestedModel)],
    ...(card.graderModel !== undefined && card.graderModel !== ""
      ? ([["grader_model", marshal(card.graderModel)]] as const)
      : []),
    ["reported_model", marshal(card.reportedModel)],
    ["asset", marshal(card.asset)],
    ["scenario", marshal(card.scenario)],
    ["scores", card.scores === null ? "null" : marshal(sortedMap(card.scores))],
    ["evidence", compactRaw(card.evidence)],
    ["highest_risk", marshal(card.highestRisk)],
    ["top_fix", marshal(card.topFix)],
    ["recommendation", marshal(card.recommendation)],
  );
  return object(entries);
}

/**
 * Writes a card with two-space indentation,
 * no trailing newline and no size limit. Reports embed cards this way.
 */
export function indentedScorecard(card: ScorecardWireInput): string {
  return indentJson(compactCard(card));
}

function checkRetainedSize(bytes: number) {
  if (bytes > MaxNormalizedScorecardBytes)
    throw new Error(
      `serialize scorecard: ${bytes} bytes exceeds ${MaxNormalizedScorecardBytes}-byte limit`,
    );
}

/** Fit a newly measured card before publication so aggregation sees exactly what was retained. */
export function fitObservedUsage(card: Scorecard): Scorecard {
  if (card.observedUsage === undefined) return card;
  const full = indentJson(compactCard(card, true));
  const fullBytes = Buffer.byteLength(full, "utf8") + 1;
  // Only historical contracts permit dropping usage to fit the retained cap.
  if (card.rubricCheck !== undefined) checkRetainedSize(fullBytes);
  if (fullBytes <= MaxNormalizedScorecardBytes) return card;

  // Removing top-level tokens and observed_usage never affects surrounding
  // fields or indentation depth (mandatory fields always follow them).
  let removed = 0;
  if (card.tokens !== null) {
    removed += Buffer.byteLength(
      `  "tokens": ${marshal(int64(card.tokens))},\n`,
      "utf8",
    );
  }
  const usageIndented = indentJson(compactUsage(card.observedUsage)).replaceAll(
    "\n",
    "\n  ",
  );
  removed += Buffer.byteLength(
    `  "observed_usage": ${usageIndented},\n`,
    "utf8",
  );
  checkRetainedSize(fullBytes - removed);
  const { observedUsage: _observedUsage, ...base } = card;
  base.tokens = null;
  return base;
}

/** Serializes a validated scorecard in its retained byte format. */
export function marshalNormalizedScorecard(card: Scorecard): Buffer {
  const body = indentJson(compactCard(card, true));
  const byteLen = Buffer.byteLength(body, "utf8") + 1;
  checkRetainedSize(byteLen);
  const data = Buffer.allocUnsafe(byteLen);
  data.write(body, 0, "utf8");
  data[byteLen - 1] = 10;
  return data;
}
