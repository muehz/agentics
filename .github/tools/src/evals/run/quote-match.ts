/** Match a grader's citation to Markdown without weakening what it must quote. */

// A fenced block, or a code span within one paragraph. Otherwise one marker.
const markers =
  /(?<!`)(`{3,})(?!`)[\s\S]*?(?<!`)\1(?!`)|(?<!`)(`{1,2})(?!`)(?:(?!\n[^\S\n]*\n)[\s\S])*?(?<!`)\2(?!`)|\*\*|`/g;

// Two asterisks are literal in a glob, between word characters (an exponent) or
// alone between spaces (an operator).
function literal(before: string, after: string): boolean {
  return (
    /[/*]/.test(before + after) ||
    (/[\p{L}\p{N}_]/u.test(before) && /[\p{L}\p{N}_]/u.test(after)) ||
    (before.trim() === "" && after.trim() === "")
  );
}

// Joins wrapped lines and drops bold and code markers. Blank lines, list
// markers and every other character stay significant, including asterisks and
// backticks inside code. Underscores and single asterisks stay too because they
// occur in identifiers and globs. An ambiguous marker stays, so it needs an
// exact quote.
function plain(text: string): string {
  return text
    .replace(markers, (match: string, ...rest: unknown[]) => {
      const [fence, ticks, offset] = rest as [string?, string?, number?];
      const width = (fence ?? ticks)?.length;
      if (width) return match.slice(width, -width);
      if (match !== "**") return "";
      const before = text.charAt(offset! - 1);
      return literal(before, text.charAt(offset! + 2)) ? match : "";
    })
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/([^\n])\n(?=[^\n])/g, "$1 ")
    .trim();
}

/** Accept an exact quote, or one that differs only by line wrapping, bold or code markers. */
export function quotesMarkdown(
  passage: string | Buffer,
  quote: string,
): boolean {
  if (passage.includes(quote)) return true;
  // Malformed bytes decode to U+FFFD, which must not match a quoted U+FFFD.
  if (quote.includes("\ufffd")) return false;
  const wanted = plain(quote);
  // A quote made only of markers would otherwise match every passage.
  return wanted !== "" && plain(passage.toString()).includes(wanted);
}
