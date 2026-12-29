// Versioned weekly evidence. Equivalence is applied later, to both weeks together.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import type { CommandRun } from "./ci-mutation-hooks.ts";
import { EXCLUDED_TEST_FILES } from "./mutation-config-values.ts";
import { gremlinsArgs } from "./mutation-gremlins.ts";
import {
  ENGINE_TARGETS,
  isGremlinsSource,
  SOURCE_ROOTS,
} from "./mutation-source.ts";
import {
  collectWeekly,
  defaultRoster,
  type Roster,
  type WeeklyMutation,
} from "./mutation-weekly.ts";

/** The roster a record belongs to, and whether it is the current record of a dispatched rehearsal. */
export interface RecordOptions {
  roster?: Roster;
  /** Accept `workflow_dispatch` for the current record. Only the eval engine roster rehearses. */
  rehearsal?: boolean;
}

function optionsOf({
  roster = defaultRoster,
  rehearsal = false,
}: RecordOptions) {
  if (rehearsal && roster.name !== "evals")
    throw new Error("--rehearsal requires --roster evals");
  return { roster, rehearsal };
}

const root = path.resolve(import.meta.dirname, "../../../..");
const workflow = ".github/workflows/validate.yml";
const require = createRequire(import.meta.url);

function toolchain() {
  const lock = JSON.parse(
    fs.readFileSync(path.join(root, "package-lock.json"), "utf8"),
  );
  function version(name: string) {
    const pin: unknown = lock.packages?.["node_modules/" + name]?.version;
    if (!matches(pin, /^\d+\.\d+\.\d+$/))
      throw new Error("invalid weekly metadata: " + name);
    return pin;
  }
  return {
    stryker: version("@stryker-mutator/core"),
    typescript: version("typescript"),
    tapRunner: version("@stryker-mutator/tap-runner"),
  };
}

