import { decodeValues, type JsonValue } from "../evidence/json-stream.ts";
import { decodeByteString } from "../encoding/byte-string.ts";

export type { JsonValue };

export type ClaudeFields = {
  type: string;
  subtype: string;
  isError: boolean | null;
  result: string | null;
  structuredOutput: JsonValue | undefined;
};

export type ProviderEventFields = {
  type: string;
  message: string;
  agentId: string;
  exitCode: bigint | null;
  item: { type: string; text: string | null };
  data: { content: string | null; agentId: string; parentToolCallId: string };
};

export function* decodeStream(raw: Uint8Array): Generator<JsonValue> {
  yield* decodeValues(decodeByteString(raw));
}

function fold(name: string): string {
  return name.replace(/[a-zſK]/g, (c) =>
    c === "ſ" ? "S" : c === "K" ? "K" : c.toUpperCase(),
  );
}

/** Yields every assignment to a struct field, including folded and repeated keys. */
export function* structMembers(
  value: JsonValue,
  tag: string,
): Generator<JsonValue> {
  const target = fold(tag);
  for (const [key, member] of value.members ?? [])
    if (key === tag || fold(key) === target) yield member;
}

type Kind =
  "string" | "stringPointer" | "boolPointer" | "intPointer" | "raw" | "struct";
type Field = {
  tag: string;
  key: string;
  kind: Kind;
  fields?: readonly Field[];
};

const claude: readonly Field[] = [
  { tag: "type", key: "type", kind: "string" },
  { tag: "subtype", key: "subtype", kind: "string" },
  { tag: "is_error", key: "isError", kind: "boolPointer" },
  { tag: "result", key: "result", kind: "stringPointer" },
  { tag: "structured_output", key: "structuredOutput", kind: "raw" },
];
const event: readonly Field[] = [
  { tag: "type", key: "type", kind: "string" },
  { tag: "message", key: "message", kind: "string" },
  { tag: "agentId", key: "agentId", kind: "string" },
  { tag: "exitCode", key: "exitCode", kind: "intPointer" },
  {
    tag: "item",
    key: "item",
    kind: "struct",
    fields: [
      { tag: "type", key: "type", kind: "string" },
      { tag: "text", key: "text", kind: "stringPointer" },
    ],
  },
  {
    tag: "data",
    key: "data",
    kind: "struct",
    fields: [
      { tag: "content", key: "content", kind: "stringPointer" },
      { tag: "agentId", key: "agentId", kind: "string" },
      { tag: "parentToolCallId", key: "parentToolCallId", kind: "string" },
    ],
  },
];

function assign(
  value: JsonValue,
  target: Record<string, unknown>,
  fields: readonly Field[],
  bits: 32 | 64,
): void {
  let error: TypeError | undefined;
  const fail = (name: string) => {
    error ??= new TypeError(`invalid JSON type for ${name}`);
  };
  const visit = (
    node: JsonValue,
    destination: Record<string, unknown>,
    schema: readonly Field[],
    name: string,
  ) => {
    if (node.kind === "null") return;
    if (node.kind !== "object") {
      fail(name);
      return;
    }
    for (const [key, incoming] of node.members!) {
      const field =
        schema.find((item) => item.tag === key) ??
        schema.find((item) => fold(item.tag) === fold(key));
      if (!field) continue;
      if (field.kind === "raw") {
        destination[field.key] = incoming;
        continue;
      }
      if (incoming.kind === "null") {
        if (field.kind.endsWith("Pointer")) destination[field.key] = null;
        continue;
      }
      if (field.kind === "struct") {
        visit(
          incoming,
          destination[field.key] as Record<string, unknown>,
          field.fields!,
          key,
        );
      } else if (
        (field.kind === "string" || field.kind === "stringPointer") &&
        incoming.kind === "string"
      ) {
        destination[field.key] = incoming.value;
      } else if (field.kind === "boolPointer" && incoming.kind === "boolean") {
        destination[field.key] = incoming.value;
      } else if (
        field.kind === "intPointer" &&
        incoming.kind === "number" &&
        /^-?(?:0|[1-9][0-9]*)$/.test(incoming.raw)
      ) {
        const n = BigInt(incoming.raw);
        const limit = 1n << BigInt(bits - 1);
        if (n < -limit || n >= limit) fail(key);
        else destination[field.key] = n;
      } else fail(key);
    }
  };
  visit(value, target, fields, "value");
  if (error) throw error;
}

export function decodeClaudeValue(value: JsonValue): ClaudeFields {
  const result: ClaudeFields = {
    type: "",
    subtype: "",
    isError: null,
    result: null,
    structuredOutput: undefined,
  };
  assign(value, result, claude, 64);
  return result;
}

export function decodeEventValue(
  value: JsonValue,
  options: { intBits?: 32 | 64 } = {},
): ProviderEventFields {
  const result: ProviderEventFields = {
    type: "",
    message: "",
    agentId: "",
    exitCode: null,
    item: { type: "", text: null },
    data: { content: null, agentId: "", parentToolCallId: "" },
  };
  const intBits =
    options.intBits ??
    (process.arch === "ia32" || process.arch === "arm" ? 32 : 64);
  assign(value, result, event, intBits);
  return result;
}

export function compactJson(raw: Uint8Array): Buffer {
  const values = decodeStream(raw);
  if (values.next().done || !values.next().done)
    throw new SyntaxError("invalid JSON");
  const output: number[] = [];
  let inString = false;
  let escaped = false;
  for (const byte of raw) {
    if (inString) {
      output.push(byte);
      if (escaped) escaped = false;
      else if (byte === 0x5c) escaped = true;
      else if (byte === 0x22) inString = false;
    } else if (byte === 0x22) {
      inString = true;
      output.push(byte);
    } else if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d)
      output.push(byte);
  }
  return Buffer.from(output);
}
