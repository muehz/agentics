import type { AssertionTier } from "../bank/structure.ts";
import type { Artifact, Binding } from "../evidence/bindings.ts";
import { strictJSON } from "../evidence/validate.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import {
  parseStrict,
  rejectDuplicateProperties,
} from "../encoding/json-read.ts";
import {
  quoteDiagnostic,
  simpleFoldKey,
  sortBytes,
  trimSpace,
} from "../encoding/text.ts";
import {
  children as spanChildren,
  nodeAt,
  skipSpace,
  type JsonNode,
} from "./json-nodes.ts";
import type { AssetKind } from "./kind.ts";
import {
  Recommendations,
  criteriaForAsset,
  validateObservedUsage,
  validateScorecardGrading,
  type Scorecard,
  type ScorecardAssertion,
  type ScorecardBankFeedback,
  type ScorecardClaim,
} from "./scorecard.ts";

/**
 * One retained JSON value: the exact source bytes of a syntactically valid
 * value. Escapes, inner whitespace and malformed UTF-8 stay as written.
 * `text` carries the bytes losslessly in a byte string.
 */
interface RawValue {
  readonly kind: "object" | "array" | "string" | "number" | "bool" | "null";
  readonly bytes: Uint8Array;
  readonly text: string;
}

/**
 * Retains JSON values until semantic validation distinguishes omission, null,
 * and invalid numbers. An omitted field is undefined; a null scores object is
 * null.
 */
export interface RawScorecard {
  observation?: RawValue;
  artifacts?: RawValue;
  assertions?: RawValue;
  claims?: RawValue;
  bankFeedback?: RawValue;
  durationMs?: RawValue;
  tokens?: RawValue;
  configuration?: RawValue;
  provider: string;
  model: string;
  asset: string;
  scenario: string;
  scores: Map<string, RawValue> | null;
  evidence?: RawValue;
  highestRisk: string;
  topFix: string;
  recommendation: string;
}

interface Node extends RawValue {
  readonly source: Uint8Array;
  readonly start: number;
}

function fromSpan(source: Uint8Array, span: JsonNode): Node {
  const bytes = source.subarray(span.start, span.end);
  return {
    kind: span.kind,
    bytes,
    text: decodeByteString(bytes),
    source,
    start: span.start,
  };
}

const node = (source: Uint8Array, start: number): Node =>
  fromSpan(source, nodeAt(source, start));

function children(parent: Node): { key: string; value: Node }[] {
  const { source } = parent;
  return spanChildren(source, {
    kind: parent.kind,
    start: parent.start,
    end: parent.start + parent.bytes.length,
  }).map(({ key, value }) => ({ key, value: fromSpan(source, value) }));
}

function asNode(value: RawValue): Node {
  return "source" in value
    ? (value as Node)
    : node(value.bytes, skipSpace(value.bytes, 0));
}

function stringValue(value: Node): string {
  return parseStrict(value.bytes) as string;
}

type FieldKind = "string" | "bool" | "raw" | "map";
type Fields = Readonly<Record<string, FieldKind>>;
type FieldValue = string | boolean | null | Node | Map<string, Node>;

const fieldTypes: Record<FieldKind, string> = {
  string: "string",
  bool: "bool",
  raw: "jsontext.Value",
  map: "map[string]jsontext.Value",
};

function describeJsonObjectType(
  fields: readonly (readonly [string, string, FieldKind])[],
) {
  return `struct { ${fields
    .map(
      ([fieldName, name, kind]) =>
        `${fieldName} ${kind === "bool" ? "*bool" : fieldTypes[kind]} "json:\\"${name}\\""`,
    )
    .join("; ")} }`;
}

/**
 * Decodes an object according to its field definitions. Names match
 * under simple case folding, unknown names are ignored, null leaves a
 * string unchanged and clears a nullable field. The first type mismatch in
 * source order is the error. `path` locates the value in the diagnostic.
 */
