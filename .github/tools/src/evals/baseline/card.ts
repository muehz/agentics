import { readFileSync } from "node:fs";
import {
  decodeValues,
  formatJsonSyntaxError,
} from "../evidence/json-stream.ts";
import type { JsonValue } from "../evidence/json-stream.ts";
import { fromNodeError } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { parseStrict } from "../encoding/json-read.ts";
import { quoteDiagnostic, simpleFoldKey } from "../encoding/text.ts";
import { openPacketFile } from "../packet/root.ts";
import type { PacketTarget } from "../packet/target.ts";
import type { GradingMethod } from "../results/comparison.ts";
import { decodeRubricCheck } from "../results/scorecard-parse.ts";
import { rubricUnits, validateScorecardGrading } from "../results/scorecard.ts";
import { readOpenedFileBounded } from "../storage/read.ts";
import type { Root } from "../storage/root.ts";

/** The provider whose cards a baseline stores and compares. */
export const BASELINE_PROVIDER = "copilot";

/** One stored score: its value and the number text exactly as the card wrote it. */
export interface BaselineScore {
  text: string;
  value: number;
}

/** Grading provenance, evidence eligibility and scores from one read of a card. */
export interface BaselineCard {
  readonly method: GradingMethod;
  readonly graderProvider?: string;
  readonly graderModel?: string;
  readonly subjectEffort?: string;
  readonly graderEffort?: string;
  readonly rubricVersion?: 1;
  readonly rubricGap?: true;
  readonly scores: Map<string, BaselineScore>;
}

const historicalLimit = 1 << 20;

/** A malformed assessment cannot be treated as a missing historical card. */
export class InvalidRubricEvidence extends Error {
  constructor() {
    super("invalid rubric evidence");
  }
}

// The type labels used in card diagnostics. A top-level value other than an
// object or null produces a diagnostic that names the whole type.
const cardStruct =
  'struct { Provider jsontext.Value "json:\\"provider\\""; Model jsontext.Value "json:\\"requested_model\\""; Asset jsontext.Value "json:\\"asset\\""; Scenario jsontext.Value "json:\\"scenario\\""; Scores map[string]json.Number "json:\\"scores\\"" }';
const scoresStruct =
  'struct { Scores map[string]json.Number "json:\\"scores\\"" }';

const cardFields = [
  "provider",
  "requested_model",
  "asset",
  "scenario",
  "scores",
  "grading",
  "rubric_check",
] as const;
const scoresFields = ["scores", "grading", "rubric_check"] as const;

// The JSON number grammar json.Number accepts for a quoted score.
const numberGrammar = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;

const kindName = (value: JsonValue): string =>
  value.kind === "boolean" ? "bool" : value.kind;

interface Decoded {
  // Raw field values by field name; JSON null is stored, as json.RawMessage does.
  fields: Map<string, JsonValue>;
  // Score texts by name, or null when the card has no scores map.
  scores: Map<string, string> | null;
  duplicateGrading?: string;
}

// json.Unmarshal checks the whole input before it decodes anything, so every
// syntax error, including data after the first value, precedes a type error.
function parseDocument(data: Uint8Array): JsonValue {
  const text = decodeByteString(data);
  const values = decodeValues(text);
  let first: IteratorResult<JsonValue>;
  try {
    first = values.next();
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      message === "unexpected EOF"
        ? "unexpected end of JSON input"
        : formatJsonSyntaxError(text, message),
      { cause },
    );
  }
  if (first.done) throw new Error("unexpected end of JSON input");
  const start = text.length - text.replace(/^[ \t\r\n]+/, "").length;
  const rest = text.slice(start + first.value.raw.length);
  const offset = rest.search(/[^ \t\r\n]/);
  if (offset >= 0) {
    const character = String.fromCodePoint(rest.codePointAt(offset)!);
    const quoted =
      character === "'"
        ? "\\'"
        : character === '"'
          ? '"'
          : quoteDiagnostic(character).slice(1, -1);
    throw new Error(`invalid character '${quoted}' after top-level value`);
  }
  return first.value;
}

