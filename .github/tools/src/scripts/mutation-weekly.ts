// Weekly mutation matrix checks.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  ENGINE_TARGETS,
  GO_MODULE,
  isGremlinsSource,
  isProductionSource,
  SOURCE_ROOTS,
  strykerSourceGlobs,
} from "./mutation-source.ts";
import {
  parseStrykerShard,
  strykerShardArea,
  strykerShardFiles,
} from "./mutation-shards.ts";
import {
  targetPackages,
  MODULE_PREFIX,
  type CommandRun,
  type Report,
  type TargetPackage,
} from "./ci-mutation-hooks.ts";

/** A mutation tool whose raw report the weekly collector reads. */
export type Tool = "gremlins" | "stryker";
/** One scheduled matrix slot: the tool, the target it is invoked with, and the id in its artifact name. */
export interface Target {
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

const commands = SOURCE_ROOTS[0] + "/release/commands";

/** Full schedule, independent of the downloaded artifact names and contents. */
export const weeklyTargets: readonly Target[] = [
  { tool: "gremlins", target: "shellwords-1", id: "shellwords-1" },
  { tool: "gremlins", target: "shellwords-2", id: "shellwords-2" },
  { tool: "gremlins", target: "shellwords-3", id: "shellwords-3" },
  { tool: "gremlins", target: "shellwords-4", id: "shellwords-4" },
  { tool: "gremlins", target: "shellwords-5", id: "shellwords-5" },
  { tool: "gremlins", target: "./internal/commandguard", id: "commandguard" },
  { tool: "gremlins", target: "./internal/secretsguard", id: "secretsguard" },
  { tool: "gremlins", target: "./cmd/hook", id: "hook" },
  { tool: "gremlins", target: "flow-1", id: "flow-1" },
  { tool: "gremlins", target: "flow-2", id: "flow-2" },
  { tool: "gremlins", target: "flow-3", id: "flow-3" },
  {
    tool: "gremlins",
    target: "./internal/conformance",
    id: "go-conformance",
  },
  { tool: "gremlins", target: "rest", id: "rest" },
  { tool: "stryker", target: "conformance-1", id: "conformance-1" },
  { tool: "stryker", target: "conformance-2", id: "conformance-2" },
  { tool: "stryker", target: "conformance-3", id: "conformance-3" },
  { tool: "stryker", target: "conformance-4", id: "conformance-4" },
  { tool: "stryker", target: commands, id: "commands" },
  { tool: "stryker", target: "release-rest-1", id: "release-rest-1" },
  { tool: "stryker", target: "release-rest-2", id: "release-rest-2" },
  { tool: "stryker", target: "tools-rest-1", id: "tools-rest-1" },
  { tool: "stryker", target: "tools-rest-2", id: "tools-rest-2" },
  { tool: "stryker", target: "tools-rest-3", id: "tools-rest-3" },
  { tool: "stryker", target: "tools-rest-4", id: "tools-rest-4" },
];

/**
 * Everything that separates one scheduled mutation roster from another: its matrix, the names its artifacts, job and
 * publish step carry, its equivalence ledger, its report text, and which source and test files its reports may name.
 * Distinct prefixes and names keep each roster from reading the other's reports or taking the other's record as a
 * baseline.
 */
export interface Roster {
  readonly name: "default" | "evals";
  readonly targets: readonly Target[];
  /** The tools a record carries versions for, in record order. */
  readonly tools: readonly Tool[];
  /** Per-target artifacts are named `<prefix><run>-<attempt>-<id>`. */
  readonly artifactPrefix: string;
  /** The published record artifact is named `<prefix><run>-<attempt>`. */
  readonly recordPrefix: string;
  readonly job: string;
  readonly publishStep: string;
  /** Repository-relative path of the equivalence ledger. */
  readonly ledger: string;
  readonly heading: string;
  readonly noBaseline: string;
  /** Whether a second artifact for a target that already has an accepted report is named as a duplicate. */
  readonly namesDuplicates: boolean;
  /** The Stryker target whose area holds this file, or undefined when no target of the roster may report it. */
  area(file: string): string | undefined;
  /** The exact Stryker `mutate` selection a target's run uses. */
  selection(target: string): string[];
  /** Whether a stored Stryker survivor may name this file. */
  isSource(file: string): boolean;
  /** The only test files a target may run, or undefined when the shared test file rules apply. */
  tests(target: string): readonly string[] | undefined;
}

/** The weekly roster of hook packages and tools areas. */
export const defaultRoster: Roster = {
  name: "default",
  targets: weeklyTargets,
  tools: ["gremlins", "stryker"],
  artifactPrefix: "mutation-",
  recordPrefix: "weekly-mutation-",
  job: "Weekly mutation evidence",
  publishStep: "Publish weekly mutation record",
  ledger: ".github/tools/src/scripts/mutation-equivalents.json",
  heading: "## Weekly mutation testing",
  noBaseline: "no comparable earlier weekly record",
  namesDuplicates: false,
  area,
  selection,
  isSource: (file) => isProductionSource(file, "stryker"),
  tests: () => undefined,
};

function engineTarget(id: string) {
  return ENGINE_TARGETS.find((entry) => entry.id === id);
}

/** The eval engine roster: Stryker only, one target per engine target id. */
export const evalsRoster: Roster = {
  name: "evals",
  targets: ENGINE_TARGETS.map(({ id }) => ({
    tool: "stryker",
    target: id,
    id,
  })),
  tools: ["stryker"],
  artifactPrefix: "evals-mutation-",
  recordPrefix: "evals-weekly-record-",
  job: "Weekly engine mutation evidence",
  publishStep: "Publish weekly engine mutation record",
  ledger: ".github/tools/src/scripts/mutation-evals-equivalents.json",
  heading: "## Weekly engine mutation testing",
  noBaseline: "no comparable earlier engine record",
  namesDuplicates: true,
  area: (file) =>
    canonical(file)
      ? ENGINE_TARGETS.find(({ sources }) => sources.includes(file))?.id
      : undefined,
  selection: (target) => [...(engineTarget(target)?.sources ?? [])],
  isSource: (file) =>
    ENGINE_TARGETS.some(({ sources }) => sources.includes(file)),
  tests: (target) => engineTarget(target)?.tests ?? [],
};

const rosters: Readonly<Record<Roster["name"], Roster>> = {
  default: defaultRoster,
  evals: evalsRoster,
};

/** The roster a command line names; an absent name selects the default roster. */
export function rosterNamed(name: string | undefined): Roster {
  if (name === undefined) return defaultRoster;
  if (!Object.hasOwn(rosters, name)) throw new Error("unknown roster " + name);
  return rosters[name as Roster["name"]];
}

/** Evidence written by the success step for one raw report. */
export interface WeeklyReceipt extends Attempt {
  tool: Tool;
  target: string;
  success: true;
  sha256: string;
}

/** The artifact name of one target's raw report in one attempt. */
export function artifactName(
  { run, attempt }: Attempt,
  { id }: Target,
  roster: Roster = defaultRoster,
) {
  if (!/^[1-9]\d*$/.test(run) || !/^[1-9]\d*$/.test(attempt))
    throw new Error("invalid run or attempt");
  return `${roster.artifactPrefix}${run}-${attempt}-${id}`;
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
  const [flag, ...rest] = process.argv.slice(2);
  const named = rest[0] === "--roster" && rest.length === 2;
  if (rest.length > 0 && !named)
    throw new Error("Expected --receipt [--roster <name>]");
  const roster = rosterNamed(named ? rest[1] : undefined);
  const entry = roster.targets.find(
    (t) => t.tool === TOOL && t.target === TARGET,
  );
  if (flag !== "--receipt" || !entry || !run || !attempt)
    throw new Error("Expected --receipt with a weekly target and attempt");
  const dir = "reports/mutation";
  const name = artifactName({ run, attempt }, entry, roster);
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
  roster: Roster = defaultRoster,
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
  for (const entry of roster.targets) {
    const name = artifactName(attempt, entry, roster);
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
      const packages = targetPackages(entry.target, runGo, problem);
      if (typeof packages === "number") problem("cannot list packages");
      else readGo(report, entry.target, packages, problem, mutations);
    } else {
      if (object(report))
        strykerReports.push({
          target: entry.target,
          framework: report.framework,
          config: report.config,
        });
      readStryker(report, entry.target, problem, mutations, roster);
    }
  }
  const accepted = new Set(receipts.map(({ target }) => target));
  for (const name of names) {
    const target = roster.namesDuplicates
      ? duplicateTarget(dir, name, attempt, roster, accepted)
      : undefined;
    issues.push(
      target === undefined
        ? "unexpected artifact " + name
        : `duplicate report for ${target}: ${name}`,
    );
  }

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

// An extra upload under this attempt's prefix whose receipt names a target that already has an accepted report is a
// second report for that target, not an unrelated artifact.
function duplicateTarget(
  dir: string,
  name: string,
  { run, attempt }: Attempt,
  roster: Roster,
  accepted: ReadonlySet<string>,
) {
  if (!name.startsWith(`${roster.artifactPrefix}${run}-${attempt}-`)) return;
  let receipt: unknown;
  try {
    receipt = JSON.parse(
      fs.readFileSync(path.join(dir, name, "receipt.json"), "utf8"),
    );
  } catch {
    return;
  }
  if (object(receipt) && text(receipt.target) && accepted.has(receipt.target))
    return receipt.target;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonical(file: string) {
  return path.posix.normalize(file) === file && !/[\\\0]/.test(file);
}

function area(file: string) {
  if (!isProductionSource(file, "stryker") || !canonical(file)) return;
  if (file.startsWith(commands + "/")) return commands;
  return strykerShardArea(file);
}

function selection(target: string) {
  if (parseStrykerShard(target)) return strykerShardFiles(target);
  return strykerSourceGlobs(target);
}

function readStryker(
  report: unknown,
  target: string,
  problem: Report,
  mutations: WeeklyMutation[],
  roster: Roster,
) {
  if (!object(report) || !object(report.files)) {
    problem("invalid files");
    return;
  }
  // A narrower run can have valid paths while omitting most of the area.
  if (!object(report.config) || !("mutate" in report.config)) {
    problem("missing area selection");
  } else if (
    !isDeepStrictEqual(report.config.mutate, roster.selection(target))
  ) {
    problem("wrong area selection");
  } else if (report.config.incremental && report.config.force !== true) {
    problem("incremental run without force");
  }
  // Stryker assigns IDs across all files in one target, independently of ledger keys.
  const ids = new Set<string>();
  for (const [file, entry] of Object.entries(report.files)) {
    if (roster.area(file) !== target) {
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
  scope: TargetPackage[],
  problem: Report,
  mutations: WeeklyMutation[],
) {
  if (!object(report) || !Array.isArray(report.packages)) {
    problem("invalid packages");
    return;
  }
  const packages = scope.map(({ pkg }) => pkg);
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
      // A package without mutants has no files; checkGoTotals still requires zero totals then.
      !Array.isArray(result.files) ||
      result.go_module !== MODULE_PREFIX
    ) {
      problem(pkg + ": invalid result");
      continue;
    }
    const start = mutations.length;
    const seen = new Set<string>();
    // A shard's survivors must not also come from another shard of the same package.
    const shard = scope.find((entry) => entry.pkg === pkg)!.files;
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
      if (shard && !shard.includes(f.file_name)) {
        problem(pkg + ": file outside the shard " + f.file_name);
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
