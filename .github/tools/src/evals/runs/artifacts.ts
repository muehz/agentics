import { isNotExist } from "../platform/fs-error.ts";
import {
  entriesInSourceOrder,
  isJSONNumber,
  parseStrict,
  type JSONValue,
} from "../encoding/json-read.ts";
import { fields, int64, marshal, sortedMap } from "../encoding/json-write.ts";
import {
  compareBytes,
  quoteDiagnostic,
  simpleFoldKey,
} from "../encoding/text.ts";
import {
  artifactStageName,
  preflightArtifacts,
  validateArtifactRecords,
  validateDeclarations,
} from "../evidence/artifacts.ts";
import {
  toWire,
  type Artifact,
  type ArtifactDeclaration,
  type Case,
} from "../evidence/bindings.ts";
import { digest } from "../evidence/validate.ts";
import { artifactClaimError } from "../results/artifacts.ts";
import type { Scorecard } from "../results/scorecard.ts";
import { openRoot, type Root } from "../storage/root.ts";
import { MaxEvidenceBytes, readInputBounded } from "./reader.ts";

/** Retains declarations, source bytes, and output capture proofs beside a card. */
export interface CycleArtifactEvidence {
  declarations: ArtifactDeclaration[] | null;
  /** Source bytes by supplied file name. An unset map is null. */
  inputs: ReadonlyMap<string, Uint8Array> | null;
  proofs: CycleArtifactProof[] | null;
}

/** Binds one declared output to its retained capture and original source. */
export interface CycleArtifactProof {
  declaration: ArtifactDeclaration;
  source_sha256: string;
  raw_output_sha256: string;
  file: string;
  present: boolean;
  bytes: number | bigint;
  sha256: string;
}

/** Names the provider capture proof file. */
export function cycleArtifactEvidenceName(provider: string): string {
  return `${provider}.artifact-inputs.json`;
}

/**
 * Writes capture evidence in wire field order. Absent lists and maps encode
 * as null, and each input uses standard padded base64.
 */
export function marshalCycleArtifactEvidence(
  evidence: CycleArtifactEvidence,
): string {
  const declaration = (d: ArtifactDeclaration) =>
    toWire("ArtifactDeclaration", d);
  return marshal(
    fields([
      ["declarations", evidence.declarations?.map(declaration) ?? null],
      [
        "inputs",
        evidence.inputs === null
          ? null
          : sortedMap(
              Object.fromEntries(
                [...evidence.inputs].map(([name, bytes]) => [
                  name,
                  Buffer.from(bytes).toString("base64"),
                ]),
              ),
            ),
      ],
      [
        "proofs",
        evidence.proofs?.map((p) =>
          fields([
            ["declaration", declaration(p.declaration)],
            ["source_sha256", p.source_sha256],
            ["raw_output_sha256", p.raw_output_sha256],
            ["file", p.file],
            ["present", p.present],
            ["bytes", typeof p.bytes === "bigint" ? int64(p.bytes) : p.bytes],
            ["sha256", p.sha256],
          ]),
        ) ?? null,
      ],
    ]),
  );
}

type Schema =
  | "string"
  | "int"
  | "bool"
  | "bytes"
  | { element: Schema }
  | { map: Schema }
  | { name: string; fields: Record<string, Schema> };

const declarationSchema: Schema = {
  name: "evidence.ArtifactDeclaration",
  fields: {
    turn: "int",
    source: "string",
    path: "string",
    assertion_id: "string",
  },
};
const proofSchema: Schema = {
  name: "runs.CycleArtifactProof",
  fields: {
    declaration: declarationSchema,
    source_sha256: "string",
    raw_output_sha256: "string",
    file: "string",
    present: "bool",
    bytes: "int",
    sha256: "string",
  },
};
const evidenceSchema: Schema = {
  name: "runs.CycleArtifactEvidence",
  fields: {
    declarations: { element: declarationSchema },
    inputs: { map: "bytes" },
    proofs: { element: proofSchema },
  },
};