// A score keeps its text: a number's source text, a quoted number's decoded
// string, and "" for null, which is what json.Number stores for each.
function scoreText(value: JsonValue): string {
  if (value.kind === "number") return value.raw;
  if (value.kind === "null") return "";
  if (value.kind === "string") {
    if (numberGrammar.test(value.value as string)) return value.value as string;
    throw new Error(
      `json: cannot unmarshal string ${value.raw} into Go value of type json.Number: invalid syntax`,
    );
  }
  throw new Error(
    `json: cannot unmarshal ${kindName(value)} into Go value of type json.Number`,
  );
}

// Fills the struct the way encoding/json does: keys match a field exactly or
// by simple case folding, unknown keys are ignored, the first type error in
// document order is returned, a repeated scores object merges into the map and
// a null one resets it.
function decodeCard(
  document: JsonValue,
  fields: readonly string[],
  structType: string,
): Decoded {
  const card: Decoded = { fields: new Map(), scores: null };
  if (document.kind === "null") return card;
  if (document.kind !== "object")
    throw new Error(
      `json: cannot unmarshal ${kindName(document)} into Go value of type ${structType}`,
    );
  for (const [key, child] of document.members!) {
    const field =
      fields.find((name) => name === key) ??
      fields.find((name) => simpleFoldKey(name) === simpleFoldKey(key));
    if (field === undefined) continue;
    if (field !== "scores") {
      if (field === "rubric_check" && card.fields.has(field))
        throw new InvalidRubricEvidence();
      if (field === "grading" && card.fields.has(field))
        card.duplicateGrading ??= key;
      card.fields.set(field, child);
      continue;
    }
    if (child.kind === "null") {
      card.scores = null;
      continue;
    }
    if (child.kind !== "object")
      throw new Error(
        `json: cannot unmarshal ${kindName(child)} into Go struct field .${key} of type map[string]json.Number`,
      );
    card.scores ??= new Map();
    for (const [name, value] of child.members!)
      card.scores.set(name, scoreText(value));
  }
  return card;
}

// json.Number.Float64: strconv.ParseFloat of the stored text.
function scoreValue(name: string, text: string): number {
  if (!numberGrammar.test(text))
    throw new Error(
      `score ${name} is not a number: strconv.ParseFloat: parsing ${quoteDiagnostic(text)}: invalid syntax`,
    );
  const value = Number(text);
  if (!Number.isFinite(value))
    throw new Error(
      `score ${name} is not a number: strconv.ParseFloat: parsing ${quoteDiagnostic(text)}: value out of range`,
    );
  return value;
}

function nonEmpty(scores: Map<string, string> | null): Map<string, string> {
  if (scores === null || scores.size === 0)
    throw new Error("card has no scores");
  return scores;
}

function gradingInfo(card: Decoded): Omit<BaselineCard, "scores"> {
  if (card.duplicateGrading !== undefined)
    throw new Error(
      `invalid JSON: duplicate JSON property ${quoteDiagnostic(card.duplicateGrading)}`,
    );
  const grading = card.fields.get("grading");
  if (grading === undefined)
    throw new Error(
      'baseline card requires grading with method "separate-provider-v1"',
    );
  const parsed = validateScorecardGrading(
    parseStrict(encodeByteString(grading.raw)),
  );
  const rubric = card.fields.get("rubric_check");
  let check;
  if (rubric) {
    try {
      check = decodeRubricCheck(encodeByteString(rubric.raw));
    } catch {
      // A strict decoder error may include private fields from the card.
      throw new InvalidRubricEvidence();
    }
  }
  return {
    method: parsed.method,
    ...(check && { rubricVersion: check.version }),
    ...(check &&
      rubricUnits(check).some((unit) => unit.gaps.length) && {
        rubricGap: true,
      }),
    graderProvider: parsed.grader.provider,
    graderModel: parsed.grader.requested_model,
    ...(parsed.subject.effort !== undefined && {
      subjectEffort: parsed.subject.effort,
    }),
    ...(parsed.grader.effort !== undefined && {
      graderEffort: parsed.grader.effort,
    }),
  };
}

