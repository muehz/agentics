#!/usr/bin/env node

// Turns mutation results into the job summary.
//   node .github/tools/src/scripts/mutation-report.ts --scope <scope.json> [--stryker <stryker.json> ...] [--gremlins <gremlins.json> ...]
//   node .github/tools/src/scripts/mutation-report.ts --dir <folder> --full [--expect <entries>]
//   node .github/tools/src/scripts/mutation-report.ts --weekly --dir <folder> --record <record.json> [--ledger <file>] [--matrix-result <result>] [--download-outcome <outcome>] [--roster evals [--rehearsal]]

import fs from "node:fs";
import path from "node:path";
import {
  GREMLINS_FILE,
  gremlinsPackages,
  hasGremlinsResult,
  readGremlinsReport,
  readReportScope,
  SCOPE_FILE,
} from "./mutation-artifacts.ts";
import { EXCLUDED_TEST_FILES } from "./mutation-config-values.ts";
import { classifyWeeklySurvivors, readWeeklyLedger } from "./mutation-delta.ts";
import { lookupHistory, type MutationHistory } from "./mutation-history.ts";
import {
  createWeeklyRecord,
  writeWeeklyRecord,
  type SurvivorGroup,
  type WeeklyRecord,
} from "./mutation-record.ts";
import { defaultRoster, rosterNamed, type Roster } from "./mutation-weekly.ts";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../../../..");

export interface Survivor {
  tool: string;
  file: string;
  line: unknown;
  mutator: unknown;
  original: string;
  mutated?: unknown;
}
interface Section {
  rows: Survivor[];
  counts: Record<string, number>;
}
interface ToolInput<T> {
  inScope: boolean;
  results: T[];
  error?: string;
}
export interface ReportInput {
  ledger?: readonly unknown[];
  stryker: ToolInput<unknown>;
  gremlins?: ToolInput<unknown>;
  full?: boolean;
}
interface MatrixEntry {
  name: string;
  status: string;
}
interface Collected {
  stryker: string[];
  gremlins: string[];
  entries: MatrixEntry[];
}

type GremlinsReport = NonNullable<ReturnType<typeof readGremlinsReport>>;

// JSON inputs retain JavaScript's existing property boxing and operation errors; these helpers do not validate a schema.
function property(value: unknown, key: string): unknown {
  if (value === null || value === undefined)
    throw new TypeError(
      `Cannot read properties of ${value} (reading '${key}')`,
    );
  return Reflect.get(Object(value), key);
}
function entries(value: unknown): [string, unknown][] {
  return Reflect.apply(Object.entries, undefined, [value]);
}
function* items(value: unknown, label: string): Generator<unknown> {
  if (typeof value === "string") {
    yield* value;
    return;
  }
  if (Array.isArray(value)) {
    const array: unknown[] = value;
    yield* array;
    return;
  }
  throw new TypeError(`${label} is not iterable`);
}
function splitSource(value: unknown): string[] {
  if (value === null || value === undefined)
    throw new TypeError(`Cannot read properties of ${value} (reading 'split')`);
  if (typeof value !== "string")
    throw new TypeError("entry.source.split is not a function");
  return value.split("\n");
}
function joinedReportPath(pkg: unknown, file: unknown): string {
  return Reflect.apply(path.posix.join, undefined, ["hooks/go", pkg, file]);
}

