/** Match a grader's citation to Markdown without weakening what it must quote. */
import { parse, postprocess, preprocess } from "micromark";
import { gfm } from "micromark-extension-gfm";

// Markers and wraps count only where every enclosing token is one of these. Anything
// else, such as a link address, HTML, a definition or a block quote, is literal.
const prose = new Set<string>([
  "atxHeading",
  "atxHeadingText",
  "codeText",
  "content",
  "emphasis",
  "emphasisText",
  "label",
  "labelText",
  "link",
  "listOrdered",
  "listUnordered",
  "paragraph",
  "setextHeading",
  "setextHeadingText",
  "strikethrough",
  "strikethroughText",
  "strong",
  "strongText",
  "table",
  "tableBody",
  "tableContent",
  "tableData",
  "tableHead",
  "tableHeader",
  "tableRow",
]);
// A line break directly inside one of these is a space when rendered.
const inline = new Set<string>([
  "codeText",
  "emphasisText",
  "labelText",
  "paragraph",
  "setextHeadingText",
  "strikethroughText",
  "strongText",
]);

// Emphasis and code pair up inside one of these.
const blocks = new Set<string>([
  "atxHeading",
  "content",
  "setextHeading",
  "tableContent",
]);

// A subject or grader can write text that is slow to parse or search. Beyond these
// limits only an exact quote is accepted, so that a citation cannot stall a run.
const maxSource = 250_000;
const maxLines = 20_000;
const maxCost = 30_000_000;
const maxSteps = 10_000_000;
const deepNesting = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+|>[ \t]*){20}/m;
// Parsers disagree on whether the second line is the rule of a table. It could also
// start a list item or underline a heading.
const unclearTable =
  /^[ \t]*-[ \t]+\|[ \t:|-]*$|^[^\n|]*\|[^\n]*\n[ \t]*[:-][ \t:-]*$/m;
const containers =
  /^[ \t]*(?:(?:>|\[\^[^\]\n]*\]:|(?:[-*+]|\d{1,9}[.)])(?=\s|$))[ \t]*)+/gm;
const listMarker = /(?:[-*+]|\d{1,9}[.)])(?=\s|$)/y;
const frontMatter = /^---[ \t]*\n(?:[^\n]*\n)*?---[ \t]*(?:\n|$)/;

/** A stretch of the source that a quote can write differently. */
interface Change {
  end: number;
  /** For a marker, where its pair starts. A quote keeps both of a pair or neither. */
  pair?: number;
  /** For a line break inside a paragraph, its offset. Spaces can surround it. */
  newline?: number;
  /** Whether a space can replace the break. A hard break has to stay. */
  joins?: boolean;
}

/** All text is literal, apart from the changes that start at these offsets. */
interface Passage {
  text: string;
  changes: Map<number, Change>;
}

/**
 * Estimate the parser's work. It grows with a block's length times its symbols, and
 * with the square of its lines. The parser also goes over the whole source again
 * whenever a list or block quote closes or a line underlines a heading.
 */
function parseCost(text: string): number {
  const opened = text.match(containers) ?? [];
  const markers = opened.join("").replaceAll(/\s/g, "").length;
  const underlines = text.match(/^[ \t]*(?:=+|-+)[ \t]*$/gm)?.length ?? 0;
  let cost =
    (opened.length + underlines) * (text.split("\n").length + 2 * markers);
  for (const block of text.split(/\n[ \t]*\n/)) {
    // Each `www` can start a URL, whose end takes a search through what follows.
    const symbols = block.match(/[^\p{L}\p{N}\s.,]|www/giu)?.length ?? 0;
    cost += block.length * symbols + block.split("\n").length ** 2;
  }
  return cost;
}

/** The column that a line's start reaches, with tab stops of four. */
function column(prefix: string): number {
  let width = 0;
  for (const char of prefix) width += char === "\t" ? 4 - (width % 4) : 1;
  return width;
}

const isSpace = (char: string | undefined) => char === " " || char === "\t";

