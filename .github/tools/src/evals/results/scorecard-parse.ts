import type { AssertionTier } from "../bank/structure.ts";
import type { Artifact, Binding } from "../evidence/bindings.ts";
import { strictJSON } from "../evidence/validate.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import {
  isJSONNumber,
  parseStrict,
  parseStrictSpanned,
  type JSONValue,
  type StrictNode,
} from "../encoding/json-read.ts";
import {
  quoteDiagnostic,
  simpleFoldKey,
  sortBytes,
  trimSpace,
} from "../encoding/text.ts";
import type { AssetKind } from "./kind.ts";
import {
  isGapSource,
  validateCriterionEvidence,
} from "./criterion-evidence.ts";
import {
  Criteria,
  Recommendations,
  criteriaForAsset,
  rubricChunkName,
  validateObservedUsage,
  validateScorecardGrading,
  type RubricCheck,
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

class SpannedNode implements RawValue {
  readonly source: Buffer;
  readonly strict: StrictNode;
  private cachedBytes: Uint8Array | undefined;
  private cachedText: string | undefined;

  constructor(source: Buffer, strict: StrictNode) {
    this.source = source;
    this.strict = strict;
  }

  get kind(): RawValue["kind"] {
    return this.strict.kind;
  }

  get bytes(): Uint8Array {
    return (this.cachedBytes ??= this.source.subarray(
      this.strict.start,
      this.strict.end,
    ));
  }

  get text(): string {
    if (this.cachedText === undefined) {
      const s = this.strict;
      this.cachedText =
        s.kind === "number"
          ? s.text
          : s.ascii
            ? this.source.toString("latin1", s.start, s.end)
            : decodeByteString(this.bytes);
    }
    return this.cachedText;
  }
}

function asSpanned(value: RawValue): SpannedNode {
  if (value instanceof SpannedNode) return value;
  const parsed = parseStrictSpanned(value.bytes, { foldCase: true });
  return new SpannedNode(parsed.bytes, parsed.root);
}

type FieldKind = "string" | "bool" | "raw" | "map";
type Fields = Readonly<Record<string, FieldKind>>;
type FieldValue =
  string | boolean | null | SpannedNode | Map<string, SpannedNode>;

interface CompiledFields {
  readonly fields: Fields;
  readonly entries: readonly (readonly [string, FieldKind])[];
  readonly folded: ReadonlyMap<string, string>;
}

function compileFields(fields: Fields): CompiledFields {
  const entries = Object.entries(fields) as [string, FieldKind][];
  const folded = new Map<string, string>();
  for (const [name] of entries) folded.set(simpleFoldKey(name), name);
  return { fields, entries, folded };
}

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
  input: SpannedNode,
  compiled: CompiledFields,
  expectedType: string,
  path = "",
): Record<string, FieldValue | undefined> {
  const result: Record<string, FieldValue | undefined> = {};
  for (let i = 0; i < compiled.entries.length; i++) {
    const [name, kind] = compiled.entries[i]!;
    result[name] = kind === "string" ? "" : kind === "bool" ? null : undefined;
  }
  const strict = input.strict;
  if (strict.kind === "null") return result;
  if (strict.kind !== "object")
    throw new TypeError(
      `json: cannot unmarshal ${strict.kind} into ${path || "Go value"} of type ${expectedType}`,
    );
  const { fields, folded } = compiled;
  const source = input.source;
  // The duplicate guard leaves at most one name per folded spelling.
  for (let i = 0; i < strict.entries.length; i++) {
    const [key, childStrict] = strict.entries[i]!;
    const name = Object.hasOwn(fields, key)
      ? key
      : folded.get(simpleFoldKey(key));
    if (name === undefined) continue;
    const kind = fields[name]!;
    const mismatch = (): never => {
      throw new TypeError(
        `json: cannot unmarshal ${childStrict.kind} into Go struct field ${path}.${key} of type ${fieldTypes[kind]}`,
      );
    };
    if (kind === "raw") {
      result[name] = new SpannedNode(source, childStrict);
    } else if (childStrict.kind === "null") {
      result[name] = kind === "string" ? result[name] : null;
    } else if (kind === "string") {
      result[name] =
        childStrict.kind === "string" ? childStrict.value : mismatch();
    } else if (kind === "bool") {
      result[name] =
        childStrict.kind === "bool" ? childStrict.value : mismatch();
    } else if (childStrict.kind !== "object") {
      mismatch();
    } else {
      const map = new Map<string, SpannedNode>();
      for (let j = 0; j < childStrict.entries.length; j++) {
        const [mk, mv] = childStrict.entries[j]!;
        map.set(mk, new SpannedNode(source, mv));
      }
      result[name] = map;
    }
  }
  return result;
}

