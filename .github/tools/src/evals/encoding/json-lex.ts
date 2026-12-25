import { quoteDiagnostic } from "./text.ts";

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export class UnpairedSurrogateError extends SyntaxError {
  constructor() {
    super("unpaired surrogate");
    this.name = "UnpairedSurrogateError";
  }
}

/** Mutable flags filled by `scanStringFast` to avoid per-string allocations. */
export interface StringScanFlags {
  hasEscape: boolean;
  hasNonAscii: boolean;
}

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
  let low = 0x80;
  let high = 0xbf;
  if (first === 0xe0) low = 0xa0;
  else if (first === 0xed) high = 0x9f;
  else if (first === 0xf0) low = 0x90;
  else if (first === 0xf4) high = 0x8f;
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

/** Decodes UTF-8 bytes, replacing each malformed byte individually with U+FFFD (Go semantics). */
function decodeUtf8PerByte(
  bytes: Uint8Array,
  start: number,
  end: number,
): string {
  if (start === end) return "";
  const slice = bytes.subarray(start, end);
  try {
    return utf8.decode(slice);
  } catch {
    // Fall back to byte-by-byte replacement matching Go utf8.DecodeRune.
  }
  let out = "";
  let chunkStart = start;
  for (let offset = start; offset < end;) {
    const first = bytes[offset]!;
    if (first < 0x80) {
      offset++;
      continue;
    }
    const width =
      first >= 0xc2 && first <= 0xdf
        ? 2
        : first >= 0xe0 && first <= 0xef
          ? 3
          : first >= 0xf0 && first <= 0xf4
            ? 4
            : 0;
    if (width !== 0 && offset + width <= end) {
      const b1 = bytes[offset + 1]!;
      let valid = false;
      if (width === 2) {
        valid = (b1 & 0xc0) === 0x80;
      } else if (width === 3) {
        const b2 = bytes[offset + 2]!;
        valid =
          (b2 & 0xc0) === 0x80 &&
          (first === 0xe0
            ? b1 >= 0xa0 && b1 <= 0xbf
            : first === 0xed
              ? b1 >= 0x80 && b1 <= 0x9f
              : (b1 & 0xc0) === 0x80);
      } else {
        const b2 = bytes[offset + 2]!;
        const b3 = bytes[offset + 3]!;
        valid =
          (b2 & 0xc0) === 0x80 &&
          (b3 & 0xc0) === 0x80 &&
          (first === 0xf0
            ? b1 >= 0x90 && b1 <= 0xbf
            : first === 0xf4
              ? b1 >= 0x80 && b1 <= 0x8f
              : (b1 & 0xc0) === 0x80);
      }
      if (valid) {
        offset += width;
        continue;
      }
    }
    if (offset > chunkStart)
      out += utf8.decode(bytes.subarray(chunkStart, offset));
    out += "\ufffd";
    offset++;
    chunkStart = offset;
  }
  if (chunkStart < end) out += utf8.decode(bytes.subarray(chunkStart, end));
  return out;
}

const isHex = (byte: number) =>
  (byte >= 48 && byte <= 57) ||
  (byte >= 65 && byte <= 70) ||
  (byte >= 97 && byte <= 102);

const isSimpleEscape = (byte: number) =>
  byte === 0x22 ||
  byte === 0x5c ||
  byte === 0x2f ||
  byte === 0x62 ||
  byte === 0x66 ||
  byte === 0x6e ||
  byte === 0x72 ||
  byte === 0x74;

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
    } else if (!isSimpleEscape(escape)) {
      invalidEscape(bytes, offset - 2, 2, window.limit(), invalid);
    }
  }
}

// 1 for unescaped printable ASCII string bytes (0x20..0x7f excluding '"' and '\\').
const SAFE_STR_BYTE = (() => {
  const table = new Uint8Array(256);
  for (let i = 0x20; i <= 0x7f; i++) table[i] = 1;
  table[0x22] = 0;
  table[0x5c] = 0;
  return table;
})();

/**
 * Fast whole-buffer string scanner that tracks escapes and non-ASCII bytes in
 * `flags` without per-byte window calls or rune decoding.
 */
