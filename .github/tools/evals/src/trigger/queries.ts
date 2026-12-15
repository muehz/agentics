import {
  decodeValues,
  formatJsonSyntaxError,
} from "../evidence/json-stream.ts";
import type { JsonValue } from "../evidence/json-stream.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { quoteDiagnostic, simpleFoldKey } from "../encoding/text.ts";
import { trimSpace } from "../encoding/text-fields.ts";
import { openPacketFile } from "../packet/root.ts";
import type { Root } from "../storage/root.ts";

/** One expected routing decision; `shouldTrigger` is null when the bank omits it. */
export interface Query {
  id: string;
  query: string;
  shouldTrigger: boolean | null;
  split: string;
}

/** A versioned trigger query bank. `version` is an int64. */
export interface QuerySet {
  version: bigint;
  queries: Query[];
}

const queryIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const inputLimit = 2 * 1024 * 1024;

const setFields = ["version", "queries"] as const;
const queryFields = ["id", "query", "should_trigger", "split"] as const;

const kindName = (value: JsonValue): string =>
  value.kind === "boolean" ? "bool" : value.kind;

// Type errors use the input keys and indices in the path to the
// value, "Go struct field" is dropped when the path ends in an index, and a
// number that is not an integer names its text.
function mismatch(
  value: JsonValue,
  path: readonly string[],
  expectedType: string,
  numberText = false,
): never {
  const kind =
    kindName(value) +
    (numberText && value.kind === "number" ? ` ${value.raw}` : "");
  const location = path.length
    ? `${/^\d+$/.test(path.at(-1)!) ? "" : "Go struct field "}QuerySet.${path.join(".")}`
    : "Go value";
  throw new TypeError(
    `json: cannot unmarshal ${kind} into ${location} of type ${expectedType}`,
  );
}

/** Resolves a document key to its destination field. */
function fieldFor<const F extends readonly string[]>(
  fields: F,
  key: string,
): F[number] {
  const field =
    fields.find((name) => name === key) ??
    fields.find((name) => simpleFoldKey(name) === simpleFoldKey(key));
  if (field === undefined)
    throw new Error(`json: unknown field ${quoteDiagnostic(key)}`);
  return field;
}

function decodeString(
  value: JsonValue,
  path: string[],
  previous: string,
): string {
  if (value.kind === "null") return previous;
  return value.kind === "string"
    ? (value.value as string)
    : mismatch(value, path, "string");
}

function decodeInt(value: JsonValue, path: string[], previous: bigint): bigint {
  if (value.kind === "null") return previous;
  if (value.kind !== "number") return mismatch(value, path, "int");
  if (!/^-?(?:0|[1-9][0-9]*)$/.test(value.raw))
    return mismatch(value, path, "int", true);
  const integer = BigInt(value.raw);
  if (integer < -(1n << 63n) || integer >= 1n << 63n)
    return mismatch(value, path, "int", true);
  return integer;
}

function decodeQuery(value: JsonValue, path: string[], query: Query): Query {
  if (value.kind === "null") return query;
  if (value.kind !== "object") return mismatch(value, path, "trigger.Query");
  for (const [key, child] of value.members!) {
    const field = fieldFor(queryFields, key);
    const at = [...path, key];
    if (field === "id") query.id = decodeString(child, at, query.id);
    else if (field === "query")
      query.query = decodeString(child, at, query.query);
    else if (field === "split")
      query.split = decodeString(child, at, query.split);
    else if (child.kind === "null") query.shouldTrigger = null;
    else if (child.kind === "boolean")
      query.shouldTrigger = child.value as boolean;
    else mismatch(child, at, "bool");
  }
  return query;
}

const zeroQuery = (): Query => ({
  id: "",
  query: "",
  shouldTrigger: null,
  split: "",
});