function afterSpaces(text: string, at: number): number {
  while (isSpace(text[at])) at++;
  return at;
}

function beforeSpaces(text: string, at: number): number {
  while (isSpace(text[at - 1])) at--;
  return at;
}

/** Asterisks that touch a letter or slash belong to an exponent or a glob. */
function isGlob(text: string, start: number, end: number): boolean {
  return (
    /[\p{L}\p{N}_/]$/u.test(text.slice(Math.max(0, start - 2), start)) ||
    /^[\p{L}\p{N}_/]/u.test(text.slice(end, end + 2)) ||
    text[start + 2] === "/" ||
    text[end - 3] === "/"
  );
}

/**
 * Give the parser text of the same length that it reads as CommonMark intends. It
 * sees half of a surrogate pair at a time, and takes some characters for spaces.
 */
function parserText(text: string): string {
  return text
    .replaceAll(/[\u{10000}-\u{10ffff}]/gu, (char) =>
      /[\p{P}\p{S}]/u.test(char) ? "\u00a1\u00a1" : "\u00aa\u00aa",
    )
    .replaceAll(/[\v\u2028\u2029\ufeff]/g, "\u00aa");
}

/** Without one marker of a pair, the other is literal as well. */
function keepPairs(changes: Passage["changes"]) {
  const count = new Map<number, number>();
  for (const { pair } of changes.values())
    if (pair !== undefined) count.set(pair, (count.get(pair) ?? 0) + 1);
  for (const [at, { pair }] of changes)
    if (pair !== undefined && count.get(pair) !== 2) changes.delete(at);
}

