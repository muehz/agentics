// Weekly mutation matrix checks.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  GO_MODULE,
  isGremlinsSource,
  isProductionSource,
  SOURCE_ROOTS,
  MUTATION_CONFIG_FILES,
  strykerSourceGlobs,
} from "./mutation-source.ts";
import {
  restPackages,
  MODULE_PREFIX,
  type CommandRun,
  type Report,
} from "./ci-mutation-hooks.ts";

type Tool = "gremlins" | "stryker";
interface Target {
  tool: Tool;
  target: string;
  id: string;
}
interface Attempt {
  run: string;
  attempt: string;
}

/** One observation retaining its raw tool status. */
export interface WeeklyMutation {
  tool: Tool;
  target: string;
  file: string;
  line: number;
  mutator: string;
  status: unknown;
  /** Stryker embeds source. Go source comes from the tested checkout. */
  source?: string;
}

/** Terminal mutant outcomes before equivalence filtering. */
export interface WeeklyCounts {
  killed: number;
  survived: number;
  uncovered: number;
  timedOut: number;
  excluded: number;
  nonviable: number;
}

const outcomes: Record<Tool, ReadonlyMap<string, keyof WeeklyCounts>> = {
  gremlins: new Map([
    ["KILLED", "killed"],
    ["LIVED", "survived"],
    ["NOT COVERED", "uncovered"],
    ["TIMED OUT", "timedOut"],
    ["SKIPPED", "excluded"],
    ["NOT VIABLE", "nonviable"],
  ]),
  stryker: new Map([
    ["Killed", "killed"],
    ["Survived", "survived"],
    ["NoCoverage", "uncovered"],
    ["Timeout", "timedOut"],
    ["Ignored", "excluded"],
    ["CompileError", "nonviable"],
  ]),
};

const conformance = SOURCE_ROOTS[0] + "/conformance";
const release = SOURCE_ROOTS[0] + "/release";
const commands = release + "/commands";

/** Full schedule, independent of the downloaded artifact names and contents. */
export const weeklyTargets: readonly Target[] = [
  { tool: "gremlins", target: "./internal/shellwords", id: "shellwords" },
  { tool: "gremlins", target: "./internal/commandguard", id: "commandguard" },
  { tool: "gremlins", target: "./internal/secretsguard", id: "secretsguard" },
  { tool: "gremlins", target: "./cmd/hook", id: "hook" },
  { tool: "gremlins", target: "rest", id: "rest" },
  { tool: "stryker", target: conformance, id: "conformance" },
  { tool: "stryker", target: commands, id: "commands" },
  { tool: "stryker", target: "release-rest", id: "release-rest" },
  { tool: "stryker", target: "tools-rest", id: "tools-rest" },
];

/** Evidence written by the success step for one raw report. */
export interface WeeklyReceipt extends Attempt {
  tool: Tool;
  target: string;
  success: true;
  sha256: string;
}

function artifact({ run, attempt }: Attempt, { id }: Target) {
  if (!/^[1-9]\d*$/.test(run) || !/^[1-9]\d*$/.test(attempt))
    throw new Error("invalid run or attempt");
  return `mutation-${run}-${attempt}-${id}`;
}

function receiptFor(
  attempt: Attempt,
  { tool, target }: Target,
  raw: Buffer,
): WeeklyReceipt {
  return {
    run: attempt.run,
    attempt: attempt.attempt,
    tool,
    target,
    success: true,
    sha256: createHash("sha256").update(raw).digest("hex"),
  };
}