function decodeStruct(
  input: Node,
  fields: Fields,
  expectedType: string,
  path = "",
): Record<string, FieldValue | undefined> {
  const result: Record<string, FieldValue | undefined> = {};
  for (const [name, kind] of Object.entries(fields))
    result[name] = kind === "string" ? "" : kind === "bool" ? null : undefined;
  if (input.kind === "null") return result;
  if (input.kind !== "object")
    throw new TypeError(
      `json: cannot unmarshal ${input.kind} into ${path || "Go value"} of type ${expectedType}`,
    );
  const names = Object.keys(fields);
  // The duplicate guard leaves at most one name per folded spelling.
  for (const { key, value } of children(input)) {
    const name = names.find(
      (name) => simpleFoldKey(name) === simpleFoldKey(key),
    );
    if (name === undefined) continue;
    const kind = fields[name]!;
    const mismatch = (): never => {
      throw new TypeError(
        `json: cannot unmarshal ${value.kind} into Go struct field ${path}.${key} of type ${fieldTypes[kind]}`,
      );
    };
    if (kind === "raw") result[name] = value;
    else if (value.kind === "null")
      result[name] = kind === "string" ? result[name] : null;
    else if (kind === "string")
      result[name] = value.kind === "string" ? stringValue(value) : mismatch();
    else if (kind === "bool")
      result[name] =
        value.kind === "bool" ? value.bytes[0] === 0x74 : mismatch();
    else if (value.kind !== "object") mismatch();
    else
      result[name] = new Map(
        children(value).map(({ key, value }) => [key, value]),
      );
  }
  return result;
}

function decodeList<T>(
  input: Node,
  element: string,
  decode: (child: Node, path: string) => T,
): T[] {
  if (input.kind !== "array")
    throw new TypeError(
      `json: cannot unmarshal ${input.kind} into Go value of type []${element}`,
    );
  return children(input).map(({ value }, index) => decode(value, `.${index}`));
}

/** Distinguishes an omitted optional field from an explicit null before decoding it. */
function decodeOptional<T>(
  name: string,
  input: RawValue | undefined,
  decode: (value: Node) => T,
): T | undefined {
  if (input === undefined) return undefined;
  const value = asNode(input);
  if (value.kind === "null") throw new Error(`${name} must not be null`);
  try {
    return decode(value);
  } catch (cause) {
    throw new Error(`${name}: ${(cause as Error).message}`, { cause });
  }
}

/** Accepts only an omitted cost or a nonnegative integer that fits int64. */
function optionalCost(
  name: string,
  input: RawValue | undefined,
): bigint | null {
  if (input === undefined) return null;
  if (input.kind === "number" && /^-?(?:0|[1-9][0-9]*)$/.test(input.text)) {
    const value = BigInt(input.text);
    if (value >= 0n && value < 1n << 63n) return value;
  }
  throw new Error(`${name} must be a nonnegative int64`);
}

const assertionFields: Fields = {
  id: "string",
  tier: "raw",
  text: "string",
  passed: "bool",
  evidence: "raw",
  invalid: "raw",
  leaked_text: "raw",
  rejected_leak: "raw",
};
const assertionType = describeJsonObjectType([
  ["ID", "id", "string"],
  ["Text", "text", "string"],
  ["Passed", "passed", "bool"],
  ["Evidence", "evidence", "raw"],
]);
const claimFields: Fields = {
  text: "string",
  verified: "bool",
  evidence: "raw",
};
const claimType = describeJsonObjectType([
  ["Text", "text", "string"],
  ["Verified", "verified", "bool"],
  ["Evidence", "evidence", "raw"],
]);
const feedbackLists = [
  ["could_pass_wrong_output", "couldPassWrongOutput", "CouldPassWrongOutput"],
  ["uncovered_outcomes", "uncoveredOutcomes", "UncoveredOutcomes"],
  [
    "unverifiable_assertions",
    "unverifiableAssertions",
    "UnverifiableAssertions",
  ],
] as const;
const feedbackFields: Fields = Object.fromEntries(
  feedbackLists.map(([name]) => [name, "raw"]),
);
const feedbackType = describeJsonObjectType(
  feedbackLists.map(([name, , fieldName]) => [fieldName, name, "raw"] as const),
);
const digestPattern = /^[0-9a-f]{64}$/;

function evidenceOf(value: FieldValue | undefined): string {
  return (value as Node | undefined)?.text ?? "";
}

/**
 * Applies the common semantic contract to provider and retained cards. Rules
 * run in a fixed order and the first failing rule decides the message.
 */