function read(text: string, prompts: boolean): Passage {
  const changes: Passage["changes"] = new Map();
  // Text that turns out to be literal only after its changes were found.
  const exact = new Uint8Array(text.length);
  const open: string[] = [];
  let literal = 0;
  // The column where the current paragraph's text starts.
  let margin = 0;
  let hard = false;
  let labelEnd = 0;
  let doubt: number | undefined;
  let bold: number[] = [];
  let misread = text.length;
  let list: number | undefined;
  let split = false;
  let info = "";
  let lines: { start: number; end: number }[] = [];

  function pair(start: number, inner: number, last: number, end: number) {
    changes.set(start, { end: inner, pair: start });
    changes.set(last, { end, pair: start });
  }

  // Spaces that end a paragraph or fill a blank line.
  function pad(at: number) {
    const end = afterSpaces(text, at);
    const start = beforeSpaces(text, at);
    if (start < end) changes.set(start, { end });
  }

  // The parser misses some lists directly inside an item or after indented code.
  function expectList(at: number) {
    listMarker.lastIndex = at;
    if (listMarker.test(text)) list = at;
  }

  function wrap(newline: number) {
    const end = afterSpaces(text, newline + 1);
    // Deeper indentation can show structure, so a quote has to keep it.
    if (column(text.slice(newline + 1, end)) > margin) return;
    // Spaces before a break belong to code, but not to other text.
    const code = open.at(-1) === "codeText";
    changes.set(code ? newline : beforeSpaces(text, newline), {
      end,
      newline,
      joins: !hard,
    });
  }

  function code(start: number, end: number) {
    const ticks = /^`+/.exec(text.slice(start, end))![0].length;
    const content = text.slice(start + ticks, end - ticks);
    // Without its markers, code that holds a backtick could pass for other code.
    if (content.includes("`")) return;
    const padded =
      content.startsWith(" ") && content.endsWith(" ") && content.trim();
    const width = ticks + (padded ? 1 : 0);
    pair(start, start + width, end - width, end);
  }

  // A prompt's lines wrap like the prose they hold, but its markers are literal.
  function prompt() {
    let inner = "";
    const starts: number[] = [];
    for (const [index, line] of lines.entries()) {
      const gap = index ? text.slice(lines[index - 1]!.end, line.start) : "";
      inner += "\n".repeat(gap.split("\n").length - 1);
      starts.push(inner.length);
      inner += text.slice(line.start, line.end);
    }
    let index = 0;
    for (const [start, change] of read(inner, false).changes) {
      if (change.newline === undefined) continue;
      while (starts[index + 1]! <= start) index++;
      const here = lines[index]!.start - starts[index]!;
      const next = lines[index + 1]!.start - starts[index + 1]!;
      changes.set(start + here, {
        end: change.end + next,
        newline: change.newline + here,
        joins: change.joins,
      });
    }
  }

  const events = postprocess(
    parse({ extensions: [gfm()] })
      .document()
      .write(preprocess()(parserText(text), undefined, true)),
  );
  for (const [kind, token] of events) {
    const type: string = token.type;
    const start = token.start.offset;
    const end = token.end.offset;
    if (kind === "enter") {
      if (
        start === list &&
        (type === "listItemPrefix" || type === "thematicBreak")
      )
        list = undefined;
      else if (list !== undefined && start > list) {
        misread = Math.min(misread, list);
        list = undefined;
      }
      if (type === "lineEnding" && !literal && inline.has(open.at(-1) ?? ""))
        wrap(start);
      if (type === "lineEndingBlank" && !literal) pad(start);
      if (type === "paragraph" || type === "setextHeadingText")
        margin = column(
          text.slice(text.lastIndexOf("\n", start - 1) + 1, start),
        );
      else if (type === "taskListCheck") margin += end - start + 1;
      else if (type === "codeFenced") {
        info = "";
        lines = [];
      }
      open.push(type);
      if (!prose.has(type)) literal++;
      continue;
    }
    open.pop();
    if (!prose.has(type)) literal--;
    hard = type.startsWith("hardBreak");
    if (type === "codeFencedFenceInfo" || type === "codeFencedFenceMeta")
      info += text.slice(start, end) + " ";
    else if (type === "codeFlowValue") lines.push({ start, end });
    else if (type === "listItemPrefix") expectList(end);
    else if (type === "codeIndented")
      expectList(end + /^\s*/.exec(text.slice(end))![0].length);
    // It also takes a tag that continues a block quote for an HTML block.
    else if (type === "blockQuote" && /^\n[ \t]*</.test(text.slice(end)))
      misread = Math.min(misread, end);
    // Parsers disagree on how a run of asterisks is split.
    else if (type === "emphasisSequence")
      split ||=
        text[start] === "*" && (text[start - 1] === "*" || text[end] === "*");
    // Parsers disagree on where a URL that holds these ends.
    else if (
      type === "literalAutolink" &&
      /[[\]*`~\\]/.test(text.slice(start, end))
    )
      doubt ??= start;
    if (blocks.has(type)) {
      if (doubt !== undefined) exact.fill(1, doubt, end);
      if (split || /\*{3}|\*~|~\*/.test(text.slice(start, end)))
        for (const at of bold) changes.delete(at);
      doubt = undefined;
      bold = [];
      split = false;
    }
    if (literal) continue;
    if (type === "codeText") code(start, end);
    else if (type === "strong" && text[start] === "*") {
      if (!isGlob(text, start, end)) {
        pair(start, start + 2, end - 2, end);
        bold.push(start, end - 2);
      }
    } else if (type === "label") labelEnd = end;
    else if (type === "link") {
      // Without an address of its own, a link's text is also its label.
      if (["", "[]"].includes(text.slice(labelEnd, end)))
        exact.fill(1, start, end);
    } else if (type === "paragraph" || type === "atxHeading") pad(end);
    else if (type === "codeFenced" && prompts && info === "text ") prompt();
  }
  exact.fill(1, misread);
  for (const at of changes.keys()) if (exact[at]) changes.delete(at);
  keepPairs(changes);
  return { text, changes };
}

/** Read front matter as literal, along with anything that depends on whether it is one. */
function readDocument(text: string, prompts: boolean): Passage {
  const whole = read(text, prompts);
  const length = frontMatter.exec(text)?.[0].length;
  if (!length) return whole;
  const body = read(text.slice(length), prompts);
  for (const [at, { pair }] of whole.changes) {
    const same = body.changes.get(at - length);
    // Front matter that defines a link can change which markers pair up.
    if (!same || (pair !== undefined && same.pair !== pair - length))
      whole.changes.delete(at);
  }
  keepPairs(whole.changes);
  return whole;
}

/** Return how much of the quote a line break uses, or nothing if they differ. */
function matchBreak(
  { text }: Passage,
  start: number,
  newline: number,
  { end, joins }: Change,
  quote: string,
  at: number,
): number | undefined {
  const spaces = text.slice(start, newline);
  const used = quote.startsWith(spaces, at) ? spaces.length : 0;
  if (quote[at + used] === "\n") {
    // A quote can keep the source's own indentation, but not add any.
    const indent = text.slice(newline + 1, end);
    const next = used + 1;
    return quote.startsWith(indent, at + next) ? next + indent.length : next;
  }
  if (at + used === quote.length) return used;
  return joins && quote[at] === " " ? 1 : undefined;
}

function matchesAt(
  passage: Passage,
  at: number,
  quote: string,
  budget: { steps: number },
): boolean {
  const { text, changes } = passage;
  const kept = new Map<number, boolean>();
  let i = 0;
  while (i < quote.length) {
    if (--budget.steps < 0) return false;
    const change = changes.get(at);
    if (change?.pair !== undefined) {
      const marker = text.slice(at, change.end);
      const matches = marker.startsWith(quote.slice(i, i + marker.length));
      const keep = kept.get(change.pair) ?? matches;
      if (keep && !matches) return false;
      kept.set(change.pair, keep);
      if (keep) i += marker.length;
      at = change.end;
      continue;
    }
    if (change) budget.steps -= change.end - at;
    if (change?.newline !== undefined) {
      const used = matchBreak(passage, at, change.newline, change, quote, i);
      if (used === undefined) return false;
      i += used;
      at = change.end;
      continue;
    }
    if (change && quote[i] === "\n") at = change.end;
    if (text[at] !== quote[i])
      // A quote can end with a line break that the source's last line lacks.
      return at === text.length && i > 0 && quote.slice(i) === "\n";
    at++;
    i++;
  }
  return true;
}

/**
 * Prepare to match quotes from Markdown. A quote matches if it is exact, or if it
 * differs only in how prose is wrapped or by leaving out pairs of `**` or code markers.
 * With `prompts`, the prose in a fence marked `text` can be unwrapped too.
 */
export function markdownQuotes(
  passage: string | Buffer,
  { prompts = false } = {},
): (quote: string) => boolean {
  let source: Passage | undefined;
  const budget = { steps: maxSteps };

  function prepare(): Passage {
    // The parser drops a byte order mark, which would shift its offsets.
    const text = passage
      .toString()
      .replace(/^\ufeff/, "")
      .replaceAll("\r\n", "\n");
    const readable =
      text.length <= maxSource &&
      text.split("\n", maxLines + 1).length <= maxLines &&
      !text.includes("\r") &&
      !deepNesting.test(text) &&
      !unclearTable.test(text) &&
      parseCost(text) <= maxCost;
    if (readable) return readDocument(text, prompts);
    return { text, changes: new Map() };
  }

  return (quote) => {
    // A lone surrogate would be compared as U+FFFD.
    if (quote.trim() === "" || /\p{Cs}/u.test(quote)) return false;
    if (passage.includes(quote)) return true;
    // Malformed bytes decode to U+FFFD, which must not match a quoted U+FFFD.
    if (quote.includes("\ufffd")) return false;
    source ??= prepare();
    const wanted = quote.replaceAll("\r\n", "\n");
    const { text, changes } = source;
    for (let at = 0; at < text.length; at++) {
      const change = changes.get(at);
      if (
        (change || text[at] === wanted[0]) &&
        matchesAt(source, at, wanted, budget)
      )
        return true;
      // A quote cannot start halfway through a marker.
      if (change?.pair !== undefined) at = change.end - 1;
    }
    return false;
  };
}
