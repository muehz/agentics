import {
  decodeScannedString,
  quoteCharacter,
  scanStringFast,
  type StringScanFlags,
} from "./json-lex.ts";
import { quoteDiagnostic, simpleFoldKey } from "./text.ts";

export interface JSONNumber {
  readonly text: string;
}
export type JSONValue =
  | null
  | boolean
  | string
  | JSONNumber
  | JSONValue[]
  | { [key: string]: JSONValue };

/** A decoded JSON node retaining its exact half-open byte range `[start, end)`. */
export type StrictNode =
  | {
      readonly kind: "null";
      readonly start: number;
      readonly end: number;
      readonly ascii: boolean;
    }
  | {
      readonly kind: "bool";
      readonly value: boolean;
      readonly start: number;
      readonly end: number;
      readonly ascii: boolean;
    }
  | {
      readonly kind: "string";
      readonly value: string;
      readonly start: number;
      readonly end: number;
      readonly ascii: boolean;
    }
  | {
      readonly kind: "number";
      readonly text: string;
      readonly start: number;
      readonly end: number;
      readonly ascii: boolean;
    }
  | {
      readonly kind: "array";
      readonly items: StrictNode[];
      readonly start: number;
      readonly end: number;
      readonly ascii: boolean;
    }
  | {
      readonly kind: "object";
      readonly entries: [string, StrictNode][];
      readonly start: number;
      readonly end: number;
      readonly ascii: boolean;
    };

export interface ParseStrictOptions {
  foldCase?: boolean;
  rejectUnpairedSurrogates?: boolean;
}

interface ParseStrictSpannedOptions extends ParseStrictOptions {
  /** A root member whose errors name only the member, never its contents. */
  privateMember?: string;
}

const numbers = new WeakSet<object>();
const sourceOrder = new WeakMap<object, string[]>();

/** Identifies parsed numbers without mistaking a JSON object with a text field for one. */
export function isJSONNumber(value: unknown): value is JSONNumber {
  return typeof value === "object" && value !== null && numbers.has(value);
}

/** Returns encoded property order, including keys JavaScript would sort numerically. */
export function entriesInSourceOrder(node: {
  [key: string]: JSONValue;
}): [string, JSONValue][] {
  const order = sourceOrder.get(node);
  if (order === undefined) return Object.entries(node);
  const seen = new Set<string>();
  const result: [string, JSONValue][] = [];
  for (let i = 0; i < order.length; i++) {
    const key = order[i]!;
    if (Object.hasOwn(node, key) && !seen.has(key)) {
      seen.add(key);
      result.push([key, node[key]!]);
    }
  }
  for (const key of Object.keys(node)) {
    if (!seen.has(key)) result.push([key, node[key]!]);
  }
  return result;
}

const structChildren = new Set([
  "ASSERTIONS",
  "CLAIMS",
  "OBSERVATION",
  "BANK_FEEDBACK",
  "ACTIONS",
  "ARTIFACTS",
  "TURNS",
]);
const evidenceKey = "EVIDENCE";
const evidenceParents = new Set(["ASSERTIONS", "CLAIMS"]);

// Numeric parser states avoid string comparisons in the hot loop.
// 0=top, 1=arrayStart, 2=arrayComma, 3=objectStart, 4=objectColon, 5=objectComma
const STATE_TOP = 0;
const STATE_ARRAY_START = 1;
const STATE_ARRAY_COMMA = 2;
const STATE_OBJECT_START = 3;
const STATE_OBJECT_COLON = 4;
const STATE_OBJECT_COMMA = 5;

const stateErrorContext = [
  " looking for beginning of value",
  " looking for beginning of value",
  " after array element",
  " looking for beginning of value",
  " after object key:value pair",
  " after object key:value pair",
] as const;

const DELIM_LBRACKET = { delimiter: "[" as const };
const DELIM_RBRACKET = { delimiter: "]" as const };
const DELIM_LBRACE = { delimiter: "{" as const };
const DELIM_RBRACE = { delimiter: "}" as const };
type Delimiter =
  | typeof DELIM_LBRACKET
  | typeof DELIM_RBRACKET
  | typeof DELIM_LBRACE
  | typeof DELIM_RBRACE;

