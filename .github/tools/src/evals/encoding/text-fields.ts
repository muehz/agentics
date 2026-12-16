import { trimSpace } from "./text.ts";

export { fields, trimSpace } from "./text.ts";

const runeError = 0xfffd;

/**
 * Uses the same Unicode White_Space table as trimSpace.
 */
export function isWhitespaceCodePoint(codePoint: number): boolean {
  return trimSpace(String.fromCodePoint(codePoint)) === "";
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
