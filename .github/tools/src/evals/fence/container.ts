import { trimSpace } from "../encoding/text.ts";
import { FenceState } from "./state.ts";

const listMarker = /^(?:[-*+]|[0-9]{1,9}[.)])(?: {1,4}|$)/;

/** Tracks fences relative to list content columns and blockquote depth. */
export class FenceContainer {
  private fence = new FenceState();
  private fenceQuoteDepth = 0;
  private base = 0;
  private lists: number[] = [];
  private quoteDepth = 0;

  step(line: string): boolean {
    const maxDepth = this.fence.open() ? this.fenceQuoteDepth : -1;
    let [body, quoteDepth] = unquote(line, maxDepth);
    if (this.fenceQuoteDepth > quoteDepth) {
      this.fence = new FenceState();
      this.fenceQuoteDepth = 0;
    }
    body = expandTabs(body);
    let indent = spaceIndent(body);
    const blank = trimSpace(body) === "";
    if (this.fence.open()) {
      if (!blank && indent < this.base) {
        this.fence = new FenceState();
        [body, quoteDepth] = unquote(line, -1);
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
    let base = this.lists.at(-1) ?? 0;
    const rel = body.slice(base);
    if (this.fence.step(rel)) {
      this.base = base;
      this.fenceQuoteDepth = quoteDepth;
      return true;
    }
    const offset = indent - base;
    if (offset <= 3) {
      const marker = listMarker.exec(rel.slice(offset))?.[0];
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
    return false;
  }
}

// Extra quote markers inside an open fence are literal code, including their indentation.
function unquote(line: string, maxDepth: number): [string, number] {
  if (maxDepth === 0) return [line, 0];
  let rest = line.replace(/^[ \t]+/, "");
  let depth = 0;
  while (rest.startsWith(">")) {
    depth++;
    rest = rest.slice(1);
    if (rest.startsWith(" ")) rest = rest.slice(1);
    if (depth === maxDepth) break;
    const indent = spaceIndent(rest);
    if (indent <= 3 && rest[indent] === ">") rest = rest.slice(indent);
  }
  return depth === 0 ? [line, 0] : [rest, depth];
}

function expandTabs(line: string): string {
  let col = 0;
  let index = 0;
  for (; index < line.length; index++) {
    if (line[index] === " ") col++;
    else if (line[index] === "\t") col += 4 - (col % 4);
    else break;
  }
  return " ".repeat(col) + line.slice(index);
}

function spaceIndent(line: string): number {
  let indent = 0;
  while (line[indent] === " ") indent++;
  return indent;
}

function dedent(line: string, count: number): string {
  return line.slice(Math.min(count, spaceIndent(line)));
}
