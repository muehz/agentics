/**
 * The container-aware fenced-code tracker the skills conformance rules use to skip fenced Markdown. The in-repo eval
 * engine keeps copies of the same tracker in `.github/tools/src/evals/fence/state.ts` and
 * `.github/tools/src/evals/fence/container.ts`, meant to change together with this one. This file does not import them
 * so `.github/tools/src/conformance` and `.github/tools/src/evals` keep clean area boundaries.
 */

/**
 * Tracks fenced-code-block state across lines. A fence line has at most three leading spaces of indentation followed
 * by a run of three or more identical backticks or tildes; it opens when no fence is open (except a backtick run whose
 * info string holds a backtick, which CommonMark does not treat as a fence) and closes only on the same character with a
 * run at least as long as the opener and a blank info string. A new tracker is outside any fence.
 */
export class FenceState {
  private char = "";
  private length = 0;

  /** Whether a fence is currently open. */
  open(): boolean {
    return this.length > 0;
  }

  /**
   * Reports whether `line` is fence syntax (the marker itself) or content inside an open fence; either way the caller
   * skips the line. Indentation counts spaces only, so a tab-indented marker is still treated as a fence, and the
   * marker is read after `trim()`, so a trailing CR or a U+00A0 around it is stripped.
   */
  step(line: string): boolean {
    let indent = 0;
    const len = line.length;
    while (indent < len && line.charCodeAt(indent) === 0x20 /* space */)
      indent++;
    if (indent <= 3) {
      // Skip any remaining whitespace (tabs, CR, U+00A0, etc.) to inspect the first non-space character without allocating.
      let start = indent;
      while (start < len) {
        const code = line.charCodeAt(start);
        if (
          code === 0x20 ||
          code === 0x09 ||
          code === 0x0d ||
          code === 0x0b ||
          code === 0x0c ||
          code === 0xa0 ||
          code === 0xfeff
        )
          start++;
        else break;
      }
      const first = line.charCodeAt(start);
      // Also handle rare Unicode whitespace (> 0x7f) by falling back to trim() when encountered at `start`.
      if (first === 0x60 /* ` */ || first === 0x7e /* ~ */ || first > 0x7f) {
        const trimmed = line.trim();
        if (trimmed.length >= 3 && (trimmed[0] === "`" || trimmed[0] === "~")) {
          const char = trimmed[0];
          let length = 0;
          while (trimmed[length] === char) length++;
          if (length >= 3) {
            const info = trimmed.slice(length).trim();
            if (this.length === 0 && !(char === "`" && info.includes("`"))) {
              this.char = char;
              this.length = length;
              return true;
            }
            if (
              this.length > 0 &&
              char === this.char &&
              length >= this.length &&
              info === ""
            ) {
              this.length = 0;
              return true;
            }
          }
        }
      }
    }
    return this.open();
  }
}

/** A list item marker at the start of the text, then one to four spaces or the end of the text. */
const LIST_MARKER = /^(?:[-*+]|[0-9]{1,9}[.)])(?: {1,4}|$)/;

/**
 * Tracks fence state for Markdown whose fences may sit in list items or blockquotes. A fence's indentation is measured
 * from its container's content column, so the tracker follows the open list items and strips blockquote markers, and a
 * marker opens a fence only within three columns of that column. A marker four or more columns in is an indented code
 * line, not a fence. A tab advances to the next multiple of four columns. A fence opened inside a quote ends with the
 * quote, closer or not. A line at a list item's indentation or less ends that item and its fence, so a lazy
 * continuation line closes the list early. A new tracker is outside any fence.
 */
export class FenceContainer {
  private fence = new FenceState();
  private fenceQuoteDepth = 0;
  /** Content column the open fence is measured from. */
  private base = 0;
  /** Content columns of the open list items, innermost last. */
  private lists: number[] = [];
  /** Blockquote depth of the previous line. */
  private quoteDepth = 0;

