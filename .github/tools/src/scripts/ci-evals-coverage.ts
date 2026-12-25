#!/usr/bin/env node
// Validates the per-group LCOV reports of an eval engine test run and merges them into one publishable report.
//   node .github/tools/src/scripts/ci-evals-coverage.ts --input <dir> --expect <count> --commit <sha> --root <dir> --out <dir>
// --input takes every *.lcov file directly inside <dir>; repeat --report <file> instead to name the reports.
// --workspace <dir> (default .github/tools) is the directory, relative to --root, that relative SF: paths start from.
// The output directory receives lcov.info (line hits only, repository-relative paths) and summary.md, which is also
// appended to GITHUB_STEP_SUMMARY when that is set. Exit status: 0 on success, 1 when a report or the inventory is
// rejected, 2 on a usage error. A rejected run leaves neither output file behind.
//
// Only lines are merged: node numbers branches by their order within one run, so branch records from two runs
// cannot be matched up.

import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { type Coverage, mergeLcov } from "../coverage/lcov.ts";

const ENGINE = ".github/tools/src/evals/";
const SUPPORT_DIRS = new Set(["testing", "fixtures", "scripts"]);
const DEFAULT_WORKSPACE = ".github/tools";
const REPORT_FILE = "lcov.info";
const SUMMARY_FILE = "summary.md";
const USAGE =
  "usage: ci-evals-coverage.ts (--input <dir> | --report <file>...) --expect <count> --commit <sha> --root <dir> --out <dir> [--workspace <dir>]";

/** Reports whether a repository-relative path is an engine source file that coverage is expected to reach. */
export function inInventory(file: string): boolean {
  if (!file.startsWith(ENGINE) || !file.endsWith(".ts")) return false;
  if (file.endsWith(".test.ts") || file.endsWith(".fixture.ts")) return false;
  const directories = file.slice(ENGINE.length).split("/").slice(0, -1);
  return !directories.some((name) => SUPPORT_DIRS.has(name));
}

interface FileRecord {
  /** The SF: value as written. */
  source: string;
  /** Normalized POSIX slash path populated when duplicate tracking is enabled. */
  normalized?: string;
  lines: Map<number, number>;
}

// Records that carry nothing this report keeps, but that are valid inside a file record.
const IGNORED_TAGS = new Set([
  "FN",
  "FNDA",
  "FNF",
  "FNH",
  "BRDA",
  "BRF",
  "BRH",
  "LF",
  "LH",
]);

const slashes = (value: string) =>
  value.includes("\\") ? value.replaceAll("\\", "/") : value;
const ABSOLUTE_PATH = /^(?:[A-Za-z]:)?\//;
const absolute = (value: string) => ABSOLUTE_PATH.test(value);

