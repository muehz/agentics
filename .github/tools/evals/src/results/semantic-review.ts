import { digest } from "../evidence/validate.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { parseStrict } from "../encoding/json-read.ts";
import { quoteDiagnostic, simpleFoldKey, trimSpace } from "../encoding/text.ts";
import { children, nodeAt, skipSpace, type JsonNode } from "./json-nodes.ts";
import type { Scorecard } from "./scorecard.ts";

/** Records review agreement with one assertion grade. */
export interface SemanticReviewAssertion {
  id: string;
  passed: boolean | null;
  reason: string;
}

/** Attests an independent review; attribution is not authentication. */
export interface SemanticReview {
  version: number | bigint;
  scorecardSha256: string;
  graderPromptSha256: string;
  graderStdoutSha256: string;
  reviewer: string;
  reviewerKind: string;
  independent: boolean | null;
  decision: string;
  summary: string;
  assertions: SemanticReviewAssertion[] | null;
}

/**
 * Describes how one field decodes. `bool` accepts null and defaults to null,
 * `raw` keeps its exact source text and defaults to empty, and `list` is a
 * nullable array of records.
 */
export type ReceiptKind =
  "string" | "int" | "bool" | "raw" | { list: ReceiptStruct };

/** Describes a record's type name and its fields as [JSON name, property, kind]. */
export interface ReceiptStruct {
  type: string;
  fields: readonly (readonly [
    json: string,
    property: string,
    kind: ReceiptKind,
  ])[];
}

const assertionStruct: ReceiptStruct = {
  type: "results.SemanticReviewAssertion",
  fields: [
    ["id", "id", "string"],
    ["passed", "passed", "bool"],
    ["reason", "reason", "string"],
  ],
};

const reviewStruct: ReceiptStruct = {
  type: "results.SemanticReview",
  fields: [
    ["version", "version", "int"],
    ["scorecard_sha256", "scorecardSha256", "string"],
    ["grader_prompt_sha256", "graderPromptSha256", "string"],
    ["grader_stdout_sha256", "graderStdoutSha256", "string"],
    ["reviewer", "reviewer", "string"],
    ["reviewer_kind", "reviewerKind", "string"],
    ["independent", "independent", "bool"],
    ["decision", "decision", "string"],
    ["summary", "summary", "string"],
    ["assertions", "assertions", { list: assertionStruct }],
  ],
};

function zero(struct: ReceiptStruct): Record<string, unknown> {
  return Object.fromEntries(
    struct.fields.map(([, property, kind]) => [
      property,
      kind === "string" || kind === "raw" ? "" : kind === "int" ? 0 : null,
    ]),
  );
}

function mismatch(
  what: string,
  type: string,
  path: readonly string[],
  root: string,
): TypeError {
  if (path.length === 0)
    return new TypeError(
      `json: cannot unmarshal ${what} into Go value of type ${type}`,
    );
  // An element of a list has no field name, so omit the struct-field label.
  const label = /^\d+$/.test(path.at(-1)!) ? "" : "Go struct field ";
  return new TypeError(
    `json: cannot unmarshal ${what} into ${label}${root}.${path.join(".")} of type ${type}`,
  );
}

function decodeStruct(
  bytes: Uint8Array,
  node: JsonNode,
  struct: ReceiptStruct,
  path: readonly string[],
  root: string,
): Record<string, unknown> {
  const result = zero(struct);
  if (node.kind === "null") return result;
  if (node.kind !== "object")
    throw mismatch(node.kind, struct.type, path, root);
  for (const { key, value } of children(bytes, node)) {
    const field =
      struct.fields.find(([name]) => name === key) ??
      struct.fields.find(
        ([name]) => simpleFoldKey(name) === simpleFoldKey(key),
      );
    if (!field) throw new Error(`json: unknown field ${quoteDiagnostic(key)}`);
    const [, property, kind] = field;
    const where = [...path, key];
    const slice = bytes.subarray(value.start, value.end);
    if (kind === "raw") result[property] = decodeByteString(slice);
    else if (value.kind === "null") {
      if (kind !== "string" && kind !== "int") result[property] = null;
    } else if (kind === "string") {
      if (value.kind !== "string")
        throw mismatch(value.kind, "string", where, root);
      result[property] = parseStrict(slice) as string;
    } else if (kind === "bool") {
      if (value.kind !== "bool")
        throw mismatch(value.kind, "bool", where, root);
      result[property] = slice[0] === 0x74;
    } else if (kind === "int") {
      if (value.kind !== "number")
        throw mismatch(value.kind, "int", where, root);
      const text = decodeByteString(slice);
      const integer = /^-?(?:0|[1-9][0-9]*)$/.test(text) ? BigInt(text) : null;
      if (integer === null || integer < -(1n << 63n) || integer >= 1n << 63n)
        throw mismatch(`number ${text}`, "int", where, root);
      result[property] =
        integer >= BigInt(Number.MIN_SAFE_INTEGER) &&
        integer <= BigInt(Number.MAX_SAFE_INTEGER)
          ? Number(integer)
          : integer;
    } else {
      if (value.kind !== "array")
        throw mismatch(value.kind, `[]${kind.list.type}`, where, root);
      result[property] = children(bytes, value).map((element, index) =>
        decodeStruct(
          bytes,
          element.value,
          kind.list,
          [...where, String(index)],
          root,
        ),
      );
    }
  }
  return result;
}

