import { decodeString } from "../encoding/json-lex.ts";

/** The syntactic kind of a JSON value, read from its first byte. */
type JsonKind = "object" | "array" | "string" | "number" | "bool" | "null";

/** A value's kind and its half-open byte range `[start, end)` in the source. */
export interface JsonNode {
  readonly kind: JsonKind;
  readonly start: number;
  readonly end: number;
}

const isSpace = (byte: number | undefined) =>
  byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;

/** Returns the offset of the first byte at or after `offset` that is not JSON whitespace. */
export function skipSpace(bytes: Uint8Array, offset: number): number {
  while (offset < bytes.length && isSpace(bytes[offset])) offset++;
  return offset;
}

/** Returns the offset just past the string whose opening quote is at `offset`. */
export function stringEnd(bytes: Uint8Array, offset: number): number {
  for (offset++; bytes[offset] !== 0x22; offset++)
    if (bytes[offset] === 0x5c) offset++;
  return offset + 1;
}

// Callers validate the whole document first, so these scanners only locate
// value boundaries. They do not recurse: a value may nest as deep as the
// caller's validation allows.

/** Locates the value starting at `start`, which must hold a syntactically valid value. */
export function nodeAt(bytes: Uint8Array, start: number): JsonNode {
  const len = bytes.length;
  let offset = start;
  let depth = 0;
  do {
    const byte = bytes[offset]!;
    if (byte === 0x22) offset = stringEnd(bytes, offset);
    else if (byte === 0x7b || byte === 0x5b) {
      depth++;
      offset++;
    } else if (byte === 0x7d || byte === 0x5d) {
      depth--;
      offset++;
    } else if (depth === 0) {
      while (offset < len) {
        const b = bytes[offset]!;
        if (
          b === 0x20 ||
          b === 0x09 ||
          b === 0x0a ||
          b === 0x0d ||
          b === 0x2c ||
          b === 0x3a ||
          b === 0x5d ||
          b === 0x7d
        )
          break;
        offset++;
      }
    } else offset++;
  } while (depth > 0);
  const first = bytes[start];
  const kind: JsonKind =
    first === 0x7b
      ? "object"
      : first === 0x5b
        ? "array"
        : first === 0x22
          ? "string"
          : first === 0x74 || first === 0x66
            ? "bool"
            : first === 0x6e
              ? "null"
              : "number";
  return { kind, start, end: offset };
}

/**
 * Lists the direct children of an object or array in source order. An array
 * element has the empty key. An object key is decoded as a strict JSON string.
 */
export function children(
  bytes: Uint8Array,
  parent: JsonNode,
): { key: string; value: JsonNode }[] {
  const result: { key: string; value: JsonNode }[] = [];
  const object = parent.kind === "object";
  let offset = skipSpace(bytes, parent.start + 1);
  if (bytes[offset] === 0x7d || bytes[offset] === 0x5d) return result;
  for (;;) {
    let key = "";
    if (object) {
      const end = stringEnd(bytes, offset);
      key = decodeString(bytes, offset, end);
      offset = skipSpace(bytes, skipSpace(bytes, end) + 1);
    }
    const value = nodeAt(bytes, offset);
    result.push({ key, value });
    offset = skipSpace(bytes, value.end);
    if (bytes[offset] !== 0x2c) return result;
    offset = skipSpace(bytes, offset + 1);
  }
}
