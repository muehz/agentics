import { readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  serializeCobertura,
  type CoberturaDocument,
  type CoberturaLine,
  type CoberturaMethod,
  type CoberturaPackage,
} from "./cobertura.ts";

interface Position {
  line: number;
  column: number;
}
interface GoFunction {
  name: string;
  start: Position;
  end: Position;
}
interface Token {
  text: string;
  start: Position;
  end: Position;
}
interface Block {
  start: Position;
  end: Position;
  count: number;
}
interface FlatBlock {
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
  count: number;
  next: FlatBlock | undefined;
}
interface Profile {
  mode: "set" | "count" | "atomic";
  files: Map<string, Block[]>;
}
interface MergedProfile {
  mode: Profile["mode"];
  files: Map<string, FlatBlock[]>;
}
interface ParsedLine {
  colon: number;
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
  count: number;
}
export interface GoProfileOptions {
  module: string;
  sourceRoot?: string;
  label?: string;
}

const TRAILING_WS = /\s/;
const NON_ASCII_SPACE = /\s/;
const UNICODE_WORD_RE = /[\p{L}_][\p{L}\p{N}_]*/uy;
const SEMICOLON_START_RE = /^[\p{L}\p{N}_]/u;
const IDENT_START_RE = /^[\p{L}_]/u;
const NO_SEMICOLON_KEYWORDS = new Set([
  "func",
  "var",
  "const",
  "type",
  "package",
  "import",
  "struct",
  "interface",
  "map",
  "chan",
]);
const SEMICOLON_PUNCT = new Set([")", "]", "}", "++", "--"]);
const PAIRS = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);
const CLOSERS = new Set([")", "]", "}"]);
const TYPE_BODY_KEYWORDS = new Set(["struct", "interface"]);

function compare(a: Position, b: Position): number {
  return a.line - b.line || a.column - b.column;
}

function bitOr(a: number, b: number): number {
  return a <= 0x7fffffff && b <= 0x7fffffff
    ? a | b
    : Number(BigInt(a) | BigInt(b));
}

function trimmedEnd(text: string): number {
  let end = text.length;
  while (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code <= 32) {
      if (code === 32 || (code >= 9 && code <= 13)) {
        end--;
        continue;
      }
      break;
    }
    if (code >= 0x80 && TRAILING_WS.test(text[end - 1]!)) {
      end--;
      continue;
    }
    break;
  }
  return end;
}

function parseModeHeader(
  text: string,
  textEnd: number,
  label: string,
): { mode: Profile["mode"]; nextPos: number } {
  const nl = text.indexOf("\n", 0);
  const hasNewline = nl !== -1 && nl < textEnd;
  const lineEnd = hasNewline ? nl : textEnd;
  const contentEnd =
    hasNewline && lineEnd > 0 && text.charCodeAt(lineEnd - 1) === 13
      ? lineEnd - 1
      : lineEnd;
  let mode: Profile["mode"] | undefined;
  if (contentEnd === 9 && text.startsWith("mode: set")) mode = "set";
  else if (contentEnd === 11 && text.startsWith("mode: count")) mode = "count";
  else if (contentEnd === 12 && text.startsWith("mode: atomic"))
    mode = "atomic";
  if (!mode) throw new Error(`${label}:1: invalid coverage mode`);
  return { mode, nextPos: hasNewline ? nl + 1 : textEnd };
}

function findBlockColon(text: string, pos: number, contentEnd: number): number {
  for (let i = contentEnd - 1; i > pos; i--) {
    if (text.charCodeAt(i) === 58) return i;
  }
  return -1;
}