function typeName(schema: Schema): string {
  if (schema === "bytes") return "[]uint8";
  if (typeof schema === "string") return schema;
  if ("element" in schema) return `[]${typeName(schema.element)}`;
  if ("map" in schema) return `map[string]${typeName(schema.map)}`;
  return schema.name;
}

const kindOf = (value: JSONValue, numeric = false): string =>
  isJSONNumber(value)
    ? "number" + (numeric ? " " + value.text : "")
    : Array.isArray(value)
      ? "array"
      : typeof value === "boolean"
        ? "bool"
        : value === null
          ? "null"
          : typeof value;

const BASE64_VALID = (() => {
  const table = new Uint8Array(256);
  for (let i = 65; i <= 90; i++) table[i] = 1; // A-Z
  for (let i = 97; i <= 122; i++) table[i] = 1; // a-z
  for (let i = 48; i <= 57; i++) table[i] = 1; // 0-9
  table[43] = 1; // +
  table[47] = 1; // /
  return table;
})();

// Standard padded base64 ignores CR/LF, accepts nonzero padding bits, and
// reports a corrupt offset in input bytes; Buffer.from alone accepts bad input.
function decodeBase64(text: string): Buffer {
  const len = text.length;
  let position = 0;
  const corrupt = (offset: number): never => {
    throw new Error(`illegal base64 data at input byte ${offset}`);
  };
  while (position < len) {
    for (let j = 0; j < 4; j++) {
      if (position === len) {
        if (j === 0) return Buffer.from(text, "base64");
        corrupt(position - j);
      }
      const code = text.charCodeAt(position++);
      if (code < 128 && BASE64_VALID[code] === 1) continue;
      if (code === 10 || code === 13) {
        j--;
        continue;
      }
      if (code !== 61 || j < 2) corrupt(position - 1);
      if (j === 2) {
        while (
          position < len &&
          (text.charCodeAt(position) === 10 || text.charCodeAt(position) === 13)
        )
          position++;
        if (position === len) corrupt(len);
        if (text.charCodeAt(position) !== 61) corrupt(position - 1);
        position++;
      }
      while (
        position < len &&
        (text.charCodeAt(position) === 10 || text.charCodeAt(position) === 13)
      )
        position++;
      if (position < len) corrupt(position);
      return Buffer.from(text, "base64");
    }
  }
  return Buffer.from(text, "base64");
}

// Visits members in source order and stops at the first error, so a later
// unknown field cannot hide an earlier type error.
function decode(
  value: JSONValue,
  schema: Schema,
  path: readonly string[] = [],
): unknown {
  const mismatch = (numeric = false, cause?: Error): never => {
    const pointer = path
      .map((key) => key.replaceAll("~", "~0").replaceAll("/", "~1"))
      .join(".");
    const location = path.length
      ? `${/^\d+$/.test(path.at(-1)!) ? "" : "Go struct field "}CycleArtifactEvidence.${pointer}`
      : "Go value";
    throw new TypeError(
      `json: cannot unmarshal ${kindOf(value, numeric)} into ${location} of type ${typeName(schema)}${cause ? `: ${cause.message}` : ""}`,
    );
  };
  if (value === null) {
    if (schema === "bytes") return Buffer.alloc(0);
    if (schema === "string") return "";
    if (schema === "int") return 0;
    if (schema === "bool") return false;
    if ("map" in schema || "element" in schema) return null;
    return decodeStruct(null, schema, path);
  }
  if (schema === "string")
    return typeof value === "string" ? value : mismatch();
  if (schema === "bool") return typeof value === "boolean" ? value : mismatch();
  if (schema === "int") {
    if (!isJSONNumber(value)) return mismatch();
    if (!/^-?(?:0|[1-9][0-9]*)$/.test(value.text)) return mismatch(true);
    const integer = BigInt(value.text);
    if (integer < -(1n << 63n) || integer >= 1n << 63n) return mismatch(true);
    return integer >= BigInt(Number.MIN_SAFE_INTEGER) &&
      integer <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(integer)
      : integer;
  }
  if (schema === "bytes") {
    if (typeof value === "string") {
      try {
        return decodeBase64(value);
      } catch (cause) {
        return mismatch(false, cause as Error);
      }
    }
    if (!Array.isArray(value)) return mismatch();
    const data = Buffer.alloc(value.length);
    let failure: Error | undefined;
    for (const [index, element] of value.entries()) {
      if (element === null) continue;
      if (
        isJSONNumber(element) &&
        /^\d+$/.test(element.text) &&
        Number(element.text) <= 255
      )
        data[index] = Number(element.text);
      else
        failure ??= new TypeError(
          `json: cannot unmarshal ${kindOf(element, true)} into CycleArtifactEvidence.${[...path, String(index)].join(".")} of type uint8`,
        );
    }
    if (failure) throw failure;
    return data;
  }
  if ("element" in schema) {
    if (!Array.isArray(value)) return mismatch();
    return value.map((child, index) =>
      decode(child, schema.element, [...path, String(index)]),
    );
  }
  if ("map" in schema) {
    if (
      typeof value !== "object" ||
      Array.isArray(value) ||
      isJSONNumber(value)
    )
      return mismatch();
    const result = new Map<string, unknown>();
    for (const [key, child] of entriesInSourceOrder(value))
      result.set(key, decode(child, schema.map, [...path, key]));
    return result;
  }
  return decodeStruct(value, schema, path);
}

