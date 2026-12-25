import { encodeByteString } from "./byte-string.ts";
import {
  foldCodePoint,
  isPrintableCodePoint,
  lowerCodePoint,
  upperCodePoint,
} from "./unicode-tables.ts";

// Go unicode.IsSpace non-ASCII set: includes U+0085 and excludes U+FEFF.
function isNonAsciiSpace(code: number): boolean {
  return (
    code === 0x0085 ||
    code === 0x00a0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000
  );
}

function isSpaceUnit(code: number): boolean {
  if (code <= 0x20) return code === 0x20 || (code >= 0x09 && code <= 0x0d);
  if (code < 0x85 || code > 0x3000) return false;
  return isNonAsciiSpace(code);
}

// Any string free of code units >= U+D800 has identical UTF-16 and UTF-8 order;
// V8 checks one-byte strings against this class in O(1).
const highCodeUnit = /[\ud800-\uffff]/;

export function compareBytes(a: string, b: string): number {
  if (a === b) return 0;
  if (!highCodeUnit.test(a) && !highCodeUnit.test(b)) return a < b ? -1 : 1;
  const lenA = a.length;
  const lenB = b.length;
  const minLen = lenA < lenB ? lenA : lenB;
  // Below U+D800, UTF-16 code-unit order matches UTF-8 byte order exactly.
  for (let i = 0; i < minLen; i++) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(i);
    if (ca !== cb) {
      if (ca < 0xd800 && cb < 0xd800) return ca < cb ? -1 : 1;
      return Math.sign(
        Buffer.compare(encodeByteString(a), encodeByteString(b)),
      );
    }
    if (ca >= 0xd800) {
      return Math.sign(
        Buffer.compare(encodeByteString(a), encodeByteString(b)),
      );
    }
  }
  return lenA < lenB ? -1 : 1;
}

export function sortBytes(list: readonly string[]): string[] {
  const copy = [...list];
  let allLow = true;
  for (let i = 0; i < copy.length; i++) {
    if (highCodeUnit.test(copy[i]!)) {
      allLow = false;
      break;
    }
  }
  if (allLow) return copy.sort();
  return copy.sort(compareBytes);
}

export function trimSpace(text: string): string {
  const len = text.length;
  let start = 0;
  while (start < len) {
    const c = text.charCodeAt(start);
    if (c === 0x20 || (c >= 0x09 && c <= 0x0d)) {
      start++;
    } else if (c >= 0x85 && c <= 0x3000 && isNonAsciiSpace(c)) {
      start++;
    } else {
      break;
    }
  }
  if (start === len) return "";
  let end = len;
  while (end > start) {
    const c = text.charCodeAt(end - 1);
    if (c === 0x20 || (c >= 0x09 && c <= 0x0d)) {
      end--;
    } else if (c >= 0x85 && c <= 0x3000 && isNonAsciiSpace(c)) {
      end--;
    } else {
      break;
    }
  }
  return start === 0 && end === len ? text : text.slice(start, end);
}

export function trimLeftSpaces(text: string): string {
  const len = text.length;
  let start = 0;
  while (start < len) {
    const c = text.charCodeAt(start);
    if (c === 0x20 || (c >= 0x09 && c <= 0x0d)) {
      start++;
    } else if (c >= 0x85 && c <= 0x3000 && isNonAsciiSpace(c)) {
      start++;
    } else {
      break;
    }
  }
  return start === 0 ? text : text.slice(start);
}

export function fields(text: string): string[] {
  const len = text.length;
  const out: string[] = [];
  let i = 0;
  while (i < len) {
    while (i < len && isSpaceUnit(text.charCodeAt(i))) i++;
    if (i === len) break;
    const start = i;
    while (i < len && !isSpaceUnit(text.charCodeAt(i))) i++;
    out.push(text.slice(start, i));
  }
  return out;
}

export function oneLine(text: string): string {
  return fields(text).join(" ");
}

const shortEscapes: Record<number, string> = {
  7: "\\a",
  8: "\\b",
  9: "\\t",
  10: "\\n",
  11: "\\v",
  12: "\\f",
  13: "\\r",
};
function escapedRune(char: string): string {
  const code = char.codePointAt(0)!;
  if (shortEscapes[code]) return shortEscapes[code];
  if (code < 0x20 || code === 0x7f)
    return `\\x${code.toString(16).padStart(2, "0")}`;
  if (code <= 0xffff) return `\\u${code.toString(16).padStart(4, "0")}`;
  return `\\U${code.toString(16).padStart(8, "0")}`;
}

export function quoteDiagnostic(text: string): string {
  let result = '"';
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code >= 0xdc80 && code <= 0xdcff)
      result += `\\x${(code - 0xdc00).toString(16).padStart(2, "0")}`;
    else if (char === '"' || char === "\\") result += `\\${char}`;
    else if (isPrintableCodePoint(code)) result += char;
    else result += escapedRune(char);
  }
  return result + '"';
}
export function terminalLiteral(text: string): string {
  return Array.from(text, (char) =>
    /^\p{Cc}$/u.test(char) ? escapedRune(char) : char,
  ).join("");
}

function mapCodePoints(
  text: string,
  firstNonAscii: number,
  asciiTransform: (prefix: string) => string,
  mapFn: (code: number) => number,
): string {
  let out =
    firstNonAscii > 0 ? asciiTransform(text.slice(0, firstNonAscii)) : "";
  const len = text.length;
  let chunkStart = firstNonAscii;
  for (let i = firstNonAscii; i < len;) {
    const c = text.charCodeAt(i);
    let code = c;
    let width = 1;
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
      const lo = text.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        code = ((c - 0xd800) << 10) + (lo - 0xdc00) + 0x10000;
        width = 2;
      }
    }
    // Malformed byte markers (U+DC80..U+DCFF) fold/convert as U+FFFD.
    const inputCode = width === 1 && c >= 0xdc80 && c <= 0xdcff ? 0xfffd : code;
    const mapped = mapFn(inputCode);
    if (mapped !== code) {
      if (i > chunkStart) out += text.slice(chunkStart, i);
      out += String.fromCodePoint(mapped);
      chunkStart = i + width;
    }
    i += width;
  }
  if (chunkStart < len) out += text.slice(chunkStart);
  return out;
}

const toUpperAscii = (s: string) => s.toUpperCase();
const toLowerAscii = (s: string) => s.toLowerCase();

export function simpleFoldKey(text: string): string {
  const len = text.length;
  let hasLower = false;
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0x80) return mapCodePoints(text, i, toUpperAscii, foldCodePoint);
    if (c >= 0x61 && c <= 0x7a) hasLower = true;
  }
  return hasLower ? text.toUpperCase() : text;
}

export function toLower(text: string): string {
  const len = text.length;
  let hasUpper = false;
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0x80) return mapCodePoints(text, i, toLowerAscii, lowerCodePoint);
    if (c >= 0x41 && c <= 0x5a) hasUpper = true;
  }
  return hasUpper ? text.toLowerCase() : text;
}

export function toUpper(text: string): string {
  const len = text.length;
  let hasLower = false;
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0x80) return mapCodePoints(text, i, toUpperAscii, upperCodePoint);
    if (c >= 0x61 && c <= 0x7a) hasLower = true;
  }
  return hasLower ? text.toUpperCase() : text;
}