/**
 * Decodes retained receipt bytes. It rejects duplicate and unknown properties
 * and trailing values. A type mismatch names the field, and the first error in
 * source order wins. The caller prefixes its own context.
 */
export function decodeReceipt<T>(data: Uint8Array, struct: ReceiptStruct): T {
  parseStrict(data);
  return decodeStruct(
    data,
    nodeAt(data, skipSpace(data, 0)),
    struct,
    [],
    struct.type.slice(struct.type.indexOf(".") + 1),
  ) as T;
}

/** Checks receipt syntax and its binding to the original card before retained inputs are loaded. */
export function decodeSemanticReview(
  data: Uint8Array,
  cardBytes: Uint8Array,
): SemanticReview {
  let review: SemanticReview;
  try {
    review = decodeReceipt<SemanticReview>(data, reviewStruct);
  } catch (cause) {
    throw new Error(`semantic review JSON: ${(cause as Error).message}`, {
      cause,
    });
  }
  if (review.version !== 1)
    throw new Error("semantic review version must be 1");
  if (review.scorecardSha256 !== digest(cardBytes))
    throw new Error("semantic review scorecard digest mismatch");
  return review;
}

/** Checks one exact retained grading input; the label names which one. */
export function validateSemanticReviewSource(
  review: SemanticReview,
  label: string,
  data: Uint8Array,
): void {
  const expected =
    label === "grader stdout"
      ? review.graderStdoutSha256
      : review.graderPromptSha256;
  if (expected !== digest(data))
    throw new Error(`semantic review ${label} digest mismatch`);
}

/** Checks attribution, decision, and assertion agreement. */
export function validateSemanticReviewContents(
  review: SemanticReview,
  card: Scorecard,
): void {
  if (
    trimSpace(review.reviewer) === "" ||
    (review.reviewerKind !== "human" && review.reviewerKind !== "model")
  )
    throw new Error("semantic review reviewer attribution invalid");
  if (review.independent !== true)
    throw new Error("semantic review independent attestation required");
  if (trimSpace(review.summary) === "")
    throw new Error("semantic review summary required");
  if (
    review.decision !== "accepted" &&
    review.decision !== "rejected" &&
    review.decision !== "unresolved"
  )
    throw new Error("semantic review decision invalid");
  const assertions = review.assertions ?? [];
  if (assertions.length !== card.assertions.length)
    throw new Error("semantic review assertion inventory mismatch");
  const expected = new Map<string, boolean>();
  const seen = new Set<string>();
  for (const assertion of card.assertions)
    expected.set(assertion.id, assertion.passed);
  for (const assertion of assertions) {
    const expectedPassed = expected.get(assertion.id);
    if (expectedPassed === undefined || seen.has(assertion.id))
      throw new Error(
        `semantic review assertion ID invalid or duplicate: ${quoteDiagnostic(assertion.id)}`,
      );
    seen.add(assertion.id);
    if (assertion.passed === null || trimSpace(assertion.reason) === "")
      throw new Error(
        `semantic review assertion ${quoteDiagnostic(assertion.id)} requires passed and reason`,
      );
    if (review.decision === "accepted" && assertion.passed !== expectedPassed)
      throw new Error(
        `semantic review assertion ${quoteDiagnostic(assertion.id)} disagrees with scorecard`,
      );
  }
}

/** Validates a receipt against the exact retained grading inputs. */
export function validateSemanticReview(
  data: Uint8Array,
  cardBytes: Uint8Array,
  prompt: Uint8Array,
  stdout: Uint8Array,
  card: Scorecard,
): SemanticReview {
  const review = decodeSemanticReview(data, cardBytes);
  validateSemanticReviewSource(review, "grader prompt", prompt);
  validateSemanticReviewSource(review, "grader stdout", stdout);
  validateSemanticReviewContents(review, card);
  return review;
}