export function validateScorecard(
  raw: RawScorecard,
  provider: string,
  requestedModel: string,
  kind: AssetKind,
): Scorecard {
  let artifacts: Artifact[] = [];
  if (raw.artifacts !== undefined) {
    let decoded: Artifact[] | null = null;
    try {
      decoded = strictJSON(raw.artifacts.bytes, "Artifact[]");
    } catch {
      // Every decoding failure is the same refusal.
    }
    if (decoded === null) throw new Error("invalid artifact records");
    decoded.forEach((a, i) => {
      if (
        trimSpace(a.file) === "" ||
        trimSpace(a.source) === "" ||
        trimSpace(a.path) === "" ||
        trimSpace(a.assertion_id) === "" ||
        a.present === null ||
        a.matches === null
      )
        throw new Error(
          `artifacts[${i}] requires file, source, path, assertion_id, and explicit present and matches booleans`,
        );
    });
    artifacts = decoded;
  }
  let observation: Binding | null = null;
  if (raw.observation !== undefined) {
    try {
      observation = strictJSON(raw.observation.bytes, "Binding");
    } catch {
      // Every decoding failure is the same refusal.
    }
    if (observation === null) throw new Error("invalid observation binding");
    for (const digest of [
      observation.case_sha256,
      observation.transcript_sha256,
      observation.bank_sha256,
      observation.inputs_sha256,
      observation.rubric_sha256,
    ])
      if (!digestPattern.test(digest))
        throw new Error("invalid observation digest");
  }

  const rawAssertions =
    decodeOptional("assertions", raw.assertions, (value) =>
      decodeList(value, assertionType, (child, path) =>
        decodeStruct(child, assertionFields, assertionType, path),
      ),
    ) ?? [];
  const assertions: ScorecardAssertion[] = rawAssertions.map((a, i) => {
    const evidence = evidenceOf(a.evidence);
    if (
      trimSpace(a.id as string) === "" ||
      trimSpace(a.text as string) === "" ||
      citationEvidenceShape(evidence) !== null ||
      a.passed === null
    )
      throw new Error(
        `assertions[${i}] requires nonblank id, text, evidence, and explicit passed boolean`,
      );
    let tier: AssertionTier | undefined;
    if (a.tier !== undefined) {
      const tierNode = a.tier as Node;
      if (tierNode.kind !== "string")
        throw new Error(`assertions[${i}].tier must be "must" or "should"`);
      const tierValue = stringValue(tierNode);
      if (tierValue !== "must" && tierValue !== "should")
        throw new Error(
          `assertions[${i}].tier ${quoteDiagnostic(tierValue)} must be "must" or "should"`,
        );
      tier = tierValue;
    }
    // Strict structured output requires every property, so a grader reports a
    // judgeable assertion with empty strings here.
    const nonblankText = (
      field: "invalid" | "leaked_text" | "rejected_leak",
    ): string | undefined => {
      const node = a[field] as Node | undefined;
      if (node === undefined) return undefined;
      if (node.kind !== "string")
        throw new Error(`assertions[${i}].${field} must be a string`);
      const value = stringValue(node);
      return trimSpace(value) === "" ? undefined : value;
    };
    const invalid = nonblankText("invalid");
    const leakedText = nonblankText("leaked_text");
    const rejectedLeak = nonblankText("rejected_leak");
    return {
      id: a.id as string,
      ...(tier !== undefined && { tier }),
      text: a.text as string,
      passed: invalid === undefined && (a.passed as boolean),
      ...(invalid !== undefined && { invalid }),
      ...(leakedText !== undefined && { leakedText }),
      ...(rejectedLeak !== undefined && { rejectedLeak }),
      ...(invalid !== undefined &&
        leakedText !== undefined && { judgedPassed: a.passed as boolean }),
      evidence,
    };
  });
  const rawClaims =
    decodeOptional("claims", raw.claims, (value) =>
      decodeList(value, claimType, (child, path) =>
        decodeStruct(child, claimFields, claimType, path),
      ),
    ) ?? [];
  const claims: ScorecardClaim[] = rawClaims.map((c, i) => {
    const evidence = evidenceOf(c.evidence);
    if (
      trimSpace(c.text as string) === "" ||
      citationEvidenceShape(evidence) !== null ||
      c.verified === null
    )
      throw new Error(
        `claims[${i}] requires nonblank text, evidence, and explicit verified boolean`,
      );
    return {
      text: c.text as string,
      verified: c.verified as boolean,
      evidence,
    };
  });

  let bankFeedback: ScorecardBankFeedback | null = null;
  const lists = decodeOptional("bank_feedback", raw.bankFeedback, (value) =>
    decodeStruct(value, feedbackFields, feedbackType),
  );
  if (lists !== undefined) {
    bankFeedback = {
      couldPassWrongOutput: [],
      uncoveredOutcomes: [],
      unverifiableAssertions: [],
    };
    for (const [field, property] of feedbackLists) {
      const name = `bank_feedback.${field}`;
      const entries =
        decodeOptional(name, lists[field] as Node | undefined, (value) =>
          decodeList(value, "string", (child, path) => {
            if (child.kind === "null") return "";
            if (child.kind !== "string")
              throw new TypeError(
                `json: cannot unmarshal ${child.kind} into ${path} of type string`,
              );
            return stringValue(child);
          }),
        ) ?? [];
      entries.forEach((entry, i) => {
        if (trimSpace(entry) === "")
          throw new Error(`${name}[${i}] must be a nonblank string`);
      });
      bankFeedback[property] = entries;
    }
  }

  const durationMs = optionalCost("duration_ms", raw.durationMs);
  const costTokens = optionalCost("tokens", raw.tokens);
  let configuration = "with_skill";
  if (raw.configuration !== undefined) {
    const value = asNode(raw.configuration);
    configuration = "";
    if (value.kind === "string") configuration = stringValue(value);
    else if (value.kind !== "null")
      throw new Error(
        `configuration: json: cannot unmarshal ${value.kind} into Go value of type string`,
      );
    if (
      configuration !== "with_skill" &&
      configuration !== "without_skill" &&
      configuration !== "old_skill"
    )
      throw new Error(
        `configuration ${quoteDiagnostic(configuration)} is not with_skill, without_skill, or old_skill`,
      );
  }
  if (raw.provider !== provider)
    throw new Error(
      `provider ${quoteDiagnostic(raw.provider)} does not match expected provider ${quoteDiagnostic(provider)}`,
    );

  const want = criteriaForAsset(kind);
  const scores: Record<string, number> = {};
  for (const criterion of want) {
    const score = raw.scores?.get(criterion);
    if (score === undefined) throw new Error(`scores.${criterion} missing`);
    // Judge the retained spelling: 4.0, 4e0 and "4" are not integers even
    // though they denote one.
    const value = /^-?[0-9]+$/.test(score.text) ? BigInt(score.text) : null;
    if (value === null || value < -(1n << 63n) || value >= 1n << 63n)
      throw new Error(`scores.${criterion} = ${score.text}, want an integer`);
    if (value < 0n || value > 5n)
      throw new Error(`scores.${criterion} = ${value}, want 0 through 5`);
    scores[criterion] = Number(value);
  }
  const names = [...(raw.scores?.keys() ?? [])];
  if (names.length !== want.length)
    throw new Error(
      `scores has unknown criteria: ${sortBytes(
        names.filter((name) => !want.includes(name)),
      ).join(", ")}`,
    );
  if (!Recommendations.includes(raw.recommendation))
    throw new Error(
      `recommendation ${quoteDiagnostic(raw.recommendation)} is not one of ${Recommendations.join(", ")}`,
    );
  for (const [name, value] of [
    ["provider", raw.provider],
    ["requested_model", requestedModel],
    ["model", raw.model],
    ["asset", raw.asset],
    ["scenario", raw.scenario],
    ["highest_risk", raw.highestRisk],
    ["top_fix", raw.topFix],
  ] as const)
    if (trimSpace(value) === "") throw new Error(`${name} is empty`);
  const evidence = raw.evidence?.text ?? "";
  if (emptyEvidence(evidence)) throw new Error("evidence is empty");

  return {
    artifacts,
    observation,
    assertions,
    claims,
    bankFeedback,
    durationMs,
    tokens: costTokens,
    configuration,
    provider,
    requestedModel,
    reportedModel: raw.model,
    asset: raw.asset,
    scenario: raw.scenario,
    scores,
    evidence,
    highestRisk: raw.highestRisk,
    topFix: raw.topFix,
    recommendation: raw.recommendation,
  };
}