function isDelimiter(value: unknown): value is Delimiter {
  return (
    value === DELIM_LBRACKET ||
    value === DELIM_RBRACKET ||
    value === DELIM_LBRACE ||
    value === DELIM_RBRACE
  );
}

function toBuffer(input: string | Uint8Array): Buffer {
  if (typeof input === "string") return Buffer.from(input);
  return Buffer.isBuffer(input)
    ? input
    : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
}

function scanNumberWhole(
  bytes: Buffer,
  at: number,
  truncated: () => never,
  invalid: (at: number) => never,
): number {
  const len = bytes.length;
  let offset = at;
  if (bytes[offset] === 45) offset++;
  if (offset >= len) truncated();
  const first = bytes[offset]!;
  if (first === 48) {
    offset++;
  } else if (first >= 49 && first <= 57) {
    offset++;
    while (offset < len) {
      const b = bytes[offset]!;
      if (b >= 48 && b <= 57) offset++;
      else break;
    }
  } else {
    invalid(offset);
  }
  if (offset < len && bytes[offset] === 46) {
    offset++;
    if (offset >= len) truncated();
    const d0 = bytes[offset]!;
    if (d0 < 48 || d0 > 57) invalid(offset);
    offset++;
    while (offset < len) {
      const b = bytes[offset]!;
      if (b >= 48 && b <= 57) offset++;
      else break;
    }
  }
  if (offset < len) {
    const e = bytes[offset]!;
    if (e === 101 || e === 69) {
      offset++;
      if (offset < len) {
        const sign = bytes[offset]!;
        if (sign === 43 || sign === 45) offset++;
      }
      if (offset >= len) truncated();
      const d0 = bytes[offset]!;
      if (d0 < 48 || d0 > 57) invalid(offset);
      offset++;
      while (offset < len) {
        const b = bytes[offset]!;
        if (b >= 48 && b <= 57) offset++;
        else break;
      }
    }
  }
  return offset;
}

function scanLiteralWhole(
  bytes: Buffer,
  at: number,
  truncated: () => never,
  invalid: (at: number, context: string) => never,
): number {
  const len = bytes.length;
  const first = bytes[at]!;
  let text: string;
  if (first === 116) text = "true";
  else if (first === 102) text = "false";
  else if (first === 110) text = "null";
  else return 0;
  for (let i = 1; i < text.length; i++) {
    const pos = at + i;
    if (pos === len) truncated();
    if (bytes[pos] !== text.charCodeAt(i)) {
      invalid(pos, ` in literal ${text} (expecting '${text[i]}')`);
    }
  }
  return text.length;
}

function mayBeArrayIndexKey(key: string): boolean {
  if (key.length === 0) return false;
  const c = key.charCodeAt(0);
  return c >= 48 && c <= 57;
}

