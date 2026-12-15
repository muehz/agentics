import { decodeByteString } from "./byte-string.ts";
import { quoteDiagnostic } from "./text.ts";

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * The bytes a streaming scanner may inspect. The decoder reads its input in
 * growing chunks and quotes an offending character from the bytes buffered so
 * far, so a character split across a chunk boundary is quoted as its first
 * byte. `need` makes the byte at an offset available; `limit` is the end of
 * what is available now.
 */
export interface Window {
  need(offset: number): void;
  limit(): number;
}

export function wholeInput(bytes: Uint8Array): Window {
  return { need() {}, limit: () => bytes.length };
}

export function runeAt(
  bytes: Uint8Array,
  at: number,
  limit = bytes.length,
): { text: string; size: number } | null {
  const first = bytes[at]!;
  if (first < 0x80) return { text: String.fromCharCode(first), size: 1 };
  const size =
    first >= 0xc2 && first < 0xe0
      ? 2
      : first >= 0xe0 && first < 0xf0
        ? 3
        : first >= 0xf0 && first < 0xf5
          ? 4
          : 0;
  if (!size || at + size > limit) return null;
  try {
    return { text: utf8.decode(bytes.subarray(at, at + size)), size };
  } catch {
    return null;
  }
}

/** Reports whether the bytes begin with a whole rune, valid or not, as utf8.FullRune does. */
function fullRune(bytes: Uint8Array, at: number, limit: number): boolean {
  const available = limit - at;
  if (available <= 0) return false;
  const first = bytes[at]!;
  const size =
    first >= 0xc2 && first <= 0xdf
      ? 2
      : first >= 0xe0 && first <= 0xef
        ? 3
        : first >= 0xf0 && first <= 0xf4
          ? 4
          : 1;
  if (available >= size) return true;
  const [low, high] =
    first === 0xe0
      ? [0xa0, 0xbf]
      : first === 0xed
        ? [0x80, 0x9f]
        : first === 0xf0
          ? [0x90, 0xbf]
          : first === 0xf4
            ? [0x80, 0x8f]
            : [0x80, 0xbf];
  if (available > 1 && (bytes[at + 1]! < low || bytes[at + 1]! > high))
    return true;
  return available > 2 && (bytes[at + 2]! < 0x80 || bytes[at + 2]! > 0xbf);
}

/** Quotes the offending character for a diagnostic. */
export function quoteCharacter(
  bytes: Uint8Array,
  at: number,
  limit = bytes.length,
): string {
  const rune = runeAt(bytes, at, limit);
  if (!rune) return `'\\x${bytes[at]!.toString(16).padStart(2, "0")}'`;
  if (rune.text === "'") return "'\\''";
  if (rune.text === '"') return "'\"'";
  return "'" + quoteDiagnostic(rune.text).slice(1, -1) + "'";
}

/** Replaces each invalid UTF-8 byte separately. */
function replaceInvalid(bytes: Uint8Array): string {
  return decodeByteString(bytes).replace(
    /[\udc80-\udcff]/g,
    (marker, index: number, text: string) =>
      index > 0 &&
      text.charCodeAt(index - 1) >= 0xd800 &&
      text.charCodeAt(index - 1) <= 0xdbff
        ? marker
        : "\ufffd",
  );
}

const isHex = (byte: number) =>
  (byte >= 48 && byte <= 57) ||
  (byte >= 65 && byte <= 70) ||
  (byte >= 97 && byte <= 102);

/**
 * Scans a quoted string starting at `at` and returns the offset after its
 * closing quote.
 */