// A table cell holds code. A fence longer than any backtick run in the text keeps template literals intact, and a
// newline would split the row, so it becomes a space.
function cell(text: unknown) {
  const flat = String(text).replaceAll(/\r?\n/g, " ").replaceAll("|", "\\|");
  const longest = Math.max(
    0,
    ...(flat.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(longest + 1);
  const pad = flat.startsWith("`") || flat.endsWith("`") ? " " : "";
  return `${fence}${pad}${flat}${pad}${fence}`;
}

function strykerSection(result: unknown) {
  const rows: Survivor[] = [];
  const counts = {
    killed: 0,
    survived: 0,
    timeout: 0,
    noCoverage: 0,
    errors: 0,
  };
  for (const [file, entry] of entries(property(result, "files"))) {
    const lines = splitSource(property(entry, "source"));
    for (const mutant of items(property(entry, "mutants"), "entry.mutants")) {
      if (property(mutant, "status") === "Killed") counts.killed++;
      else if (property(mutant, "status") === "Survived") {
        counts.survived++;
        const line = property(
          property(property(mutant, "location"), "start"),
          "line",
        );
        rows.push({
          tool: "stryker",
          file,
          line,
          mutator: property(mutant, "mutatorName"),
          original: lines[Number(line) - 1]!.trim(),
          mutated: property(mutant, "replacement"),
        });
      } else if (property(mutant, "status") === "Timeout") counts.timeout++;
      else if (property(mutant, "status") === "NoCoverage") counts.noCoverage++;
      else counts.errors++;
    }
  }
  rows.sort(
    (a, b) => a.file.localeCompare(b.file) || Number(a.line) - Number(b.line),
  );
  return { rows, counts };
}

function merge(sections: readonly Section[]) {
  const rows = sections.flatMap((section) => section.rows);
  const counts: Record<string, number> = {};
  for (const section of sections) {
    for (const [key, value] of Object.entries(section.counts))
      counts[key] = (counts[key] ?? 0) + value;
  }
  return { rows, counts };
}

const LEDGER = path.join(
  ROOT,
  ".github/tools/src/scripts/mutation-equivalents.json",
);

function ledgerKey(
  tool: string,
  file: string,
  mutator: string,
  source: string,
): string {
  return `${tool.length}:${tool}:${file.length}:${file}:${mutator.length}:${mutator}:${source}`;
}

// A ledger entry records a survivor that no test can kill. It matches on tool, file, mutator, and the trimmed source
// line, so an edit to that line makes the entry stale instead of hiding a new survivor.
function applyLedger<T>(rows: readonly Survivor[], ledger: readonly T[]) {
  if (rows.length === 0) {
    return { rows: [], dropped: 0, stale: [...ledger] };
  }
  const byKey = new Map<string, number>();
  const fallbackIndices: number[] = [];
  for (let i = 0; i < ledger.length; i++) {
    const e = ledger[i];
    const tool = property(e, "tool");
    const file = property(e, "file");
    const mutator = property(e, "mutator");
    const source = property(e, "source");
    if (typeof source !== "string") continue;
    if (
      typeof tool === "string" &&
      typeof file === "string" &&
      typeof mutator === "string"
    ) {
      const key = ledgerKey(tool, file, mutator, source.trim());
      if (!byKey.has(key)) byKey.set(key, i);
    } else {
      fallbackIndices.push(i);
    }
  }
  const used = new Set<number>();
  const kept = rows.filter((row) => {
    let index: number | undefined;
    if (
      typeof row.tool === "string" &&
      typeof row.file === "string" &&
      typeof row.mutator === "string"
    ) {
      index = byKey.get(
        ledgerKey(row.tool, row.file, row.mutator, row.original),
      );
    } else {
      for (const candidate of fallbackIndices) {
        const e = ledger[candidate];
        if (
          property(e, "tool") === row.tool &&
          property(e, "file") === row.file &&
          property(e, "mutator") === row.mutator &&
          (property(e, "source") as string).trim() === row.original
        ) {
          index = candidate;
          break;
        }
      }
    }
    if (index === undefined) return true;
    used.add(index);
    return false;
  });
  return {
    rows: kept,
    dropped: rows.length - kept.length,
    stale: ledger.filter((_, i) => !used.has(i)),
  };
}

function table(rows: readonly Survivor[]) {
  if (rows.length === 0) return "No surviving mutants.\n";
  const head =
    "| File | Line | Mutator | Original | Mutated |\n| --- | --- | --- | --- | --- |\n";
  return (
    head +
    rows
      .map(
        (r) =>
          `| ${cell(r.file)} | ${r.line} | ${r.mutator} | ${cell(r.original)} | ${cell(r.mutated)} |`,
      )
      .join("\n") +
    "\n"
  );
}

function strykerMarkdown(
  { inScope, results, error }: ToolInput<unknown>,
  ledger: readonly unknown[],
  merged?: Section,
) {
  if (!inScope) return "### Stryker: no in-scope change\n";
  if (results.length === 0)
    return [
      "### Stryker: no result",
      "",
      "The Stryker run wrote no result file. See the step log.",
      ...(error ? ["", "```text", error, "```"] : []),
      "",
    ].join("\n");
  const section = merged ?? merge(results.map(strykerSection));
  const { rows, dropped } = applyLedger(section.rows, ledger);
  const counts = section.counts;
  return [
    "### Stryker",
    "",
    `killed ${counts.killed}, survived ${counts.survived}, timed out ${counts.timeout}, not covered ${counts.noCoverage}, errors ${counts.errors}, dropped as equivalent ${dropped}`,
    "",
    table(rows),
    "Test files in `EXCLUDED_TEST_FILES` (`mutation-config-values.ts`) did not run, so a mutant that only they cover shows as a survivor or as not covered.",
    "",
  ].join("\n");
}

function gremlinsSection(
  combined: unknown,
  read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8"),
) {
  const rows: Survivor[] = [];
  const counts = {
    killed: 0,
    survived: 0,
    timeout: 0,
    noCoverage: 0,
    errors: 0,
  };
  const baseline = [];
  const report = {
    packages: property(combined, "packages") as GremlinsReport["packages"],
  };
  for (const { pkg, ok, reason, error, result } of gremlinsPackages(report)) {
    baseline.push(
      !ok
        ? `\`${pkg}\`: excluded: ${reason}; no result`
        : error
          ? `\`${pkg}\`: passed both baseline phases; no result, ${error}`
          : `\`${pkg}\`: passed both baseline phases`,
    );
    if (!result) continue;
    for (const file of items(property(result, "files"), "entry.result.files")) {
      const repoPath = joinedReportPath(pkg, property(file, "file_name"));
      const lines = read(repoPath).split("\n");
      for (const m of items(property(file, "mutations"), "file.mutations")) {
        if (property(m, "status") === "KILLED") counts.killed++;
        else if (property(m, "status") === "LIVED") {
          counts.survived++;
          // gremlins v0.6.0 writes no replacement text in its JSON, so the mutated column has none to show.
          rows.push({
            tool: "gremlins",
            file: repoPath,
            line: property(m, "line"),
            mutator: property(m, "type"),
            original: (lines[Number(property(m, "line")) - 1] ?? "").trim(),
            mutated: "—",
          });
        } else if (property(m, "status") === "TIMED OUT") counts.timeout++;
        else if (property(m, "status") === "NOT COVERED") counts.noCoverage++;
        else if (property(m, "status") !== "SKIPPED") counts.errors++;
      }
    }
  }
  rows.sort(
    (a, b) => a.file.localeCompare(b.file) || Number(a.line) - Number(b.line),
  );
  return { rows, counts, baseline };
}

function gremlinsMarkdown(
  { inScope, results }: ToolInput<unknown>,
  ledger: readonly unknown[],
  precomputed?: {
    sections: ReturnType<typeof gremlinsSection>[];
    merged: Section;
  },
) {
  if (!inScope) return "### gremlins: no in-scope change\n";
  if (results.length === 0)
    return "### gremlins: no result\n\nThe gremlins run wrote no result file. See the step log.\n";
  const sections = precomputed
    ? precomputed.sections
    : results.map((r) => gremlinsSection(r));
  const merged = precomputed ? precomputed.merged : merge(sections);
  const { rows, dropped } = applyLedger(merged.rows, ledger);
  const counts = merged.counts;
  return [
    "### gremlins",
    "",
    `killed ${counts.killed}, survived ${counts.survived}, timed out ${counts.timeout}, not covered ${counts.noCoverage}, errors ${counts.errors}, dropped as equivalent ${dropped}`,
    "",
    table(rows),
    "#### Baseline (isolated copy, then a comment-only change)",
    "",
    ...sections.flatMap((s) => s.baseline).map((line) => `- ${line}`),
    "",
  ].join("\n");
}

function excludedTestsMarkdown() {
  // The old report loaded the configuration only when it rendered this section.
  require("./mutation-config.ts");
  const lines = Object.entries(EXCLUDED_TEST_FILES).map(
    ([file, reason]) => `- \`${file}\`: ${reason}`,
  );
  return ["### Excluded Stryker test files", "", ...lines, ""].join("\n");
}

function render(input: ReportInput) {
  const ledger = input.ledger ?? [];
  const gremlinsInput = input.gremlins ?? { inScope: false, results: [] };
  const strykerMerged =
    input.stryker.results.length > 0 && (input.stryker.inScope || input.full)
      ? merge(input.stryker.results.map(strykerSection))
      : undefined;
  const gremlinsData =
    gremlinsInput.results.length > 0 && (gremlinsInput.inScope || input.full)
      ? (() => {
          const sections = gremlinsInput.results.map((r) => gremlinsSection(r));
          return { sections, merged: merge(sections) };
        })()
      : undefined;
  const parts = [
    "## Mutation testing",
    "",
    strykerMarkdown(input.stryker, ledger, strykerMerged),
    gremlinsMarkdown(gremlinsInput, ledger, gremlinsData),
    ...(input.stryker.inScope ? [excludedTestsMarkdown()] : []),
  ];
  if (input.full) {
    // An entry is stale only when no survivor of the whole run matched it, so this needs every row of the run.
    const all = [
      ...(strykerMerged?.rows ?? []),
      ...(gremlinsData?.merged.rows ?? []),
    ];
    const { stale } = applyLedger(all, ledger);
    if (stale.length > 0) {
      parts.push(
        "### Stale ledger entries",
        "",
        `${stale.length} of ${ledger.length} ledger entries matched no survivor in this run.`,
        "",
        ...stale.map(
          (e) =>
            `- ${property(e, "tool")} ${property(e, "file")} ${property(e, "mutator")}: ${property(e, "reason")}`,
        ),
        "",
      );
    }
  }
  return parts.join("\n");
}

function readJson(file: string | undefined): unknown {
  if (file === undefined || !fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function createJsonReader() {
  const results = new Map<string, unknown>();
  return (file: string | undefined): unknown => {
    if (file === undefined) return null;
    const key = path.resolve(file);
    if (results.has(key)) return results.get(key);
    const result = readJson(file);
    results.set(key, result);
    return result;
  };
}

function filesAfter(argv: readonly string[], flag: string) {
  return argv.flatMap((arg, i) => (arg === flag ? [argv[i + 1]!] : []));
}

// A result can be named by both the matrix directory and a command-line flag.
// Share its decoded value while preserving how many times it contributes.
function createGremlinsReader() {
  const results = new Map<string, GremlinsReport | null>();
  return (file: string) => {
    const key = path.resolve(file);
    const previous = results.get(key);
    if (previous !== undefined) return previous;
    const result = readGremlinsReport(file);
    results.set(key, result);
    return result;
  };
}

function collect(
  dir: string,
  readGremlins: (file: string) => GremlinsReport | null = readGremlinsReport,
  readStrykerJson: (file: string | undefined) => unknown = readJson,
) {
  const found: Collected = { stryker: [], gremlins: [], entries: [] };
  if (!fs.existsSync(dir)) return found;
  for (const rel of fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .sort()) {
    const base = path.basename(rel);
    if (base === "stryker.json") found.stryker.push(path.join(dir, rel));
    if (base === GREMLINS_FILE) found.gremlins.push(path.join(dir, rel));
  }
  // One artifact folder per matrix entry. entry.txt names the entry, so a failed entry is still named.
  for (const name of fs
    .readdirSync(dir)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) {
    const folder = path.join(dir, name);
    if (!fs.statSync(folder).isDirectory()) continue;
    const text = (file: string) =>
      fs.existsSync(path.join(folder, file))
        ? fs.readFileSync(path.join(folder, file), "utf8").trim()
        : null;
    const files = ["stryker.json", GREMLINS_FILE]
      .map((file) => path.join(folder, file))
      .filter((file) => fs.existsSync(file));
    const status =
      files.length > 0
        ? files.every((file) =>
            path.basename(file) === GREMLINS_FILE
              ? hasGremlinsResult(readGremlins(file))
              : Boolean(readStrykerJson(file)),
          )
          ? "result"
          : "no result"
        : (text("stryker-skipped.txt") ??
          (text("stryker-error.txt")
            ? `no result: ${text("stryker-error.txt")!.split("\n")[0]}`
            : "no result"));
    found.entries.push({ name: text("entry.txt") ?? name, status });
  }
  return found;
}

function entriesMarkdown(entries: readonly MatrixEntry[], expected: number) {
  const lines = [
    "### Matrix entries",
    "",
    ...entries.map((entry) => `- ${entry.name}: ${entry.status}`),
  ];
  if (expected > entries.length) {
    lines.push(
      `- ${expected - entries.length} of ${expected} entries uploaded nothing: no result`,
    );
  }
  return `${lines.join("\n")}\n`;
}

const SUMMARY_ROWS = 30;

function weeklyHeading({ heading }: Roster, rehearsal: boolean) {
  return rehearsal ? `${heading} (rehearsal)` : heading;
}

function summaryText(value: string) {
  const flat = value.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
  const limited = flat.length > 180 ? flat.slice(0, 179) + "…" : flat;
  return limited.replace(/[&<>\\`*_[\]~|!]/g, (c) => `&#${c.charCodeAt(0)};`);
}

function boundedRows<T>(items: readonly T[], row: (item: T) => string) {
  return [
    ...items.slice(0, SUMMARY_ROWS).map(row),
    ...(items.length > SUMMARY_ROWS
      ? [
          "",
          `${items.length - SUMMARY_ROWS} more entries omitted from this summary.`,
        ]
      : []),
  ];
}

function coordinates(group: SurvivorGroup) {
  const lines = [...new Set(group.lines)].sort((a, b) => a - b);
  return [
    group.tool,
    summaryText(group.file),
    lines.slice(0, 10).join(", ") + (lines.length > 10 ? ", …" : ""),
    summaryText(group.mutator),
    summaryText(group.source),
  ].join(" | ");
}

function runIdentity(record: WeeklyRecord) {
  return `run ${record.run}, attempt ${record.attempt}, commit \`${record.sha}\``;
}

function evidenceIssues({ issues, targets }: WeeklyRecord) {
  const labels = new Set(
    targets.map(({ tool, target }) => `${tool} ${target}`),
  );
  const affected = new Map<string, { firstIssue: string; count: number }>();
  const global: string[] = [];
  const details: string[] = [];
  for (const issue of issues) {
    const label = issue.split(": ", 1)[0]!;
    const previous = affected.get(label);
    if (previous) {
      previous.count++;
      details.push(issue);
    } else if (labels.has(label)) {
      affected.set(label, { firstIssue: issue, count: 1 });
    } else if (issue.startsWith("unexpected artifact ")) {
      details.push(issue);
    } else {
      global.push(issue);
    }
  }
  const bullet = (issue: string) => `- ${summaryText(issue)}`;
  return [
    ...boundedRows(global, bullet),
    ...Array.from(
      affected.values(),
      ({ firstIssue, count }) =>
        bullet(firstIssue) + (count > 1 ? ` (${count} issues)` : ""),
    ),
    ...(details.length
      ? ["", "Additional details", "", ...boundedRows(details, bullet)]
      : []),
  ];
}

function weeklyMarkdown(
  current: WeeklyRecord,
  ledger: ReturnType<typeof readWeeklyLedger>,
  history: MutationHistory,
  roster: Roster = defaultRoster,
  rehearsal = false,
) {
  const counts = current.counts;
  const prior = "baseline" in history ? history.baseline : undefined;
  const classification = current.complete
    ? classifyWeeklySurvivors(current, ledger, prior)
    : undefined;
  const parts = [
    weeklyHeading(roster, rehearsal),
    "",
    ...(rehearsal
      ? [
          "Rehearsal from a manual dispatch. This record is not published and never becomes a baseline.",
          "",
        ]
      : []),
    `Current ${runIdentity(current)}.`,
    "",
    current.complete
      ? "### Terminal outcomes"
      : "### Observed terminal outcomes (partial)",
    "",
    `Killed ${counts.killed}, survived ${counts.survived}, timed out ${counts.timedOut}, uncovered ${counts.uncovered}, excluded ${counts.excluded}, nonviable ${counts.nonviable}.`,
    "",
  ];
  if (current.issues.length)
    parts.push("### Evidence issues", "", ...evidenceIssues(current), "");
  parts.push("### Survivor classification", "");
  const columns = "| Tool | File | Lines | Mutator | Source |";
  const rules = "| --- | --- | --- | --- | --- |";

  if (classification?.status === "compared" && prior) {
    const groups = [...classification.groups].sort(
      (a, b) => b.newCount - a.newCount,
    );
    const newCount = groups.reduce((total, group) => total + group.newCount, 0);
    const existing = groups.reduce(
      (total, group) => total + group.existingCount,
      0,
    );
    parts.push(
      `Baseline ${runIdentity(prior)}.`,
      "",
      `**New survivors: ${newCount}** · Existing survivors: ${existing}`,
      "",
    );
    if (groups.length)
      parts.push(
        columns + " New | Existing |",
        rules + " --- | --- |",
        ...boundedRows(
          groups,
          (group) =>
            `| ${coordinates(group)} | ${group.newCount ? `**${group.newCount}**` : 0} | ${group.existingCount} |`,
        ),
        "",
      );
  } else {
    const groups = classification?.groups ?? current.survivors;
    const equivalents =
      classification?.status === "unclassified" ? classification.equivalent : 0;
    const unclassified =
      !current.complete && counts.survived === 0
        ? "none observed in partial evidence"
        : counts.survived - equivalents;
    parts.push(
      current.complete
        ? `No baseline: ${summaryText("reason" in history ? history.reason : roster.noBaseline)}.`
        : "Incomplete weekly result. All observed survivors are unclassified.",
      "",
      `Unclassified survivors: ${unclassified}`,
      "",
    );
    if (!current.complete) {
      const unresolved =
        counts.survived -
        groups.reduce((total, group) => total + group.count, 0);
      if (unresolved > 0)
        parts.push(
          `${unresolved} observed survivors lack a verified source identity.`,
          "",
        );
    }
    if (groups.length)
      parts.push(
        columns + " Count |",
        rules + " --- |",
        ...boundedRows(
          groups,
          (group) => `| ${coordinates(group)} | ${group.count} |`,
        ),
        "",
      );
  }

  if (classification && classification.status !== "invalid-ledger") {
    parts.push(`Matched equivalents: ${classification.equivalent}`, "");
    const stale = classification.stale ?? [];
    if (stale.length)
      parts.push(
        `### Stale ledger entries (${stale.length})`,
        "",
        ...boundedRows(
          stale,
          ({ tool, file, mutator, source, reason }) =>
            `- ${tool} ${summaryText(file)} · ${summaryText(mutator)} · ${summaryText(source)} · ${summaryText(reason)}`,
        ),
        "",
      );
  }
  parts.push(
    "### Configured test exclusions",
    "",
    ...boundedRows(
      current.exclusions,
      (file) =>
        `- ${summaryText(file)} · ${summaryText(EXCLUDED_TEST_FILES[file] ?? "Excluded from Stryker")}`,
    ),
    "",
  );
  return parts.join("\n");
}

function weekly(argv: string[]) {
  let roster = defaultRoster;
  let rehearsal = false;
  // Only the engine roster reports whether its record may be published; the default roster's outputs stay as they were.
  const publishable = (value: boolean) => {
    const output = process.env.GITHUB_OUTPUT;
    if (roster.name === "evals" && output)
      fs.appendFileSync(output, `publishable=${value}\n`);
  };
  try {
    const option = (flag: string) => {
      const at = argv.indexOf(flag);
      if (at === -1) return undefined;
      const value = argv[at + 1];
      if (
        value === undefined ||
        value.startsWith("--") ||
        argv.lastIndexOf(flag) !== at
      )
        throw new Error(`${flag} requires one value`);
      return value;
    };
    roster = rosterNamed(option("--roster"));
    if (argv.includes("--rehearsal") && roster.name !== "evals")
      throw new Error("--rehearsal requires --roster evals");
    rehearsal = argv.includes("--rehearsal");
    const options = { roster, rehearsal };
    const dir = option("--dir");
    const file = option("--record");
    if (!dir || !file) throw new Error("--weekly requires --dir and --record");
    const matrix = option("--matrix-result");
    const download = option("--download-outcome");
    const ledger = readWeeklyLedger(
      option("--ledger") ?? path.join(ROOT, roster.ledger),
      roster,
    );
    const record = createWeeklyRecord(
      dir,
      process.env,
      undefined,
      undefined,
      options,
    );
    if (matrix !== undefined && matrix !== "success")
      record.issues.unshift("mutation matrix did not succeed");
    if (download !== undefined && download !== "success")
      record.issues.unshift("mutation artifact download did not succeed");
    if (ledger.status === "invalid") record.issues.unshift(ledger.issue);
    record.complete = record.issues.length === 0;

    writeWeeklyRecord(file, record, options);
    const history = record.complete
      ? lookupHistory(record, process.env, undefined, options)
      : { reason: "incomplete current result" };
    const markdown = weeklyMarkdown(record, ledger, history, roster, rehearsal);
    publishable(record.complete && record.event === "schedule");
    process.stdout.write(markdown);
    return record.complete ? 0 : 1;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "weekly report failed";
    publishable(false);
    process.stderr.write(`${summaryText(message)}\n`);
    process.stdout.write(
      `${weeklyHeading(roster, rehearsal)}\n\nWeekly report failed: ${summaryText(message)}. Survivor classification unavailable.\n`,
    );
    return 1;
  }
}

function main(argv: string[]) {
  if (argv.includes("--weekly")) return weekly(argv);
  const full = argv.includes("--full");
  const scope = full
    ? { stryker: true, gremlins: true }
    : readReportScope(argv[argv.indexOf("--scope") + 1]);
  if (!scope) {
    process.stdout.write(
      `## Mutation testing\n\n### Scope: no result\n\nThe scope step wrote no \`${SCOPE_FILE}\`. See the step log.\n`,
    );
    return 0;
  }
  const readGremlins = createGremlinsReader();
  const readStrykerJson = createJsonReader();
  const found = argv.includes("--dir")
    ? collect(argv[argv.indexOf("--dir") + 1]!, readGremlins, readStrykerJson)
    : { stryker: [], gremlins: [], entries: [] };
  const strykerFiles = [...filesAfter(argv, "--stryker"), ...found.stryker];
  const gremlinsFiles = [...filesAfter(argv, "--gremlins"), ...found.gremlins];
  const ledgerFile = argv.includes("--ledger")
    ? argv[argv.indexOf("--ledger") + 1]
    : LEDGER;
  const ledger = readJson(ledgerFile);
  const ledgerEntries: unknown[] = Array.isArray(ledger) ? ledger : [];
  const input = {
    full,
    ledger: ledgerEntries,
    stryker: {
      inScope: scope.stryker,
      results: strykerFiles.map(readStrykerJson).filter(Boolean),
      error: strykerFiles
        .map((file) => path.join(path.dirname(file), "stryker-error.txt"))
        .filter((file) => fs.existsSync(file))
        .map((file) => fs.readFileSync(file, "utf8").trim())
        .join("\n"),
    },
    gremlins: {
      inScope: scope.gremlins,
      results: gremlinsFiles.map(readGremlins).filter(Boolean),
    },
  };
  process.stdout.write(render(input));
  if (full) {
    const expected = argv.includes("--expect")
      ? Number(argv[argv.indexOf("--expect") + 1])
      : 0;
    process.stdout.write(`\n${entriesMarkdown(found.entries, expected)}`);
  }
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));

export {
  strykerSection,
  gremlinsSection,
  merge,
  table,
  render,
  cell,
  filesAfter,
  collect,
  entriesMarkdown,
  applyLedger,
};