type StructSchema = Extract<Schema, { name: string }>;
const structFieldMaps = new WeakMap<
  StructSchema,
  ReadonlyMap<string, string>
>();

function foldedFieldMap(schema: StructSchema): ReadonlyMap<string, string> {
  let map = structFieldMaps.get(schema);
  if (map !== undefined) return map;
  const built = new Map<string, string>();
  for (const key of Object.keys(schema.fields))
    built.set(simpleFoldKey(key), key);
  structFieldMaps.set(schema, built);
  return built;
}

function decodeStruct(
  value: JSONValue | null,
  schema: StructSchema,
  path: readonly string[],
): unknown {
  const result: Record<string, unknown> = {};
  for (const [name, child] of Object.entries(schema.fields))
    result[name] =
      child === "string"
        ? ""
        : child === "int"
          ? 0
          : child === "bool"
            ? false
            : typeof child === "object" && "name" in child
              ? decodeStruct(null, child, [...path, name])
              : null;
  if (value === null) return result;
  if (
    typeof value !== "object" ||
    Array.isArray(value) ||
    isJSONNumber(value)
  ) {
    const pointer = path.join(".");
    throw new TypeError(
      `json: cannot unmarshal ${kindOf(value)} into ${
        path.length
          ? `${/^\d+$/.test(path.at(-1)!) ? "" : "Go struct field "}CycleArtifactEvidence.${pointer}`
          : "Go value"
      } of type ${schema.name}`,
    );
  }
  const folded = foldedFieldMap(schema);
  for (const [key, child] of entriesInSourceOrder(value)) {
    const name = Object.hasOwn(schema.fields, key)
      ? key
      : folded.get(simpleFoldKey(key));
    if (name === undefined)
      throw new Error(`json: unknown field ${quoteDiagnostic(key)}`);
    result[name] = decode(child, schema.fields[name]!, [...path, key]);
  }
  return result;
}

/**
 * Decodes capture evidence the way the strict evidence reader does: duplicate
 * and unknown properties are refused and the first type error names its
 * field. The caller prefixes its own context.
 */
export function parseCycleArtifactEvidence(
  data: Uint8Array,
): CycleArtifactEvidence {
  return decode(
    parseStrict(data),
    evidenceSchema,
  ) as unknown as CycleArtifactEvidence;
}

/**
 * Lends a root to `use`. A directory name is opened and closed around the
 * call. A root the caller owns is left open.
 */
