import { createHash } from "node:crypto";
import {
  parseAssertionItem,
  parseAssertionTier,
  scanBank,
  type AssertionTier,
} from "../bank/structure.ts";
import { EVALS_DATA_DIR } from "../repo/eval-paths.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import {
  entriesInSourceOrder,
  isJSONNumber,
  parseStrict,
  type JSONValue,
} from "../encoding/json-read.ts";
import {
  quoteDiagnostic,
  simpleFoldKey,
  toLower,
  trimSpace,
} from "../encoding/text.ts";
import { portablePath } from "../storage/paths.ts";
import { validateDeclarations } from "./artifacts.ts";
import {
  ErrQuoteAbsent,
  type Artifact,
  type Binding,
  type Case,
  type Transcript,
} from "./bindings.ts";
import type { ActionIndex } from "./actions.ts";
import { todoLists } from "./todos.ts";

type StructSchema = { name: string; fields: Record<string, Schema> };
type Schema =
  | "string"
  | "int"
  | "int64"
  | "bool"
  | "raw"
  | { element: Schema }
  | StructSchema;

interface CompiledStruct {
  readonly fields: Record<string, Schema>;
  readonly entries: readonly (readonly [string, Schema])[];
  readonly folded: ReadonlyMap<string, string>;
}

const compiledStructs = new WeakMap<StructSchema, CompiledStruct>();

function compileStructSchema(schema: StructSchema): CompiledStruct {
  let compiled = compiledStructs.get(schema);
  if (compiled !== undefined) return compiled;
  const entries = Object.entries(schema.fields) as [string, Schema][];
  const folded = new Map<string, string>();
  for (const [key] of entries) folded.set(simpleFoldKey(key), key);
  compiled = { fields: schema.fields, entries, folded };
  compiledStructs.set(schema, compiled);
  return compiled;
}
const assertion: Schema = {
  name: "evidence.Assertion",
  fields: { id: "string", text: "string" },
};
const declaration: Schema = {
  name: "evidence.ArtifactDeclaration",
  fields: {
    turn: "int",
    source: "string",
    path: "string",
    assertion_id: "string",
  },
};
const artifact: Schema = {
  name: "evidence.Artifact",
  fields: {
    file: "string",
    source: "string",
    path: "string",
    assertion_id: "string",
    present: "bool",
    bytes: "int",
    sha256: "string",
    matches: "bool",
  },
};
const redaction: Schema = {
  name: "evidence.Redaction",
  fields: { name: "string", count: "int" },
};
const turn: Schema = {
  name: "evidence.Turn",
  fields: {
    artifacts: { element: artifact },
    user: "string",
    assistant: "string",
    raw_output: "string",
    duration_ms: "int64",
    redactions: { element: redaction },
  },
};
const caseSchema: Schema = {
  name: "evidence.Case",
  fields: {
    artifacts: { element: declaration },
    version: "int",
    asset: "string",
    scenario: "string",
    bank_sha256: "string",
    files: { element: "string" },
    turns: { element: "string" },
    assertions: { element: assertion },
  },
};
const transcriptSchema: Schema = {
  name: "evidence.Transcript",
  fields: {
    inputs_sha256: "string",
    version: "int",
    provider: "string",
    requested_model: "string",
    configuration: "string",
    asset: "string",
    scenario: "string",
    case_sha256: "string",
    bank_sha256: "string",
    turns: { element: turn },
  },
};
const citationSchema: Schema = {
  name: 'struct { Turn int "json:\\"turn\\""; Quote string "json:\\"quote\\""; Reason string "json:\\"reason\\""; Actions jsontext.Value "json:\\"actions,omitempty\\"" }',
  fields: { turn: "int", quote: "string", reason: "string", actions: "raw" },
};
const reference: Schema = {
  name: 'struct { Turn int "json:\\"turn\\""; Event int "json:\\"event\\"" }',
  fields: { turn: "int", event: "int" },
};