function parseBlockLine(
  text: string,
  pos: number,
  contentEnd: number,
  label: string,
  lineNo: number,
  out: ParsedLine,
): void {
  if (contentEnd <= pos)
    throw new Error(`${label}:${lineNo}: invalid coverage block`);
  const colon = findBlockColon(text, pos, contentEnd);
  if (colon <= pos)
    throw new Error(`${label}:${lineNo}: invalid coverage block`);
  let p = colon + 1;
  let startLine = 0,
    startCol = 0,
    endLine = 0,
    endCol = 0,
    numStmt = 0,
    count = 0;

  let start = p;
  while (p < contentEnd) {
    const d = text.charCodeAt(p) - 48;
    if (d < 0 || d > 9) break;
    startLine = startLine * 10 + d;
    p++;
  }
  if (p === start || p >= contentEnd || text.charCodeAt(p) !== 46)
    throw new Error(`${label}:${lineNo}: invalid coverage block`);
  p++;

  start = p;
  while (p < contentEnd) {
    const d = text.charCodeAt(p) - 48;
    if (d < 0 || d > 9) break;
    startCol = startCol * 10 + d;
    p++;
  }
  if (p === start || p >= contentEnd || text.charCodeAt(p) !== 44)
    throw new Error(`${label}:${lineNo}: invalid coverage block`);
  p++;

  start = p;
  while (p < contentEnd) {
    const d = text.charCodeAt(p) - 48;
    if (d < 0 || d > 9) break;
    endLine = endLine * 10 + d;
    p++;
  }
  if (p === start || p >= contentEnd || text.charCodeAt(p) !== 46)
    throw new Error(`${label}:${lineNo}: invalid coverage block`);
  p++;

  start = p;
  while (p < contentEnd) {
    const d = text.charCodeAt(p) - 48;
    if (d < 0 || d > 9) break;
    endCol = endCol * 10 + d;
    p++;
  }
  if (p === start || p >= contentEnd || text.charCodeAt(p) !== 32)
    throw new Error(`${label}:${lineNo}: invalid coverage block`);
  p++;

  start = p;
  while (p < contentEnd) {
    const d = text.charCodeAt(p) - 48;
    if (d < 0 || d > 9) break;
    numStmt = numStmt * 10 + d;
    p++;
  }
  if (p === start || p >= contentEnd || text.charCodeAt(p) !== 32)
    throw new Error(`${label}:${lineNo}: invalid coverage block`);
  p++;

  start = p;
  while (p < contentEnd) {
    const d = text.charCodeAt(p) - 48;
    if (d < 0 || d > 9) break;
    count = count * 10 + d;
    p++;
  }
  if (p === start || p !== contentEnd)
    throw new Error(`${label}:${lineNo}: invalid coverage block`);

  if (
    startLine > Number.MAX_SAFE_INTEGER ||
    startCol > Number.MAX_SAFE_INTEGER ||
    endLine > Number.MAX_SAFE_INTEGER ||
    endCol > Number.MAX_SAFE_INTEGER ||
    numStmt > Number.MAX_SAFE_INTEGER ||
    count > Number.MAX_SAFE_INTEGER
  )
    throw new Error(`${label}:${lineNo}: invalid coverage integer`);

  if (
    startLine < 1 ||
    startCol < 1 ||
    endLine < 1 ||
    endCol < 1 ||
    startLine > endLine ||
    (startLine === endLine && startCol > endCol)
  )
    throw new Error(`${label}:${lineNo}: invalid coverage range`);

  out.colon = colon;
  out.startLine = startLine;
  out.startCol = startCol;
  out.endLine = endLine;
  out.endCol = endCol;
  out.count = count;
}

export function parseGoProfile(text: string, label = "profile"): Profile {
  const textEnd = trimmedEnd(text);
  const { mode, nextPos } = parseModeHeader(text, textEnd, label);
  const files = new Map<string, Block[]>();
  const fields: ParsedLine = {
    colon: 0,
    startLine: 0,
    startCol: 0,
    endLine: 0,
    endCol: 0,
    count: 0,
  };
  let pos = nextPos;
  let lineNo = 2;
  let lastFile = "";
  let lastFileLen = -1;
  let lastBlocks: Block[] | undefined;

  while (pos < textEnd) {
    const nl = text.indexOf("\n", pos);
    const hasNewline = nl !== -1 && nl < textEnd;
    const lineEnd = hasNewline ? nl : textEnd;
    const contentEnd =
      hasNewline && lineEnd > pos && text.charCodeAt(lineEnd - 1) === 13
        ? lineEnd - 1
        : lineEnd;
    parseBlockLine(text, pos, contentEnd, label, lineNo, fields);
    const nameLen = fields.colon - pos;
    if (nameLen !== lastFileLen || !text.startsWith(lastFile, pos)) {
      lastFile = text.slice(pos, fields.colon);
      lastFileLen = nameLen;
      lastBlocks = files.get(lastFile);
      if (lastBlocks === undefined) {
        lastBlocks = [];
        files.set(lastFile, lastBlocks);
      }
    }
    lastBlocks!.push({
      start: { line: fields.startLine, column: fields.startCol },
      end: { line: fields.endLine, column: fields.endCol },
      count: fields.count,
    });
    pos = hasNewline ? nl + 1 : textEnd;
    lineNo++;
  }
  for (const blocks of files.values())
    blocks.sort((a, b) => compare(a.start, b.start));
  return { mode, files };
}

