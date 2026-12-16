import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import {
  decodeString,
  quoteCharacter,
  scanLiteral,
  scanNumber,
  scanString,
  wholeInput,
  type Window,
} from "../encoding/json-lex.ts";
import { int64, marshal } from "../encoding/json-write.ts";
import { quoteDiagnostic, simpleFoldKey } from "../encoding/text.ts";

/** The retained manifest version. */
export const configurationManifestVersion = 1n;

/** The selected provider, requested subject model, and optional separate grader model and effort levels. */
export interface ConfigurationProvider {
  name: string;
  requestedModel: string;
  graderProvider?: string;
  graderModel?: string;
  effort?: string;
  graderEffort?: string;
}

/**
 * A lane and its packet wire payloads. Each packet keeps the exact source bytes
 * of its value; `null` is a missing payload, which encodes as JSON null, and a
 * `null` map is distinct from an empty one on the wire.
 */
export interface ConfigurationRecord {
  name: string;
  root: string;
  snapshot: string;
  packets: Map<string, Uint8Array | null> | null;
}

/** The retained run selection. A `null` list encodes as JSON null, not `[]`. */
export interface ConfigurationRunManifest {
  version: bigint;
  kind: string;
  asset: string;
  providers: ConfigurationProvider[] | null;
  scenarios: string[] | null;
  configurations: ConfigurationRecord[] | null;
}

/**
 * Enforces the packet owner's nested wire schema. It receives the exact,
 * uncompacted source bytes of each packet value, in encoded order, before any
 * later manifest field is judged. It rejects a packet by throwing or by
 * returning an Error; the decoder rethrows that error unchanged.
 */
export type PacketValidator = (
  raw: Uint8Array,
) => Error | null | undefined | void;

type Scalar =
  | { kind: "null" }
  | { kind: "bool" }
  | { kind: "number"; text: string }
  | { kind: "string"; text: string };
type JsonNode = (
  | Scalar
  | { kind: "array"; items: JsonNode[] }
  | { kind: "object"; members: [string, JsonNode][] }
) & { start: number; end: number };

const maxDepth = 10000;
const whitespace = new Set([9, 10, 13, 32]);

function syntax(message: string): never {
  throw new Error(message);
}

const isDigit = (byte: number | undefined) =>
  byte !== undefined && byte >= 48 && byte <= 57;

type State =
  | "top"
  | "arrayStart"
  | "arrayComma"
  | "objectStart"
  | "objectColon"
  | "objectComma";
type Token = Scalar | { kind: "delimiter"; delimiter: "[" | "]" | "{" | "}" };

/**
 * Models the stream's read buffer for diagnostic offsets. Start with a
 * 64-byte chunk, retain bytes from the previous token on refill, and grow
 * the buffer according to the `jsontext` rules.
 */
function streamWindow(bytes: Uint8Array): Window & {
  read(start: number, end: number): void;
  invalidate(): void;
} {
  let base = 0;
  let length = 0;
  let capacity = 0;
  let previousStart = 0;
  let previousEnd = 0;
  const fetch = () => {
    if (capacity === 0) capacity = 64;
    const kept = previousStart - base;
    const grow =
      (capacity <= 2048 && capacity < previousEnd / 2) ||
      (kept === 0 && length >= Math.floor((3 * capacity) / 4));
    length -= kept;
    base = previousStart;
    if (grow) capacity *= 2;
    length += Math.min(capacity - length, bytes.length - (base + length));
  };
  return {
    need(offset: number) {
      while (offset >= base + length && base + length < bytes.length) fetch();
    },
    limit: () => base + length,
    /** Records the span of the token just read. */
    read(start: number, end: number) {
      previousStart = start;
      previousEnd = end;
    },
    /** Releases the previous token before the next read, as jsontext does. */
    invalidate() {
      if (previousStart < previousEnd && previousStart < base + length)
        previousStart = previousEnd;
    },
  };
}

/**
 * Reads the first JSON value one token at a time, using Token and More
 * diagnostics and requiring every number to fit a float64. Keys are
 * compared exactly, so differently cased spellings are not duplicates.
 */