function settings(
  { typescript, tapRunner } = toolchain(),
  roster: Roster = defaultRoster,
) {
  // Keep the selection rules, not this week's expanded list of source and test files.
  const {
    default: config,
  }: typeof import("./mutation-config.ts") = require("./mutation-config.ts");
  const { tap, ...stryker } = config;
  return structuredClone({
    ...(roster.tools.includes("gremlins")
      ? { gremlins: gremlinsArgs("<package>", [], null, "<report>") }
      : {}),
    // An engine target's id does not determine what it measures. Its file lists are the selection rules.
    ...(roster.name === "evals" ? { engineTargets: ENGINE_TARGETS } : {}),
    typescript,
    tapRunner,
    // Stryker expands these defaults in the raw report. They affect which
    // mutants run, which tests execute and how long each mutant gets.
    stryker: {
      checkers: [],
      checkerNodeArgs: [],
      plugins: ["@stryker-mutator/*"],
      appendPlugins: [],
      dryRunOnly: false,
      ignorePatterns: [],
      ignoreStatic: false,
      ignorers: [],
      mutator: {
        plugins: null,
        excludedMutations: [],
        legacyDecorators: true,
      },
      testFiles: [],
      testRunnerNodeArgs: [],
      disableBail: false,
      allowEmpty: false,
      maxConcurrentTestRunners: Number.MAX_SAFE_INTEGER,
      maxTestRunnerReuse: 0,
      inPlace: false,
      symlinkNodeModules: true,
      timeoutMS: 5000,
      timeoutFactor: 1.5,
      ...stryker,
      tap: { nodeArgs: tap.nodeArgs, forceBail: true },
      fresh: true,
    },
  });
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fields(
  value: unknown,
  ...names: string[]
): value is Record<string, unknown> {
  return (
    object(value) &&
    Object.keys(value).length === names.length &&
    names.every((name) => Object.hasOwn(value, name))
  );
}

function identityOf(
  value: Record<string, unknown>,
  { roster, rehearsal }: ReturnType<typeof optionsOf>,
) {
  const { run, attempt, runNumber, repository, branch, event, sha, tools } =
    value;
  const gremlins = roster.tools.includes("gremlins");
  if (
    !matches(run, /^[1-9]\d*$/) ||
    !matches(attempt, /^[1-9]\d*$/) ||
    typeof runNumber !== "number" ||
    !Number.isSafeInteger(runNumber) ||
    runNumber <= 0 ||
    !matches(repository, /^[\w.-]+\/[\w.-]+$/) ||
    !matches(sha, /^[a-f0-9]{40}$/) ||
    !matches(branch, /^[^\s]+$/) ||
    event !== (rehearsal ? "workflow_dispatch" : "schedule") ||
    value.workflow !== workflow ||
    !fields(tools, ...roster.tools) ||
    (gremlins && !matches(tools.gremlins, /^v\d+\.\d+\.\d+$/)) ||
    !matches(tools.stryker, /^\d+\.\d+\.\d+$/)
  )
    throw new Error("invalid weekly metadata");
  const versions: { gremlins?: string; stryker: string } = gremlins
    ? { gremlins: tools.gremlins as string, stryker: tools.stryker }
    : { stryker: tools.stryker };
  return {
    run,
    attempt,
    runNumber,
    repository,
    branch,
    event: event as "schedule" | "workflow_dispatch",
    workflow,
    sha,
    tools: versions,
  };
}

function metadata(
  env: NodeJS.ProcessEnv,
  stryker: string,
  options: ReturnType<typeof optionsOf>,
) {
  const {
    GITHUB_RUN_ID: run,
    GITHUB_RUN_ATTEMPT: attempt,
    GITHUB_RUN_NUMBER: number,
    GITHUB_REPOSITORY: repository,
    GITHUB_SHA: sha,
    GITHUB_REF: ref,
    GITHUB_EVENT_NAME: event,
    GREMLINS_VERSION: gremlins,
  } = env;
  if (
    !matches(number, /^[1-9]\d*$/) ||
    !ref?.startsWith("refs/heads/") ||
    env.GITHUB_WORKFLOW_REF !== repository + "/" + workflow + "@" + ref
  )
    throw new Error("invalid weekly metadata");
  return identityOf(
    {
      run,
      attempt,
      runNumber: Number(number),
      repository,
      branch: ref.slice("refs/heads/".length),
      event,
      workflow,
      sha,
      // The engine roster runs no Go tool, so its record carries no gremlins version.
      tools: options.roster.tools.includes("gremlins")
        ? { gremlins, stryker }
        : { stryker },
    },
    options,
  );
}

/** The raw count includes indistinguishable occurrences on the same line. */
export interface SurvivorGroup {
  tool: WeeklyMutation["tool"];
  file: string;
  mutator: string;
  source: string;
  count: number;
  lines: number[];
}

function keyOf({
  tool,
  file,
  mutator,
  source,
}: Omit<SurvivorGroup, "lines" | "count">) {
  return JSON.stringify([tool, file, mutator, source]);
}

function groupSurvivors(survivors: WeeklyMutation[]) {
  const groups = new Map<string, SurvivorGroup>();
  for (const { tool, file, mutator, source, line } of survivors) {
    if (source === undefined) continue;
    const key = keyOf({ tool, file, mutator, source });
    const group: SurvivorGroup = groups.get(key) ?? {
      tool,
      file,
      mutator,
      source,
      count: 0,
      lines: [],
    };
    group.count++;
    group.lines.push(line);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function git(...args: string[]) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });
}

// Go reports contain locations only. Never substitute a working-tree line or
// use the empty string as an identity for an unresolvable location.
function bindGoSources(
  sha: string,
  { issues, mutations }: ReturnType<typeof collectWeekly>,
  runGit: typeof git,
) {
  if (runGit("rev-parse", "HEAD").trim() !== sha) {
    issues.push("gremlins: checkout does not match " + sha);
    return;
  }
  const sources = new Map<string, string[]>();
  for (const m of mutations) {
    if (m.tool !== "gremlins") continue;
    let lines = sources.get(m.file);
    if (!lines) {
      try {
        lines = runGit("cat-file", "blob", sha + ":" + m.file).split("\n");
        if (lines.at(-1) === "") lines.pop();
      } catch {
        issues.push("gremlins " + m.target + ": missing source " + m.file);
        lines = [];
      }
      sources.set(m.file, lines);
    }
    m.source = lines[m.line - 1]?.trim();
    if (m.source === undefined)
      issues.push(
        "gremlins " +
          m.target +
          ": invalid source location " +
          m.file +
          ":" +
          m.line,
      );
  }
}