const rawScorecardFields: Fields = {
  observation: "raw",
  artifacts: "raw",
  assertions: "raw",
  claims: "raw",
  bank_feedback: "raw",
  duration_ms: "raw",
  tokens: "raw",
  configuration: "raw",
  provider: "string",
  model: "string",
  asset: "string",
  scenario: "string",
  scores: "map",
  evidence: "raw",
  highest_risk: "string",
  top_fix: "string",
  recommendation: "string",
};

function decodeScorecard(
  data: Uint8Array,
  expectedType: string,
  path: string,
  extra: Fields,
) {
  const decoded = decodeStruct(
    node(data, skipSpace(data, 0)),
    { ...rawScorecardFields, ...extra },
    expectedType,
    path,
  );
  const retained = (name: string) => decoded[name] as Node | undefined;
  const text = (name: string) => decoded[name] as string;
  const raw: RawScorecard = {
    observation: retained("observation"),
    artifacts: retained("artifacts"),
    assertions: retained("assertions"),
    claims: retained("claims"),
    bankFeedback: retained("bank_feedback"),
    durationMs: retained("duration_ms"),
    tokens: retained("tokens"),
    configuration: retained("configuration"),
    provider: text("provider"),
    model: text("model"),
    asset: text("asset"),
    scenario: text("scenario"),
    scores: (decoded.scores as Map<string, Node> | undefined) ?? null,
    evidence: retained("evidence"),
    highestRisk: text("highest_risk"),
    topFix: text("top_fix"),
    recommendation: text("recommendation"),
  };
  return { raw, retained, text };
}