  /** Reports whether `line` is fence syntax or fenced content. */
  step(line: string): boolean {
    const open = this.fence.open();
    const maxDepth = open ? this.fenceQuoteDepth : -1;
    let body = line;
    let quoteDepth = 0;
    if (maxDepth !== 0 && line.includes(">")) {
      [body, quoteDepth] = unquote(line, maxDepth);
    }
    if (this.fenceQuoteDepth > quoteDepth) {
      this.fence = new FenceState();
      this.fenceQuoteDepth = 0;
    }
    body = expandTabs(body);
    let indent = spaceIndent(body);
    const blank =
      indent >= body.length ||
      (body.charCodeAt(indent) <= 0x20 || body.charCodeAt(indent) >= 0x7f
        ? body.trim() === ""
        : false);
    if (this.fence.open()) {
      if (!blank && indent < this.base) {
        this.fence = new FenceState();
        if (line.includes(">")) {
          [body, quoteDepth] = unquote(line, -1);
        } else {
          body = line;
          quoteDepth = 0;
        }
        body = expandTabs(body);
        indent = spaceIndent(body);
      } else {
        this.fence.step(dedent(body, this.base));
        return true;
      }
    }
    if (quoteDepth !== this.quoteDepth) this.lists = [];
    this.quoteDepth = quoteDepth;
    if (blank) return false;

    while (
      this.lists.length > 0 &&
      indent < this.lists[this.lists.length - 1]!
    ) {
      this.lists.pop();
    }
    let base = this.lists.length > 0 ? this.lists[this.lists.length - 1]! : 0;
    const rel = base === 0 ? body : body.slice(base);
    if (this.fence.step(rel)) {
      this.base = base;
      this.fenceQuoteDepth = quoteDepth;
      return true;
    }
    const offset = indent - base;
    if (offset <= 3) {
      const lead = rel.charCodeAt(offset);
      if (
        lead === 0x2d /* - */ ||
        lead === 0x2a /* * */ ||
        lead === 0x2b /* + */ ||
        (lead >= 0x30 /* 0 */ && lead <= 0x39) /* 9 */
      ) {
        const marker = LIST_MARKER.exec(
          offset === 0 ? rel : rel.slice(offset),
        )?.[0];
        if (marker) {
          base = indent + marker.length;
          this.lists.push(base);
          if (this.fence.step(body.slice(base))) {
            this.base = base;
            this.fenceQuoteDepth = quoteDepth;
            return true;
          }
        }
      }
    }
    return false;
  }
}

/**
 * Removes up to `maxDepth` leading blockquote markers, each with one optional space; a negative limit removes all.
 * Markers beyond an open fence's quote depth are literal code, including any spaces before them.
 */
function unquote(line: string, maxDepth: number): [string, number] {
  if (maxDepth === 0 || !line.includes(">")) return [line, 0];
  let start = 0;
  while (start < line.length) {
    const code = line.charCodeAt(start);
    if (code !== 0x20 /* space */ && code !== 0x09 /* tab */) break;
    start++;
  }
  if (line.charCodeAt(start) !== 0x3e /* > */) return [line, 0];
  let rest = start === 0 ? line : line.slice(start);
  let depth = 0;
  while (rest.startsWith(">")) {
    depth++;
    rest = rest.slice(1);
    if (rest.startsWith(" ")) rest = rest.slice(1);
    if (depth === maxDepth) break;
    const indent = spaceIndent(rest);
    if (indent <= 3 && rest[indent] === ">") rest = rest.slice(indent);
  }
  return [rest, depth];
}

/** Replaces leading tabs with spaces to the next multiple of four columns; only indentation decides fences. */
function expandTabs(line: string): string {
  let col = 0;
  let index = 0;
  let hasTab = false;
  for (; index < line.length; index++) {
    const code = line.charCodeAt(index);
    if (code === 0x20 /* space */) col++;
    else if (code === 0x09 /* tab */) {
      hasTab = true;
      col += 4 - (col % 4);
    } else break;
  }
  return hasTab ? " ".repeat(col) + line.slice(index) : line;
}

function spaceIndent(line: string): number {
  let indent = 0;
  while (line.charCodeAt(indent) === 0x20 /* space */) indent++;
  return indent;
}

/** Removes up to `count` leading spaces. */
function dedent(line: string, count: number): string {
  return line.slice(Math.min(count, spaceIndent(line)));
}