function decodeList<T>(
  input: SpannedNode,
  element: string,
  decode: (child: SpannedNode, path: string) => T,
): T[] {
  const strict = input.strict;
  if (strict.kind !== "array")
    throw new TypeError(
      `json: cannot unmarshal ${strict.kind} into Go value of type []${element}`,
    );
  const items = strict.items;
  const source = input.source;
  const out: T[] = [];
  for (let i = 0; i < items.length; i++)
    out.push(decode(new SpannedNode(source, items[i]!), `.${i}`));
  return out;
}

/** Distinguishes an omitted optional field from an explicit null before decoding it. */
function decodeOptional<T>(
  name: string,
  input: RawValue | undefined,
  decode: (value: SpannedNode) => T,
): T | undefined {
  if (input === undefined) return undefined;
  const value = asSpanned(input);
  if (value.kind === "null") throw new Error(`${name} must not be null`);
  try {
    return decode(value);
  } catch (cause) {
    throw new Error(`${name}: ${(cause as Error).message}`, { cause });
  }
}

const intPattern = /^-?(?:0|[1-9][0-9]*)$/;

/** Accepts only an omitted cost or a nonnegative integer that fits int64. */
function optionalCost(
  name: string,
  input: RawValue | undefined,
): bigint | null {
  if (input === undefined) return null;
  if (input.kind === "number" && intPattern.test(input.text)) {
    const value = BigInt(input.text);
    if (value >= 0n && value < 1n << 63n) return value;
  }
  throw new Error(`${name} must be a nonnegative int64`);
}

const assertionFields = compileFields({
  id: "string",
  tier: "raw",
  text: "string",
  passed: "bool",
  evidence: "raw",
  invalid: "raw",
  leaked_text: "raw",
  rejected_leak: "raw",
});
const assertionType = describeJsonObjectType([
  ["ID", "id", "string"],
  ["Text", "text", "string"],
  ["Passed", "passed", "bool"],
  ["Evidence", "evidence", "raw"],
]);
const claimFields = compileFields({
  text: "string",
  verified: "bool",
  evidence: "raw",
});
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
const feedbackFields = compileFields(
  Object.fromEntries(feedbackLists.map(([name]) => [name, "raw"])),
);
const feedbackType = describeJsonObjectType(
  feedbackLists.map(([name, , fieldName]) => [fieldName, name, "raw"] as const),
);
const digestPattern = /^[0-9a-f]{64}$/;

const artifactFieldMap = new Map<string, string>(
  [
    "file",
    "source",
    "path",
    "assertion_id",
    "present",
    "bytes",
    "sha256",
    "matches",
  ].map((k) => [simpleFoldKey(k), k]),
);
const bindingFieldMap = new Map<string, string>(
  [
    "rubric_sha256",
    "inputs_sha256",
    "case_sha256",
    "transcript_sha256",
    "bank_sha256",
  ].map((k) => [simpleFoldKey(k), k]),
);

function decodeInt64Node(node: StrictNode): number | bigint | null {
  if (node.kind !== "number" || !intPattern.test(node.text)) return null;
  const integer = BigInt(node.text);
  if (integer < -(1n << 63n) || integer >= 1n << 63n) return null;
  return integer >= BigInt(Number.MIN_SAFE_INTEGER) &&
    integer <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(integer)
    : integer;
}

