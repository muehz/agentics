import { quoteDiagnostic, trimSpace } from "../encoding/text.ts";
import { isPrintableCodePoint } from "../encoding/unicode-tables.ts";

export type JsonValue = {
  raw: string;
  kind: "object" | "array" | "string" | "number" | "boolean" | "null";
  value?: string | number | boolean | null;
  members?: readonly (readonly [string, JsonValue])[];
  elements?: readonly JsonValue[];
};

export class StreamError extends Error {
  readonly ordinal: number;
  constructor(ordinal: number, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "StreamError";
    this.ordinal = ordinal;
  }
}

// Decode lazily: an event's typed error precedes syntax errors in later values.
export function* decodeValues(text: string): Generator<JsonValue> {
  let position = 0;
  const whitespace = () => {
    while (/[ \t\r\n]/.test(text[position] ?? "") && position < text.length)
      position++;
  };
  function invalid(context = "looking for beginning of value"): never {
    if (position === text.length) throw new SyntaxError("unexpected EOF");
    const character = String.fromCodePoint(text.codePointAt(position)!);
    const quoted =
      character === "'"
        ? "\\'"
        : character === '"'
          ? '"'
          : quoteDiagnostic(character).slice(1, -1);
    throw new SyntaxError(`invalid character '${quoted}' ${context}`);
  }
  function string(): string {
    const invalidEscape = (what: string): never => {
      const quoted = Array.from(what).some(
        (char) =>
          char === "`" ||
          char === "\ufffd" ||
          trimSpace(char) === "" ||
          !isPrintableCodePoint(char.codePointAt(0)!),
      )
        ? quoteDiagnostic(what)
        : "`" + what + "`";
      throw new SyntaxError(`invalid escape sequence ${quoted} in string`);
    };
    const start = position++;
    while (position < text.length) {
      const c = text[position++]!;
      if (c === '"')
        return (JSON.parse(text.slice(start, position)) as string).replace(
          /[\ud800-\udfff]/gu,
          "\ufffd",
        );
      if (c.charCodeAt(0) < 32) {
        position--;
        invalid("in string");
      }
      if (c !== "\\") continue;
      if (position === text.length) invalid();
      const escape = text[position++]!;
      if (escape === "u") {
        const digits = text.slice(position, position + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(digits)) {
          if (digits.length < 4 && /^[0-9a-fA-F]*$/.test(digits)) {
            position = text.length;
            invalid();
          }
          invalidEscape(text.slice(position - 2, position + 4));
        }
        position += 4;
      } else if (!'"\\/bfnrt'.includes(escape)) {
        invalidEscape(text.slice(position - 2, position));
      }
    }
    invalid();
  }
  function atom(): JsonValue {
    const start = position;
    const c = text[position];
    if (c === '"') {
      const value = string();
      return { kind: "string", raw: text.slice(start, position), value };
    }
    for (const literal of ["null", "true", "false"] as const) {
      if (c !== literal[0]) continue;
      for (const expected of literal) {
        if (text[position] !== expected) invalid(`in literal ${literal}`);
        position++;
      }
      return {
        kind: literal === "null" ? "null" : "boolean",
        raw: literal,
        value: literal === "null" ? null : literal === "true",
      };
    }
    if (c === "-" || (c !== undefined && /[0-9]/.test(c))) {
      if (c === "-") position++;
      if (text[position] === "0") position++;
      else {
        if (!/[1-9]/.test(text[position] ?? "")) invalid("in numeric literal");
        while (/[0-9]/.test(text[position] ?? "")) position++;
      }
      if (text[position] === ".") {
        position++;
        if (!/[0-9]/.test(text[position] ?? ""))
          invalid("after decimal point in numeric literal");
        while (/[0-9]/.test(text[position] ?? "")) position++;
      }
      if (text[position] === "e" || text[position] === "E") {
        position++;
        if (text[position] === "+" || text[position] === "-") position++;
        if (!/[0-9]/.test(text[position] ?? ""))
          invalid("in exponent of numeric literal");
        while (/[0-9]/.test(text[position] ?? "")) position++;
      }
      const raw = text.slice(start, position);
      return { kind: "number", raw, value: Number(raw) };
    }
    return invalid();
  }
  function read(): JsonValue {
    type Frame = {
      start: number;
      close: string;
      first: boolean;
      key: string;
      members: [string, JsonValue][];
      elements: JsonValue[];
    };
    const stack: Frame[] = [];
    const begin = (): JsonValue | undefined => {
      const c = text[position];
      if (c !== "{" && c !== "[") return atom();
      if (stack.length === 10000) throw new SyntaxError("exceeded max depth");
      stack.push({
        start: position++,
        close: c === "{" ? "}" : "]",
        first: true,
        key: "",
        members: [],
        elements: [],
      });
      return undefined;
    };
    const finish = (): JsonValue => {
      const frame = stack.pop()!;
      const raw = text.slice(frame.start, ++position);
      return frame.close === "}"
        ? { kind: "object", raw, members: frame.members }
        : { kind: "array", raw, elements: frame.elements };
    };
    let value = begin();
    while (true) {
      if (value !== undefined) {
        if (stack.length === 0) return value;
        const frame = stack[stack.length - 1]!;
        if (frame.close === "}") frame.members.push([frame.key, value]);
        else frame.elements.push(value);
        whitespace();
        if (text[position] === frame.close) {
          value = finish();
          continue;
        }
        if (text[position] !== ",")
          invalid(
            frame.close === "}"
              ? "after object key:value pair"
              : "after array element",
          );
        position++;
        value = undefined;
      }
      const frame = stack[stack.length - 1]!;
      whitespace();
      if (frame.first && text[position] === frame.close) {
        value = finish();
        continue;
      }
      frame.first = false;
      if (frame.close === "}") {
        if (text[position] !== '"')
          invalid("looking for beginning of object key string");
        frame.key = string();
        whitespace();
        if (text[position] !== ":") invalid("after object key");
        position++;
        whitespace();
      }
      value = begin();
    }
  }
  for (let ordinal = 1; ; ordinal++) {
    whitespace();
    if (position === text.length) return;
    let value: JsonValue;
    try {
      value = read();
    } catch (cause) {
      throw new StreamError(ordinal, cause);
    }
    yield value;
  }
}

