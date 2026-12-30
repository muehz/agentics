/** Match a grader's citation to Markdown without weakening what it must quote. */

// Only these markers may be missing from a quote. A pair must close inside its
// own block, so a lone marker is literal. Asterisks that touch a letter on the
// outside or a slash on the inside belong to an exponent or a glob.
const codeSpan = /(?<![`\\])(`+)(?!`)(.*?[^`])\1(?!`)/g;
const bold =
  /(?<![\p{L}\p{N}_/*\\])\*\*(?![\s*/])(?:.*?[^\s*/\\])??\*\*(?![\p{L}\p{N}_/*])/gu;
const listItem = /^\s*(?:[-*+]|\d+[.)])\s+/;
const blockStart = /^(?:[-*+]\s|\d+[.)]\s|#|\|)/;
// After any list markers: a fence, or a line this parser does not interpret.
const list = String.raw`^\s*(?:(?:[-*+]|\d+[.)])\s+)*`;
const fence = new RegExp(list + String.raw`(\`{3,}|~{3,})(.*)$`);
const html = new RegExp(list + String.raw`<([a-z!/?].*)$`, "i");
const rawTag = /^(?:pre|script|style|textarea)(?![\w-])/i;
const rawTagEnd = /<\/(?:pre|script|style|textarea)>/i;
const never = () => false;
const quoted = new RegExp(list + ">");
const nestedCode =
  /^\s*(?:(?:[-*+]|\d+[.)])\s+)*(?:[-*+]|\d+[.)])(?: {5}| *\t)/;

const heading = new RegExp(list + String.raw`#{1,6}(?:\s|$)`);
// A thematic break, or the line under a heading.
const rule = /^\s*(?:([-*_])(?:\s*\1){2,}|=+|-+)\s*$/;
// An item without text does not reliably hold the lines below it.
const emptyItem = /^\s*(?:(?:[-*+]|\d+[.)])\s+)*(?:[-*+]|\d+[.)])\s*$/;