function typeName(schema: Schema): string {
  if (typeof schema === "string") return schema;
  return "element" in schema ? "[]" + typeName(schema.element) : schema.name;
}
function zero(schema: Schema): unknown {
  if (schema === "string") return "";
  if (schema === "int" || schema === "int64") return 0;
  if (schema === "raw") return undefined;
  if (typeof schema === "string" || "element" in schema) return null;
  return Object.fromEntries(
    Object.entries(schema.fields).map(([key, child]) => [key, zero(child)]),
  );
}
function typed(
  value: JSONValue,
  schema: Schema,
  path: string[] = [],
  owner = typeof schema === "object" &&
  "name" in schema &&
  schema.name.startsWith("evidence.")
    ? schema.name.slice(9)
    : "",
  previous: unknown = zero(schema),
): unknown {
  if (schema === "raw") return value;
  if (value === null)
    return schema === "bool" ||
      (typeof schema === "object" && "element" in schema)
      ? null
      : previous;
  const mismatch = (numeric = false): never => {
    const kind = isJSONNumber(value)
      ? "number" + (numeric ? " " + value.text : "")
      : Array.isArray(value)
        ? "array"
        : typeof value === "boolean"
          ? "bool"
          : typeof value;
    const pointer = path
      .map((key) => key.replaceAll("~", "~0").replaceAll("/", "~1"))
      .join(".");
    const location = path.length
      ? `${/^\d+$/.test(path.at(-1)!) ? "" : "Go struct field "}${owner}.${pointer}`
      : "Go value";
    throw new TypeError(
      `json: cannot unmarshal ${kind} into ${location} of type ${typeName(schema)}`,
    );
  };
  if (schema === "string")
    return typeof value === "string" ? value : mismatch();
  if (schema === "bool") return typeof value === "boolean" ? value : mismatch();
  if (schema === "int" || schema === "int64") {
    if (!isJSONNumber(value)) return mismatch();
    if (!/^-?(?:0|[1-9][0-9]*)$/.test(value.text)) return mismatch(true);
    const integer = BigInt(value.text);
    if (integer < -(1n << 63n) || integer >= 1n << 63n) return mismatch(true);
    return integer >= BigInt(Number.MIN_SAFE_INTEGER) &&
      integer <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(integer)
      : integer;
  }
  if ("element" in schema) {
    if (!Array.isArray(value)) return mismatch();
    return value.map((child, index) =>
      typed(child, schema.element, [...path, String(index)], owner),
    );
  }
  if (typeof value !== "object" || Array.isArray(value) || isJSONNumber(value))
    return mismatch();
  const result = previous as Record<string, unknown>;
  const compiled = compileStructSchema(schema);
  // Visit each member before the next, so a later unknown cannot hide a type error.
  for (const [key, child] of entriesInSourceOrder(value)) {
    const name = Object.hasOwn(compiled.fields, key)
      ? key
      : compiled.folded.get(simpleFoldKey(key));
    if (name === undefined)
      throw new Error(`json: unknown field ${quoteDiagnostic(key)}`);
    result[name] = typed(
      child,
      compiled.fields[name]!,
      [...path, key],
      owner,
      result[name],
    );
  }
  return result;
}