interface MergedFileEntry {
  blocks: FlatBlock[];
  /** Intrusive linked list of blocks indexed by `startLine` (< 65536) for zero-hash O(1) dedup. */
  byStartLine: (FlatBlock | undefined)[];
  overflow?: Map<string, FlatBlock>;
}

/**
 * Streams a Go coverprofile and deduplicates identical `(start, end)` blocks on the fly.
 * `go test -coverpkg=./...` emits every package's blocks once per tested package, so merging
 * duplicates during parsing shrinks both memory and sorting work by an order of magnitude while
 * remaining algebraically identical (`|` for `set`, `+` for `count`/`atomic`).
 */
function parseGoProfileMerged(text: string, label = "profile"): MergedProfile {
  const textEnd = trimmedEnd(text);
  const { mode, nextPos } = parseModeHeader(text, textEnd, label);
  const isSet = mode === "set";
  const entries = new Map<string, MergedFileEntry>();
  const fields: ParsedLine = {
    colon: 0,
    startLine: 0,
    startCol: 0,
    endLine: 0,
    endCol: 0,
    count: 0,
  };
  let pos = nextPos;
  let lineNo = 2;
  let lastFile = "";
  let lastFileLen = -1;
  let lastEntry: MergedFileEntry | undefined;

  while (pos < textEnd) {
    const nl = text.indexOf("\n", pos);
    const hasNewline = nl !== -1 && nl < textEnd;
    const lineEnd = hasNewline ? nl : textEnd;
    const contentEnd =
      hasNewline && lineEnd > pos && text.charCodeAt(lineEnd - 1) === 13
        ? lineEnd - 1
        : lineEnd;
    parseBlockLine(text, pos, contentEnd, label, lineNo, fields);
    const nameLen = fields.colon - pos;
    if (nameLen !== lastFileLen || !text.startsWith(lastFile, pos)) {
      lastFile = text.slice(pos, fields.colon);
      lastFileLen = nameLen;
      lastEntry = entries.get(lastFile);
      if (lastEntry === undefined) {
        lastEntry = { blocks: [], byStartLine: [] };
        entries.set(lastFile, lastEntry);
      }
    }
    const { startLine, startCol, endLine, endCol, count } = fields;
    if (startLine < 65536) {
      const byStartLine = lastEntry!.byStartLine;
      let existing = byStartLine[startLine];
      while (existing !== undefined) {
        if (
          existing.startCol === startCol &&
          existing.endLine === endLine &&
          existing.endCol === endCol
        ) {
          if (count !== 0) {
            existing.count = isSet
              ? bitOr(existing.count, count)
              : existing.count + count;
          }
          break;
        }
        existing = existing.next;
      }
      if (existing === undefined) {
        const block: FlatBlock = {
          startLine,
          startCol,
          endLine,
          endCol,
          count,
          next: byStartLine[startLine],
        };
        byStartLine[startLine] = block;
        lastEntry!.blocks.push(block);
      }
    } else {
      const overflow = (lastEntry!.overflow ??= new Map());
      const key = `${startLine}.${startCol},${endLine}.${endCol}`;
      const existing = overflow.get(key);
      if (existing === undefined) {
        const block: FlatBlock = {
          startLine,
          startCol,
          endLine,
          endCol,
          count,
          next: undefined,
        };
        overflow.set(key, block);
        lastEntry!.blocks.push(block);
      } else if (count !== 0) {
        existing.count = isSet
          ? bitOr(existing.count, count)
          : existing.count + count;
      }
    }
    pos = hasNewline ? nl + 1 : textEnd;
    lineNo++;
  }

  const files = new Map<string, FlatBlock[]>();
  entries.forEach((entry, file) => {
    entry.blocks.sort(
      (a, b) => a.startLine - b.startLine || a.startCol - b.startCol,
    );
    files.set(file, entry.blocks);
  });
  return { mode, files };
}

