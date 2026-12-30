/** Match a grader's citation to Markdown without weakening what it must quote. */

// Joins wrapped lines and drops bold and code markers. Blank lines, list
// markers and every other character stay significant. Underscores and single
// asterisks stay too because they occur in identifiers and globs.
function plain(text: string): string {
  return text
    .replace(/\*\*|`/g, "")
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
