import {
  decodeString,
  quoteCharacter,
  scanLiteral,
  scanNumber,
  scanString,
  wholeInput,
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
  const keys = new Set([
    ...(sourceOrder.get(node) ?? []),
    ...Object.keys(node),
  ]);
  return [...keys]
    .filter((key) => Object.hasOwn(node, key))
    .map((key) => [key, node[key]!]);
}

const structChildren = new Set(
  [
    "assertions",
    "claims",
    "observation",
    "bank_feedback",
    "actions",
    "artifacts",
    "turns",
  ].map(simpleFoldKey),
);
const evidenceKey = simpleFoldKey("evidence");
const evidenceParents = new Set(["assertions", "claims"].map(simpleFoldKey));

type State =
  | "top"
  | "arrayStart"
  | "arrayComma"
  | "objectStart"
  | "objectColon"
  | "objectComma";
type Delimiter = { delimiter: "[" | "]" | "{" | "}" };

/** Reads exactly one value, preserving number spelling and refusing ambiguous properties. */
export function parseStrict(
  input: string | Uint8Array,
  options: { foldCase?: boolean } = {},
): JSONValue {
  const bytes = typeof input === "string" ? Buffer.from(input) : input;
  const window = wholeInput(bytes);
  let offset = 0;
  let state: State = "top";
  const tokenStack: State[] = [];
  const fail = (message: string): never => {
    throw new SyntaxError(message);
  };
  const space = () => {
    while ([9, 10, 13, 32].includes(bytes[offset] ?? -1)) offset++;
  };
  const truncated = () => fail("unexpected EOF");
  const invalid = (context: string, at = offset): never =>
    fail(`invalid character ${quoteCharacter(bytes, at)}${context}`);
  function tokenError(): never {
    const contexts: Record<State, string> = {
      top: " looking for beginning of value",
      arrayStart: " looking for beginning of value",
      arrayComma: " after array element",
      objectStart: " looking for beginning of value",
      objectColon: " after object key:value pair",
      objectComma: " after object key:value pair",
    };
    return invalid(contexts[state]);
  }
  function endValue() {
    if (state === "arrayStart") state = "arrayComma";
    else if (state === "objectColon") state = "objectComma";
  }
  function string(): string {
    const start = offset;
    offset = scanString(bytes, offset, window, truncated, fail);
    return decodeString(bytes, start, offset);
  }
  function scalar(): JSONValue {
    const byte = bytes[offset]!;
    if (byte === 34) return string();
    const literal = scanLiteral(
      bytes,
      offset,
      window,
      truncated,
      (at, context) => invalid(context, at),
    );
    if (literal) {
      const [text, kind] = literal;
      offset += text.length;
      return kind === "null" ? null : text === "true";
    }
    if (byte === 45 || (byte >= 48 && byte <= 57)) {
      const start = offset;
      offset = scanNumber(bytes, offset, window, truncated, (at) =>
        invalid(" in numeric literal", at),
      );
      const value: JSONNumber = {
        text: Buffer.from(bytes.subarray(start, offset)).toString("ascii"),
      };
      numbers.add(value);
      return value;
    }
    return invalid(" looking for beginning of value");
  }
  function token(peeked = false): JSONValue | Delimiter {
    space();
    if (offset === bytes.length)
      fail(peeked ? "unexpected end of JSON input" : "EOF");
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
    if (delimiter !== expected) {
      offset = start;
      invalid(
        expected === 58
          ? " after object key"
          : expected === 44
            ? state === "arrayComma"
              ? " after array element"
              : " after object key:value pair"
            : " looking for beginning of value",
      );
    }
    if (offset === bytes.length)
      fail(peeked ? "unexpected end of JSON input" : "EOF");
    const byte = bytes[offset]!;
    const needsKey = state === "objectStart" || state === "objectComma";
    if (byte === 91 || byte === 123) {
      if (needsKey) fail("object member name must be a string");
      offset++;
      tokenStack.push(state);
      state = byte === 91 ? "arrayStart" : "objectStart";
      return { delimiter: byte === 91 ? "[" : "{" };
    }
    if (byte === 93 || byte === 125) {
      if (byte === 125 && state === "objectColon")
        fail("missing value after object key");
      if (
        byte === 93
          ? state !== "arrayStart" && state !== "arrayComma"
          : state !== "objectStart" && state !== "objectComma"
      )
        tokenError();
      offset++;
      state = tokenStack.pop()!;
      endValue();
      return { delimiter: byte === 93 ? "]" : "}" };
    }
    if (byte === 34 && needsKey) {
      const key = string();
      state = "objectColon";
      return key;
    }
    const value = scalar();
    if (needsKey) fail("object member name must be a string");
    endValue();
    return value;
  }

  type Frame = {
    node: JSONValue[] | { [key: string]: JSONValue };
    array: boolean;
    fold: boolean;
    parent: string;
    seen: Set<string>;
  };
  const frames: Frame[] = [];
  function value(fold: boolean, parent: string, peeked = false): JSONValue {
    const next = token(peeked);
    if (next === null || typeof next !== "object" || isJSONNumber(next))
      return next as JSONValue;
    const delimiter = (next as Delimiter).delimiter;
    if (delimiter !== "[" && delimiter !== "{")
      return fail(`unexpected JSON delimiter ${quoteDiagnostic(delimiter)}`);
    if (frames.length >= 10000) fail("exceeded max depth");
    const array = delimiter === "[";
    const node = array ? [] : {};
    if (!array) sourceOrder.set(node, []);
    frames.push({ node, array, fold, parent, seen: new Set() });
    return node;
  }
  const result = value(options.foldCase ?? true, "");
  while (frames.length) {
    const frame = frames[frames.length - 1]!;
    space();
    if (
      offset === bytes.length ||
      bytes[offset] === 93 ||
      bytes[offset] === 125
    ) {
      token(true);
      frames.pop();
      continue;
    }
    if (frame.array) {
      (frame.node as JSONValue[]).push(value(frame.fold, frame.parent, true));
      continue;
    }
    const key = token(true);
    if (typeof key !== "string") fail("expected JSON property name");
    const name = key as string;
    const folded = frame.fold ? simpleFoldKey(name) : name;
    if (frame.seen.has(folded))
      fail(`duplicate JSON property ${quoteDiagnostic(name)}`);
    frame.seen.add(folded);
    const keyFold = simpleFoldKey(name);
    const childFold =
      frame.fold &&
      (structChildren.has(keyFold) ||
        (keyFold === evidenceKey &&
          evidenceParents.has(simpleFoldKey(frame.parent))));
    const child = value(childFold, name);
    Object.defineProperty(frame.node, name, {
      value: child,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    sourceOrder.get(frame.node)!.push(name);
  }
  space();
  if (offset < bytes.length) {
    // The duplicate guard requests one token, not a second complete value.
    token();
    fail("expected exactly one JSON value");
  }
  return result;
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
  const names = new Set(allowed.map(simpleFoldKey));
  for (const [key] of entriesInSourceOrder(node))
    if (!names.has(simpleFoldKey(key)))
      throw new Error(`json: unknown field ${quoteDiagnostic(key)}`);
}