function decodeArtifactsFromStrict(node: StrictNode): Artifact[] | null {
  if (node.kind !== "array") return null;
  const out: Artifact[] = [];
  for (let i = 0; i < node.items.length; i++) {
    const item = node.items[i]!;
    const art: Artifact = {
      file: "",
      source: "",
      path: "",
      assertion_id: "",
      present: null,
      bytes: 0,
      sha256: "",
      matches: null,
    };
    if (item.kind === "null") {
      out.push(art);
      continue;
    }
    if (item.kind !== "object") return null;
    for (let j = 0; j < item.entries.length; j++) {
      const [key, child] = item.entries[j]!;
      const name = artifactFieldMap.get(simpleFoldKey(key));
      if (name === undefined) return null;
      if (child.kind === "null") {
        if (name === "present") art.present = null;
        else if (name === "matches") art.matches = null;
        continue;
      }
      if (name === "present" || name === "matches") {
        if (child.kind !== "bool") return null;
        art[name] = child.value;
      } else if (name === "bytes") {
        const parsed = decodeInt64Node(child);
        if (parsed === null) return null;
        art.bytes = parsed;
      } else {
        if (child.kind !== "string") return null;
        art[name as "file" | "source" | "path" | "assertion_id" | "sha256"] =
          child.value;
      }
    }
    out.push(art);
  }
  return out;
}

function decodeBindingFromStrict(node: StrictNode): Binding | null {
  if (node.kind !== "object") return null;
  const binding: Binding = {
    rubric_sha256: "",
    inputs_sha256: "",
    case_sha256: "",
    transcript_sha256: "",
    bank_sha256: "",
  };
  for (let i = 0; i < node.entries.length; i++) {
    const [key, child] = node.entries[i]!;
    const name = bindingFieldMap.get(simpleFoldKey(key));
    if (name === undefined) return null;
    if (child.kind === "null") continue;
    if (child.kind !== "string") return null;
    binding[name as keyof Binding] = child.value;
  }
  return binding;
}

function strictNodeHasOverflow(root: StrictNode): boolean {
  const pending: StrictNode[] = [root];
  while (pending.length > 0) {
    const cur = pending.pop()!;
    if (cur.kind === "number") {
      if (!Number.isFinite(Number(cur.text))) return true;
    } else if (cur.kind === "array") {
      for (let i = 0; i < cur.items.length; i++) pending.push(cur.items[i]!);
    } else if (cur.kind === "object") {
      for (let i = 0; i < cur.entries.length; i++)
        pending.push(cur.entries[i]![1]);
    }
  }
  return false;
}

function isEmptyStrictEvidence(node: SpannedNode | undefined): boolean {
  if (node === undefined) return true;
  const s = node.strict;
  if (s.kind === "null") return true;
  if (s.kind === "string") return trimSpace(s.value) === "";
  if (s.kind === "number") return !Number.isFinite(Number(s.text));
  if (s.kind === "bool") return false;
  if (s.kind === "array")
    return s.items.length === 0 || strictNodeHasOverflow(s);
  return s.entries.length === 0 || strictNodeHasOverflow(s);
}

function isValidStrictCitationEvidence(node: SpannedNode | undefined): boolean {
  if (node === undefined) return false;
  const s = node.strict;
  if (s.kind === "string") return trimSpace(s.value) !== "";
  if (s.kind === "object") return s.entries.length > 0;
  return false;
}

function setOwnProperty<T>(
  target: Record<string, T>,
  key: string,
  value: T,
): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