// Markers are literal inside a tag, a link address or a URL. A simple one has
// none to confuse, so only the others make the rest of their block literal.
const simpleLink =
  /<\/?[a-z][^\s<>"'`*\0]*>|\]\([^\s()<>`*\\\0]*\)|\]\[[^\s[\]`*\\\0]*\]|(?::\/\/|www\.)[^\s<>()[\]`*\0]*(?=[)\].,;:!?]*(?:\s|$))/gi;
const literalLink = /<[a-z!/?]|\][([:]|:\/\/|www\./i;
const tableRule = /^[\s>|:-]+$/;

// A subject or grader can write long repetitive text. Beyond these limits only an
// exact quote is accepted, so that matching cannot stall a run.
const maxSource = 200_000;
const maxBlock = 4_000;
const maxSteps = 5_000_000;

interface Passage {
  text: string;
  /** Where a wrapped line was joined by a space, and the break it replaced. */
  wraps: Map<number, string>;
  /** Joined breaks that a quote has to keep. */
  hard: Set<number>;
  /** Start of each prose line, and the indentation removed from it. */
  indents: Map<number, string>;
  /** Start of each optional marker or run of trailing spaces, and its length. */
  markers: Map<number, number>;
}

/** The column where a line starts, or where its text starts after a list marker. */
function column(line: string, marker = /^\s*/): number {
  let width = 0;
  for (const char of marker.exec(line)?.[0] ?? "")
    width += char === "\t" ? 4 - (width % 4) : 1;
  return width;
}

/**
 * Joins wrapped prose and finds its paired markers. Every other line stays
 * exact: fenced, indented or quoted text, HTML and front matter. A `text` fence
 * holds a prompt, whose lines can also be wrapped. Where the nesting is unclear,
 * the rest of the passage stays exact.
 */
function read(markdown: string): Passage {
  const passage: Passage = {
    text: "",
    wraps: new Map(),
    hard: new Set(),
    indents: new Map(),
    markers: new Map(),
  };
  const lines = markdown.split(/\r?\n/);
  const isRule = (line = "") =>
    line.includes("|") && line.includes("-") && tableRule.test(line);
  const table = lines.some((line) => isRule(line));
  let block: string[] = [];
  let prompt = false;
  // Whether a line ends the current exact region. Unset outside one.
  let ends: ((line: string) => boolean) | undefined;
  // Where the text of the current block starts.
  let margin = 0;
  // Where the text of the innermost list item starts.
  let container = 0;
  // After a block quote, unmarked lines can still belong to it.
  let lazy = false;
  // Whether markers before this line could pair with ones after it. Block ends are
  // not always certain, so text stays exact until the next blank line.
  let unclear = false;
  // Inside a table, every line is a row.
  let rows = false;
  // Whether the last line that had text was exact.
  let literal = false;
  const append = (text: string, kind: "prose" | "blank" | "exact") => {
    if (passage.text !== "" || kind === "blank") passage.text += "\n";
    if (kind !== "blank") literal = kind === "exact";
    const start = passage.text.length;
    passage.text += text;
    return start;
  };
  const flush = () => {
    if (!block.length) return;
    const parts = block.map((line, index) =>
      index < block.length - 1 ? line.trimStart() : line.trim(),
    );
    const text = parts.join(" ");
    const leads = block.map((line) => /^\s*/.exec(line)![0]);
    if (text.length > maxBlock) {
      for (const line of block) append(line, "exact");
      block = [];
      unclear = true;
      return;
    }
    const start = append(text, "prose");
    let at = start - 1;
    for (const [index, line] of parts.entries()) {
      if (index) passage.wraps.set(at, "\n" + leads[index]!);
      passage.indents.set(at + 1, leads[index]!);
      if (/(?: {2}|\\)$/.test(line)) passage.hard.add(at + 1 + line.length);
      const kept = line.trimEnd().length;
      if (kept < line.length)
        passage.markers.set(at + 1 + kept, line.length - kept);
      at += line.length + 1;
    }
    block = [];
    // Code is literal, so its trailing spaces are required and its asterisks are
    // hidden before looking for bold pairs.
    let literalFrom = unclear ? start : Infinity;
    const prose = text.replace(
      codeSpan,
      (span: string, ticks: string, _, at) => {
        const first = start + (at as number);
        // Code cannot span two cells.
        if (table && span.includes("|"))
          literalFrom = Math.min(literalFrom, first);
        const last = first + span.length - ticks.length;
        for (let i = first; i < last; i++) {
          passage.markers.delete(i);
          passage.hard.delete(i);
        }
        if (!prompt)
          passage.markers.set(first, ticks.length).set(last, ticks.length);
        return "\0".repeat(span.length);
      },
    );
    if (prompt) return;
    const stray = prose.indexOf("`");
    if (stray >= 0) literalFrom = Math.min(literalFrom, start + stray);
    const link = prose
      .replace(simpleLink, (part) => "\0".repeat(part.length))
      .search(literalLink);
    if (link >= 0) literalFrom = Math.min(literalFrom, start + link);
    for (let i = literalFrom; i < passage.text.length; i++) {
      passage.markers.delete(i);
      if (passage.wraps.has(i)) passage.hard.add(i);
    }
    unclear = literalFrom < Infinity;
    for (const { 0: pair, index } of prose.matchAll(bold)) {
      const close = start + index + pair.length - 2;
      if (close >= literalFrom || (table && pair.includes("|"))) continue;
      passage.markers.set(start + index, 2);
      passage.markers.set(close, 2);
    }
  };
  if (lines[0] === "---") ends = (line) => line.trimEnd() === "---";
  for (const [index, line] of lines.entries()) {
    const indent = column(line);
    const blank = line.trim() === "";
    if (ends) {
      // Leaving a list item ends its fence or HTML, so what follows is unclear.
      if (!blank && indent < container) {
        flush();
        ends = never;
        prompt = false;
      }
      const last = index > 0 && ends(line);
      if (prompt && !last && !blank && indent <= margin) block.push(line);
      else {
        flush();
        append(line, blank ? "blank" : "exact");
      }
      if (last) {
        ends = undefined;
        prompt = false;
      }
      continue;
    }
    if (blank) {
      flush();
      lazy = unclear = rows = false;
      const start = append(line, "blank");
      // After code, a blank line can belong to it, so its spaces are required.
      if (line && !literal) passage.markers.set(start, line.length);
      continue;
    }
    const [, run, info] = fence.exec(line) ?? [];
    const tag = html.exec(line)?.[1];
    rows ||= isRule(line);
    const starts =
      rows || isRule(lines[index + 1]) || blockStart.test(line.trim());
    const indented = block.length
      ? !starts && indent > margin
      : indent >= container + 4;
    const code = indented || nestedCode.test(line);
    container = Math.min(container, indent);
    if (run && !(run[0] === "`" && info!.includes("`"))) {
      flush();
      append(line, "exact");
      if (listItem.test(line))
        container = column(line.slice(0, line.indexOf(run)), /^.*/);
      margin = container;
      const inside = container;
      prompt = !code && info!.trim() === "text";
      ends = code
        ? never
        : (next) => {
            const close = next.trim();
            return (
              column(next) <= inside + 3 &&
              close.startsWith(run) &&
              close === run[0]!.repeat(close.length)
            );
          };
    } else if (tag) {
      flush();
      append(line, "exact");
      if (listItem.test(line))
        container = column(line.slice(0, line.lastIndexOf("<" + tag)), /^.*/);
      if (code || /^(?:\?|!(?!--))/.test(tag)) ends = never;
      else if (tag.startsWith("!--")) {
        if (!tag.includes("-->", 3)) ends = (next) => next.includes("-->");
      } else if (rawTag.test(tag)) {
        if (!rawTagEnd.test(tag)) ends = (next) => rawTagEnd.test(next);
      } else ends = (next) => next.trim() === "";
    } else if (
      code ||
      lazy ||
      [quoted, rule, emptyItem].some((p) => p.test(line))
    ) {
      flush();
      append(line, "exact");
      lazy ||= quoted.test(line);
      unclear ||= /[`<[\]]|:\/\//.test(line);
    } else {
      if (starts) flush();
      if (listItem.test(line)) margin = container = column(line, listItem);
      else if (!block.length) margin = indent;
      block.push(line);
      if (heading.test(line)) flush();
    }
  }
  flush();
  return passage;
}

function matchesAt(
  { text, wraps, hard, indents, markers }: Passage,
  at: number,
  quote: string,
  budget: { steps: number },
) {
  let i = 0;
  while (i < quote.length) {
    if (--budget.steps < 0) return false;
    // A quote can keep the source's own breaks and indentation, but not add any.
    const indent = i === 0 || !wraps.has(at - 1) ? indents.get(at) : undefined;
    if (indent && quote.startsWith(indent, i)) i += indent.length;
    const width = markers.get(at);
    if (width) {
      const marker = text.slice(at, at + width);
      // Trailing spaces only count as quoted when the quote also has the break.
      if (
        quote.startsWith(marker, i) &&
        (marker.trim() || quote[i + width] === "\n")
      )
        i += width;
      at += width;
      continue;
    }
    const wrap = wraps.get(at);
    if (wrap && quote.startsWith(wrap, i)) i += wrap.length;
    else if (
      (text[at] === quote[i] && !hard.has(at)) ||
      (wrap && quote[i] === "\n")
    )
      i++;
    else return false;
    at++;
  }
  return true;
}

/** Accept an exact quote, or one that differs only by line wrapping or by leaving out bold or code markers. */
export function quotesMarkdown(
  passage: string | Buffer,
  quote: string,
): boolean {
  if (passage.includes(quote)) return true;
  if (passage.length > maxSource) return false;
  // Malformed bytes decode to U+FFFD, which must not match a quoted U+FFFD.
  if (quote.includes("\ufffd") || quote.trim() === "") return false;
  const wanted = quote.replaceAll("\r\n", "\n").trimEnd();
  const source = read(passage.toString());
  const budget = { steps: maxSteps };
  for (let at = 0; at < source.text.length && budget.steps > 0; at++)
    if (matchesAt(source, at, wanted, budget)) return true;
  return false;
}