// Report the first malformed score in document order.
function parseGradedScores(data: Uint8Array): BaselineCard {
  const card = decodeCard(parseDocument(data), scoresFields, scoresStruct);
  const scores = new Map<string, BaselineScore>();
  for (const [name, text] of nonEmpty(card.scores))
    scores.set(name, { text, value: scoreValue(name, text) });
  return { ...gradingInfo(card), scores };
}

/** Decodes a card's scores, preserving each score's original text. */
export function parseScores(data: Uint8Array): Map<string, BaselineScore> {
  return parseGradedScores(data).scores;
}

/** Reads the scores of a card, preserving the original score text and diagnostic format. */
export function readScores(path: string): Map<string, BaselineScore> {
  return readGradedScores(path).scores;
}

/**
 * Reads a whole card, following links and with no size bound. The same bytes
 * supply the grading method and scores.
 */
export function readGradedScores(path: string): BaselineCard {
  let data: Buffer;
  try {
    data = readFileSync(nodeFsPath(path));
  } catch (cause) {
    const error = cause as NodeJS.ErrnoException;
    throw fromNodeError(
      error.syscall === "read" ? "read" : "open",
      path,
      error,
    );
  }
  return parseGradedScores(data);
}

/** Reads a stored card confined to the root with a 1 MiB size limit. */
export async function readHistoricalFile(
  root: Root,
  name: string,
): Promise<Buffer> {
  const file = await openPacketFile(root, name);
  return readOpenedFileBounded(file, name, historicalLimit);
}

function fieldString(field: string, value: JsonValue): string {
  if (value.kind === "null") return "";
  if (value.kind === "string") return value.value as string;
  throw new Error(
    `${field} is not a string: json: cannot unmarshal ${kindName(value)} into Go value of type string`,
  );
}

/**
 * Checks whether a stored card belongs to its run. Scores must be in 0..5, and
 * each of provider,
 * requested_model, asset and scenario that is present must match. Returns
 * the normalized grading method and optional grader model after the historical
 * checks.
 */
export function validateCardGrading(
  data: Uint8Array,
  config: { readonly model: string },
  target: Pick<PacketTarget, "asset">,
  scenario: string,
): Omit<BaselineCard, "scores"> {
  const card = decodeCard(parseDocument(data), cardFields, cardStruct);
  for (const [name, text] of nonEmpty(card.scores)) {
    const value = scoreValue(name, text);
    if (value < 0 || value > 5)
      throw new Error(`score ${name} is outside 0..5`);
  }
  for (const [field, want] of [
    ["provider", BASELINE_PROVIDER],
    ["requested_model", config.model],
    ["asset", target.asset],
    ["scenario", scenario],
  ] as const) {
    const raw = card.fields.get(field);
    if (raw === undefined) continue;
    const got = fieldString(field, raw);
    if (got !== want)
      throw new Error(
        `${field} mismatch: got ${quoteDiagnostic(got)} want ${quoteDiagnostic(want)}`,
      );
  }
  return gradingInfo(card);
}

/**
 * Checks whether a stored card belongs to its run. Scores must be in 0..5, and
 * each of provider,
 * requested_model, asset and scenario that is present must match. Returns
 * the normalized grading method after the historical checks.
 */
export function validateCard(
  data: Uint8Array,
  config: { readonly model: string },
  target: Pick<PacketTarget, "asset">,
  scenario: string,
): GradingMethod {
  return validateCardGrading(data, config, target, scenario).method;
}