function readFirstValue(bytes: Uint8Array): JsonNode {
  const window = streamWindow(bytes);
  let offset = 0;
  let state: State = "top";
  const states: State[] = [];
  const peek = () => {
    window.need(offset);
    return bytes[offset];
  };
  const space = () => {
    while (whitespace.has(peek() ?? -1)) offset++;
  };
  const invalid = (at: number, context: string): never =>
    syntax(
      `invalid character ${quoteCharacter(bytes, at, window.limit())}${context}`,
    );
  const contexts: Record<State, string> = {
    top: " looking for beginning of value",
    arrayStart: " looking for beginning of value",
    arrayComma: " after array element",
    objectStart: " looking for beginning of value",
    objectColon: " after object key:value pair",
    objectComma: " after object key:value pair",
  };
  const endValue = () => {
    if (state === "arrayStart") state = "arrayComma";
    else if (state === "objectColon") state = "objectComma";
  };
  // A peeked token follows More, which reports truncation as the end of the
  // input; Token alone reports EOF when only separators remain.
  let tokenStart = 0;
  function token(peeked: boolean): Token {
    window.invalidate();
    space();
    const eof = (): never =>
      syntax(peeked ? "unexpected end of JSON input" : "EOF");
    const truncated = (): never => syntax("unexpected EOF");
    if (offset === bytes.length) eof();
    const start = offset;
    const delimiter =
      bytes[offset] === 58 || bytes[offset] === 44 ? bytes[offset++] : 0;
    space();
    const next = bytes[offset];
    const expected =
      state === "objectColon"
        ? 58
        : (state === "objectComma" || state === "arrayComma") &&
            next !== 93 &&
            next !== 125
          ? 44
          : 0;
    if (delimiter !== expected)
      invalid(
        start,
        expected === 58
          ? " after object key"
          : expected === 44
            ? state === "arrayComma"
              ? " after array element"
              : " after object key:value pair"
            : " looking for beginning of value",
      );
    if (offset === bytes.length) eof();
    tokenStart = offset;
    const byte = bytes[offset]!;
    const needsKey = state === "objectStart" || state === "objectComma";
    if (byte === 91 || byte === 123) {
      if (needsKey) syntax("object member name must be a string");
      offset++;
      window.read(offset, offset);
      states.push(state);
      state = byte === 91 ? "arrayStart" : "objectStart";
      return { kind: "delimiter", delimiter: byte === 91 ? "[" : "{" };
    }
    if (byte === 93 || byte === 125) {
      if (byte === 125 && state === "objectColon")
        syntax("missing value after object key");
      if (
        byte === 93
          ? state !== "arrayStart" && state !== "arrayComma"
          : state !== "objectStart" && state !== "objectComma"
      )
        invalid(offset, contexts[state]);
      offset++;
      window.read(offset, offset);
      state = states.pop()!;
      endValue();
      return { kind: "delimiter", delimiter: byte === 93 ? "]" : "}" };
    }
    let value: Scalar;
    if (byte === 34) {
      const end = scanString(bytes, offset, window, truncated, syntax);
      value = { kind: "string", text: decodeString(bytes, offset, end) };
      window.read(offset, end);
      offset = end;
      if (needsKey) {
        state = "objectColon";
        return value;
      }
    } else if (byte === 45 || isDigit(byte)) {
      const end = scanNumber(bytes, offset, window, truncated, (at) =>
        invalid(at, " in numeric literal"),
      );
      value = {
        kind: "number",
        text: Buffer.from(bytes.subarray(offset, end)).toString("latin1"),
      };
      window.read(offset, end);
      offset = end;
    } else {
      const literal = scanLiteral(bytes, offset, window, truncated, invalid);
      if (!literal) return invalid(offset, " looking for beginning of value");
      offset += literal[0].length;
      window.read(offset, offset);
      value = { kind: literal[1] };
    }
    if (needsKey) syntax("object member name must be a string");
    endValue();
    return value;
  }

  type Frame = {
    node: JsonNode & { kind: "array" | "object" };
    keys: Set<string>;
  };
  const frames: Frame[] = [];
  // Opens the next value; containers are filled by the loop below so that
  // nesting depth never grows the JavaScript stack.
  function value(peeked: boolean): JsonNode {
    const next = token(peeked);
    const start = tokenStart;
    if (next.kind === "number" && !Number.isFinite(Number(next.text)))
      syntax(
        `json: cannot unmarshal number ${next.text} into Go value of type float64`,
      );
    if (next.kind !== "delimiter") return { ...next, start, end: offset };
    if (next.delimiter !== "[" && next.delimiter !== "{")
      return syntax("unexpected delimiter");
    if (frames.length >= maxDepth) syntax("exceeded max depth");
    const node: JsonNode & { kind: "array" | "object" } =
      next.delimiter === "["
        ? { kind: "array", items: [], start, end: start }
        : { kind: "object", members: [], start, end: start };
    frames.push({ node, keys: new Set() });
    return node;
  }

  const root = value(false);
  while (frames.length) {
    const frame = frames[frames.length - 1]!;
    // More peeks past whitespace before Token reads the element or the close.
    window.invalidate();
    space();
    if (
      offset === bytes.length ||
      bytes[offset] === 93 ||
      bytes[offset] === 125
    ) {
      token(true);
      frame.node.end = offset;
      frames.pop();
      continue;
    }
    if (frame.node.kind === "array") {
      frame.node.items.push(value(true));
      continue;
    }
    // Token reports any non-string key itself, so the key here is a string.
    const key = token(true) as Scalar & { kind: "string" };
    if (frame.keys.has(key.text)) syntax(`duplicate manifest key ${key.text}`);
    frame.keys.add(key.text);
    frame.node.members.push([key.text, value(false)]);
  }
  return root;
}