/** Reads exactly one value, preserving number spelling and refusing ambiguous properties. */
export function parseStrict(
  input: string | Uint8Array,
  options: ParseStrictOptions = {},
): JSONValue {
  const bytes = toBuffer(input);
  const len = bytes.length;
  const rejectSurrogates = options.rejectUnpairedSurrogates === true;
  let offset = 0;
  let state = STATE_TOP;
  const tokenStack: number[] = [];
  const strFlags: StringScanFlags = { hasEscape: false, hasNonAscii: false };

  function fail(message: string): never {
    throw new SyntaxError(message);
  }
  function truncated(): never {
    return fail("unexpected EOF");
  }
  function invalid(context: string, at = offset): never {
    return fail(`invalid character ${quoteCharacter(bytes, at)}${context}`);
  }

  function space(): void {
    while (offset < len) {
      const b = bytes[offset]!;
      if (b === 32 || b === 10 || b === 13 || b === 9) offset++;
      else break;
    }
  }

  function endValue(): void {
    if (state === STATE_ARRAY_START) state = STATE_ARRAY_COMMA;
    else if (state === STATE_OBJECT_COLON) state = STATE_OBJECT_COMMA;
  }

  function readString(): string {
    const start = offset;
    offset = scanStringFast(bytes, offset, truncated, fail, strFlags);
    return decodeScannedString(
      bytes,
      start,
      offset,
      strFlags.hasEscape,
      strFlags.hasNonAscii,
      rejectSurrogates,
    );
  }

  function scalar(): JSONValue {
    const byte = bytes[offset]!;
    if (byte === 34) return readString();
    if (byte === 116 || byte === 102 || byte === 110) {
      const litLen = scanLiteralWhole(bytes, offset, truncated, (at, ctx) =>
        invalid(ctx, at),
      );
      offset += litLen;
      return byte === 110 ? null : byte === 116;
    }
    if (byte === 45 || (byte >= 48 && byte <= 57)) {
      const start = offset;
      offset = scanNumberWhole(bytes, offset, truncated, (at) =>
        invalid(" in numeric literal", at),
      );
      const value: JSONNumber = {
        text: bytes.toString("latin1", start, offset),
      };
      numbers.add(value);
      return value;
    }
    return invalid(" looking for beginning of value");
  }

  function token(peeked = false): JSONValue | Delimiter {
    space();
    if (offset === len) fail(peeked ? "unexpected end of JSON input" : "EOF");
    const start = offset;
    const b0 = bytes[offset]!;
    const delimiter = b0 === 58 || b0 === 44 ? (offset++, b0) : 0;
    space();
    const next = offset < len ? bytes[offset]! : -1;
    const expected =
      state === STATE_OBJECT_COLON
        ? 58
        : (state === STATE_OBJECT_COMMA || state === STATE_ARRAY_COMMA) &&
            next !== 93 &&
            next !== 125
          ? 44
          : 0;
    if (delimiter !== expected) {
      offset = start;
      invalid(
        expected === 58
          ? " after object key"
          : expected === 44
            ? state === STATE_ARRAY_COMMA
              ? " after array element"
              : " after object key:value pair"
            : " looking for beginning of value",
      );
    }
    if (offset === len) fail(peeked ? "unexpected end of JSON input" : "EOF");
    const byte = bytes[offset]!;
    const needsKey =
      state === STATE_OBJECT_START || state === STATE_OBJECT_COMMA;
    if (byte === 91 || byte === 123) {
      if (needsKey) fail("object member name must be a string");
      offset++;
      tokenStack.push(state);
      state = byte === 91 ? STATE_ARRAY_START : STATE_OBJECT_START;
      return byte === 91 ? DELIM_LBRACKET : DELIM_LBRACE;
    }
    if (byte === 93 || byte === 125) {
      if (byte === 125 && state === STATE_OBJECT_COLON)
        fail("missing value after object key");
      if (
        byte === 93
          ? state !== STATE_ARRAY_START && state !== STATE_ARRAY_COMMA
          : state !== STATE_OBJECT_START && state !== STATE_OBJECT_COMMA
      )
        invalid(stateErrorContext[state]!);
      offset++;
      state = tokenStack.pop()!;
      endValue();
      return byte === 93 ? DELIM_RBRACKET : DELIM_RBRACE;
    }
    if (byte === 34 && needsKey) {
      const key = readString();
      state = STATE_OBJECT_COLON;
      return key;
    }
    const val = scalar();
    if (needsKey) fail("object member name must be a string");
    endValue();
    return val;
  }

  type Frame = {
    node: JSONValue[] | { [key: string]: JSONValue };
    array: boolean;
    fold: boolean;
    parentIsEvidenceParent: boolean;
    seen: Set<string> | null;
    order: string[] | null;
  };
  const frames: Frame[] = [];

  function value(
    fold: boolean,
    parentIsEvidenceParent: boolean,
    peeked = false,
  ): JSONValue {
    const next = token(peeked);
    if (!isDelimiter(next)) return next;
    if (next !== DELIM_LBRACKET && next !== DELIM_LBRACE) {
      return fail(
        `unexpected JSON delimiter ${quoteDiagnostic(next.delimiter)}`,
      );
    }
    if (frames.length >= 10000) fail("exceeded max depth");
    const array = next === DELIM_LBRACKET;
    const node = array ? [] : {};
    // Non-folded objects check duplicates directly via Object.hasOwn(node, name),
    // and key order is only recorded lazily if a numeric/array-index key appears.
    frames.push({
      node,
      array,
      fold,
      parentIsEvidenceParent,
      seen: !array && fold ? new Set() : null,
      order: null,
    });
    return node;
  }

  const result = value(options.foldCase ?? true, false);
  while (frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    space();
    if (offset === len || bytes[offset] === 93 || bytes[offset] === 125) {
      token(true);
      if (frame.order !== null) sourceOrder.set(frame.node, frame.order);
      frames.pop();
      continue;
    }
    if (frame.array) {
      (frame.node as JSONValue[]).push(
        value(frame.fold, frame.parentIsEvidenceParent, true),
      );
      continue;
    }
    const key = token(true);
    if (typeof key !== "string") fail("expected JSON property name");
    const name = key;
    const obj = frame.node as { [key: string]: JSONValue };
    let childFold = false;
    let childIsEvidenceParent = false;
    if (frame.fold) {
      const seen = frame.seen!;
      const folded = simpleFoldKey(name);
      if (seen.has(folded))
        fail(`duplicate JSON property ${quoteDiagnostic(name)}`);
      seen.add(folded);
      childFold =
        structChildren.has(folded) ||
        (folded === evidenceKey && frame.parentIsEvidenceParent);
      childIsEvidenceParent = childFold && evidenceParents.has(folded);
    } else if (Object.hasOwn(obj, name)) {
      fail(`duplicate JSON property ${quoteDiagnostic(name)}`);
    }
    const child = value(childFold, childIsEvidenceParent);
    if (frame.order === null && mayBeArrayIndexKey(name)) {
      frame.order = Object.keys(obj);
    }
    if (name === "__proto__") {
      Object.defineProperty(obj, name, {
        value: child,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      obj[name] = child;
    }
    if (frame.order !== null) frame.order.push(name);
  }
  space();
  if (offset < len) {
    // The duplicate guard requests one token, not a second complete value.
    token();
    fail("expected exactly one JSON value");
  }
  return result;
}

/**
 * Single-pass strict parser that retains exact `[start, end)` byte spans and
 * decoded values on every node, preserving source order and duplicate-key
 * diagnostics without requiring a second scan.
 */
export function parseStrictSpanned(
  input: string | Uint8Array,
  options: ParseStrictSpannedOptions = {},
): { bytes: Buffer; root: StrictNode } {
  const bytes = toBuffer(input);
  const len = bytes.length;
  const rejectSurrogates = options.rejectUnpairedSurrogates === true;
  let offset = 0;
  let state = STATE_TOP;
  const tokenStack: number[] = [];
  const strFlags: StringScanFlags = { hasEscape: false, hasNonAscii: false };
  let tokenStart = 0;
  const privateKey =
    options.privateMember === undefined
      ? undefined
      : simpleFoldKey(options.privateMember);
  let insidePrivate = false;

  function fail(message: string): never {
    throw new SyntaxError(
      insidePrivate ? `invalid ${options.privateMember}` : message,
    );
  }
  function truncated(): never {
    return fail("unexpected EOF");
  }
  function invalid(context: string, at = offset): never {
    return fail(`invalid character ${quoteCharacter(bytes, at)}${context}`);
  }

  function space(): void {
    while (offset < len) {
      const b = bytes[offset]!;
      if (b === 32 || b === 10 || b === 13 || b === 9) offset++;
      else break;
    }
  }

  function endValue(): void {
    if (state === STATE_ARRAY_START) state = STATE_ARRAY_COMMA;
    else if (state === STATE_OBJECT_COLON) state = STATE_OBJECT_COMMA;
  }

  function readString(): string {
    const start = offset;
    offset = scanStringFast(bytes, offset, truncated, fail, strFlags);
    return decodeScannedString(
      bytes,
      start,
      offset,
      strFlags.hasEscape,
      strFlags.hasNonAscii,
      rejectSurrogates,
    );
  }

  type TokenResult = StrictNode | Delimiter;

  function token(peeked = false): TokenResult {
    space();
    if (offset === len) fail(peeked ? "unexpected end of JSON input" : "EOF");
    const start = offset;
    const b0 = bytes[offset]!;
    const delimiter = b0 === 58 || b0 === 44 ? (offset++, b0) : 0;
    space();
    const next = offset < len ? bytes[offset]! : -1;
    const expected =
      state === STATE_OBJECT_COLON
        ? 58
        : (state === STATE_OBJECT_COMMA || state === STATE_ARRAY_COMMA) &&
            next !== 93 &&
            next !== 125
          ? 44
          : 0;
    if (delimiter !== expected) {
      offset = start;
      invalid(
        expected === 58
          ? " after object key"
          : expected === 44
            ? state === STATE_ARRAY_COMMA
              ? " after array element"
              : " after object key:value pair"
            : " looking for beginning of value",
      );
    }
    if (offset === len) fail(peeked ? "unexpected end of JSON input" : "EOF");
    tokenStart = offset;
    const byte = bytes[offset]!;
    const needsKey =
      state === STATE_OBJECT_START || state === STATE_OBJECT_COMMA;
    if (byte === 91 || byte === 123) {
      if (needsKey) fail("object member name must be a string");
      offset++;
      tokenStack.push(state);
      state = byte === 91 ? STATE_ARRAY_START : STATE_OBJECT_START;
      return byte === 91 ? DELIM_LBRACKET : DELIM_LBRACE;
    }
    if (byte === 93 || byte === 125) {
      if (byte === 125 && state === STATE_OBJECT_COLON)
        fail("missing value after object key");
      if (
        byte === 93
          ? state !== STATE_ARRAY_START && state !== STATE_ARRAY_COMMA
          : state !== STATE_OBJECT_START && state !== STATE_OBJECT_COMMA
      )
        invalid(stateErrorContext[state]!);
      offset++;
      state = tokenStack.pop()!;
      endValue();
      return byte === 93 ? DELIM_RBRACKET : DELIM_RBRACE;
    }
    if (byte === 34) {
      const value = readString();
      const node: StrictNode = {
        kind: "string",
        value,
        start: tokenStart,
        end: offset,
        ascii: !strFlags.hasNonAscii,
      };
      if (needsKey) {
        state = STATE_OBJECT_COLON;
        return node;
      }
      endValue();
      return node;
    }
    if (needsKey) {
      // Validate scalar first to match parseStrict's error precedence before key refusal.
      if (byte === 116 || byte === 102 || byte === 110) {
        offset += scanLiteralWhole(bytes, offset, truncated, (at, ctx) =>
          invalid(ctx, at),
        );
      } else if (byte === 45 || (byte >= 48 && byte <= 57)) {
        offset = scanNumberWhole(bytes, offset, truncated, (at) =>
          invalid(" in numeric literal", at),
        );
      } else {
        invalid(" looking for beginning of value");
      }
      fail("object member name must be a string");
    }
    if (byte === 116 || byte === 102 || byte === 110) {
      const litLen = scanLiteralWhole(bytes, offset, truncated, (at, ctx) =>
        invalid(ctx, at),
      );
      offset += litLen;
      endValue();
      return byte === 110
        ? { kind: "null", start: tokenStart, end: offset, ascii: true }
        : {
            kind: "bool",
            value: byte === 116,
            start: tokenStart,
            end: offset,
            ascii: true,
          };
    }
    if (byte === 45 || (byte >= 48 && byte <= 57)) {
      offset = scanNumberWhole(bytes, offset, truncated, (at) =>
        invalid(" in numeric literal", at),
      );
      endValue();
      return {
        kind: "number",
        text: bytes.toString("latin1", tokenStart, offset),
        start: tokenStart,
        end: offset,
        ascii: true,
      };
    }
    return invalid(" looking for beginning of value");
  }

  type MutableContainer =
    | {
        kind: "array";
        items: StrictNode[];
        start: number;
        end: number;
        ascii: boolean;
      }
    | {
        kind: "object";
        entries: [string, StrictNode][];
        start: number;
        end: number;
        ascii: boolean;
      };
  type Frame = {
    node: MutableContainer;
    fold: boolean;
    parentIsEvidenceParent: boolean;
    seen: Set<string> | null;
  };
  const frames: Frame[] = [];

  function value(
    fold: boolean,
    parentIsEvidenceParent: boolean,
    peeked = false,
  ): StrictNode {
    const next = token(peeked);
    if (!isDelimiter(next)) return next;
    if (next !== DELIM_LBRACKET && next !== DELIM_LBRACE) {
      return fail(
        `unexpected JSON delimiter ${quoteDiagnostic(next.delimiter)}`,
      );
    }
    if (frames.length >= 10000) fail("exceeded max depth");
    const isArray = next === DELIM_LBRACKET;
    const node: MutableContainer = isArray
      ? {
          kind: "array",
          items: [],
          start: tokenStart,
          end: tokenStart,
          ascii: true,
        }
      : {
          kind: "object",
          entries: [],
          start: tokenStart,
          end: tokenStart,
          ascii: true,
        };
    frames.push({
      node,
      fold,
      parentIsEvidenceParent,
      seen: isArray ? null : new Set(),
    });
    return node;
  }

  const root = value(options.foldCase ?? true, false);
  while (frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    // Back at the root object, the private member's value has ended.
    if (frames.length === 1) insidePrivate = false;
    space();
    if (offset === len || bytes[offset] === 93 || bytes[offset] === 125) {
      token(true);
      frame.node.end = offset;
      frames.pop();
      if (frames.length > 0 && !frame.node.ascii) {
        frames[frames.length - 1]!.node.ascii = false;
      }
      continue;
    }
    if (frame.node.kind === "array") {
      const child = value(frame.fold, frame.parentIsEvidenceParent, true);
      if (!child.ascii) frame.node.ascii = false;
      frame.node.items.push(child);
      continue;
    }
    const keyToken = token(true);
    if (isDelimiter(keyToken) || keyToken.kind !== "string") {
      fail("expected JSON property name");
    }
    if (!keyToken.ascii) frame.node.ascii = false;
    const name = keyToken.value;
    const seen = frame.seen!;
    const folded = frame.fold ? simpleFoldKey(name) : name;
    if (seen.has(folded))
      fail(`duplicate JSON property ${quoteDiagnostic(name)}`);
    seen.add(folded);
    const childFold =
      frame.fold &&
      (structChildren.has(folded) ||
        (folded === evidenceKey && frame.parentIsEvidenceParent));
    const childIsEvidenceParent = childFold && evidenceParents.has(folded);
    if (frames.length === 1 && privateKey !== undefined)
      insidePrivate = simpleFoldKey(name) === privateKey;
    const child = value(childFold, childIsEvidenceParent);
    if (!child.ascii) frame.node.ascii = false;
    frame.node.entries.push([name, child]);
  }
  space();
  if (offset < len) {
    token();
    fail("expected exactly one JSON value");
  }
  return { bytes, root };
}

/** Returns the duplicate guard's diagnostic, or null for unambiguous JSON. */
export function rejectDuplicateProperties(
  input: string | Uint8Array,
): string | null {
  try {
    parseStrict(input, { foldCase: true });
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

const foldedAllowedCache = new WeakMap<readonly string[], Set<string>>();

/** Rejects fields outside a fixed object shape using decoder diagnostics. */
export function requireFields(
  node: JSONValue,
  allowed: readonly string[],
  context: string,
): void {
  if (
    typeof node !== "object" ||
    node === null ||
    Array.isArray(node) ||
    isJSONNumber(node)
  )
    throw new TypeError(`${context}: expected JSON object`);
  let names = foldedAllowedCache.get(allowed);
  if (names === undefined) {
    names = new Set(allowed.map(simpleFoldKey));
    foldedAllowedCache.set(allowed, names);
  }
  for (const [key] of entriesInSourceOrder(node))
    if (!names.has(simpleFoldKey(key)))
      throw new Error(`json: unknown field ${quoteDiagnostic(key)}`);
}