export function scanString(
  bytes: Uint8Array,
  at: number,
  window: Window,
  truncated: () => never,
  invalid: (message: string) => never,
): number {
  let offset = at + 1;
  for (;;) {
    window.need(offset);
    if (offset === bytes.length) truncated();
    const byte = bytes[offset]!;
    if (byte === 0x22) return offset + 1;
    if (byte < 0x20)
      invalid(
        `invalid character ${quoteCharacter(bytes, offset, window.limit())} in string`,
      );
    if (byte >= 0x80) {
      // Buffer more input before classifying an incomplete character.
      let rune = runeAt(bytes, offset, window.limit());
      while (
        !rune &&
        !fullRune(bytes, offset, window.limit()) &&
        window.limit() < bytes.length
      ) {
        window.need(window.limit());
        rune = runeAt(bytes, offset, window.limit());
      }
      offset += rune?.size ?? 1;
      continue;
    }
    offset++;
    if (byte !== 0x5c) continue;
    window.need(offset);
    if (offset === bytes.length) truncated();
    const escape = bytes[offset++]!;
    if (escape === 0x75) {
      for (let i = 0; i < 4; i++) {
        window.need(offset);
        if (offset === bytes.length) truncated();
        if (!isHex(bytes[offset]!))
          invalidEscape(bytes, offset - i - 2, 6, window.limit(), invalid);
        offset++;
      }
    } else if (
      ![0x22, 0x5c, 0x2f, 0x62, 0x66, 0x6e, 0x72, 0x74].includes(escape)
    ) {
      invalidEscape(bytes, offset - 2, 2, window.limit(), invalid);
    }
  }
}

function invalidEscape(
  bytes: Uint8Array,
  start: number,
  size: number,
  limit: number,
  invalid: (message: string) => never,
): never {
  const raw = bytes.subarray(start, Math.min(start + size, limit));
  let text = "";
  let quoted = "";
  let needsQuote = false;
  for (let i = 0; i < raw.length;) {
    const rune = runeAt(raw, i);
    if (!rune) {
      needsQuote = true;
      text += "\ufffd";
      quoted += `\\x${raw[i]!.toString(16).padStart(2, "0")}`;
      i++;
      continue;
    }
    const escaped = quoteDiagnostic(rune.text).slice(1, -1);
    if (
      rune.text === "`" ||
      rune.text === "\ufffd" ||
      /^\s$/u.test(rune.text) ||
      (rune.text !== "\\" && rune.text !== '"' && escaped.startsWith("\\"))
    )
      needsQuote = true;
    text += rune.text;
    quoted += escaped;
    i += rune.size;
  }
  return invalid(
    `invalid escape sequence ${needsQuote ? `"${quoted}"` : "`" + text + "`"} in string`,
  );
}

export function decodeString(
  bytes: Uint8Array,
  start: number,
  end: number,
): string {
  const decoded = JSON.parse(
    replaceInvalid(bytes.subarray(start, end)),
  ) as string;
  return Array.from(decoded, (rune) => {
    const code = rune.codePointAt(0)!;
    return code >= 0xd800 && code <= 0xdfff ? "\ufffd" : rune;
  }).join("");
}

const isDigit = (byte: number | undefined) =>
  byte !== undefined && byte >= 48 && byte <= 57;

/** Scans a number literal and returns its end offset. */
export function scanNumber(
  bytes: Uint8Array,
  at: number,
  window: Window,
  truncated: () => never,
  invalid: (offset: number) => never,
): number {
  let offset = at;
  const peek = () => {
    window.need(offset);
    return bytes[offset];
  };
  const digits = () => {
    while (isDigit(peek())) offset++;
  };
  if (peek() === 45) offset++;
  if (peek() === undefined) truncated();
  if (peek() === 48) offset++;
  else {
    if (!isDigit(peek())) invalid(offset);
    digits();
  }
  if (peek() === 46) {
    offset++;
    if (peek() === undefined) truncated();
    if (!isDigit(peek())) invalid(offset);
    digits();
  }
  if (peek() === 101 || peek() === 69) {
    offset++;
    if (peek() === 43 || peek() === 45) offset++;
    if (peek() === undefined) truncated();
    if (!isDigit(peek())) invalid(offset);
    digits();
  }
  return offset;
}

const literals = [
  ["true", "bool"],
  ["false", "bool"],
  ["null", "null"],
] as const;

/** Scans the literal whose first byte is at `at`, or reports the mismatch. */
export function scanLiteral(
  bytes: Uint8Array,
  at: number,
  window: Window,
  truncated: () => never,
  invalid: (offset: number, context: string) => never,
): readonly [string, "bool" | "null"] | null {
  const literal = literals.find(([text]) => text.charCodeAt(0) === bytes[at]);
  if (!literal) return null;
  const [text] = literal;
  for (let i = 0; i < text.length; i++) {
    window.need(at + i);
    if (at + i === bytes.length) truncated();
    if (bytes[at + i] !== text.charCodeAt(i))
      invalid(at + i, ` in literal ${text} (expecting '${text[i]}')`);
  }
  return literal;
}