/** Splits LCOV text into its file records, in order. The first structural problem stops the scan. */
function scan(
  text: string,
  trackDuplicates = false,
): { records: FileRecord[]; problem?: string; hasDuplicate: boolean } {
  const records: FileRecord[] = [];
  const seen = trackDuplicates ? new Set<string>() : undefined;
  let hasDuplicate = false;
  let current: FileRecord | undefined;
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

    if (
      lineLen === 0 ||
      (lineLen >= 3 &&
        text.charCodeAt(pos) === 84 &&
        text.charCodeAt(pos + 1) === 78 &&
        text.charCodeAt(pos + 2) === 58)
    ) {
      if (nl === -1) break;
      pos = nl + 1;
      lineNo++;
      continue;
    }

    const c0 = text.charCodeAt(pos);
    if (
      lineLen >= 3 &&
      c0 === 83 &&
      text.charCodeAt(pos + 1) === 70 &&
      text.charCodeAt(pos + 2) === 58
    ) {
      if (current)
        return {
          records,
          problem: `${lineNo}: SF: inside an open file record`,
          hasDuplicate,
        };
      if (lineLen === 3)
        return {
          records,
          problem: `${lineNo}: SF: without a path`,
          hasDuplicate,
        };
      const source = text.slice(pos + 3, end);
      let normalized: string | undefined;
      if (seen !== undefined) {
        normalized = path.posix.normalize(slashes(source));
        if (seen.has(normalized)) hasDuplicate = true;
        else seen.add(normalized);
      }
      current = { source, normalized, lines: new Map() };
    } else if (
      lineLen === 13 &&
      c0 === 101 &&
      text.startsWith("end_of_record", pos)
    ) {
      if (!current)
        return {
          records,
          problem: `${lineNo}: end_of_record outside a file record`,
          hasDuplicate,
        };
      records.push(current);
      current = undefined;
    } else if (
      lineLen >= 3 &&
      c0 === 68 &&
      text.charCodeAt(pos + 1) === 65 &&
      text.charCodeAt(pos + 2) === 58
    ) {
      if (!current)
        return {
          records,
          problem: `${lineNo}: DA: outside a file record`,
          hasDuplicate,
        };
      // Matches /^DA:([1-9]\d*),(\d+)(?:,[^,]+)?$/ with safe-integer bounds.
      const c1 = text.indexOf(",", pos + 3);
      let valid = c1 > pos + 3 && c1 < end;
      let number = 0;
      if (valid) {
        const firstDigit = text.charCodeAt(pos + 3) - 48;
        if (firstDigit < 1 || firstDigit > 9) {
          valid = false;
        } else {
          number = firstDigit;
          for (let i = pos + 4; i < c1; i++) {
            const d = text.charCodeAt(i) - 48;
            if (d < 0 || d > 9) {
              valid = false;
              break;
            }
            number = number * 10 + d;
          }
          if (number > Number.MAX_SAFE_INTEGER) valid = false;
        }
      }
      let hits = 0;
      if (valid) {
        const c2 = text.indexOf(",", c1 + 1);
        let hitsEnd = end;
        if (c2 !== -1 && c2 < end) {
          hitsEnd = c2;
          // Optional third field (line checksum) must be non-empty and contain no commas.
          if (c2 + 1 >= end) {
            valid = false;
          } else {
            const c3 = text.indexOf(",", c2 + 1);
            if (c3 !== -1 && c3 < end) valid = false;
          }
        }
        if (valid) {
          if (c1 + 1 >= hitsEnd) {
            valid = false;
          } else {
            for (let i = c1 + 1; i < hitsEnd; i++) {
              const d = text.charCodeAt(i) - 48;
              if (d < 0 || d > 9) {
                valid = false;
                break;
              }
              hits = hits * 10 + d;
            }
            if (hits > Number.MAX_SAFE_INTEGER) valid = false;
          }
        }
      }
      if (!valid)
        return {
          records,
          problem: `${lineNo}: invalid DA: record`,
          hasDuplicate,
        };
      if (current.lines.has(number))
        return {
          records,
          problem: `${lineNo}: line ${number} is recorded twice`,
          hasDuplicate,
        };
      current.lines.set(number, hits);
    } else {
      const colon = text.indexOf(":", pos);
      if (
        colon > pos &&
        colon < end &&
        colon - pos <= 4 &&
        IGNORED_TAGS.has(text.slice(pos, colon))
      ) {
        if (!current)
          return {
            records,
            problem: `${lineNo}: ${text.slice(pos, colon)}: outside a file record`,
            hasDuplicate,
          };
      } else {
        return { records, problem: `${lineNo}: unknown record`, hasDuplicate };
      }
    }

    if (nl === -1) break;
    pos = nl + 1;
    lineNo++;
  }
  if (current)
    return {
      records,
      problem: "file record is not closed by end_of_record",
      hasDuplicate,
    };
  if (records.length === 0)
    return { records, problem: "no SF: record", hasDuplicate };
  return { records, hasDuplicate };
}

function createRepositoryPath(
  root: string,
  workspace: string,
): (source: string) => string | undefined {
  const base = path.posix.normalize(slashes(root)).replace(/\/$/, "");
  const basePrefix = `${base}/`;
  const workspaceBase = path.posix.join(base, slashes(workspace));
  return (source: string): string | undefined => {
    const input = slashes(source);
    const full = path.posix.normalize(
      absolute(input) ? input : path.posix.join(workspaceBase, input),
    );
    // A drive prefix stays in the comparison, so a path on another drive is outside.
    return full.startsWith(basePrefix) && full.length > basePrefix.length
      ? full.slice(basePrefix.length)
      : undefined;
  };
}