/** Returns the plain SHA-256 digest of retained bytes. */
export function digest(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

const bindingSchema: Schema = {
  name: "evidence.Binding",
  fields: {
    rubric_sha256: "string",
    inputs_sha256: "string",
    case_sha256: "string",
    transcript_sha256: "string",
    bank_sha256: "string",
  },
};

/**
 * Decodes the evidence wire shapes after the duplicate and complete-input guard.
 * Artifact lists and bindings accept JSON null and report field errors without
 * an owning type.
 */
export function strictJSON(data: Uint8Array, shape: "Case"): Case;
export function strictJSON(data: Uint8Array, shape: "Transcript"): Transcript;
export function strictJSON(
  data: Uint8Array,
  shape: "Artifact[]",
): Artifact[] | null;
export function strictJSON(data: Uint8Array, shape: "Binding"): Binding | null;
export function strictJSON(
  data: Uint8Array,
  shape: "Case" | "Transcript" | "Artifact[]" | "Binding",
): Case | Transcript | Artifact[] | Binding | null {
  const value = parseStrict(data);
  if (shape === "Artifact[]")
    return typed(value, { element: artifact }) as Artifact[] | null;
  if (shape === "Binding")
    return value === null
      ? null
      : (typed(value, bindingSchema, [], "") as Binding);
  return typed(value, shape === "Case" ? caseSchema : transcriptSchema) as
    Case | Transcript;
}
function wrap(prefix: string, cause: unknown): Error {
  return new Error(prefix + (cause as Error).message, { cause });
}
function safePath(path: string): boolean {
  try {
    portablePath(path);
    return true;
  } catch {
    return false;
  }
}

function isAsciiSpaceByte(b: number): boolean {
  return b === 0x20 || (b >= 0x09 && b <= 0x0d);
}

function trimBytes(bytes: Uint8Array): Uint8Array {
  let start = 0;
  let end = bytes.length;
  while (start < end && isAsciiSpaceByte(bytes[start]!)) start++;
  while (end > start && isAsciiSpaceByte(bytes[end - 1]!)) end--;
  if (start === end || (bytes[start]! < 0x80 && bytes[end - 1]! < 0x80)) {
    return bytes.subarray(start, end);
  }
  const slice = bytes.subarray(start, end);
  const text = Buffer.from(slice).toString(),
    trimmed = trimSpace(text);
  if (!trimmed) return bytes.subarray(0, 0);
  const leading = text.indexOf(trimmed);
  return slice.subarray(
    Buffer.byteLength(text.slice(0, leading)),
    slice.length - Buffer.byteLength(text.slice(leading + trimmed.length)),
  );
}

// Only the outer citation string uses Unmarshal's complete-input diagnostics.
// Keep its byte spelling so malformed UTF-8 is still diagnosed by the reader.
function citationBody(bytes: Uint8Array): Uint8Array {
  const body = trimBytes(bytes);
  if (body[0] !== 34) return body;
  let end = 1;
  for (; end < body.length; end++) {
    if (body[end] === 92) end++;
    else if (body[end] === 34) {
      end++;
      break;
    }
  }
  let text: string;
  try {
    text = typed(parseStrict(body.subarray(0, end)), "string") as string;
  } catch (cause) {
    if ((cause as Error).message === "unexpected EOF")
      throw new SyntaxError("unexpected end of JSON input");
    throw cause;
  }
  while (end < body.length) {
    const b = body[end]!;
    if (b === 9 || b === 10 || b === 13 || b === 32) end++;
    else break;
  }
  if (end < body.length) {
    const char = String.fromCodePoint(
      Buffer.from(body.subarray(end)).toString().codePointAt(0)!,
    );
    const invalid =
      char === "\ufffd" &&
      !Buffer.from(body.subarray(end, end + 3)).equals(Buffer.from(char));
    const quoted = invalid
      ? `\\x${body[end]!.toString(16).padStart(2, "0")}`
      : char === "'"
        ? "\\'"
        : char === '"'
          ? '"'
          : quoteDiagnostic(char).slice(1, -1);
    throw new SyntaxError(
      `invalid character '${quoted}' after top-level value`,
    );
  }
  return Buffer.from(text);
}

/** Validates an observation case against its bank and the caller's asset policy. */
export function decodeCase(
  data: Uint8Array,
  bank: Uint8Array,
  validAsset: ((asset: string) => boolean) | null,
): Case {
  let c: Case;
  try {
    c = strictJSON(data, "Case");
  } catch (cause) {
    throw wrap("observation case JSON: ", cause);
  }
  if (c.version !== 1 && c.version !== 2)
    throw new Error("observation case version must be 1 or 2");
  if (!safePath(c.asset) || !validAsset || !validAsset(c.asset))
    throw new Error("observation case asset is unsafe");
  if (!safePath(c.scenario) || c.scenario.includes("/"))
    throw new Error("observation case scenario is unsafe");
  if (c.bank_sha256 !== digest(bank))
    throw new Error("observation bank digest mismatch");
  if (!c.turns?.length || c.turns.length > 32)
    throw new Error("observation case requires 1..32 turns");
  for (const turn of c.turns)
    if (trimSpace(turn) === "") throw new Error("observation case blank turn");
  const files = new Set<string>();
  for (const file of c.files ?? []) {
    const key = toLower(file);
    if (
      !safePath(file) ||
      key === "prompt.md" ||
      ["_eval", EVALS_DATA_DIR, "evals", ".claude/evals"].some(
        (prefix) => key === prefix || key.startsWith(prefix + "/"),
      )
    )
      throw new Error(
        `observation case forbidden file ${quoteDiagnostic(file)}`,
      );
    if (files.has(key))
      throw new Error(
        `observation case duplicate file ${quoteDiagnostic(file)}`,
      );
    files.add(key);
  }
  const expected = bankAssertions(bank, c.scenario);
  if ((c.assertions?.length ?? 0) !== expected.size)
    throw new Error("observation assertion inventory mismatch");
  const seen = new Set<string>();
  for (const a of c.assertions ?? []) {
    if (seen.has(a.id))
      throw new Error(
        `observation duplicate assertion ${quoteDiagnostic(a.id)}`,
      );
    seen.add(a.id);
    if (expected.get(a.id) !== a.text)
      throw new Error(
        `observation assertion text mismatch for ${quoteDiagnostic(a.id)}`,
      );
  }
  validateDeclarations(c);
  return c;
}

/** Reads the required nonempty assertion inventory for a scenario. */
export function bankAssertions(
  bank: Uint8Array,
  scenario: string,
): Map<string, string> {
  const result = scenarioBankAssertions(bank, scenario, false);
  if (!result?.size)
    throw new Error("observation bank scenario assertions missing");
  return result;
}

/** Parsed bank assertion with its stripped text and resolved severity tier. */
export interface BankAssertionEntry {
  text: string;
  tier: AssertionTier;
  explicitTier: boolean;
}

/**
 * Extracts explicit assertion tiers from a scenario's parsed assertion entries.
 * Returns null when `entries` is null or declares no explicit tier tags so
 * legacy untagged banks omit `tier` on scorecards and default to `"must"`.
 */
export function bankAssertionTiers(
  entries: ReadonlyMap<string, BankAssertionEntry> | null,
): Map<string, AssertionTier> | null {
  if (entries === null) return null;
  let hasExplicit = false;
  for (const entry of entries.values()) {
    if (entry.explicitTier) {
      hasExplicit = true;
      break;
    }
  }
  if (!hasExplicit) return null;
  const tiers = new Map<string, AssertionTier>();
  for (const [id, entry] of entries) tiers.set(id, entry.tier);
  return tiers;
}

/** Reads unfenced assertions with resolved severity tiers, preserving absent versus explicitly empty inventories. */
export function scenarioBankAssertionEntries(
  bank: Uint8Array,
  scenario: string,
  perSubScenario: boolean,
): Map<string, BankAssertionEntry> | null {
  const result = new Map<string, BankAssertionEntry>();
  const sections = new Set<string>();
  let selected = false,
    assertions = false,
    found = false,
    declared = false,
    last = "";
  for (const line of scanBank(decodeByteString(bank), {
    carriageReturns: "crlf",
  })) {
    if (line.kind === "text" && line.fenced) {
      if (line.fenceOpened) last = "";
      continue;
    }
    if (line.kind === "section") {
      const section = trimSpace(line.name);
      if (sections.has(section))
        throw new Error(
          `observation duplicate bank section ${quoteDiagnostic(section)}`,
        );
      sections.add(section);
      selected = section === scenario;
      assertions = false;
      last = "";
      continue;
    }
    if (!selected) continue;
    if (line.kind === "sub" && perSubScenario && !line.bare) {
      found = false;
      assertions = false;
      last = "";
      continue;
    }
    if (line.kind === "label") {
      if (line.label === "Artifacts" || line.label === "Workspace") {
        assertions = false;
        last = "";
        continue;
      }
      if (found) throw new Error("observation duplicate Assertions section");
      found = true;
      declared = true;
      assertions = true;
      last = "";
      continue;
    }
    if (!assertions) continue;
    const trimmed = line.kind === "sub" ? trimSpace(line.raw) : line.trimmed;
    if (trimmed.startsWith("- **")) {
      const item = parseAssertionItem(trimmed);
      if (!item || !item.id || !item.text)
        throw new Error("observation malformed bank assertion");
      const parsedTier = parseAssertionTier(item.text);
      if (!parsedTier.ok)
        throw new Error(
          `observation malformed bank assertion: ${parsedTier.error}`,
        );
      if (!parsedTier.text)
        throw new Error("observation malformed bank assertion");
      if (result.has(item.id))
        throw new Error(
          `observation duplicate bank assertion ${quoteDiagnostic(item.id)}`,
        );
      result.set(item.id, {
        text: parsedTier.text,
        tier: parsedTier.tier,
        explicitTier: parsedTier.explicit,
      });
      last = item.id;
      continue;
    }
    if (
      last &&
      trimmed &&
      (line.raw.startsWith(" ") || line.raw.startsWith("\t")) &&
      !trimmed.startsWith("- ")
    ) {
      const prev = result.get(last)!;
      result.set(last, { ...prev, text: prev.text + " " + trimmed });
      continue;
    }
    last = "";
  }
  return result.size === 0 && !declared ? null : result;
}

/** Reads unfenced assertions (with any leading tier tag stripped), preserving absent versus explicitly empty inventories. */
export function scenarioBankAssertions(
  bank: Uint8Array,
  scenario: string,
  perSubScenario: boolean,
): Map<string, string> | null {
  const entries = scenarioBankAssertionEntries(bank, scenario, perSubScenario);
  if (entries === null) return null;
  const result = new Map<string, string>();
  for (const [id, entry] of entries) result.set(id, entry.text);
  return result;
}

type CachedTodoTurn =
  | { raw: string; provider: string; ok: true; events: Set<number> }
  | { raw: string; provider: string; ok: false; error: unknown };

const todoTurnCache = new WeakMap<Transcript, Map<number, CachedTodoTurn>>();

function todoEventsForTurn(
  transcript: Transcript,
  turnNumber: number,
): Set<number> {
  const turn = transcript.turns?.[turnNumber - 1];
  const raw = turn?.raw_output ?? "";
  const provider = transcript.provider;
  let perTurn = todoTurnCache.get(transcript);
  if (perTurn === undefined) {
    perTurn = new Map();
    todoTurnCache.set(transcript, perTurn);
  }
  let cached = perTurn.get(turnNumber);
  if (
    cached === undefined ||
    cached.raw !== raw ||
    cached.provider !== provider
  ) {
    try {
      const lists = todoLists(transcript, turnNumber);
      const events = new Set<number>();
      for (let i = 0; i < lists.length; i++) events.add(lists[i]!.event);
      cached = { raw, provider, ok: true, events };
    } catch (error) {
      cached = { raw, provider, ok: false, error };
    }
    perTurn.set(turnNumber, cached);
  }
  if (!cached.ok) throw cached.error;
  return cached.events;
}

/** Checks an assistant quote before validating its transport-recorded actions. */
export function validateCitation(
  evidence: Uint8Array,
  transcript: Transcript,
  index: ActionIndex,
): void {
  let citation: {
    turn: number | bigint;
    quote: string;
    reason: string;
    actions?: JSONValue;
  };
  try {
    citation = typed(
      parseStrict(citationBody(evidence)),
      citationSchema,
    ) as typeof citation;
  } catch (cause) {
    throw wrap("observation citation JSON: ", cause);
  }
  const turns = transcript.turns ?? [];
  if (citation.turn < 1 || citation.turn > turns.length)
    throw new Error("observation citation turn out of range");
  if (trimSpace(citation.quote) === "")
    throw new Error("observation citation empty quote");
  if (trimSpace(citation.reason) === "")
    throw new Error("observation citation empty reason");
  if (!turns[Number(citation.turn) - 1]!.assistant.includes(citation.quote))
    throw ErrQuoteAbsent;
  let references: { turn: number | bigint; event: number | bigint }[] = [];
  if (citation.actions !== undefined) {
    if (!Array.isArray(citation.actions))
      throw new Error("observation citation actions must be an array");
    try {
      references = typed(citation.actions, {
        element: reference,
      }) as typeof references;
    } catch (cause) {
      throw wrap("observation citation actions: ", cause);
    }
  }
  const seen = new Set<string>();
  for (const ref of references) {
    if (ref.turn < 1 || ref.turn > turns.length)
      throw new Error("observation citation action turn out of range");
    const key = `${ref.turn}:${ref.event}`;
    if (seen.has(key))
      throw new Error("observation citation duplicate action reference");
    seen.add(key);
    let action;
    // Lookup loads the entire turn first, even when a large event cannot exist.
    try {
      action = index.action(Number(ref.turn), Number(ref.event));
    } catch (cause) {
      throw wrap("observation citation action evidence: ", cause);
    }
    if (action) continue;
    let listed;
    try {
      listed = todoEventsForTurn(transcript, Number(ref.turn)).has(
        Number(ref.event),
      );
    } catch (cause) {
      throw wrap("observation citation todo evidence: ", cause);
    }
    if (!listed) throw new Error("observation citation action event not found");
  }
}
