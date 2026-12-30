/** Match a grader's citation to Markdown without weakening what it must quote. */

// Only these markers may be missing from a quote. A pair must close inside its
// own block, so a lone marker is literal. Asterisks that touch a letter on the
// outside or a slash on the inside belong to an exponent or a glob.
const codeSpan = /(?<![`\\])(`+)(?!`)(.*?[^`])\1(?!`)/g;
const bold =
  /(?<![\p{L}\p{N}_/*\\])\*\*(?![\s*/])(?:.*?[^\s*/\\])??\*\*(?![\p{L}\p{N}_/*])/gu;
const fence = /^(?:[\s>]|[-*+]\s|\d+[.)]\s)*(`{3,}|~{3,})(.*)$/;
const listItem = /^\s*(?:[-*+]|\d+[.)])\s+/;
const blockStart = /^(?:[-*+]\s|\d+[.)]\s|#|>|\|)/;

interface Passage {
  text: string;
  /** Start of each optional marker, and its length. */
  markers: Map<number, number>;
}

/** The column where a line starts, or where its text starts after a list marker. */
function column(line: string, marker = /^\s*/): number {
  return (marker.exec(line)?.[0] ?? "").replaceAll("\t", "    ").length;
}

function unwrap(lines: readonly string[]): string {
  return lines
    .map((line) => line.trim())
    .join("\n")
    .replace(/([^\n])\n(?=[^\n])/g, "$1 ");
}

/**
 * Joins wrapped prose and finds its paired markers. Fenced content stays exact,
 * except that a `text` fence holds a prompt, whose lines can also be wrapped.
 * Extra indentation can be code or nesting, so that line stays exact too.
 */
function read(markdown: string): Passage {
  const passage: Passage = { text: "", markers: new Map() };
  let block: string[] = [];
  let open: string | undefined;
  let prompt = false;
  // Where the text of the current block starts.
  let margin = 0;
  let previous: "prose" | "blank" | "exact" = "blank";
  const append = (text: string, kind: typeof previous) => {
    if (passage.text !== "" || kind === "blank")
      passage.text += previous === "prose" && kind === "prose" ? " " : "\n";
    previous = kind;
    const start = passage.text.length;
    passage.text += text;
    return start;
  };
  const flush = () => {
    if (!block.length) return;
    const text = unwrap(block);
    const start = append(text, "prose");
    block = [];
    if (prompt) return;
    // Hide code, whose asterisks are literal, before looking for bold pairs.
    const prose = text.replace(
      codeSpan,
      (span: string, ticks: string, _, at) => {
        const offset = start + (at as number);
        passage.markers.set(offset, ticks.length);
        passage.markers.set(offset + span.length - ticks.length, ticks.length);
        return "\0".repeat(span.length);
      },
    );
    for (const { 0: pair, index } of prose.matchAll(bold)) {
      passage.markers.set(start + index, 2);
      passage.markers.set(start + index + pair.length - 2, 2);
    }
  };
  for (const line of markdown.split(/\r?\n/)) {
    const [, run, info] = fence.exec(line) ?? [];
    if (open !== undefined && run?.startsWith(open) && info!.trim() === "") {
      flush();
      append(line, "exact");
      open = undefined;
      prompt = false;
    } else if (open !== undefined && !prompt) {
      append(line, "exact");
    } else if (
      open === undefined &&
      run &&
      !(run[0] === "`" && info!.includes("`"))
    ) {
      flush();
      append(line, "exact");
      open = run;
      prompt = info!.trim() === "text";
    } else if (line.trim() === "") {
      flush();
      append("", "blank");
    } else {
      const indent = column(line);
      const starts = blockStart.test(line.trim());
      const indented = block.length
        ? !starts && indent > margin
        : indent >= margin + 4;
      if (indented) {
        flush();
        append(line, "exact");
        continue;
      }
      if (starts) flush();
      if (listItem.test(line)) margin = column(line, listItem);
      else if (!block.length) margin = indent;
      block.push(line);
    }
  }
  flush();
  return passage;
}

function matchesAt({ text, markers }: Passage, at: number, quote: string) {
  for (let i = 0; i < quote.length;) {
    const width = markers.get(at);
    if (width) {
      if (quote.startsWith(text.slice(at, at + width), i)) i += width;
      at += width;
    } else if (text[at++] !== quote[i++]) return false;
  }
  return true;
}

/** Accept an exact quote, or one that differs only by line wrapping or by leaving out bold or code markers. */
export function quotesMarkdown(
  passage: string | Buffer,
  quote: string,
): boolean {
  if (passage.includes(quote)) return true;
  // Malformed bytes decode to U+FFFD, which must not match a quoted U+FFFD.
  if (quote.includes("\ufffd")) return false;
  const wanted = unwrap(quote.split(/\r?\n/)).trim();
  if (wanted === "") return false;
  const source = read(passage.toString());
  for (let at = 0; at < source.text.length; at++)
    if (matchesAt(source, at, wanted)) return true;
  return false;
}