type FieldType =
  | { kind: "int" }
  | { kind: "string" }
  | { kind: "strings" }
  | { kind: "packets" }
  | { kind: "struct"; name: string; fields: readonly Field[] }
  | {
      kind: "structs";
      element: { kind: "struct"; name: string; fields: readonly Field[] };
    };
type Field = { tag: string; type: FieldType };

const providerType = {
  kind: "struct",
  name: "ConfigurationProvider",
  fields: [
    { tag: "name", type: { kind: "string" } },
    { tag: "requested_model", type: { kind: "string" } },
    { tag: "grader_provider", type: { kind: "string" } },
    { tag: "grader_model", type: { kind: "string" } },
    { tag: "effort", type: { kind: "string" } },
    { tag: "grader_effort", type: { kind: "string" } },
  ],
} as const;
const recordType = {
  kind: "struct",
  name: "ConfigurationRecord",
  fields: [
    { tag: "name", type: { kind: "string" } },
    { tag: "root", type: { kind: "string" } },
    { tag: "snapshot", type: { kind: "string" } },
    { tag: "packets", type: { kind: "packets" } },
  ],
} as const;
const manifestType = {
  kind: "struct",
  name: "ConfigurationRunManifest",
  fields: [
    { tag: "version", type: { kind: "int" } },
    { tag: "kind", type: { kind: "string" } },
    { tag: "asset", type: { kind: "string" } },
    { tag: "providers", type: { kind: "structs", element: providerType } },
    { tag: "scenarios", type: { kind: "strings" } },
    { tag: "configurations", type: { kind: "structs", element: recordType } },
  ],
} as const satisfies FieldType;

/** Destination type names used in decoding diagnostics. */
function diagnosticTypeName(type: FieldType): string {
  switch (type.kind) {
    case "int":
      return "int";
    case "string":
      return "string";
    case "strings":
      return "[]string";
    case "packets":
      return "map[string]jsontext.Value";
    case "struct":
      return `runs.${type.name}`;
    case "structs":
      return `[]runs.${type.element.name}`;
  }
}

function matchField(fields: readonly Field[], name: string): Field | undefined {
  const folded = simpleFoldKey(name);
  return fields.find(
    (field) => field.tag === name || simpleFoldKey(field.tag) === folded,
  );
}

const int64Pattern = /^-?(?:0|[1-9][0-9]*)$/;
function int64Value(text: string): bigint | null {
  if (!int64Pattern.test(text)) return null;
  const value = BigInt(text);
  return value >= -(1n << 63n) && value < 1n << 63n ? value : null;
}

/**
 * Describes the first value a strict decode of `node` into `type` cannot
 * represent, or returns null when decoding succeeds.
 * Only leaf kinds reach this function, so no nested structure is walked.
 */
