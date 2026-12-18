import type { AssertionTier } from "../bank/structure.ts";
import { indentJson } from "../encoding/json-indent.ts";
import { int64, marshal, sortedMap } from "../encoding/json-write.ts";
import { trimSpace } from "../encoding/text.ts";
import { toWire, type Artifact, type Binding } from "../evidence/bindings.ts";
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
   * Why the grader could not fairly judge this assertion, such as a
   * prerequisite the subject was never shown. Present only on such
   * assertions, whose `passed` is then false and means nothing.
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
  return `{${entries.map(([key, value]) => `${marshal(key)}:${value}`).join(",")}}`;
}

function array(items: readonly string[]): string {
  return `[${items.join(",")}]`;
}

const strings = (values: readonly string[]) => array(values.map(marshal));

/**
 * Compacts raw JSON text for embedding. Insignificant
 * whitespace is dropped and `<`, `>`, `&`, U+2028 and U+2029 inside strings are
 * escaped. Empty text encodes as null.
 */
export function compactRaw(raw: string): string {
  if (raw === "") return "null";
  try {
    JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `json: error calling MarshalJSON for type json.RawMessage: ${(error as Error).message}`,
      { cause: error },
    );
  }
  let output = "";
  let inString = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (inString) {
      if (c === "\\") {
        output += c + raw[++i]!;
        continue;
      }
      if (c === '"') inString = false;
      if (
        c === "<" ||
        c === ">" ||
        c === "&" ||
        c === "\u2028" ||
        c === "\u2029"
      )
        output += `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
      else output += c;
      continue;
    }
    if (c === '"') inString = true;
    if (c !== " " && c !== "\t" && c !== "\r" && c !== "\n") output += c;
  }
  return output;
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

function compactCard(card: ScorecardWireInput): string {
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

/** Fit a newly measured card before publication so aggregation sees exactly what was retained. */
export function fitObservedUsage(card: Scorecard): Scorecard {
  if (card.observedUsage === undefined) return card;
  const bytes = Buffer.byteLength(`${indentedScorecard(card)}\n`, "utf8");
  if (bytes <= MaxNormalizedScorecardBytes) return card;

  const { observedUsage: _observedUsage, ...base } = card;
  base.tokens = null;
  marshalNormalizedScorecard(base);
  return base;
}

/** Serializes a validated scorecard in its retained byte format. */
export function marshalNormalizedScorecard(card: Scorecard): Buffer {
  const data = Buffer.from(`${indentedScorecard(card)}\n`, "utf8");
  if (data.length > MaxNormalizedScorecardBytes)
    throw new Error(
      `serialize scorecard: ${data.length} bytes exceeds ${MaxNormalizedScorecardBytes}-byte limit`,
    );
  return data;
}