export async function withStoredRoot<T>(
  root: Root | string,
  use: (root: Root) => Promise<T>,
): Promise<T> {
  if (typeof root !== "string") return use(root);
  const opened = await openRoot(root);
  try {
    return await use(opened);
  } finally {
    await opened.close();
  }
}

const sameDeclaration = (a: ArtifactDeclaration, b: ArtifactDeclaration) =>
  BigInt(a.turn) === BigInt(b.turn) &&
  a.source === b.source &&
  a.path === b.path &&
  a.assertion_id === b.assertion_id;

/**
 * Re-proves retained capture evidence without the original workspace. A card
 * without artifact records passes only when no capture file exists, so a
 * missing public inventory cannot erase retained evidence. Return the verified
 * source digests for comparison with the same attempt's staging receipts.
 */
export async function validateStoredCycleArtifactsRoot(
  root: Root | string,
  card: Scorecard,
): Promise<ReadonlyMap<string, string>> {
  return withStoredRoot(root, (r) => validateCaptured(r, card));
}

async function validateCaptured(
  root: Root,
  card: Scorecard,
): Promise<ReadonlyMap<string, string>> {
  let data: Buffer;
  try {
    data = await readInputBounded(
      root,
      cycleArtifactEvidenceName(card.provider),
      MaxEvidenceBytes,
    );
  } catch (cause) {
    if (isNotExist(cause) && card.artifacts.length === 0) return new Map();
    throw new Error(
      `artifact records without retained artifact inputs: ${(cause as Error).message}`,
      { cause },
    );
  }
  let evidence: CycleArtifactEvidence;
  try {
    evidence = parseCycleArtifactEvidence(data);
  } catch (cause) {
    throw new Error(
      `invalid cycle artifact evidence: ${(cause as Error).message}`,
      { cause },
    );
  }
  const declarations = evidence.declarations ?? [];
  const proofs = evidence.proofs ?? [];
  const inputs: ReadonlyMap<string, Uint8Array> = evidence.inputs ?? new Map();
  if (declarations.length !== card.artifacts.length)
    throw new Error("observation artifact declaration inventory mismatch");
  if (proofs.length !== declarations.length)
    throw new Error("observation artifact proof inventory mismatch");
  const c: Case = {
    version: 2,
    asset: "",
    scenario: "",
    bank_sha256: "",
    artifacts: declarations,
    turns: [""],
    files: [...inputs.keys()].sort(compareBytes),
    assertions: card.assertions.map((a) => ({ id: a.id, text: a.text })),
  };
  validateDeclarations(c);
  preflightArtifacts(c, inputs);
  const equality = (i: number, record: Artifact) => {
    const proof = proofs[i]!;
    // The record metadata check ran first, so both flags are set.
    const present = record.present === true;
    if (!sameDeclaration(proof.declaration, declarations[i]!))
      throw new Error("observation artifact proof declaration mismatch");
    if (
      proof.source_sha256 !==
      digest(inputs.get(record.source) ?? new Uint8Array())
    )
      throw new Error("observation artifact source digest mismatch");
    if (
      proof.file !== record.file ||
      proof.present !== present ||
      BigInt(proof.bytes) !== BigInt(record.bytes) ||
      proof.sha256 !== record.sha256
    )
      throw new Error("observation artifact proof binding mismatch");
    if (
      present
        ? !/^[0-9a-f]{64}$/.test(proof.raw_output_sha256)
        : proof.raw_output_sha256 !== ""
    )
      throw new Error("observation artifact raw output digest inconsistent");
    if (
      (record.matches === true) !==
      (present && proof.raw_output_sha256 === proof.source_sha256)
    )
      throw new Error("observation artifact equality mismatch");
  };
  await validateArtifactRecords(
    root,
    declarations,
    card.artifacts,
    inputs,
    (i) => artifactStageName(card.provider, i),
    { bytes: 0 },
    equality,
  );
  const failure = artifactClaimError(card, declarations, card.artifacts);
  if (failure) throw failure;
  return new Map(
    proofs.map((proof) => [proof.declaration.source, proof.source_sha256]),
  );
}