function leafTypeError(
  node: JsonNode,
  type: FieldType,
): { value: string; type: string } | null {
  if (node.kind === "null") return null;
  if (type.kind === "int" && node.kind === "number")
    return int64Value(node.text) === null
      ? { value: `number ${node.text}`, type: "int" }
      : null;
  if (type.kind === "string" && node.kind === "string") return null;
  if (type.kind === "strings" && node.kind === "array") {
    const bad = node.items.find(
      (item) => item.kind !== "null" && item.kind !== "string",
    );
    return bad ? { value: bad.kind, type: "string" } : null;
  }
  return { value: node.kind, type: diagnosticTypeName(type) };
}

function typeError(value: string, type: string, fieldPath: string): Error {
  if (fieldPath === "")
    return new Error(
      `json: cannot unmarshal ${value} into Go value of type ${type}`,
    );
  // The type diagnostic omits "Go struct field" when the path ends in a numeric index.
  const last = fieldPath.slice(fieldPath.lastIndexOf(".") + 1);
  const into = /^[0-9]+$/.test(last) ? "" : "Go struct field ";
  return new Error(
    `json: cannot unmarshal ${value} into ${into}ConfigurationRunManifest.${fieldPath} of type ${type}`,
  );
}

/**
 * Visits fields in encoded order, so a packet error cannot be deferred behind
 * a later field, and a later field's error cannot overtake an earlier packet's.
 */
function validateOrder(
  bytes: Uint8Array,
  node: JsonNode,
  type: FieldType,
  validatePacket: PacketValidator | null | undefined,
  fieldPath: string,
): void {
  if (node.kind === "null") return;
  if (type.kind === "struct" && node.kind === "object") {
    for (const [name, child] of node.members) {
      const field = matchField(type.fields, name);
      if (!field)
        throw new Error(`json: unknown field ${quoteDiagnostic(name)}`);
      validateOrder(
        bytes,
        child,
        field.type,
        validatePacket,
        fieldPath === "" ? name : `${fieldPath}.${name}`,
      );
    }
    return;
  }
  if (type.kind === "structs" && node.kind === "array") {
    node.items.forEach((item, index) =>
      validateOrder(
        bytes,
        item,
        type.element,
        validatePacket,
        `${fieldPath}.${index}`,
      ),
    );
    return;
  }
  if (type.kind === "packets" && node.kind === "object") {
    for (const [, packet] of node.members) {
      if (!validatePacket) continue;
      const error = validatePacket(bytes.slice(packet.start, packet.end));
      if (error) throw error;
    }
    return;
  }
  const failure = leafTypeError(node, type);
  if (failure) throw typeError(failure.value, failure.type, fieldPath);
}

/**
 * Array decoding merges repeated fields. Backing storage
 * outlives a shorter decode, so a later spelling of the same field reuses each
 * element that any earlier spelling wrote, and `null` leaves an element as it
 * was. Only `null` or `[]` releases the storage.
 */
type Backing<T> = { elements: T[] };

class ManifestBuilder {
  readonly manifest: ConfigurationRunManifest = {
    version: 0n,
    kind: "",
    asset: "",
    providers: null,
    scenarios: null,
    configurations: null,
  };
  private readonly providers: Backing<ConfigurationProvider> = { elements: [] };
  private readonly scenarios: Backing<string> = { elements: [] };
  private readonly configurations: Backing<ConfigurationRecord> = {
    elements: [],
  };
  private readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  apply(node: JsonNode): void {
    if (node.kind !== "object") return;
    const m = this.manifest;
    for (const [name, value] of node.members) {
      switch (matchField(manifestType.fields, name)!.tag) {
        case "version":
          if (value.kind === "number") m.version = int64Value(value.text)!;
          break;
        case "kind":
          if (value.kind === "string") m.kind = value.text;
          break;
        case "asset":
          if (value.kind === "string") m.asset = value.text;
          break;
        case "providers":
          m.providers = this.slice(
            value,
            this.providers,
            () => ({ name: "", requestedModel: "" }),
            (provider, item) => this.applyProvider(provider, item),
          );
          break;
        case "scenarios":
          m.scenarios = this.slice(
            value,
            this.scenarios,
            () => "",
            (scenario, item) => (item.kind === "string" ? item.text : scenario),
          );
          break;
        case "configurations":
          m.configurations = this.slice(
            value,
            this.configurations,
            () => ({ name: "", root: "", snapshot: "", packets: null }),
            (record, item) => this.applyRecord(record, item),
          );
          break;
      }
    }
  }