function tokens(source: string, label: string): Token[] {
  const result: Token[] = [];
  const len = source.length;
  let index = 0,
    line = 1,
    lineStart = 0,
    byteCol = 1;

  const advanceSingleLine = (from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const c = source.charCodeAt(i);
      if (c <= 0x7f) {
        byteCol++;
      } else if (c <= 0x7ff) {
        byteCol += 2;
      } else if (
        c >= 0xd800 &&
        c <= 0xdbff &&
        i + 1 < to &&
        (source.charCodeAt(i + 1) & 0xfc00) === 0xdc00
      ) {
        byteCol += 4;
        i++;
      } else if (
        i === from &&
        from > lineStart &&
        (c & 0xfc00) === 0xdc00 &&
        (source.charCodeAt(from - 1) & 0xfc00) === 0xd800
      ) {
        // Low surrogate completing a high surrogate emitted as its own token.
        byteCol++;
      } else {
        byteCol += 3;
      }
    }
  };

  const semicolon = () => {
    const previous = result.at(-1)?.text;
    if (!previous) return;
    const first = previous.charCodeAt(0);
    let insert = false;
    if (
      (first >= 97 && first <= 122) ||
      (first >= 65 && first <= 90) ||
      (first >= 48 && first <= 57) ||
      first === 95
    ) {
      insert = !NO_SEMICOLON_KEYWORDS.has(previous);
    } else if (first >= 0x80) {
      insert = SEMICOLON_START_RE.test(previous);
    } else {
      insert = SEMICOLON_PUNCT.has(previous);
    }
    if (insert) {
      const p: Position = { line, column: byteCol };
      result.push({ text: ";", start: p, end: p });
    }
  };

  while (index < len) {
    const code = source.charCodeAt(index);
    if (code <= 32) {
      if (code === 10) {
        semicolon();
        line++;
        index++;
        lineStart = index;
        byteCol = 1;
        continue;
      }
      if (code === 32 || (code >= 9 && code <= 13)) {
        index++;
        byteCol++;
        continue;
      }
    } else if (code >= 0x80 && NON_ASCII_SPACE.test(source[index]!)) {
      advanceSingleLine(index, index + 1);
      index++;
      continue;
    }

    if (code === 47) {
      const next = source.charCodeAt(index + 1);
      if (next === 47) {
        const nl = source.indexOf("\n", index + 2);
        const end = nl === -1 ? len : nl;
        advanceSingleLine(index, end);
        index = end;
        continue;
      }
      if (next === 42) {
        const close = source.indexOf("*/", index + 2);
        if (close === -1) throw new Error(`${label}: unclosed block comment`);
        index += 2;
        byteCol += 2;
        while (index < close) {
          const c = source.charCodeAt(index);
          if (c === 10) {
            semicolon();
            line++;
            index++;
            lineStart = index;
            byteCol = 1;
          } else if (c <= 0x7f) {
            index++;
            byteCol++;
          } else {
            const stepEnd =
              c >= 0xd800 &&
              c <= 0xdbff &&
              index + 1 < close &&
              (source.charCodeAt(index + 1) & 0xfc00) === 0xdc00
                ? index + 2
                : index + 1;
            advanceSingleLine(index, stepEnd);
            index = stepEnd;
          }
        }
        index = close + 2;
        byteCol += 2;
        continue;
      }
    }

    const start: Position = { line, column: byteCol };
    if (code === 34 || code === 39 || code === 96) {
      index++;
      byteCol++;
      if (code === 96) {
        const close = source.indexOf("`", index);
        if (close === -1) throw new Error(`${label}: unclosed literal`);
        while (index < close) {
          const c = source.charCodeAt(index);
          if (c === 10) {
            line++;
            index++;
            lineStart = index;
            byteCol = 1;
          } else if (c <= 0x7f) {
            index++;
            byteCol++;
          } else {
            const stepEnd =
              c >= 0xd800 &&
              c <= 0xdbff &&
              index + 1 < close &&
              (source.charCodeAt(index + 1) & 0xfc00) === 0xdc00
                ? index + 2
                : index + 1;
            advanceSingleLine(index, stepEnd);
            index = stepEnd;
          }
        }
        index = close + 1;
        byteCol++;
        result.push({
          text: "literal",
          start,
          end: { line, column: byteCol },
        });
        continue;
      }
      let ended = false;
      while (index < len) {
        const c = source.charCodeAt(index);
        if (c === code) {
          index++;
          byteCol++;
          ended = true;
          break;
        }
        if (c === 92) {
          index++;
          byteCol++;
          if (index < len) {
            const esc = source.charCodeAt(index);
            if (esc === 10) {
              line++;
              index++;
              lineStart = index;
              byteCol = 1;
            } else if (esc <= 0x7f) {
              index++;
              byteCol++;
            } else {
              advanceSingleLine(index, index + 1);
              index++;
            }
          }
        } else if (c === 10) {
          line++;
          index++;
          lineStart = index;
          byteCol = 1;
        } else if (c <= 0x7f) {
          index++;
          byteCol++;
        } else {
          const stepEnd =
            c >= 0xd800 &&
            c <= 0xdbff &&
            index + 1 < len &&
            (source.charCodeAt(index + 1) & 0xfc00) === 0xdc00
              ? index + 2
              : index + 1;
          advanceSingleLine(index, stepEnd);
          index = stepEnd;
        }
      }
      if (!ended) throw new Error(`${label}: unclosed literal`);
      result.push({
        text: "literal",
        start,
        end: { line, column: byteCol },
      });
      continue;
    }

    if (
      (code >= 97 && code <= 122) ||
      (code >= 65 && code <= 90) ||
      code === 95
    ) {
      let end = index + 1;
      while (end < len) {
        const c = source.charCodeAt(end);
        if (
          (c >= 97 && c <= 122) ||
          (c >= 65 && c <= 90) ||
          (c >= 48 && c <= 57) ||
          c === 95
        ) {
          end++;
          continue;
        }
        if (c >= 0x80) {
          UNICODE_WORD_RE.lastIndex = index;
          const match = UNICODE_WORD_RE.exec(source)!;
          end = index + match[0].length;
          advanceSingleLine(index, end);
          index = end;
          result.push({
            text: match[0],
            start,
            end: { line, column: byteCol },
          });
          end = -1;
        }
        break;
      }
      if (end !== -1) {
        const text = source.slice(index, end);
        byteCol += end - index;
        index = end;
        result.push({ text, start, end: { line, column: byteCol } });
      }
      continue;
    }

    if (code >= 48 && code <= 57) {
      let end = index + 1;
      while (end < len) {
        const c = source.charCodeAt(end);
        if (
          (c >= 48 && c <= 57) ||
          (c >= 65 && c <= 90) ||
          (c >= 97 && c <= 122) ||
          c === 95 ||
          c === 46
        ) {
          end++;
        } else {
          break;
        }
      }
      const text = source.slice(index, end);
      byteCol += end - index;
      index = end;
      result.push({ text, start, end: { line, column: byteCol } });
      continue;
    }

    if (code >= 0x80) {
      UNICODE_WORD_RE.lastIndex = index;
      const match = UNICODE_WORD_RE.exec(source);
      if (match) {
        const end = index + match[0].length;
        advanceSingleLine(index, end);
        index = end;
        result.push({
          text: match[0],
          start,
          end: { line, column: byteCol },
        });
      } else {
        const text = source[index]!;
        advanceSingleLine(index, index + 1);
        index++;
        result.push({ text, start, end: { line, column: byteCol } });
      }
      continue;
    }

    if (
      (code === 43 && source.charCodeAt(index + 1) === 43) ||
      (code === 45 && source.charCodeAt(index + 1) === 45) ||
      (code === 58 && source.charCodeAt(index + 1) === 61)
    ) {
      const text = source.slice(index, index + 2);
      index += 2;
      byteCol += 2;
      result.push({ text, start, end: { line, column: byteCol } });
      continue;
    }

    const text = source[index]!;
    index++;
    byteCol++;
    result.push({ text, start, end: { line, column: byteCol } });
  }
  semicolon();
  return result;
}

