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

// 1 for unescaped printable ASCII string characters (0x20..0x7f excluding '"' and '\\').
const SAFE_STR_CHAR = (() => {
  const table = new Uint8Array(128);
  for (let i = 0x20; i <= 0x7f; i++) table[i] = 1;
  table[34] = 0;
  table[92] = 0;
  return table;
})();

function isHexCode(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
}

function hexValue(c: number): number {
  return c <= 57 ? c - 48 : c <= 70 ? c - 55 : c - 87;
}

function decodeEscapedText(
  text: string,
  innerStart: number,
  innerEnd: number,
  hasSurrogate: boolean,
): string {
  let out = "";
  let pos = innerStart;
  let hadUnicodeEscape = false;
  while (pos < innerEnd) {
    const slash = text.indexOf("\\", pos);
    const chunkEnd = slash === -1 || slash >= innerEnd ? innerEnd : slash;
    if (chunkEnd > pos) out += text.slice(pos, chunkEnd);
    if (chunkEnd === innerEnd) break;
    const esc = text.charCodeAt(slash + 1);
    pos = slash + 2;
    switch (esc) {
      case 34:
        out += '"';
        break;
      case 92:
        out += "\\";
        break;
      case 47:
        out += "/";
        break;
      case 98:
        out += "\b";
        break;
      case 102:
        out += "\f";
        break;
      case 110:
        out += "\n";
        break;
      case 114:
        out += "\r";
        break;
      case 116:
        out += "\t";
        break;
      case 117: {
        const code =
          (hexValue(text.charCodeAt(pos)) << 12) |
          (hexValue(text.charCodeAt(pos + 1)) << 8) |
          (hexValue(text.charCodeAt(pos + 2)) << 4) |
          hexValue(text.charCodeAt(pos + 3));
        pos += 4;
        if (code >= 0xd800 && code <= 0xdfff) hadUnicodeEscape = true;
        out += String.fromCharCode(code);
        break;
      }
    }
  }
  return hasSurrogate || hadUnicodeEscape
    ? out.replace(/[\ud800-\udfff]/gu, "\ufffd")
    : out;
}