  private slice<T>(
    node: JsonNode,
    backing: Backing<T>,
    zero: () => T,
    decode: (current: T, item: JsonNode) => T,
  ): T[] | null {
    if (node.kind !== "array" || node.items.length === 0) {
      backing.elements = [];
      return node.kind === "array" ? [] : null;
    }
    node.items.forEach((item, index) => {
      backing.elements[index] = decode(
        index < backing.elements.length ? backing.elements[index]! : zero(),
        item,
      );
    });
    return backing.elements.slice(0, node.items.length);
  }

  private applyProvider(
    provider: ConfigurationProvider,
    node: JsonNode,
  ): ConfigurationProvider {
    if (node.kind !== "object") return provider;
    for (const [name, value] of node.members) {
      if (value.kind !== "string") continue;
      const tag = matchField(providerType.fields, name)!.tag;
      if (tag === "name") provider.name = value.text;
      else if (tag === "requested_model") provider.requestedModel = value.text;
      else if (tag === "grader_provider") provider.graderProvider = value.text;
      else if (tag === "grader_model") {
        if (value.text !== "") provider.graderModel = value.text;
      } else if (tag === "effort") {
        if (value.text !== "") provider.effort = value.text;
      } else if (tag === "grader_effort") {
        if (value.text !== "") provider.graderEffort = value.text;
      }
    }
    return provider;
  }

  private applyRecord(
    record: ConfigurationRecord,
    node: JsonNode,
  ): ConfigurationRecord {
    if (node.kind !== "object") return record;
    for (const [name, value] of node.members) {
      const tag = matchField(recordType.fields, name)!.tag;
      if (tag === "packets") {
        if (value.kind !== "object") {
          record.packets = null;
          continue;
        }
        record.packets ??= new Map();
        for (const [key, packet] of value.members)
          record.packets.set(key, this.bytes.slice(packet.start, packet.end));
      } else if (value.kind === "string") {
        if (tag === "name") record.name = value.text;
        else if (tag === "root") record.root = value.text;
        else record.snapshot = value.text;
      }
    }
    return record;
  }
}

/**
 * Decodes a retained configuration manifest. It rejects duplicate keys,
 * unknown fields, values of the wrong type and trailing data, and reports the
 * error of the earliest field in encoded order. `validatePacket` enforces the
 * packet owner's nested wire schema; see {@link PacketValidator}.
 */
export function decodeConfigurationManifest(
  data: Uint8Array,
  validatePacket?: PacketValidator | null,
): ConfigurationRunManifest {
  const root = readFirstValue(data);
  validateOrder(data, root, manifestType, validatePacket, "");
  let end = root.end;
  while (whitespace.has(data[end] ?? -1)) end++;
  if (end < data.length) throw new Error("trailing manifest data");
  const builder = new ManifestBuilder(data);
  builder.apply(root);
  return builder.manifest;
}

/**
 * Compacts a raw packet for JSON output. Whitespace is
 * removed, escape sequences are kept as written, HTML-sensitive characters and
 * line separators are escaped, and invalid UTF-8 bytes pass through unchanged.
 * The result is a byte string (see `decodeByteString`). `depth` is the nesting
 * the encoder has already entered, which counts toward its limit.
 */
