import { encodeByteString } from "./byte-string.ts";
import {
  foldCodePoint,
  isPrintableCodePoint,
  lowerCodePoint,
  upperCodePoint,
} from "./unicode-tables.ts";

const whiteSpace =
  "\\u0009-\\u000d\\u0020\\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const trimBoth = new RegExp(`^[${whiteSpace}]+|[${whiteSpace}]+$`, "gu");
const trimLeft = new RegExp(`^[${whiteSpace}]+`, "u");
const separators = new RegExp(`[${whiteSpace}]+`, "u");

export function compareBytes(a: string, b: string): number {
  return Math.sign(Buffer.compare(encodeByteString(a), encodeByteString(b)));
}
export function sortBytes(list: readonly string[]): string[] {
  return [...list].sort(compareBytes);
}
export function trimSpace(text: string): string {
  return text.replace(trimBoth, "");
}
export function trimLeftSpaces(text: string): string {
  return text.replace(trimLeft, "");
}
export function fields(text: string): string[] {
  const trimmed = trimSpace(text);
  return trimmed === "" ? [] : trimmed.split(separators);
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
    else if (isPrintableCodePoint(char.codePointAt(0)!)) result += char;
    else result += escapedRune(char);
  }
  return result + '"';
}
export function terminalLiteral(text: string): string {
  return Array.from(text, (char) =>
    /^\p{Cc}$/u.test(char) ? escapedRune(char) : char,
  ).join("");
}

export function simpleFoldKey(text: string): string {
  return Array.from(text, (char) => {
    const code = char.codePointAt(0)!;
    return String.fromCodePoint(
      foldCodePoint(code >= 0xdc80 && code <= 0xdcff ? 0xfffd : code),
    );
  }).join("");
}

export function toLower(text: string): string {
  return Array.from(text, (char) => {
    const code = char.codePointAt(0)!;
    // Case conversion replaces each malformed byte with U+FFFD.
    return String.fromCodePoint(
      lowerCodePoint(code >= 0xdc80 && code <= 0xdcff ? 0xfffd : code),
    );
  }).join("");
}

export function toUpper(text: string): string {
  return Array.from(text, (char) => {
    const code = char.codePointAt(0)!;
    // Case conversion replaces each malformed byte with U+FFFD.
    return String.fromCodePoint(
      upperCodePoint(code >= 0xdc80 && code <= 0xdcff ? 0xfffd : code),
    );
  }).join("");
}
