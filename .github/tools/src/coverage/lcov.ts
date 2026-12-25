import { posix } from "node:path";
import { inCoverageScope } from "./scope.ts";

interface FileCoverage {
  lines: Map<number, number>;
  branches: Map<string, number>;
}
export type Coverage = Map<string, FileCoverage>;
export interface LcovOptions {
  root: string;
  workspace: string;
  label: string;
}

const ABSOLUTE_PATH = /^(?:[A-Za-z]:)?\//;
const slashes = (value: string) =>
  value.includes("\\") ? value.replaceAll("\\", "/") : value;

function createSourceResolver(
  options: LcovOptions,
): (source: string) => string {
  const root = posix.normalize(slashes(options.root));
  const rootPrefix = `${root.replace(/\/$/, "")}/`;
  const workspace = slashes(options.workspace);
  const base = ABSOLUTE_PATH.test(workspace)
    ? workspace
    : posix.join(root, workspace);
  return (source: string): string => {
    const input = slashes(source);
    const full = posix.normalize(
      ABSOLUTE_PATH.test(input) ? input : posix.join(base, input),
    );
    // A drive prefix must stay in the comparison so unrelated drives cannot enter the report.
    if (full === root || !full.startsWith(rootPrefix)) return "";
    return full.slice(rootPrefix.length);
  };
}

function parseLcovInt(
  text: string,
  start: number,
  end: number,
  label: string,
  lineNo: number,
): number {
  if (start >= end)
    throw new Error(`${label}:${lineNo}: invalid lcov integer`);
  let value = 0;
  for (let i = start; i < end; i++) {
    const d = text.charCodeAt(i) - 48;
    if (d < 0 || d > 9)
      throw new Error(`${label}:${lineNo}: invalid lcov integer`);
    value = value * 10 + d;
  }
  if (value > Number.MAX_SAFE_INTEGER)
    throw new Error(`${label}:${lineNo}: invalid lcov integer`);
  return value;
}

export function parseLcov(text: string, options: LcovOptions): Coverage {
  const report: Coverage = new Map();
  const resolveSource = createSourceResolver(options);
  const { label } = options;
  let current: FileCoverage | undefined;
  let hasSource = false;
  const len = text.length;
  let pos = 0;
  let lineNo = 1;
  while (pos <= len) {
    const nl = text.indexOf("\n", pos);
    const lineEnd = nl === -1 ? len : nl;
    const end =
      nl !== -1 && lineEnd > pos && text.charCodeAt(lineEnd - 1) === 13
        ? lineEnd - 1
        : lineEnd;
    const lineLen = end - pos;
    if (lineLen >= 3) {
      const c0 = text.charCodeAt(pos);
      if (
        c0 === 83 &&
        text.charCodeAt(pos + 1) === 70 &&
        text.charCodeAt(pos + 2) === 58
      ) {
        hasSource = true;
        const filename = resolveSource(text.slice(pos + 3, end));
        current = undefined;
        if (inCoverageScope(filename)) {
          current = report.get(filename);
          if (current === undefined) {
            current = { lines: new Map(), branches: new Map() };
            report.set(filename, current);
          }
        }
      } else if (
        lineLen === 13 &&
        c0 === 101 &&
        text.startsWith("end_of_record", pos)
      ) {
        current = undefined;
      } else if (current !== undefined) {
        if (
          c0 === 68 &&
          text.charCodeAt(pos + 1) === 65 &&
          text.charCodeAt(pos + 2) === 58
        ) {
          const c1 = text.indexOf(",", pos + 3);
          if (c1 === -1 || c1 >= end) {
            parseLcovInt(text, pos + 3, end, label, lineNo);
            throw new Error(`${label}:${lineNo}: invalid lcov integer`);
          }
          const number = parseLcovInt(text, pos + 3, c1, label, lineNo);
          const c2 = text.indexOf(",", c1 + 1);
          const hitsEnd = c2 === -1 || c2 >= end ? end : c2;
          const hits = parseLcovInt(text, c1 + 1, hitsEnd, label, lineNo);
          current.lines.set(number, (current.lines.get(number) ?? 0) + hits);
        } else if (
          c0 === 66 &&
          lineLen >= 5 &&
          text.charCodeAt(pos + 1) === 82 &&
          text.charCodeAt(pos + 2) === 68 &&
          text.charCodeAt(pos + 3) === 65 &&
          text.charCodeAt(pos + 4) === 58
        ) {
          const c1 = text.indexOf(",", pos + 5);
          if (c1 === -1 || c1 >= end)
            throw new Error(`${label}:${lineNo}: invalid BRDA record`);
          const c2 = text.indexOf(",", c1 + 1);
          if (c2 === -1 || c2 >= end)
            throw new Error(`${label}:${lineNo}: invalid BRDA record`);
          const c3 = text.indexOf(",", c2 + 1);
          if (c3 === -1 || c3 >= end)
            throw new Error(`${label}:${lineNo}: invalid BRDA record`);
          const c4 = text.indexOf(",", c3 + 1);
          if (c4 !== -1 && c4 < end)
            throw new Error(`${label}:${lineNo}: invalid BRDA record`);
          parseLcovInt(text, pos + 5, c1, label, lineNo);
          parseLcovInt(text, c1 + 1, c2, label, lineNo);
          parseLcovInt(text, c2 + 1, c3, label, lineNo);
          const key = text.slice(pos + 5, c3);
          const hits =
            end - (c3 + 1) === 1 && text.charCodeAt(c3 + 1) === 45
              ? 0
              : parseLcovInt(text, c3 + 1, end, label, lineNo);
          current.branches.set(key, (current.branches.get(key) ?? 0) + hits);
        } else if (
          c0 === 76 &&
          (text.charCodeAt(pos + 1) === 70 ||
            text.charCodeAt(pos + 1) === 72) &&
          text.charCodeAt(pos + 2) === 58
        ) {
          const nextColon = text.indexOf(":", pos + 3);
          const valEnd =
            nextColon === -1 || nextColon >= end ? end : nextColon;
          parseLcovInt(text, pos + 3, valEnd, label, lineNo);
        } else if (
          c0 === 66 &&
          lineLen >= 4 &&
          text.charCodeAt(pos + 1) === 82 &&
          (text.charCodeAt(pos + 2) === 70 ||
            text.charCodeAt(pos + 2) === 72) &&
          text.charCodeAt(pos + 3) === 58
        ) {
          const nextColon = text.indexOf(":", pos + 4);
          const valEnd =
            nextColon === -1 || nextColon >= end ? end : nextColon;
          parseLcovInt(text, pos + 4, valEnd, label, lineNo);
        }
      }
    }
    if (nl === -1) break;
    pos = nl + 1;
    lineNo++;
  }
  if (!hasSource) throw new Error(`${label}: no SF: record`);
  return report;
}

export function mergeLcov(inputs: Coverage[]): Coverage {
  const merged: Coverage = new Map();
  for (const input of inputs)
    for (const [filename, source] of input) {
      const target = merged.get(filename) ?? {
        lines: new Map(),
        branches: new Map(),
      };
      for (const [line, hits] of source.lines)
        target.lines.set(line, (target.lines.get(line) ?? 0) + hits);
      for (const [branch, hits] of source.branches)
        target.branches.set(branch, (target.branches.get(branch) ?? 0) + hits);
      merged.set(filename, target);
    }
  return merged;
}