function compactRaw(bytes: Uint8Array, depth: number): string {
  const whole = wholeInput(bytes);
  const end = (): never => syntax("unexpected end of JSON input");
  const invalid = (at: number, context: string): never =>
    syntax(`invalid character ${quoteCharacter(bytes, at)}${context}`);
  const stack: { object: boolean; first: boolean }[] = [];
  let output = "";
  let offset = 0;
  const space = () => {
    while (whitespace.has(bytes[offset] ?? -1)) offset++;
  };
  function string(): void {
    const start = offset;
    offset = scanString(bytes, offset, whole, end, syntax);
    output += decodeByteString(bytes.subarray(start, offset)).replace(
      /[<>&\u2028\u2029]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
  }
  // Reads one value; an opened container is left on the stack for the loop.
  function value(): void {
    space();
    if (offset === bytes.length) end();
    const byte = bytes[offset]!;
    if (byte === 123 || byte === 91) {
      if (depth + stack.length + 1 > maxDepth) syntax("exceeded max depth");
      stack.push({ object: byte === 123, first: true });
      output += String.fromCharCode(byte);
      offset++;
      return;
    }
    if (byte === 34) return string();
    if (byte === 45 || isDigit(byte)) {
      const start = offset;
      offset = scanNumber(bytes, offset, whole, end, (at) =>
        invalid(at, " in numeric literal"),
      );
      output += Buffer.from(bytes.subarray(start, offset)).toString("latin1");
      return;
    }
    const literal = scanLiteral(bytes, offset, whole, end, invalid);
    if (!literal) return invalid(offset, " looking for beginning of value");
    offset += literal[0].length;
    output += literal[0];
  }
  function key(): void {
    space();
    if (offset === bytes.length) end();
    if (bytes[offset] !== 34)
      invalid(offset, " looking for beginning of object key string");
    string();
    space();
    if (offset === bytes.length) end();
    if (bytes[offset] !== 58) invalid(offset, " after object key");
    output += ":";
    offset++;
    value();
  }
  value();
  while (stack.length) {
    space();
    if (offset === bytes.length) end();
    const frame = stack[stack.length - 1]!;
    const object = frame.object;
    const byte = bytes[offset]!;
    const first = frame.first;
    frame.first = false;
    if (byte === (object ? 125 : 93)) {
      output += String.fromCharCode(byte);
      offset++;
      stack.pop();
    } else if (first) {
      if (object) key();
      else value();
    } else if (byte === 44) {
      output += ",";
      offset++;
      if (object) key();
      else value();
    } else
      invalid(
        offset,
        object ? " after object key:value pair" : " after array value",
      );
  }
  space();
  if (offset < bytes.length) invalid(offset, " after top-level value");
  return output;
}

function rawPacket(raw: Uint8Array | null): string {
  if (raw === null) return "null";
  try {
    // The manifest object, the configurations list, a record and its packets map.
    return compactRaw(raw, 4);
  } catch (cause) {
    throw new Error(
      `json: error calling MarshalJSON for type *jsontext.Value: ${(cause as Error).message}`,
      {
        cause,
      },
    );
  }
}

function list<T>(
  values: readonly T[] | null,
  encode: (value: T) => string,
): string {
  return values === null ? "null" : `[${values.map(encode).join(",")}]`;
}

/** Encodes the retained manifest wire shape, including raw packet payloads. */
export function encodeConfigurationManifest(
  m: ConfigurationRunManifest,
): Uint8Array {
  const record = (r: ConfigurationRecord): string => {
    let packets = "null";
    if (r.packets !== null) {
      const keys = [...r.packets.keys()].sort((a, b) =>
        Buffer.compare(encodeByteString(a), encodeByteString(b)),
      );
      packets = `{${keys.map((key) => `${marshal(key)}:${rawPacket(r.packets!.get(key)!)}`).join(",")}}`;
    }
    return (
      `{"name":${marshal(r.name)},"root":${marshal(r.root)},` +
      (r.snapshot === "" ? "" : `"snapshot":${marshal(r.snapshot)},`) +
      `"packets":${packets}}`
    );
  };
  // Copy any invalid UTF-8 in raw packets byte for byte.
  return encodeByteString(
    `{"version":${marshal(int64(m.version))},` +
      (m.kind === "" ? "" : `"kind":${marshal(m.kind)},`) +
      `"asset":${marshal(m.asset)},` +
      `"providers":${list(m.providers, (p) => `{"name":${marshal(p.name)},"requested_model":${marshal(p.requestedModel)}${p.graderProvider !== undefined ? `,"grader_provider":${marshal(p.graderProvider)}` : ""}${p.graderModel !== undefined && p.graderModel !== "" ? `,"grader_model":${marshal(p.graderModel)}` : ""}${p.effort !== undefined && p.effort !== "" ? `,"effort":${marshal(p.effort)}` : ""}${p.graderEffort !== undefined && p.graderEffort !== "" ? `,"grader_effort":${marshal(p.graderEffort)}` : ""}}`)},` +
      `"scenarios":${list(m.scenarios, marshal)},` +
      `"configurations":${list(m.configurations, record)}}`,
  );
}