// Run in a separate workflow step guarded by the mutation step's success.
if (import.meta.main) {
  const {
    TOOL,
    TARGET,
    GITHUB_RUN_ID: run,
    GITHUB_RUN_ATTEMPT: attempt,
    GITHUB_OUTPUT,
  } = process.env;
  const entry = weeklyTargets.find(
    (t) => t.tool === TOOL && t.target === TARGET,
  );
  if (process.argv[2] !== "--receipt" || !entry || !run || !attempt)
    throw new Error("Expected --receipt with a weekly target and attempt");
  const dir = "reports/mutation";
  const name = artifact({ run, attempt }, entry);
  const raw = fs.readFileSync(path.join(dir, entry.tool + ".json"));
  fs.writeFileSync(
    path.join(dir, "receipt.json"),
    JSON.stringify(receiptFor({ run, attempt }, entry, raw)) + "\n",
    { flag: "wx" },
  );
  if (GITHUB_OUTPUT) fs.appendFileSync(GITHUB_OUTPUT, `artifact=${name}\n`);
}

function readArtifact(
  folder: string,
  attempt: Attempt,
  entry: Target,
  problem: Report,
) {
  const file = entry.tool + ".json";
  let files: string[];
  try {
    files = fs.readdirSync(folder);
  } catch {
    problem("invalid artifact");
    return;
  }
  for (const extra of files) {
    if (entry.tool === "stryker" && extra === "stryker-error.txt") {
      problem(strykerFailure(path.join(folder, extra)));
    } else if (![file, "receipt.json", "entry.txt"].includes(extra)) {
      problem("unexpected " + extra);
    }
  }
  if (!files.includes(file)) {
    problem("missing " + file);
    return;
  }
  let raw: Buffer;
  let report: unknown;
  try {
    raw = fs.readFileSync(path.join(folder, file));
    report = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    problem("invalid " + file);
    return;
  }
  if (!files.includes("receipt.json")) problem("missing receipt.json");
  else {
    let receipt: unknown;
    try {
      receipt = JSON.parse(
        fs.readFileSync(path.join(folder, "receipt.json"), "utf8"),
      );
    } catch {
      problem("invalid receipt.json");
      return;
    }
    const expected = receiptFor(attempt, entry, raw);
    if (!isDeepStrictEqual(receipt, expected)) {
      const target =
        object(receipt) && text(receipt.target)
          ? receipt.target
          : "unknown target";
      problem(`wrong receipt for ${target}`);
      return;
    }
    return { report, receipt: expected };
  }
  // Keep partial output for diagnostics only. The missing receipt disqualifies it.
  return { report };
}

function strykerFailure(file: string) {
  try {
    const error = fs.readFileSync(file, "utf8").trim();
    if (
      /^Stryker stopped after \d+(?:\.\d+)?(?:e[+-]\d+)? minutes \(--max-minutes\); the run wrote no result\.$/.test(
        error,
      )
    )
      return "job timeout (stryker-error.txt)";
  } catch {
    return "invalid stryker-error.txt";
  }
  return "tool failure (stryker-error.txt)";
}

function incompleteStatus(status: unknown) {
  if (status === undefined) return "missing";
  if (!text(status)) return "invalid";
  if (["RuntimeError", "Pending", "RUNNABLE"].includes(status))
    return "unfinished " + JSON.stringify(status);
  return "unknown";
}