export function sourceFunctions(
  source: string,
  label = "source",
): GoFunction[] {
  const input = tokens(source, label);
  const result: GoFunction[] = [];
  const matching = new Int32Array(input.length);
  const stack: number[] = [];
  for (let i = 0; i < input.length; i++) {
    const text = input[i]!.text;
    if (PAIRS.has(text)) stack.push(i);
    else if (CLOSERS.has(text)) {
      const open = stack.pop();
      if (open === undefined || PAIRS.get(input[open]!.text) !== text)
        throw new Error(`${label}: mismatched ${text}`);
      matching[open] = i;
    }
  }
  if (stack.length)
    throw new Error(`${label}: unclosed ${input[stack[0]!]!.text}`);
  const text = (index: number) => input[index]?.text;
  function functionAt(
    start: number,
    name: string | undefined,
  ): { fn: GoFunction; after: number } | undefined {
    let cursor = start + 1;
    if (name === undefined) {
      if (text(cursor) === "(") cursor = matching[cursor]! + 1;
      name = text(cursor);
      if (!name || !IDENT_START_RE.test(name)) return undefined;
      cursor++;
      if (text(cursor) === "[") cursor = matching[cursor]! + 1;
    }
    if (text(cursor) !== "(") return undefined;
    cursor = matching[cursor]! + 1;
    while (cursor < input.length && text(cursor) !== ";") {
      const tok = text(cursor);
      if (tok === "{" && !TYPE_BODY_KEYWORDS.has(text(cursor - 1) ?? "")) {
        const end = matching[cursor]!;
        return {
          fn: { name, start: input[start]!.start, end: input[end]!.end },
          after: end + 1,
        };
      }
      if (tok !== undefined && PAIRS.has(tok)) cursor = matching[cursor]! + 1;
      else cursor++;
    }
    return undefined;
  }
  function variableSpec(start: number, end: number) {
    let equals = start;
    while (equals < end && text(equals) !== "=") {
      const tok = text(equals);
      equals =
        tok !== undefined && PAIRS.has(tok) ? matching[equals]! + 1 : equals + 1;
    }
    if (equals === end) return;
    const names: string[] = [];
    for (let i = start; i < equals; i++) {
      if (i === start || input[i - 1]?.text === ",") names.push(input[i]!.text);
    }
    let cursor = equals + 1,
      value = 0;
    while (cursor < end) {
      let next = cursor;
      while (next < end && text(next) !== ",") {
        const tok = text(next);
        next =
          tok !== undefined && PAIRS.has(tok) ? matching[next]! + 1 : next + 1;
      }
      if (text(cursor) === "func") {
        const found = functionAt(cursor, names[value] ?? "-");
        if (found?.after === next) result.push(found.fn);
      }
      cursor = next + 1;
      value++;
    }
  }
  function specEnd(start: number, limit: number): number {
    let end = start;
    while (end < limit && text(end) !== ";") {
      const tok = text(end);
      end = tok !== undefined && PAIRS.has(tok) ? matching[end]! + 1 : end + 1;
    }
    return end;
  }
  for (let cursor = 0; cursor < input.length; ) {
    const tok = text(cursor);
    if (tok === "func") {
      const found = functionAt(cursor, undefined);
      if (found) {
        result.push(found.fn);
        cursor = found.after;
        continue;
      }
    } else if (tok === "var") {
      cursor++;
      if (text(cursor) === "(") {
        const end = matching[cursor]!;
        for (let start = cursor + 1; start < end; ) {
          if (text(start) === ";") {
            start++;
            continue;
          }
          const next = specEnd(start, end);
          variableSpec(start, next);
          start = next + 1;
        }
        cursor = end + 1;
      } else {
        const end = specEnd(cursor, input.length);
        variableSpec(cursor, end);
        cursor = end;
      }
      continue;
    }
    if (tok !== undefined && PAIRS.has(tok)) cursor = matching[cursor]! + 1;
    else cursor++;
  }
  return result;
}

