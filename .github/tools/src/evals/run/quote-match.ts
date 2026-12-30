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
  /** Whether each character is in prose, where lines can wrap. */
  prose: boolean[];
  /** Start of each optional marker, and its length. */
  markers: Map<number, number>;
}

/** The column where a line starts, or where its text starts after a list marker. */
function column(line: string, marker = /^\s*/): number {
  return (marker.exec(line)?.[0] ?? "").replaceAll("\t", "    ").length;
}

/**
 * Joins wrapped prose and finds its paired markers. Fenced content stays exact,
 * except that a `text` fence holds a prompt, whose lines can also be wrapped.
 * Extra indentation can be code or nesting, so that line stays exact too.
 */
function read(markdown: string): Passage {
  const passage: Passage = { text: "", prose: [], markers: new Map() };
  let block: string[] = [];
  let open: string | undefined;
  let prompt = false;
  // Where the text of the current block starts.
  let margin = 0;
  let previous: "prose" | "blank" | "exact" = "blank";
  const append = (text: string, kind: typeof previous) => {
    const add = (part: string, wraps: boolean) => {
      passage.text += part;
      for (let i = 0; i < part.length; i++) passage.prose.push(wraps);
    };
    const joined = previous === "prose" && kind === "prose";
    if (passage.text !== "" || kind === "blank")
      add(joined ? " " : "\n", joined);
    previous = kind;
    const start = passage.text.length;
    add(text, kind === "prose");
    return start;
  };
  const flush = () => {
    if (!block.length) return;
    const lines = block.map((line) => line.trim());
    const text = lines.join(" ");
    const start = append(text, "prose");
    block = [];
    const wraps = new Set<number>();
    let end = start - 1;
    for (const line of lines) wraps.add((end += line.length + 1));
    // Code is literal. Its whitespace can differ only where the source wraps,
    // and its asterisks are hidden before looking for bold pairs.
    const prose = text.replace(
      codeSpan,
      (span: string, ticks: string, _, at) => {
        const first = start + (at as number);
        const last = first + span.length - ticks.length;
        for (let i = first + ticks.length; i < last; i++)
          passage.prose[i] = wraps.has(i);
        if (!prompt)
          passage.markers.set(first, ticks.length).set(last, ticks.length);
        return "\0".repeat(span.length);
      },
    );
    if (prompt) return;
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

const wrap = /[ \t]*\n[ \t]*/y;
const padding = /[ \t]+/y;

function skip(pattern: RegExp, text: string, from: number): number {
  pattern.lastIndex = from;
  return pattern.test(text) ? pattern.lastIndex : from;
}

function matchesAt(
  { text, prose, markers }: Passage,
  at: number,
  quote: string,
) {
  let i = prose[at] ? skip(padding, quote, 0) : 0;
  while (i < quote.length) {
    const width = markers.get(at);
    if (width) {
      if (quote.startsWith(text.slice(at, at + width), i)) i += width;
      at += width;
      continue;
    }
    if (text[at] === " " && prose[at]) {
      const next = skip(wrap, quote, i);
      if (next > i) {
        i = next;
        at++;
        continue;
      }
    }
    // Only prose can have different whitespace beside a line break.
    if (text[at] === "\n" && prose[at - 1]) i = skip(padding, quote, i);
    if (text[at] !== quote[i]) return false;
    i++;
    if (text[at++] === "\n" && prose[at]) i = skip(padding, quote, i);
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
  if (quote.includes("\ufffd") || quote.trim() === "") return false;
  const wanted = quote.replaceAll("\r\n", "\n").trimEnd();
  const source = read(passage.toString());
  for (let at = 0; at < source.text.length; at++)
    if (matchesAt(source, at, wanted)) return true;
  return false;
}