function strictNodeToPlain(node: StrictNode, checkTopFold: boolean): unknown {
  if (node.kind === "null") return null;
  if (node.kind === "bool" || node.kind === "string") return node.value;
  if (node.kind === "number") return { text: node.text };
  if (node.kind === "array")
    return node.items.map((item) => strictNodeToPlain(item, false));
  const out: Record<string, unknown> = {};
  const seen = checkTopFold ? new Set<string>() : null;
  for (let i = 0; i < node.entries.length; i++) {
    const [key, val] = node.entries[i]!;
    if (seen !== null) {
      const folded = simpleFoldKey(key);
      if (seen.has(folded))
        throw new SyntaxError(
          `duplicate JSON property ${quoteDiagnostic(key)}`,
        );
      seen.add(folded);
    }
    setOwnProperty(out, key, strictNodeToPlain(val, false));
  }
  return out;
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
  deliveryVersion?: 1,
): Scorecard {
  let artifacts: Artifact[] = [];
  if (raw.artifacts !== undefined) {
    let decoded: Artifact[] | null = null;
    if (raw.artifacts instanceof SpannedNode) {
      decoded = decodeArtifactsFromStrict(raw.artifacts.strict);
    } else {
      try {
        decoded = strictJSON(raw.artifacts.bytes, "Artifact[]");
      } catch {
        // Every decoding failure is the same refusal.
      }
    }
    if (decoded === null) throw new Error("invalid artifact records");
    for (let i = 0; i < decoded.length; i++) {
      const a = decoded[i]!;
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
    }
    artifacts = decoded;
  }
  let observation: Binding | null = null;
  if (raw.observation !== undefined) {
    if (raw.observation instanceof SpannedNode) {
      observation = decodeBindingFromStrict(raw.observation.strict);
    } else {
      try {
        observation = strictJSON(raw.observation.bytes, "Binding");
      } catch {
        // Every decoding failure is the same refusal.
      }
    }
    if (observation === null) throw new Error("invalid observation binding");
    if (
      !digestPattern.test(observation.case_sha256) ||
      !digestPattern.test(observation.transcript_sha256) ||
      !digestPattern.test(observation.bank_sha256) ||
      !digestPattern.test(observation.inputs_sha256) ||
      !digestPattern.test(observation.rubric_sha256)
    )
      throw new Error("invalid observation digest");
  }

  const rawAssertions =
    decodeOptional("assertions", raw.assertions, (value) =>
      decodeList(value, assertionType, (child, path) =>
        decodeStruct(child, assertionFields, assertionType, path),
      ),
    ) ?? [];
  const assertions: ScorecardAssertion[] = [];
  for (let i = 0; i < rawAssertions.length; i++) {
    const a = rawAssertions[i]!;
    const evNode = a.evidence as SpannedNode | undefined;
    if (
      trimSpace(a.id as string) === "" ||
      trimSpace(a.text as string) === "" ||
      !isValidStrictCitationEvidence(evNode) ||
      a.passed === null
    )
      throw new Error(
        `assertions[${i}] requires nonblank id, text, evidence, and explicit passed boolean`,
      );
    let tier: AssertionTier | undefined;
    if (a.tier !== undefined) {
      const tierNode = a.tier as SpannedNode;
      if (tierNode.strict.kind !== "string")
        throw new Error(`assertions[${i}].tier must be "must" or "should"`);
      const tierValue = tierNode.strict.value;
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
      const node = a[field] as SpannedNode | undefined;
      if (node === undefined) return undefined;
      if (node.strict.kind !== "string")
        throw new Error(`assertions[${i}].${field} must be a string`);
      const value = node.strict.value;
      return trimSpace(value) === "" ? undefined : value;
    };
    const invalid = nonblankText("invalid");
    const leakedText = nonblankText("leaked_text");
    const rejectedLeak = nonblankText("rejected_leak");
    assertions.push({
      id: a.id as string,
      ...(tier !== undefined && { tier }),
      text: a.text as string,
      passed:
        (deliveryVersion === 1 || invalid === undefined) &&
        (a.passed as boolean),
      ...(invalid !== undefined && { invalid }),
      ...(leakedText !== undefined && { leakedText }),
      ...(rejectedLeak !== undefined && { rejectedLeak }),
      ...(deliveryVersion === undefined &&
        invalid !== undefined &&
        leakedText !== undefined && { judgedPassed: a.passed as boolean }),
      evidence: evNode!.text,
    });
  }

  const rawClaims =
    decodeOptional("claims", raw.claims, (value) =>
      decodeList(value, claimType, (child, path) =>
        decodeStruct(child, claimFields, claimType, path),
      ),
    ) ?? [];
  const claims: ScorecardClaim[] = [];
  for (let i = 0; i < rawClaims.length; i++) {
    const c = rawClaims[i]!;
    const evNode = c.evidence as SpannedNode | undefined;
    if (
      trimSpace(c.text as string) === "" ||
      !isValidStrictCitationEvidence(evNode) ||
      c.verified === null
    )
      throw new Error(
        `claims[${i}] requires nonblank text, evidence, and explicit verified boolean`,
      );
    claims.push({
      text: c.text as string,
      verified: c.verified as boolean,
      evidence: evNode!.text,
    });
  }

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
        decodeOptional(name, lists[field] as SpannedNode | undefined, (value) =>
          decodeList(value, "string", (child, path) => {
            if (child.strict.kind === "null") return "";
            if (child.strict.kind !== "string")
              throw new TypeError(
                `json: cannot unmarshal ${child.strict.kind} into ${path} of type string`,
              );
            return child.strict.value;
          }),
        ) ?? [];
      for (let i = 0; i < entries.length; i++) {
        if (trimSpace(entries[i]!) === "")
          throw new Error(`${name}[${i}] must be a nonblank string`);
      }
      bankFeedback[property] = entries;
    }
  }

  const durationMs = optionalCost("duration_ms", raw.durationMs);
  const costTokens = optionalCost("tokens", raw.tokens);
  let configuration = "with_skill";
  if (raw.configuration !== undefined) {
    const value = asSpanned(raw.configuration);
    configuration = "";
    if (value.strict.kind === "string") configuration = value.strict.value;
    else if (value.strict.kind !== "null")
      throw new Error(
        `configuration: json: cannot unmarshal ${value.strict.kind} into Go value of type string`,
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
  for (let i = 0; i < want.length; i++) {
    const criterion = want[i]!;
    const score = raw.scores?.get(criterion);
    if (score === undefined) throw new Error(`scores.${criterion} missing`);
    // Judge the retained spelling: 4.0, 4e0 and "4" are not integers even
    // though they denote one.
    const scoreText = score.text;
    const value = /^-?[0-9]+$/.test(scoreText) ? BigInt(scoreText) : null;
    if (value === null || value < -(1n << 63n) || value >= 1n << 63n)
      throw new Error(`scores.${criterion} = ${scoreText}, want an integer`);
    if (value < 0n || value > 5n)
      throw new Error(`scores.${criterion} = ${value}, want 0 through 5`);
    scores[criterion] = Number(value);
  }
  const scoreCount = raw.scores?.size ?? 0;
  if (scoreCount !== want.length) {
    const names = [...(raw.scores?.keys() ?? [])];
    throw new Error(
      `scores has unknown criteria: ${sortBytes(
        names.filter((name) => !want.includes(name)),
      ).join(", ")}`,
    );
  }
  if (!Recommendations.includes(raw.recommendation))
    throw new Error(
      `recommendation ${quoteDiagnostic(raw.recommendation)} is not one of ${Recommendations.join(", ")}`,
    );
  if (trimSpace(raw.provider) === "") throw new Error("provider is empty");
  if (trimSpace(requestedModel) === "")
    throw new Error("requested_model is empty");
  if (trimSpace(raw.model) === "") throw new Error("model is empty");
  if (trimSpace(raw.asset) === "") throw new Error("asset is empty");
  if (trimSpace(raw.scenario) === "") throw new Error("scenario is empty");
  if (trimSpace(raw.highestRisk) === "")
    throw new Error("highest_risk is empty");
  if (trimSpace(raw.topFix) === "") throw new Error("top_fix is empty");

  let evidence: string;
  if (raw.evidence instanceof SpannedNode) {
    if (isEmptyStrictEvidence(raw.evidence))
      throw new Error("evidence is empty");
    evidence = raw.evidence.text;
  } else {
    evidence = raw.evidence?.text ?? "";
    if (emptyEvidence(evidence)) throw new Error("evidence is empty");
  }

  return {
    artifacts,
    observation,
    assertions,
    ...(deliveryVersion && { deliveryVersion }),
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

const rawScorecardCompiled = compileFields(rawScorecardFields);

const storedType =
  'struct { results.RawScorecard; RequestedModel string "json:\\"requested_model\\""; ReportedModel string "json:\\"reported_model\\"" }';
const storedScorecardCompiled = compileFields({
  ...rawScorecardFields,
  observed_usage: "raw",
  requested_model: "string",
  grader_model: "string",
  reported_model: "string",
  grading: "raw",
  delivery_version: "raw",
  rubric_check: "raw",
});

function decodeScorecardFromSpanned(
  root: SpannedNode,
  expectedType: string,
  path: string,
  compiled: CompiledFields,
) {
  const decoded = decodeStruct(root, compiled, expectedType, path);
  const retained = (name: string) => decoded[name] as SpannedNode | undefined;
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
    scores: (decoded.scores as Map<string, SpannedNode> | undefined) ?? null,
    evidence: retained("evidence"),
    highestRisk: text("highest_risk"),
    topFix: text("top_fix"),
    recommendation: text("recommendation"),
  };
  return { raw, retained, text };
}

/**
 * Decodes the RawScorecard properties from an already strictly parsed spanned
 * tree, avoiding redundant parsing on the provider-output hot path.
 */
export function decodeRawScorecardSpanned(
  bytes: Buffer,
  root: StrictNode,
  expectedType: string,
  path: string,
): RawScorecard {
  return decodeScorecardFromSpanned(
    new SpannedNode(bytes, root),
    expectedType,
    path,
    rawScorecardCompiled,
  ).raw;
}

// Only engine reason codes may enter a diagnostic. Never echo unknown keys
// or a malformed retained value, which may contain private grader text.
const rubricGapCodes = new Set([
  "missing_criterion",
  "invalid_criterion",
  "invalid_basis",
  "invalid_reason",
  "invalid_observation",
  "invalid_rules",
  "unresolved",
  "observation_source",
  "observation_scope",
  "observation_quote",
  "missing_rubric",
  "missing_bank",
  "missing_guidance",
  "rule_source",
  "rule_quote",
  "reader_unavailable",
  "reader_contradiction",
  "reader_unread",
  "reader_partial",
]);

function requireRubric(condition: unknown): asserts condition {
  if (!condition) throw new Error("invalid rubric_check");
}

function rubricObject(
  value: JSONValue | undefined,
  allowed: readonly string[],
) {
  requireRubric(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      !isJSONNumber(value) &&
      Object.keys(value).every((key) => allowed.includes(key)),
  );
  return value;
}

function decodeRubricUnit(
  value: Record<string, JSONValue>,
  supported: string[],
) {
  const { unit, reads, gaps } = value;
  requireRubric(
    typeof unit === "string" &&
      (unit === "scenario" || /^chunk-(?!0+$)\d{2,16}$/.test(unit)),
  );
  requireRubric(reads === "observed" || reads === "unobserved");
  requireRubric(Array.isArray(gaps));
  const covered = new Set(supported);
  const seen = new Set<string>();
  const decoded = gaps.map((gap) => {
    const { criterion, code, source } = rubricObject(gap, [
      "criterion",
      "code",
      "source",
    ]);
    requireRubric(typeof code === "string");
    requireRubric(
      source === undefined ||
        (/^(?:observation|rule|reader)_/.test(code) && isGapSource(source)),
    );
    if (criterion === null) requireRubric(code === "unknown_criterion");
    else {
      requireRubric(
        typeof criterion === "string" && Criteria.includes(criterion),
      );
      requireRubric(!supported.includes(criterion) && rubricGapCodes.has(code));
      covered.add(criterion);
    }
    const key = `${criterion}:${code}`;
    requireRubric(!seen.has(key));
    seen.add(key);
    return source === undefined
      ? { criterion, code }
      : { criterion, code, source };
  });
  requireRubric(covered.size === Criteria.length);
  return { unit, reads, gaps: decoded } as const;
}

/** Decode the engine-owned assessment independently of the surrounding card format. */
export function decodeRubricCheck(bytes: Uint8Array): RubricCheck {
  let parsed: JSONValue;
  try {
    parsed = parseStrict(bytes);
  } catch {
    // The parser's diagnostics quote the offending key or character.
    throw new Error("invalid rubric_check");
  }
  const value = rubricObject(parsed, [
    "version",
    "unit",
    "reads",
    "records",
    "gaps",
    "chunks",
    "chunk_count",
  ]);
  if (!isJSONNumber(value.version) || value.version.text !== "1")
    throw new Error("unsupported rubric_check version");
  if ("chunks" in value) {
    const { chunks, chunk_count } = rubricObject(value, [
      "version",
      "chunks",
      "chunk_count",
    ]);
    requireRubric(
      Array.isArray(chunks) &&
        chunks.length > 0 &&
        isJSONNumber(chunk_count) &&
        chunk_count.text === String(chunks.length),
    );
    const summaries = chunks.map((chunk, index) => {
      const summary = rubricObject(chunk, [
        "unit",
        "reads",
        "gaps",
        "supported",
      ]);
      requireRubric(summary.unit === rubricChunkName(index + 1, chunks.length));
      requireRubric(Array.isArray(summary.supported));
      const supported = summary.supported.filter(
        (name): name is string =>
          typeof name === "string" && Criteria.includes(name),
      );
      requireRubric(new Set(supported).size === summary.supported.length);
      return { ...decodeRubricUnit(summary, supported), supported };
    });
    return { version: 1, chunk_count: chunks.length, chunks: summaries };
  }
  requireRubric(!("chunk_count" in value));
  const raw = rubricObject(value.records, Criteria);
  const { records, gaps } = validateCriterionEvidence(raw);
  requireRubric(gaps.every((gap) => gap.code === "missing_criterion"));
  return {
    version: 1,
    ...decodeRubricUnit(value, Object.keys(records)),
    records,
  };
}

function decodeUsage(input: SpannedNode): unknown {
  const strict = input.strict;
  if (strict.kind !== "object")
    throw new Error("observed_usage must be an object");
  const out: Record<string, Record<string, bigint | null>> = {};
  const source = input.source;
  for (let i = 0; i < strict.entries.length; i++) {
    const [role, roleNode] = strict.entries[i]!;
    const path = `observed_usage[${quoteDiagnostic(role)}]`;
    if (roleNode.kind !== "object")
      throw new Error(`${path} must be an object`);
    const counts: Record<string, bigint | null> = {};
    for (let j = 0; j < roleNode.entries.length; j++) {
      const [key, countNode] = roleNode.entries[j]!;
      setOwnProperty(
        counts,
        key,
        optionalCost(
          `${path}[${quoteDiagnostic(key)}]`,
          new SpannedNode(source, countNode),
        ),
      );
    }
    setOwnProperty(out, role, counts);
  }
  return out;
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
  let decoded: ReturnType<typeof decodeScorecardFromSpanned>;
  try {
    const parsed = parseStrictSpanned(data, {
      foldCase: true,
      privateMember: "rubric_check",
    });
    decoded = decodeScorecardFromSpanned(
      new SpannedNode(parsed.bytes, parsed.root),
      storedType,
      "",
      storedScorecardCompiled,
    );
  } catch (cause) {
    throw new Error(`invalid JSON: ${(cause as Error).message}`, { cause });
  }
  // A retained card names its evaluator model reported_model. A model property
  // is still decoded, so its type error counts, and is then ignored.
  const raw: RawScorecard = {
    ...decoded.raw,
    model: decoded.text("reported_model"),
  };
  const version = decoded.retained("delivery_version");
  if (version !== undefined && version.text !== "1")
    throw new Error("unsupported delivery_version");
  const card = validateScorecard(
    raw,
    provider,
    decoded.text("requested_model"),
    kindForAsset(raw.asset),
    version === undefined ? undefined : 1,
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
  const check = decoded.retained("rubric_check");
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
      : validateScorecardGrading(strictNodeToPlain(grading.strict, true));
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
    ...(check !== undefined && { rubricCheck: decodeRubricCheck(check.bytes) }),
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