// Decode lazily: an event's typed error precedes syntax errors in later values.
export function* decodeValues(text: string): Generator<JsonValue> {
  const len = text.length;
  let position = 0;

  const whitespace = () => {
    while (position < len) {
      const c = text.charCodeAt(position);
      if (c === 32 || c === 9 || c === 13 || c === 10) position++;
      else break;
    }
  };

  function invalid(context = "looking for beginning of value"): never {
    if (position >= len) throw new SyntaxError("unexpected EOF");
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
    let hasEscape = false;
    let hasSurrogate = false;
    while (position < len) {
      while (position < len) {
        const ch = text.charCodeAt(position);
        if (ch < 128 && SAFE_STR_CHAR[ch] === 1) position++;
        else break;
      }
      if (position >= len) break;
      const c = text.charCodeAt(position++);
      if (c === 34) {
        const innerStart = start + 1;
        const innerEnd = position - 1;
        if (innerStart >= innerEnd) return "";
        if (!hasEscape) {
          const slice = text.slice(innerStart, innerEnd);
          return hasSurrogate
            ? slice.replace(/[\ud800-\udfff]/gu, "\ufffd")
            : slice;
        }
        return decodeEscapedText(text, innerStart, innerEnd, hasSurrogate);
      }
      if (c < 32) {
        position--;
        invalid("in string");
      }
      if (c >= 0xd800 && c <= 0xdfff) {
        hasSurrogate = true;
        continue;
      }
      if (c !== 92) continue;
      hasEscape = true;
      if (position === len) invalid();
      const esc = text.charCodeAt(position++);
      if (esc === 117) {
        let validHex = true;
        let i = 0;
        for (; i < 4; i++) {
          if (position + i >= len) {
            position = len;
            invalid();
          }
          if (!isHexCode(text.charCodeAt(position + i))) {
            validHex = false;
            break;
          }
        }
        if (!validHex) {
          invalidEscape(text.slice(position - 2, position + 4));
        }
        position += 4;
      } else if (
        esc !== 34 &&
        esc !== 92 &&
        esc !== 47 &&
        esc !== 98 &&
        esc !== 102 &&
        esc !== 110 &&
        esc !== 114 &&
        esc !== 116
      ) {
        invalidEscape(text.slice(position - 2, position));
      }
    }
    return invalid();
  }

  function atom(): JsonValue {
    const start = position;
    if (position >= len) return invalid();
    const c = text.charCodeAt(position);
    if (c === 34) {
      const value = string();
      return { kind: "string", raw: text.slice(start, position), value };
    }
    if (c === 110) {
      for (let i = 0; i < 4; i++) {
        if (text.charCodeAt(position) !== "null".charCodeAt(i))
          invalid("in literal null");
        position++;
      }
      return { kind: "null", raw: "null", value: null };
    }
    if (c === 116) {
      for (let i = 0; i < 4; i++) {
        if (text.charCodeAt(position) !== "true".charCodeAt(i))
          invalid("in literal true");
        position++;
      }
      return { kind: "boolean", raw: "true", value: true };
    }
    if (c === 102) {
      for (let i = 0; i < 5; i++) {
        if (text.charCodeAt(position) !== "false".charCodeAt(i))
          invalid("in literal false");
        position++;
      }
      return { kind: "boolean", raw: "false", value: false };
    }
    if (c === 45 || (c >= 48 && c <= 57)) {
      if (c === 45) position++;
      if (position < len && text.charCodeAt(position) === 48) {
        position++;
      } else {
        const d0 = position < len ? text.charCodeAt(position) : -1;
        if (d0 < 49 || d0 > 57) invalid("in numeric literal");
        position++;
        while (position < len) {
          const d = text.charCodeAt(position);
          if (d >= 48 && d <= 57) position++;
          else break;
        }
      }
      if (position < len && text.charCodeAt(position) === 46) {
        position++;
        const d0 = position < len ? text.charCodeAt(position) : -1;
        if (d0 < 48 || d0 > 57)
          invalid("after decimal point in numeric literal");
        position++;
        while (position < len) {
          const d = text.charCodeAt(position);
          if (d >= 48 && d <= 57) position++;
          else break;
        }
      }
      if (position < len) {
        const e = text.charCodeAt(position);
        if (e === 101 || e === 69) {
          position++;
          if (position < len) {
            const sign = text.charCodeAt(position);
            if (sign === 43 || sign === 45) position++;
          }
          const d0 = position < len ? text.charCodeAt(position) : -1;
          if (d0 < 48 || d0 > 57) invalid("in exponent of numeric literal");
          position++;
          while (position < len) {
            const d = text.charCodeAt(position);
            if (d >= 48 && d <= 57) position++;
            else break;
          }
        }
      }
      const raw = text.slice(start, position);
      return { kind: "number", raw, value: Number(raw) };
    }
    return invalid();
  }

  function read(): JsonValue {
    type Frame = {
      start: number;
      close: number;
      first: boolean;
      key: string;
      members: [string, JsonValue][];
      elements: JsonValue[];
    };
    const stack: Frame[] = [];
    const begin = (): JsonValue | undefined => {
      if (position >= len) return atom();
      const c = text.charCodeAt(position);
      if (c !== 123 && c !== 91) return atom();
      if (stack.length === 10000) throw new SyntaxError("exceeded max depth");
      stack.push({
        start: position++,
        close: c === 123 ? 125 : 93,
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
      return frame.close === 125
        ? { kind: "object", raw, members: frame.members }
        : { kind: "array", raw, elements: frame.elements };
    };
    let value = begin();
    while (true) {
      if (value !== undefined) {
        if (stack.length === 0) return value;
        const frame = stack[stack.length - 1]!;
        if (frame.close === 125) frame.members.push([frame.key, value]);
        else frame.elements.push(value);
        whitespace();
        if (position < len && text.charCodeAt(position) === frame.close) {
          value = finish();
          continue;
        }
        if (position >= len || text.charCodeAt(position) !== 44)
          invalid(
            frame.close === 125
              ? "after object key:value pair"
              : "after array element",
          );
        position++;
        value = undefined;
      }
      const frame = stack[stack.length - 1]!;
      whitespace();
      if (
        frame.first &&
        position < len &&
        text.charCodeAt(position) === frame.close
      ) {
        value = finish();
        continue;
      }
      frame.first = false;
      if (frame.close === 125) {
        if (position >= len || text.charCodeAt(position) !== 34)
          invalid("looking for beginning of object key string");
        frame.key = string();
        whitespace();
        if (position >= len || text.charCodeAt(position) !== 58)
          invalid("after object key");
        position++;
        whitespace();
      }
      value = begin();
    }
  }
  for (let ordinal = 1; ; ordinal++) {
    whitespace();
    if (position === len) return;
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
  const len = name.length;
  let hasLower = false;
  for (let i = 0; i < len; i++) {
    const c = name.charCodeAt(i);
    if (c >= 0x80) {
      return name.replace(/[a-zſK]/g, (ch) =>
        ch === "ſ" ? "S" : ch === "K" ? "K" : ch.toUpperCase(),
      );
    }
    if (c >= 0x61 && c <= 0x7a) hasLower = true;
  }
  return hasLower ? name.toUpperCase() : name;
}

export function structField(
  object: JsonValue,
  name: string,
): JsonValue | undefined {
  const members = object.members;
  if (members === undefined) return undefined;
  const target = fold(name);
  let value: JsonValue | undefined;
  for (let i = 0; i < members.length; i++) {
    const entry = members[i]!;
    if (entry[0] === name || fold(entry[0]) === target) value = entry[1];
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
  for (const name in schema) {
    if (!Object.hasOwn(schema, name)) continue;
    const kind = schema[name]!;
    result[name] =
      kind === "string" ? "" : kind === "pointer" ? null : undefined;
  }
  if (object.kind === "null") return result as Decoded<S>;
  if (object.kind !== "object") {
    const entries = Object.entries(schema);
    const expectedType = `struct { ${entries.map(([name, kind]) => `${fieldName(name)} ${kind === "raw" ? "jsontext.Value" : kind === "pointer" ? "*string" : "string"} "json:\\"${name}\\""`).join("; ")} }`;
    throw new TypeError(
      `json: cannot unmarshal ${object.kind === "boolean" ? "bool" : object.kind} into Go value of type ${expectedType}`,
    );
  }
  let error: TypeError | undefined;
  let foldedMap: Map<string, string> | undefined;
  const members = object.members!;
  for (let i = 0; i < members.length; i++) {
    const entry = members[i]!;
    const key = entry[0];
    const value = entry[1];
    let name: string | undefined;
    if (Object.hasOwn(schema, key)) {
      name = key;
    } else {
      if (foldedMap === undefined) {
        foldedMap = new Map<string, string>();
        for (const field in schema) {
          if (Object.hasOwn(schema, field)) foldedMap.set(fold(field), field);
        }
      }
      name = foldedMap.get(fold(key));
    }
    if (name === undefined) continue;
    const kind = schema[name]!;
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
