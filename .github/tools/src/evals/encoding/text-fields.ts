export { fields, trimSpace } from "./text.ts";

const runeError = 0xfffd;

/**
 * Uses the same Unicode White_Space table as trimSpace.
 */
export function isWhitespaceCodePoint(codePoint: number): boolean {
  if (codePoint <= 0x20)
    return codePoint === 0x20 || (codePoint >= 0x09 && codePoint <= 0x0d);
  if (codePoint < 0x85 || codePoint > 0x3000) return false;
  return (
    codePoint === 0x0085 ||
    codePoint === 0x00a0 ||
    codePoint === 0x1680 ||
    (codePoint >= 0x2000 && codePoint <= 0x200a) ||
    codePoint === 0x2028 ||
    codePoint === 0x2029 ||
    codePoint === 0x202f ||
    codePoint === 0x205f ||
    codePoint === 0x3000
  );
}

/**
 * Splits text around maximal runs of code points satisfying the predicate and
 * drops empty fields. An invalid byte reaches the predicate as U+FFFD, while
 * the field keeps its original U+DC80-U+DCFF marker.
 */
export function fieldsFunc(
  text: string,
  predicate: (codePoint: number) => boolean,
): string[] {
  const result: string[] = [];
  let field = "";
  for (const char of text) {
    const code = char.codePointAt(0)!;
    const separator = predicate(
      code >= 0xdc80 && code <= 0xdcff ? runeError : code,
    );
    if (!separator) {
      field += char;
      continue;
    }
    if (field !== "") result.push(field);
    field = "";
  }
  if (field !== "") result.push(field);
  return result;
}