// Walks one decoded document the way encoding/json fills QuerySet: the first
// problem in document order wins, a repeated key overwrites or merges into
// what an earlier one stored, and null leaves a string or int alone.
function decodeSet(document: JsonValue): {
  version: bigint;
  queries: Query[] | null;
} {
  const set: { version: bigint; queries: Query[] | null } = {
    version: 0n,
    queries: null,
  };
  if (document.kind === "null") return set;
  if (document.kind !== "object")
    return mismatch(document, [], "trigger.QuerySet");
  for (const [key, child] of document.members!) {
    const field = fieldFor(setFields, key);
    if (field === "version") {
      set.version = decodeInt(child, [key], set.version);
      continue;
    }
    if (child.kind === "null") {
      set.queries = null;
      continue;
    }
    if (child.kind !== "array")
      return mismatch(child, [key], "[]trigger.Query");
    const elements = child.elements!;
    const previous = set.queries ?? [];
    set.queries = elements.map((element, index) =>
      decodeQuery(
        element,
        [key, String(index)],
        previous[index] ?? zeroQuery(),
      ),
    );
  }
  return set;
}

/** Validates a complete trigger bank without reading files. */
export function parseQueries(data: Uint8Array): QuerySet {
  const text = decodeByteString(data);
  const documents = decodeValues(text);
  let document: JsonValue;
  try {
    const first = documents.next();
    if (first.done) throw new Error("EOF");
    document = first.value;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `invalid trigger query JSON: ${formatJsonSyntaxError(text, message)}`,
    );
  }
  let decoded: ReturnType<typeof decodeSet>;
  try {
    decoded = decodeSet(document);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`invalid trigger query JSON: ${message}`);
  }
  let single: boolean;
  try {
    single = documents.next().done === true;
  } catch {
    single = false;
  }
  if (!single) throw new Error("trigger query JSON must contain one document");
  return validate({ version: decoded.version, queries: decoded.queries ?? [] });
}

function validate(set: QuerySet): QuerySet {
  if (set.version < 1n)
    throw new Error("trigger query version must be a positive integer");
  if (set.queries.length !== 20)
    throw new Error("trigger query set must contain 20 entries");
  const seen = new Set<string>();
  const counts: Record<string, number> = { development: 0, holdout: 0 };
  const positive: Record<string, number> = { development: 0, holdout: 0 };
  set.queries.forEach((q, index) => {
    const n = index + 1;
    if (!queryIdPattern.test(q.id) || seen.has(q.id))
      throw new Error(`trigger query ${n} has an invalid or duplicate ID`);
    seen.add(q.id);
    if (trimSpace(q.query) === "" || q.shouldTrigger === null)
      throw new Error(
        `trigger query ${n} requires query text and an explicit boolean should_trigger`,
      );
    if (q.split !== "development" && q.split !== "holdout")
      throw new Error(`trigger query ${n} has invalid split`);
    counts[q.split]!++;
    if (q.shouldTrigger) positive[q.split]!++;
  });
  if (
    counts.development !== 12 ||
    counts.holdout !== 8 ||
    positive.development! + positive.holdout! !== 10
  )
    throw new Error(
      "trigger queries require 12 development, 8 holdout, and 10 positive entries",
    );
  for (const split of ["development", "holdout"])
    if (positive[split] === 0 || positive[split] === counts[split])
      throw new Error("both trigger classes must appear in each split");
  return set;
}

/** Reads a regular root-relative input with a two-megabyte limit. */
export async function readFile(root: Root, rel: string): Promise<Buffer> {
  const file = await openPacketFile(root, rel);
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    // One byte past the limit proves the file is too large without reading it all.
    while (size < inputLimit + 1) {
      const buffer = Buffer.alloc(Math.min(64 * 1024, inputLimit + 1 - size));
      let bytesRead: number;
      try {
        ({ bytesRead } = await file.read(buffer, 0, buffer.length, null));
      } catch (cause) {
        throw new Error(
          `read ${rel}: ${cause instanceof Error ? cause.message : String(cause)}`,
          { cause },
        );
      }
      if (bytesRead === 0) break;
      chunks.push(buffer.subarray(0, bytesRead));
      size += bytesRead;
    }
    if (size > inputLimit)
      throw new Error(`${rel} exceeds trigger input limit`);
    return Buffer.concat(chunks, size);
  } finally {
    await file.close().catch(() => undefined);
  }
}