/**
 * Rewrites a decodeValues literal or number diagnostic for `text` to the
 * stable wire diagnostic wording, which names the expected literal byte and
 * reports every malformed number as `in numeric literal`. decodeValues words
 * both more loosely, so a caller that reports its text passes it through here.
 */
export function formatJsonSyntaxError(text: string, message: string): string {
  message = message.replace(
    / (?:after decimal point in|in exponent of) numeric literal$/,
    " in numeric literal",
  );
  const match = message.match(/ in literal (null|true|false)$/);
  if (!match) return message;
  const literal = match[1]!;
  // The diagnostic carries no offset, so find the first literal outside a
  // string that breaks off; decoding stops at the first error.
  let inString = false,
    escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch !== literal[0]) continue;
    let n = 1;
    while (n < literal.length && text[i + n] === literal[n]) n++;
    if (n === literal.length) {
      i += n - 1;
      continue;
    }
    if (i + n >= text.length) return message;
    const actual = String.fromCodePoint(text.codePointAt(i + n)!);
    const quoted =
      actual === "'"
        ? "\\'"
        : actual === '"'
          ? '"'
          : quoteDiagnostic(actual).slice(1, -1);
    if (message === `invalid character '${quoted}' in literal ${literal}`)
      return `${message} (expecting '${literal[n]}')`;
  }
  return message;
}

// All consumers here use ASCII field names. Handle the two additional
// Unicode simple-fold equivalents of ASCII letters.
function fold(name: string): string {
  return name.replace(/[a-zſK]/g, (c) =>
    c === "ſ" ? "S" : c === "K" ? "K" : c.toUpperCase(),
  );
}

export function structField(
  object: JsonValue,
  name: string,
): JsonValue | undefined {
  let value: JsonValue | undefined;
  for (const [key, incoming] of object.members ?? []) {
    if (fold(key) === fold(name)) value = incoming;
  }
  return value;
}

export function rawField(object: JsonValue, name: string): string | undefined {
  return structField(object, name)?.raw;
}

type FieldKind = "string" | "pointer" | "raw";
type Assigned<K extends FieldKind> = K extends "raw"
  ? JsonValue | undefined
  : K extends "pointer"
    ? string | null
    : string;
type Decoded<S extends Record<string, FieldKind>> = {
  [K in keyof S]: Assigned<S[K]>;
};

// A type error is sticky even if a later duplicate supplies a valid value.
// Null leaves scalar strings unchanged and clears string pointers.
export function decodeStruct<S extends Record<string, FieldKind>>(
  object: JsonValue,
  schema: S,
): Decoded<S> {
  const result: Record<string, string | null | JsonValue | undefined> = {};
  const entries = Object.entries(schema);
  for (const [name, kind] of entries)
    result[name] =
      kind === "string" ? "" : kind === "pointer" ? null : undefined;
  if (object.kind === "null") return result as Decoded<S>;
  const expectedType = `struct { ${entries.map(([name, kind]) => `${fieldName(name)} ${kind === "raw" ? "jsontext.Value" : kind === "pointer" ? "*string" : "string"} "json:\\"${name}\\""`).join("; ")} }`;
  if (object.kind !== "object")
    throw new TypeError(
      `json: cannot unmarshal ${object.kind === "boolean" ? "bool" : object.kind} into Go value of type ${expectedType}`,
    );
  let error: TypeError | undefined;
  for (const [key, value] of object.members!) {
    const destination =
      entries.find(([name]) => key === name) ??
      entries.find(([name]) => fold(key) === fold(name));
    if (!destination) continue;
    const [name, kind] = destination;
    if (kind === "raw") result[name] = value;
    else if (value.kind === "null") {
      if (kind === "pointer") result[name] = null;
    } else if (value.kind === "string") result[name] = value.value as string;
    else
      error ??= new TypeError(
        `json: cannot unmarshal ${value.kind === "boolean" ? "bool" : value.kind} into Go struct field .${key} of type string`,
      );
  }
  if (error) throw error;
  return result as Decoded<S>;
}

function fieldName(name: string): string {
  return (
    (
      {
        id: "ID",
        aggregated_output: "Output",
        exit_code: "ExitCode",
      } as Record<string, string>
    )[name] ?? name[0]!.toUpperCase() + name.slice(1)
  );
}