function readGoProfile(
  text: string,
  moduleRoot: string,
  label: string | undefined,
): Omit<CoberturaDocument, "timestamp"> {
  const profile = parseGoProfileMerged(text, label);
  const isSet = profile.mode === "set";
  const moduleName = /^module\s+(\S+)/m
    .exec(readFileSync(resolve(moduleRoot, "go.mod"), "utf8"))?.[1]
    ?.replace(/^"|"$/g, "");
  if (!moduleName) throw new Error(`${moduleRoot}: missing module directive`);
  const packages = new Map<string, CoberturaPackage>();
  let totalValid = 0,
    totalCovered = 0;
  const filenames = [...profile.files.keys()].sort((a, b) => a.localeCompare(b));
  for (const filename of filenames) {
    const blocks = profile.files.get(filename)!;
    if (!filename.startsWith(`${moduleName}/`))
      throw new Error(`${filename}: outside module ${moduleName}`);
    const relativeName = filename
      .slice(moduleName.length + 1)
      .replaceAll("\\", "/");
    const fullPath = resolve(moduleRoot, relativeName);
    const bounded = relative(moduleRoot, fullPath);
    if (
      isAbsolute(bounded) ||
      bounded === ".." ||
      bounded.startsWith(`..${sep}`)
    )
      throw new Error(`${filename}: outside module source root`);
    const functions = sourceFunctions(
      readFileSync(fullPath, "utf8"),
      relativeName,
    );
    if (!functions.length) continue;
    const methods: CoberturaMethod[] = [];
    const fileLines: CoberturaLine[] = [];
    let fileValid = 0,
      fileCovered = 0;
    let bStart = 0;
    for (const fn of functions) {
      const fnStartLine = fn.start.line;
      const fnStartCol = fn.start.column;
      const fnEndLine = fn.end.line;
      const fnEndCol = fn.end.column;
      // `functions` are strictly sorted and non-overlapping, so any block ending at or before
      // `fn.start` cannot overlap `fn` or any subsequent function.
      while (
        bStart < blocks.length &&
        (blocks[bStart]!.endLine < fnStartLine ||
          (blocks[bStart]!.endLine === fnStartLine &&
            blocks[bStart]!.endCol <= fnStartCol))
      ) {
        bStart++;
      }
      const lines = new Map<number, number>();
      for (let i = bStart; i < blocks.length; i++) {
        const block = blocks[i]!;
        if (
          block.startLine > fnEndLine ||
          (block.startLine === fnEndLine && block.startCol >= fnEndCol)
        )
          break;
        if (
          block.endLine < fnStartLine ||
          (block.endLine === fnStartLine && block.endCol <= fnStartCol)
        )
          continue;
        for (let number = block.startLine; number <= block.endLine; number++) {
          const prior = lines.get(number);
          if (prior === undefined) {
            lines.set(number, block.count);
          } else {
            lines.set(
              number,
              isSet ? bitOr(prior, block.count) : prior + block.count,
            );
          }
        }
      }
      let hits = 0;
      const lineNumbers: number[] = [];
      lines.forEach((count, number) => {
        if (count > 0) hits++;
        lineNumbers.push(number);
      });
      lineNumbers.sort((a, b) => a - b);
      const sorted: CoberturaLine[] = [];
      for (let i = 0; i < lineNumbers.length; i++) {
        const number = lineNumbers[i]!;
        const entry: CoberturaLine = { number, hits: lines.get(number)! };
        sorted.push(entry);
        fileLines.push(entry);
      }
      fileValid += lines.size;
      fileCovered += hits;
      methods.push({
        name: fn.name,
        lineCount: { covered: hits, valid: lines.size },
        lines: sorted,
      });
    }
    totalValid += fileValid;
    totalCovered += fileCovered;
    const name = dirname(filename).replaceAll("\\", "/");
    const pkg = packages.get(name) ?? {
      name,
      classes: [],
      lineCount: { covered: 0, valid: 0 },
    };
    pkg.lineCount.valid += fileValid;
    pkg.lineCount.covered += fileCovered;
    pkg.classes.push({
      name: relativeName,
      filename: relativeName,
      lineCount: { covered: fileCovered, valid: fileValid },
      methods,
      lines: fileLines,
    });
    packages.set(name, pkg);
  }
  return {
    lineCount: { covered: totalCovered, valid: totalValid },
    packages: [...packages.values()],
  };
}

export function convertGoProfile(
  text: string,
  options: GoProfileOptions,
  timestamp = Date.now(),
): string {
  const sourceRoot = resolve(options.sourceRoot ?? process.cwd());
  const moduleRoot = resolve(sourceRoot, options.module);
  const prefix = relative(sourceRoot, moduleRoot).split(sep).join("/");
  if (isAbsolute(prefix) || prefix === ".." || prefix.startsWith("../"))
    throw new Error(`${moduleRoot}: outside repository source root`);
  return serializeCobertura(
    { ...readGoProfile(text, moduleRoot, options.label), timestamp },
    "go",
    prefix,
  );
}