function permittedTests(files: unknown, allowed?: readonly string[]) {
  return (
    Array.isArray(files) &&
    files.length > 0 &&
    new Set(files).size === files.length &&
    files.every(
      (file) =>
        matches(file, /^[^\\\0\r\n]+\.test\.ts$/) &&
        path.posix.normalize(file) === file &&
        (allowed
          ? allowed.includes(file)
          : SOURCE_ROOTS.some((root) => file.startsWith(root + "/")) &&
            !Object.hasOwn(EXCLUDED_TEST_FILES, file)),
    )
  );
}

function measurementsMatch(
  config: unknown,
  expected: ReturnType<typeof settings>["stryker"],
  allowedTests?: readonly string[],
) {
  if (!object(config) || !object(config.tap)) return false;
  // The collector checks each area's mutate globs. Both a nonincremental
  // run and a forced incremental run exercise the full selected area.
  const { mutate: _mutate, fresh: _fresh, tap, ...options } = expected;
  const { testFiles, ...runner } = config.tap;
  return (
    (config.incremental === false ||
      (config.incremental === true && config.force === true)) &&
    permittedTests(testFiles, allowedTests) &&
    isDeepStrictEqual(runner, tap) &&
    Object.entries(options).every(([key, value]) =>
      isDeepStrictEqual(config[key], value),
    )
  );
}

/** Collect raw results before consulting the equivalence ledger. */
export function createWeeklyRecord(
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
  runGo?: CommandRun,
  runGit = git,
  recordOptions: RecordOptions = {},
) {
  const options = optionsOf(recordOptions);
  const { roster } = options;
  const versions = toolchain();
  const identity = metadata(env, versions.stryker, options);
  const collected = collectWeekly(dir, identity, runGo, roster);
  const { issues, counts, survivors, receipts } = collected;
  const measurement = settings(versions, roster);
  for (const { target, framework, config } of collected.strykerReports) {
    if (
      !object(framework) ||
      framework.name !== "StrykerJS" ||
      framework.version !== versions.stryker ||
      !object(framework.dependencies) ||
      framework.dependencies.typescript !== versions.typescript
    )
      issues.push(`stryker ${target}: invalid framework or TypeScript version`);
    if (!measurementsMatch(config, measurement.stryker, roster.tests(target)))
      issues.push(`stryker ${target}: invalid measurement settings`);
  }
  if (
    roster.tools.includes("gremlins") &&
    (!issues.length || collected.mutations.some((m) => m.tool === "gremlins"))
  )
    bindGoSources(identity.sha, collected, runGit);
  return {
    format: 1,
    ...identity,
    targets: structuredClone(roster.targets),
    settings: measurement,
    exclusions: Object.keys(EXCLUDED_TEST_FILES).sort(),
    issues,
    counts,
    receipts,
    survivors: groupSurvivors(survivors),
    complete: issues.length === 0,
  };
}

/** Persist the current attempt, including diagnostics for incomplete runs. */
export function writeWeeklyRecord(
  file: string,
  record: ReturnType<typeof createWeeklyRecord>,
  options: RecordOptions = {},
) {
  parseWeeklyRecord(record, options);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(record) + "\n");
  } catch (cause) {
    throw new Error("cannot write weekly record", { cause });
  }
}

/** One scheduled attempt's evidence before ledger filtering. */
export type WeeklyRecord = ReturnType<typeof createWeeklyRecord>;

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

function checkReceipts(
  { run, attempt, receipts, complete }: WeeklyRecord,
  { targets }: Roster,
) {
  if (!Array.isArray(receipts)) throw new Error("invalid weekly receipts");
  let previous = -1;
  for (const receipt of receipts) {
    const index = targets.findIndex(
      (t) => t.target === receipt?.target && t.tool === receipt.tool,
    );
    if (
      index <= previous ||
      !matches(receipt.sha256, /^[0-9a-f]{64}$/) ||
      !isDeepStrictEqual(receipt, {
        run,
        attempt,
        tool: receipt.tool,
        target: receipt.target,
        success: true,
        sha256: receipt.sha256,
      })
    )
      throw new Error("invalid weekly receipt");
    previous = index;
  }
  if (complete && receipts.length !== targets.length)
    throw new Error("missing weekly receipt");
}