export interface ParseOptions {
  /** Names the report in problems. */
  label: string;
  /** Absolute path of the repository root. */
  root: string;
  /** Directory, relative to the root, that relative SF: paths start from. */
  workspace: string;
}

/** Validates one report and returns its line hits by repository-relative path, with every problem found. */
export function parseReport(
  text: string,
  options: ParseOptions,
): { coverage: Coverage; problems: string[] } {
  const coverage: Coverage = new Map();
  const problems: string[] = [];
  if (text.trim() === "")
    return { coverage, problems: [`empty report: ${options.label}`] };
  const { records, problem } = scan(text);
  const toRepoPath = createRepositoryPath(options.root, options.workspace);
  for (const record of records) {
    const file = toRepoPath(record.source);
    if (file === undefined)
      problems.push(
        `path outside the repository root: ${options.label}: ${record.source}`,
      );
    else if (coverage.has(file))
      problems.push(`duplicate file record: ${options.label}: ${file}`);
    else coverage.set(file, { lines: record.lines, branches: new Map() });
  }
  if (problem !== undefined)
    problems.push(`malformed report: ${options.label}:${problem}`);
  return { coverage, problems };
}

function serialize(coverage: Coverage): string {
  const out: string[] = [];
  for (const file of [...coverage.keys()].sort()) {
    const lineMap = coverage.get(file)!.lines;
    const lineNumbers = [...lineMap.keys()].sort((a, b) => a - b);
    out.push("TN:", `SF:${file}`);
    let hit = 0;
    for (let i = 0; i < lineNumbers.length; i++) {
      const line = lineNumbers[i]!;
      const hits = lineMap.get(line)!;
      if (hits > 0) hit++;
      out.push(`DA:${line},${hits}`);
    }
    out.push(`LF:${lineNumbers.length}`, `LH:${hit}`, "end_of_record");
  }
  return out.length === 0 ? "" : `${out.join("\n")}\n`;
}

/**
 * node's lcov reporter writes one record per loaded instance of a module, so a file that a test also imports with a
 * query string appears more than once. Returns the report with those records summed, or undefined when there is
 * nothing to sum or the text is not a readable report; validation is left to judge it as written.
 */
export function coalesceReport(text: string): string | undefined {
  const { records, problem, hasDuplicate } = scan(text, true);
  if (problem !== undefined || !hasDuplicate) return undefined;
  const merged: Coverage = new Map();
  for (const record of records) {
    const key = record.normalized!;
    const target = merged.get(key);
    if (target === undefined) {
      merged.set(key, { lines: record.lines, branches: new Map() });
    } else {
      for (const [line, hits] of record.lines)
        target.lines.set(line, (target.lines.get(line) ?? 0) + hits);
    }
  }
  return serialize(merged);
}

type Env = Readonly<Record<string, string | undefined>>;

function trackedInventory(root: string, env: Env): string[] {
  const result = spawnSync(
    "git",
    ["ls-files", "-z", "--", ENGINE.replace(/\/$/, "")],
    { cwd: root, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.error || result.status !== 0)
    throw new Error(
      `cannot list tracked files: ${result.error?.message ?? result.stderr.trim()}`,
    );
  const files = result.stdout.split("\0").filter(inInventory).sort();
  if (files.length === 0)
    throw new Error(`no tracked engine source files under ${ENGINE}`);
  return files;
}

function renderSummary(
  commit: string,
  inventory: readonly string[],
  coverage: Coverage,
): string {
  let found = 0;
  let hit = 0;
  const neverLoaded: string[] = [];
  for (const file of inventory) {
    const entry = coverage.get(file);
    if (!entry) {
      neverLoaded.push(file);
      continue;
    }
    found += entry.lines.size;
    for (const hits of entry.lines.values()) if (hits > 0) hit++;
  }
  const percent = found === 0 ? "n/a" : `${((100 * hit) / found).toFixed(2)}%`;
  return [
    "### Eval engine coverage",
    "",
    `Commit: \`${commit}\``,
    "",
    "Line coverage counts the inventory files that the tests loaded. There is no threshold.",
    "",
    "| Inventory files | Loaded | Never loaded | Lines hit | Lines found | Line coverage |",
    "| ---: | ---: | ---: | ---: | ---: | ---: |",
    `| ${inventory.length} | ${inventory.length - neverLoaded.length} | ${neverLoaded.length} | ${hit} | ${found} | ${percent} |`,
    "",
    "#### Never loaded",
    "",
    ...(neverLoaded.length > 0
      ? neverLoaded.map((file) => `- \`${file}\``)
      : ["None."]),
    "",
  ].join("\n");
}

interface Arguments {
  input?: string;
  reports: string[];
  expect: number;
  commit: string;
  root: string;
  out: string;
  workspace: string;
}

function readArguments(argv: string[]): Arguments | undefined {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        input: { type: "string" },
        report: { type: "string", multiple: true },
        expect: { type: "string" },
        commit: { type: "string" },
        root: { type: "string" },
        out: { type: "string" },
        workspace: { type: "string" },
      },
    }));
  } catch {
    return undefined;
  }
  const { input, expect, commit, root, out } = values;
  const reports = values.report ?? [];
  if (Boolean(input) === reports.length > 0) return undefined;
  if (!expect || !/^[1-9]\d*$/.test(expect)) return undefined;
  if (!commit || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(commit))
    return undefined;
  if (!root || !out) return undefined;
  return {
    input,
    reports,
    expect: Number(expect),
    commit,
    root: path.resolve(root),
    out: path.resolve(out),
    workspace: values.workspace ?? DEFAULT_WORKSPACE,
  };
}

