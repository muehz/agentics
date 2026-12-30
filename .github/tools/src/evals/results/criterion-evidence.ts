/** Decode grader declarations separately from source checks and assertion grades. */
import {
  isJSONNumber,
  parseStrict,
  type JSONValue,
} from "../encoding/json-read.ts";
import { Criteria } from "./scorecard.ts";

/** The governing standard declared by the grader, or an explicit lack of proof. */
export const CriterionBases = [
  "rubric",
  "bank",
  "skill",
  "unresolved",
] as const;

/** Kinds of passage a grader can cite to establish a standard. */
export const RuleKinds = ["rubric", "bank", "guidance"] as const;

/** The most passages one criterion can cite. It bounds the searches a single reply can cause. */
export const maxRules = 20;

/** A case-local observation with a one-based turn and an exact packet excerpt. */
export interface CriterionObservation {
  case: string;
  turn: number;
  source: string;
  quote: string;
}

/** A passage from a named standard, separate from the observed subject output. */
interface RuleCitation {
  kind: (typeof RuleKinds)[number];
  source: string;
  quote: string;
}

/** A structurally valid declaration. Its sources and applicability still require checks. */
export interface CriterionEvidence {
  basis: (typeof CriterionBases)[number];
  reason: string;
  observation: CriterionObservation;
  rules: RuleCitation[];
}

/** Only known criterion names leave the parser. An unknown key affects the whole set. */
export interface CriterionDeclarations {
  records: Record<string, CriterionEvidence>;
  gaps: { criterion: string | null; code: string; source?: string }[];
}

/** Check the private path format. Only the frozen packet can establish membership. */
export function isGapSource(source: unknown): source is string {
  return (
    typeof source === "string" &&
    Buffer.byteLength(source) <= 4096 &&
    /^(?:_eval|_files|skills)\//.test(source) &&
    !/[\\\p{Cc}]/u.test(source) &&
    source
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..")
  );
}

function object(
  value: JSONValue | undefined,
): value is Record<string, JSONValue> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !isJSONNumber(value)
  );
}

function closed(
  value: JSONValue | undefined,
  fields: readonly string[],
): value is Record<string, JSONValue> {
  return (
    object(value) && Object.keys(value).every((name) => fields.includes(name))
  );
}

const nonblank = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

function observation(
  value: JSONValue | undefined,
): CriterionObservation | undefined {
  if (!closed(value, ["case", "turn", "source", "quote"])) return;
  const { case: id, turn, source, quote } = value;
  if (!nonblank(id) || !nonblank(source) || !nonblank(quote)) return;
  if (!isJSONNumber(turn) || !/^[1-9]\d*$/.test(turn.text)) return;
  const number = Number(turn.text);
  if (!Number.isSafeInteger(number)) return;
  return { case: id, turn: number, source, quote };
}

function rules(value: JSONValue | undefined): RuleCitation[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > maxRules)
    return;
  const result: RuleCitation[] = [];
  for (const item of value) {
    if (!closed(item, ["kind", "source", "quote"])) return;
    const kind = RuleKinds.find((name) => name === item.kind);
    if (!kind || !nonblank(item.source) || !nonblank(item.quote)) return;
    result.push({ kind, source: item.source, quote: item.quote });
  }
  return result;
}

function record(value: JSONValue | undefined): CriterionEvidence | string {
  if (value === undefined) return "missing_criterion";
  if (!closed(value, ["basis", "reason", "observation", "rules"]))
    return "invalid_criterion";
  const basis = CriterionBases.find((name) => name === value.basis);
  if (!basis) return "invalid_basis";
  if (!nonblank(value.reason)) return "invalid_reason";
  const observed = observation(value.observation);
  if (!observed) return "invalid_observation";
  const passages = rules(value.rules);
  if (!passages) return "invalid_rules";
  return {
    basis,
    reason: value.reason,
    observation: observed,
    rules: passages,
  };
}

/** Check the strict JSON field independently for every criterion, preserving valid siblings. */
export function validateCriterionEvidence(
  value: JSONValue | undefined,
): CriterionDeclarations {
  const entries = object(value) ? value : {};
  const result: CriterionDeclarations = { records: {}, gaps: [] };
  if (Object.keys(entries).some((name) => !Criteria.includes(name)))
    result.gaps.push({ criterion: null, code: "unknown_criterion" });
  for (const criterion of Criteria) {
    const entry = record(entries[criterion]);
    if (typeof entry === "string") {
      result.gaps.push({ criterion, code: entry });
      continue;
    }
    result.records[criterion] = entry;
    if (entry.basis === "unresolved")
      result.gaps.push({ criterion, code: "unresolved" });
  }
  return result;
}

/** Read the extracted grade body before normalization can discard duplicate keys. */
export function parseCriterionEvidence(
  body: Uint8Array,
): CriterionDeclarations {
  const grade = parseStrict(body);
  return validateCriterionEvidence(
    object(grade) ? grade.criterion_evidence : undefined,
  );
}