/**
 * Decodes the RawScorecard properties of a syntactically valid, duplicate-free
 * provider object, plus requested `extra` string properties. `expectedType` and
 * `path` name the destination in type-mismatch diagnostics.
 */
export function decodeRawScorecard(
  data: Uint8Array,
  expectedType: string,
  path: string,
  extra: readonly string[] = [],
): { raw: RawScorecard; extra: ReadonlyMap<string, string> } {
  const { raw, text } = decodeScorecard(
    data,
    expectedType,
    path,
    Object.fromEntries(extra.map((name) => [name, "string" as const])),
  );
  return {
    raw,
    extra: new Map(extra.map((name) => [name, text(name)])),
  };
}

const storedType =
  'struct { results.RawScorecard; RequestedModel string "json:\\"requested_model\\""; ReportedModel string "json:\\"reported_model\\"" }';
const storedFields: Fields = {
  observed_usage: "raw",
  requested_model: "string",
  grader_model: "string",
  reported_model: "string",
  grading: "raw",
};

function decodeUsage(input: Node): unknown {
  if (input.kind !== "object")
    throw new Error("observed_usage must be an object");
  return Object.fromEntries(
    children(input).map(({ key: role, value }) => {
      const path = `observed_usage[${quoteDiagnostic(role)}]`;
      if (value.kind !== "object") throw new Error(`${path} must be an object`);
      const counts = children(value).map(({ key, value: count }) => [
        key,
        optionalCost(`${path}[${quoteDiagnostic(key)}]`, count),
      ]);
      return [role, Object.fromEntries(counts)];
    }),
  );
}

/** Validates canonical retained JSON without provider repairs. */
export function parseStoredScorecard(
  data: Uint8Array,
  provider: string,
  scenario: string,
  asset: string,
  kind: AssetKind,
): Scorecard {
  return parseStoredScorecardForAsset(
    data,
    provider,
    scenario,
    asset,
    () => kind,
  );
}

