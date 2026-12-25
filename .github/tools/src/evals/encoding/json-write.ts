import { compareBytes } from "./text.ts";

/** Lone JavaScript surrogates become U+FFFD in JSON output. */
type FieldValue = readonly [string, unknown];
const TAG = Symbol("json-write");
type Tagged =
  | { readonly [TAG]: "fields"; readonly entries: readonly FieldValue[] }
  | { readonly [TAG]: "map"; readonly entries: readonly FieldValue[] }
  | { readonly [TAG]: "int64"; readonly value: bigint };

// 1 for printable ASCII characters emitted verbatim by Go encoding/json.
const SAFE_ASCII = (() => {
  const table = new Uint8Array(128);
  for (let i = 0x20; i <= 0x7f; i++) table[i] = 1;
  table[34] = 0; // "
  table[38] = 0; // &
  table[60] = 0; // <
  table[62] = 0; // >
  table[92] = 0; // \
  return table;
})();

const ESCAPE_TABLE: readonly (string | undefined)[] = (() => {
  const table: (string | undefined)[] = Array.from({ length: 128 });
  for (let i = 0; i < 0x20; i++)
    table[i] = `\\u${i.toString(16).padStart(4, "0")}`;
  table[8] = "\\b";
  table[9] = "\\t";
  table[10] = "\\n";
  table[12] = "\\f";
  table[13] = "\\r";
  table[34] = '\\"';
  table[38] = "\\u0026";
  table[60] = "\\u003c";
  table[62] = "\\u003e";
  table[92] = "\\\\";
  return table;
})();

export function int64(value: bigint): Tagged {
  if (value < -(1n << 63n) || value >= 1n << 63n)
    throw new RangeError("int64 out of range");
  return { [TAG]: "int64", value };
}

export function fields(entries: readonly FieldValue[]): Tagged {
  return { [TAG]: "fields", entries };
}

export function sortedMap(record: Record<string, unknown>): Tagged {
  const entries = Object.entries(record).sort(([a], [b]) => compareBytes(a, b));
  return { [TAG]: "map", entries };
}

function quote(text: string): string {
  const len = text.length;
  if (len === 0) return '""';
  let i = 0;
  for (; i < len; i++) {
    const c = text.charCodeAt(i);
    if (c >= 128 || SAFE_ASCII[c] === 0) break;
  }
  if (i === len) return `"${text}"`;

  let out = '"';
  let chunkStart = 0;
  for (; i < len; i++) {
    const c = text.charCodeAt(i);
    if (c < 128) {
      if (SAFE_ASCII[c] === 1) continue;
      if (i > chunkStart) out += text.slice(chunkStart, i);
      out += ESCAPE_TABLE[c]!;
      chunkStart = i + 1;
    } else if (c === 0x2028) {
      if (i > chunkStart) out += text.slice(chunkStart, i);
      out += "\\u2028";
      chunkStart = i + 1;
    } else if (c === 0x2029) {
      if (i > chunkStart) out += text.slice(chunkStart, i);
      out += "\\u2029";
      chunkStart = i + 1;
    } else if (c >= 0xd800 && c <= 0xdfff) {
      if (c <= 0xdbff && i + 1 < len) {
        const lo = text.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) {
          i++;
          continue;
        }
      }
      if (i > chunkStart) out += text.slice(chunkStart, i);
      out += "\ufffd";
      chunkStart = i + 1;
    }
  }
  if (chunkStart === 0) return `"${text}"`;
  if (chunkStart < len) out += text.slice(chunkStart);
  return out + '"';
}

export function marshal(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return quote(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("json: unsupported value");
    if (value === 0) return Object.is(value, -0) ? "-0" : "0";
    if (Number.isInteger(value) && value > -1e21 && value < 1e21)
      return String(value);
    const text = JSON.stringify(value);
    return text.includes("e-0") ? text.replace(/e-0(\d+)/, "e-$1") : text;
  }
  if (Array.isArray(value)) {
    const len = value.length;
    if (len === 0) return "[]";
    let out = "[" + marshal(value[0]);
    for (let i = 1; i < len; i++) out += "," + marshal(value[i]);
    return out + "]";
  }
  if (typeof value !== "object") throw new TypeError("json: unsupported value");
  const tag = (value as Partial<Tagged>)[TAG];
  if (tag !== undefined) {
    if (tag === "int64") return (value as { value: bigint }).value.toString();
    const entries = (value as { entries: readonly FieldValue[] }).entries;
    const len = entries.length;
    if (len === 0) return "{}";
    let out = "{";
    for (let i = 0; i < len; i++) {
      const entry = entries[i]!;
      out += (i === 0 ? "" : ",") + quote(entry[0]) + ":" + marshal(entry[1]);
    }
    return out + "}";
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  const len = keys.length;
  if (len === 0) return "{}";
  if (len > 1) keys.sort(compareBytes);
  let out = "{";
  for (let i = 0; i < len; i++) {
    const key = keys[i]!;
    out += (i === 0 ? "" : ",") + quote(key) + ":" + marshal(record[key]);
  }
  return out + "}";
}

export function encodeLine(value: unknown): string {
  return marshal(value) + "\n";
}