/** Collects and counts raw observations, including partial results for diagnostics. Any issue disqualifies the run. */
export function collectWeekly(
  dir: string,
  attempt: Attempt,
  runGo?: CommandRun,
) {
  const issues: string[] = [];
  const receipts: WeeklyReceipt[] = [];
  const mutations: WeeklyMutation[] = [];
  const strykerReports: {
    target: string;
    framework: unknown;
    config: unknown;
  }[] = [];
  let names: Set<string>;
  try {
    names = new Set(fs.readdirSync(dir));
  } catch {
    issues.push("invalid artifact directory");
    names = new Set();
  }
  for (const entry of weeklyTargets) {
    const name = artifact(attempt, entry);
    const folder = path.join(dir, name);
    const problem = (message: string) =>
      issues.push(`${entry.tool} ${entry.target}: ${message}`);
    if (!names.delete(name)) {
      problem("missing artifact");
      continue;
    }
    const result = readArtifact(folder, attempt, entry, problem);
    if (!result) continue;
    const { report, receipt } = result;
    if (receipt) receipts.push(receipt);
    if (entry.tool === "gremlins") {
      const packages =
        entry.target === "rest" ? restPackages(runGo, problem) : [entry.target];
      if (typeof packages === "number") problem("go list failed");
      else readGo(report, entry.target, packages, problem, mutations);
    } else {
      if (object(report))
        strykerReports.push({
          target: entry.target,
          framework: report.framework,
          config: report.config,
        });
      readStryker(report, entry.target, problem, mutations);
    }
  }
  for (const name of names) issues.push("unexpected artifact " + name);

  const counts: WeeklyCounts = {
    killed: 0,
    survived: 0,
    uncovered: 0,
    timedOut: 0,
    excluded: 0,
    nonviable: 0,
  };
  const survivors: WeeklyMutation[] = [];
  for (const mutation of mutations) {
    const { tool, target, file, line, mutator, status } = mutation;
    const outcome =
      typeof status === "string" ? outcomes[tool].get(status) : undefined;
    if (!outcome) {
      issues.push(
        `${tool} ${target}: ${incompleteStatus(status)} mutant status at ${file}:${line} (${mutator})`,
      );
      continue;
    }
    counts[outcome]++;
    if (outcome === "survived") survivors.push(mutation);
  }
  return { issues, receipts, mutations, counts, survivors, strykerReports };
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function area(file: string) {
  if (
    !isProductionSource(file, "stryker") ||
    path.posix.normalize(file) !== file ||
    /[\\\0]/.test(file)
  )
    return;
  if (file.startsWith(conformance + "/")) return conformance;
  if (file.startsWith(commands + "/")) return commands;
  return file.startsWith(release + "/") ? "release-rest" : "tools-rest";
}

function selection(target: string) {
  if (target === "tools-rest")
    return [
      ...strykerSourceGlobs(SOURCE_ROOTS[0]),
      "!" + conformance + "/**",
      "!" + release + "/**",
      ...MUTATION_CONFIG_FILES.map((file) => "!" + file),
    ];
  if (target === "release-rest")
    return [...strykerSourceGlobs(release), "!" + commands + "/**"];
  return strykerSourceGlobs(target);
}

function readStryker(
  report: unknown,
  target: string,
  problem: Report,
  mutations: WeeklyMutation[],
) {
  if (!object(report) || !object(report.files)) {
    problem("invalid files");
    return;
  }
  // A narrower run can have valid paths while omitting most of the area.
  if (!object(report.config) || !("mutate" in report.config)) {
    problem("missing area selection");
  } else if (!isDeepStrictEqual(report.config.mutate, selection(target))) {
    problem("wrong area selection");
  } else if (report.config.incremental && report.config.force !== true) {
    problem("incremental run without force");
  }
  // Stryker assigns IDs across all files in one target, independently of ledger keys.
  const ids = new Set<string>();
  for (const [file, entry] of Object.entries(report.files)) {
    if (area(file) !== target) {
      problem("out-of-scope file " + file);
      continue;
    }
    if (
      !object(entry) ||
      typeof entry.source !== "string" ||
      !Array.isArray(entry.mutants)
    ) {
      problem("invalid file " + file);
      continue;
    }
    const lines = entry.source.split(/\r\n|[\r\n\u2028\u2029]/);
    for (const m of entry.mutants) {
      if (
        !object(m) ||
        !text(m.mutatorName) ||
        !object(m.location) ||
        !object(m.location.start) ||
        !positiveLine(m.location.start.line) ||
        m.location.start.line > lines.length
      ) {
        problem("invalid mutant in " + file);
        continue;
      }
      if (!text(m.id)) {
        problem("invalid mutant ID in " + file);
        continue;
      }
      if (ids.has(m.id)) {
        problem("duplicate mutant ID in " + file);
        continue;
      }
      ids.add(m.id);
      const line = m.location.start.line;
      mutations.push({
        tool: "stryker",
        target,
        file,
        line,
        mutator: m.mutatorName,
        status: m.status,
        source: lines[line - 1]!.trim(),
      });
    }
  }
}

function positiveLine(line: unknown): line is number {
  return typeof line === "number" && Number.isSafeInteger(line) && line > 0;
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function checkGoTotals(
  result: Record<string, unknown>,
  pkg: string,
  rows: WeeklyMutation[],
  problem: Report,
) {
  const statistics = new Map<string, number>();
  let killed = 0,
    lived = 0,
    nonviable = 0,
    uncovered = 0;
  for (const { status, mutator } of rows) {
    if (status === "KILLED") killed++;
    if (status === "LIVED") lived++;
    if (status === "NOT VIABLE") nonviable++;
    if (status === "NOT COVERED") uncovered++;
    const key =
      mutator === "INVERT_LOOPCTRL"
        ? "invert_loop_ctrl"
        : mutator === "INVERT_BWASSIGN"
          ? "invert_bitwise_assignments"
          : mutator.toLowerCase();
    statistics.set(key, (statistics.get(key) ?? 0) + 1);
  }
  // gremlins v0.6.0 includes every row in the per-mutator statistics, but its
  // total omits uncovered, skipped and timed-out mutants.
  const expected = {
    mutants_total: killed + lived + nonviable,
    mutants_killed: killed,
    mutants_lived: lived,
    mutants_not_viable: nonviable,
    mutants_not_covered: uncovered,
    mutator_statistics: Object.fromEntries(statistics),
  };
  for (const [key, value] of Object.entries(expected)) {
    if (!isDeepStrictEqual(result[key], value))
      problem(pkg + ": inconsistent " + key);
  }
}

function readGo(
  report: unknown,
  target: string,
  packages: string[],
  problem: Report,
  mutations: WeeklyMutation[],
) {
  if (!object(report) || !Array.isArray(report.packages)) {
    problem("invalid packages");
    return;
  }
  const missing = new Set(packages);
  for (const row of report.packages) {
    if (!object(row) || typeof row.pkg !== "string") {
      problem("invalid package");
      continue;
    }
    const pkg = row.pkg;
    if (!missing.delete(pkg)) {
      problem(
        (packages.includes(pkg) ? "duplicate" : "unexpected") +
          " package " +
          pkg,
      );
      continue;
    }
    const { baseline, result } = row;
    if (!object(baseline) || baseline.pkg !== pkg || baseline.ok !== true) {
      problem(pkg + ": invalid baseline");
      continue;
    }
    if ("error" in row) {
      problem(pkg + ": tool failure");
      continue;
    }
    if (
      !object(result) ||
      !Array.isArray(result.files) ||
      result.files.length === 0 ||
      result.go_module !== MODULE_PREFIX
    ) {
      problem(pkg + ": invalid result");
      continue;
    }
    const start = mutations.length;
    const seen = new Set<string>();
    for (const f of result.files) {
      if (
        !object(f) ||
        !text(f.file_name) ||
        /[\\/\0]/.test(f.file_name) ||
        !isGremlinsSource(GO_MODULE + f.file_name) ||
        !Array.isArray(f.mutations) ||
        f.mutations.length === 0
      ) {
        problem(pkg + ": invalid file");
        continue;
      }
      if (seen.has(f.file_name)) {
        problem(pkg + ": duplicate file " + f.file_name);
        continue;
      }
      seen.add(f.file_name);
      const file = path.posix.join(GO_MODULE, pkg, f.file_name);
      for (const m of f.mutations) {
        if (!object(m) || !positiveLine(m.line) || !text(m.type)) {
          problem(pkg + ": invalid mutation in " + f.file_name);
          continue;
        }
        mutations.push({
          tool: "gremlins",
          target,
          file,
          line: m.line,
          mutator: m.type,
          status: m.status,
        });
      }
    }
    checkGoTotals(result, pkg, mutations.slice(start), problem);
  }
  for (const pkg of missing) problem("missing package " + pkg);
}