/** Decodes retained JSON once before selecting its validated rubric identity. */
export function parseStoredScorecardForAsset(
  data: Uint8Array,
  provider: string,
  scenario: string,
  asset: string,
  kindForAsset: (asset: string) => AssetKind,
): Scorecard {
  const duplicate = rejectDuplicateProperties(data);
  if (duplicate !== null) throw new Error(`invalid JSON: ${duplicate}`);
  let decoded: ReturnType<typeof decodeScorecard>;
  try {
    decoded = decodeScorecard(data, storedType, "", storedFields);
  } catch (cause) {
    throw new Error(`invalid JSON: ${(cause as Error).message}`, { cause });
  }
  // A retained card names its evaluator model reported_model. A model property
  // is still decoded, so its type error counts, and is then ignored.
  const raw: RawScorecard = {
    ...decoded.raw,
    model: decoded.text("reported_model"),
  };
  const card = validateScorecard(
    raw,
    provider,
    decoded.text("requested_model"),
    kindForAsset(raw.asset),
  );
  if (card.scenario !== scenario)
    throw new Error(
      `scenario ${quoteDiagnostic(card.scenario)} does not match expected scenario ${quoteDiagnostic(scenario)}`,
    );
  if (asset !== "" && card.asset !== asset)
    throw new Error(
      `asset ${quoteDiagnostic(card.asset)} does not match expected asset ${quoteDiagnostic(asset)}`,
    );
  const usage = decoded.retained("observed_usage");
  const observedUsage =
    usage === undefined
      ? undefined
      : validateObservedUsage(decodeUsage(usage), card.tokens);
  const graderModel = decoded.text("grader_model");
  if (graderModel !== "" && trimSpace(graderModel) === "")
    throw new Error("grader_model is empty");
  const grading = decoded.retained("grading");
  const validatedGrading =
    grading === undefined
      ? undefined
      : validateScorecardGrading(parseStrict(grading.bytes));
  if (
    validatedGrading === undefined &&
    card.observation === null &&
    Object.keys(card.scores).length > 0
  )
    throw new Error(
      'retained model-scored card requires grading with method "separate-provider-v1"',
    );
  if (
    validatedGrading &&
    (validatedGrading.subject.provider !== card.provider ||
      validatedGrading.subject.requested_model !== card.requestedModel)
  )
    throw new Error("grading.subject does not match provider/requested_model");
  if (
    graderModel !== "" &&
    validatedGrading !== undefined &&
    graderModel !== validatedGrading.grader.requested_model
  )
    throw new Error(
      `grader_model ${quoteDiagnostic(graderModel)} does not match grading.grader.requested_model ${quoteDiagnostic(validatedGrading.grader.requested_model)}`,
    );
  return {
    ...card,
    ...(observedUsage !== undefined && { observedUsage }),
    ...(graderModel !== "" && { graderModel }),
    ...(validatedGrading !== undefined && { grading: validatedGrading }),
  };
}

// Replace the reserved surrogate for each malformed byte before parsing.
function parseGo(raw: string): unknown {
  return JSON.parse(raw.replace(/[\udc80-\udcff]/gu, "\ufffd"));
}

// Reject numbers that JSON.parse rounds to Infinity.
function hasOverflow(value: unknown): boolean {
  const pending = [value];
  while (pending.length) {
    const next = pending.pop();
    if (typeof next === "number" && !Number.isFinite(next)) return true;
    // Pushed one at a time: spreading a wide value exceeds the argument limit.
    if (typeof next === "object" && next !== null)
      for (const child of Object.values(next)) pending.push(child);
  }
  return false;
}

/** Detects absent or empty required evidence, including evidence that does not decode. */
export function emptyEvidence(raw: string): boolean {
  let value: unknown;
  try {
    value = parseGo(raw);
  } catch {
    return true; // an omitted property leaves the raw value empty
  }
  if (value === null || hasOverflow(value)) return true;
  if (typeof value === "string") return trimSpace(value) === "";
  if (typeof value === "object") return Object.keys(value).length === 0;
  return false;
}

/** Accepts a nonblank citation string or a nonempty citation object, and returns the refusal otherwise. */
export function citationEvidenceShape(raw: string): Error | null {
  const body = trimSpace(raw);
  if (body === "") return new Error("evidence is empty");
  if (body[0] !== '"' && body[0] !== "{")
    return new Error("evidence must be a string or an object");
  let value: unknown;
  try {
    value = parseGo(body);
  } catch {
    return new Error("evidence is empty");
  }
  const empty =
    typeof value === "string"
      ? trimSpace(value) === ""
      : Object.keys(value as object).length === 0;
  return empty ? new Error("evidence is empty") : null;
}

/** Renders string evidence as text and other evidence as its raw JSON. */
export function evidenceText(raw: string): string {
  let value: unknown;
  try {
    value = parseGo(raw);
  } catch {
    return raw;
  }
  if (value === null) return "";
  if (typeof value !== "string") return raw;
  return value.replace(/[\ud800-\udfff]/gu, "\ufffd");
}