export function scanStringFast(
  bytes: Uint8Array,
  at: number,
  truncated: () => never,
  invalid: (message: string) => never,
  flags: StringScanFlags,
): number {
  const len = bytes.length;
  let offset = at + 1;
  let hasEscape = false;
  let hasNonAscii = false;
  while (offset < len) {
    while (offset < len && SAFE_STR_BYTE[bytes[offset]!] === 1) offset++;
    if (offset >= len) break;
    const byte = bytes[offset]!;
    if (byte === 0x22) {
      flags.hasEscape = hasEscape;
      flags.hasNonAscii = hasNonAscii;
      return offset + 1;
    }
    if (byte < 0x20) {
      invalid(
        `invalid character ${quoteCharacter(bytes, offset, len)} in string`,
      );
    }
    if (byte >= 0x80) {
      // Valid UTF-8 continuation bytes are all >= 0x80, so scanning byte-by-byte
      // reaches the exact same next ASCII delimiter or control byte.
      hasNonAscii = true;
      offset++;
      continue;
    }
    // byte === 0x5c ('\\')
    hasEscape = true;
    offset++;
    if (offset === len) truncated();
    const escape = bytes[offset++]!;
    if (escape === 0x75) {
      for (let i = 0; i < 4; i++) {
        if (offset === len) truncated();
        if (!isHex(bytes[offset]!))
          invalidEscape(bytes, offset - i - 2, 6, len, invalid);
        offset++;
      }
    } else if (!isSimpleEscape(escape)) {
      invalidEscape(bytes, offset - 2, 2, len, invalid);
    }
  }
  return truncated();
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

function hexValue(b: number): number {
  return b <= 57 ? b - 48 : b <= 70 ? b - 55 : b - 87;
}

function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * Decodes an already validated JSON string slice `[start, end)` (including its
 * outer quotes) using the flags captured during scanning.
 */
export function decodeScannedString(
  buf: Buffer,
  start: number,
  end: number,
  hasEscape: boolean,
  hasNonAscii: boolean,
  rejectUnpairedSurrogates = false,
): string {
  const innerStart = start + 1;
  const innerEnd = end - 1;
  if (innerStart >= innerEnd) return "";
  if (!hasEscape) {
    return hasNonAscii
      ? decodeUtf8PerByte(buf, innerStart, innerEnd)
      : buf.toString("latin1", innerStart, innerEnd);
  }
  let out = "";
  let pos = innerStart;
  while (pos < innerEnd) {
    const slash = buf.indexOf(0x5c, pos);
    const chunkEnd = slash === -1 || slash >= innerEnd ? innerEnd : slash;
    if (chunkEnd > pos) {
      out += hasNonAscii
        ? decodeUtf8PerByte(buf, pos, chunkEnd)
        : buf.toString("latin1", pos, chunkEnd);
    }
    if (chunkEnd === innerEnd) break;
    const esc = buf[slash + 1]!;
    pos = slash + 2;
    switch (esc) {
      case 0x22:
        out += '"';
        break;
      case 0x5c:
        out += "\\";
        break;
      case 0x2f:
        out += "/";
        break;
      case 0x62:
        out += "\b";
        break;
      case 0x66:
        out += "\f";
        break;
      case 0x6e:
        out += "\n";
        break;
      case 0x72:
        out += "\r";
        break;
      case 0x74:
        out += "\t";
        break;
      case 0x75: {
        const code =
          (hexValue(buf[pos]!) << 12) |
          (hexValue(buf[pos + 1]!) << 8) |
          (hexValue(buf[pos + 2]!) << 4) |
          hexValue(buf[pos + 3]!);
        pos += 4;
        if (code < 0xd800 || code > 0xdfff) {
          out += String.fromCharCode(code);
        } else if (
          code <= 0xdbff &&
          pos + 6 <= innerEnd &&
          buf[pos] === 0x5c &&
          buf[pos + 1] === 0x75
        ) {
          const lo =
            (hexValue(buf[pos + 2]!) << 12) |
            (hexValue(buf[pos + 3]!) << 8) |
            (hexValue(buf[pos + 4]!) << 4) |
            hexValue(buf[pos + 5]!);
          if (lo >= 0xdc00 && lo <= 0xdfff) {
            out += String.fromCharCode(code, lo);
            pos += 6;
          } else if (rejectUnpairedSurrogates) {
            throw new UnpairedSurrogateError();
          } else {
            out += "\ufffd";
          }
        } else if (rejectUnpairedSurrogates) {
          throw new UnpairedSurrogateError();
        } else {
          out += "\ufffd";
        }
        break;
      }
    }
  }
  return out;
}

export function decodeString(
  bytes: Uint8Array,
  start: number,
  end: number,
): string {
  const innerStart = start + 1;
  const innerEnd = end - 1;
  if (innerStart >= innerEnd) return "";
  let hasEscape = false;
  let hasNonAscii = false;
  for (let i = innerStart; i < innerEnd; i++) {
    const b = bytes[i]!;
    if (b === 0x5c) hasEscape = true;
    else if (b >= 0x80) hasNonAscii = true;
  }
  return decodeScannedString(
    asBuffer(bytes),
    start,
    end,
    hasEscape,
    hasNonAscii,
    false,
  );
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

const litTrue = ["true", "bool"] as const;
const litFalse = ["false", "bool"] as const;
const litNull = ["null", "null"] as const;

/** Scans the literal whose first byte is at `at`, or reports the mismatch. */
export function scanLiteral(
  bytes: Uint8Array,
  at: number,
  window: Window,
  truncated: () => never,
  invalid: (offset: number, context: string) => never,
): readonly [string, "bool" | "null"] | null {
  const first = bytes[at];
  const literal =
    first === 116
      ? litTrue
      : first === 102
        ? litFalse
        : first === 110
          ? litNull
          : null;
  if (!literal) return null;
  const text = literal[0];
  for (let i = 0; i < text.length; i++) {
    window.need(at + i);
    if (at + i === bytes.length) truncated();
    if (bytes[at + i] !== text.charCodeAt(i))
      invalid(at + i, ` in literal ${text} (expecting '${text[i]}')`);
  }
  return literal;
}