function reportPaths(args: Arguments): { files: string[]; problems: string[] } {
  let files = args.reports;
  let where = "";
  if (args.input !== undefined) {
    where = ` in ${args.input}`;
    try {
      files = readdirSync(args.input, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".lcov"))
        .map((entry) => entry.name)
        .sort()
        .map((name) => path.join(args.input!, name));
    } catch (error) {
      return {
        files: [],
        problems: [`missing report: cannot read ${(error as Error).message}`],
      };
    }
  }
  // A repeated path would satisfy the count in place of an absent report and add its hits twice.
  const seen = new Set<string>();
  const duplicates = files.filter((file) => {
    const resolved = path.resolve(file);
    return seen.size === seen.add(resolved).size;
  });
  if (duplicates.length > 0)
    return {
      files: [],
      problems: duplicates.map((file) => `duplicate report: ${file}`),
    };
  if (files.length === args.expect) return { files, problems: [] };
  const names = files.map((file) => path.basename(file)).join(", ");
  const kind = files.length < args.expect ? "missing" : "unexpected";
  return {
    files,
    problems: [
      `${kind} report: expected ${args.expect} reports${where}, found ${files.length}${names ? ` (${names})` : ""}`,
    ],
  };
}

export interface Options {
  env?: Env;
  report?: (message: string) => void;
}

/** Runs the CLI and returns its exit status. */
export function main(argv: string[], options: Options = {}): number {
  const env = options.env ?? process.env;
  const report = options.report ?? console.error;
  const args = readArguments(argv);
  if (!args) {
    report(USAGE);
    return 2;
  }
  mkdirSync(args.out, { recursive: true });
  // An earlier run's output must not be published as this run's.
  for (const name of [REPORT_FILE, SUMMARY_FILE])
    rmSync(path.join(args.out, name), { force: true });

  const { files, problems } = reportPaths(args);
  const parsed: Coverage[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      problems.push(`missing report: ${file}: ${(error as Error).message}`);
      continue;
    }
    const result = parseReport(text, {
      label: file,
      root: args.root,
      workspace: args.workspace,
    });
    problems.push(...result.problems);
    parsed.push(result.coverage);
  }
  let inventory: string[] = [];
  try {
    inventory = trackedInventory(args.root, env);
  } catch (error) {
    problems.push((error as Error).message);
  }
  if (problems.length > 0) {
    for (const problem of problems) report(`ci-evals-coverage: ${problem}`);
    return 1;
  }

  const merged = mergeLcov(parsed);
  const summary = renderSummary(args.commit, inventory, merged);
  writeFileSync(path.join(args.out, REPORT_FILE), serialize(merged));
  writeFileSync(path.join(args.out, SUMMARY_FILE), summary);
  const jobSummary = env["GITHUB_STEP_SUMMARY"];
  if (jobSummary) appendFileSync(jobSummary, summary);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