function checkCounts(
  { survivors, counts, complete }: WeeklyRecord,
  roster: Roster,
) {
  if (!Array.isArray(survivors)) throw new Error("invalid weekly survivors");
  const seen = new Set<string>();
  let total = 0;
  for (const group of survivors) {
    if (
      !fields(group, "tool", "file", "mutator", "source", "count", "lines") ||
      !matches(group.file, /^[^\\\0\r\n]+$/) ||
      path.posix.normalize(group.file) !== group.file ||
      !roster.tools.includes(group.tool) ||
      !(group.tool === "gremlins"
        ? isGremlinsSource(group.file)
        : group.tool === "stryker" && roster.isSource(group.file)) ||
      !matches(group.mutator, /\S/) ||
      !matches(group.source, /^[^\r\n]*$/) ||
      group.source !== group.source.trim() ||
      !Array.isArray(group.lines) ||
      group.lines.length === 0 ||
      group.lines.length !== group.count ||
      !group.lines.every((line) => Number.isSafeInteger(line) && line > 0)
    )
      throw new Error("invalid weekly survivor");
    const key = keyOf(group);
    if (seen.has(key)) throw new Error("duplicate weekly survivor");
    seen.add(key);
    total += group.count;
  }
  // An incomplete report may include a raw survivor whose Go line could not be resolved.
  if (
    !fields(
      counts,
      "killed",
      "survived",
      "timedOut",
      "uncovered",
      "nonviable",
      "excluded",
    ) ||
    !Object.values(counts).every(
      (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0,
    ) ||
    total > counts.survived ||
    (complete && total !== counts.survived)
  )
    throw new Error("invalid weekly counts");
}

/**
 * Check current and downloaded evidence independently of the producer. Only the current record of an engine rehearsal
 * passes `rehearsal`, so a downloaded record from a dispatched run is never accepted.
 */
export function parseWeeklyRecord(
  value: unknown,
  recordOptions: RecordOptions = {},
): WeeklyRecord {
  const options = optionsOf(recordOptions);
  const { roster } = options;
  if (
    !fields(
      value,
      "format",
      "repository",
      "branch",
      "event",
      "workflow",
      "run",
      "runNumber",
      "attempt",
      "sha",
      "tools",
      "targets",
      "settings",
      "exclusions",
      "issues",
      "complete",
      "receipts",
      "survivors",
      "counts",
    )
  )
    throw new Error("invalid weekly record");
  identityOf(value, options);
  if (
    value.format !== 1 ||
    !isDeepStrictEqual(value.targets, roster.targets) ||
    !isDeepStrictEqual(value.settings, settings(undefined, roster))
  )
    throw new Error("incompatible weekly format, targets or settings");
  if (
    !Array.isArray(value.exclusions) ||
    !value.exclusions.every((entry) => matches(entry, /\S/)) ||
    !isDeepStrictEqual(value.exclusions, [...new Set(value.exclusions)].sort())
  )
    throw new Error("invalid weekly exclusions");
  const record = value as WeeklyRecord;
  if (
    !Array.isArray(record.issues) ||
    !record.issues.every((issue) => matches(issue, /\S/)) ||
    record.complete !== (record.issues.length === 0)
  )
    throw new Error("invalid weekly completeness");
  checkReceipts(record, roster);
  checkCounts(record, roster);
  return record;
}

/** The event a baseline for this record must come from. A dispatched rehearsal compares with scheduled records. */
export function baselineEvent({ event }: Pick<WeeklyRecord, "event">) {
  return event === "workflow_dispatch" ? "schedule" : event;
}

/** Compare measurement definitions. History selection separately orders runs. */
export function comparable(current: WeeklyRecord, prior: WeeklyRecord) {
  return (
    current.complete &&
    prior.complete &&
    current.format === prior.format &&
    current.repository === prior.repository &&
    current.workflow === prior.workflow &&
    current.branch === prior.branch &&
    prior.event === baselineEvent(current) &&
    isDeepStrictEqual(current.tools, prior.tools) &&
    isDeepStrictEqual(current.targets, prior.targets) &&
    isDeepStrictEqual(current.settings, prior.settings) &&
    isDeepStrictEqual(current.exclusions, prior.exclusions)
  );
}

/** Artifact name shared by publication and scheduled history lookup. */
export function recordName(
  { run, attempt }: Pick<WeeklyRecord, "run" | "attempt">,
  roster: Roster = defaultRoster,
) {
  return `${roster.recordPrefix}${run}-${attempt}`;
}
