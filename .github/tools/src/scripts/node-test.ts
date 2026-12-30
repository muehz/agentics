#!/usr/bin/env node

// AGX_TEST_CONCURRENCY (preferred) or AGENTICS_TEST_CONCURRENCY overrides the
// number of concurrent test files (for both groups).
// AGENTICS_TEST_PROCESS_CONCURRENCY overrides concurrency for the process-heavy test group.
// AGENTICS_TEST_TIMEOUT sets a per-test timeout in milliseconds (node --test-timeout).
// AGENTICS_TEST_REPORTER picks a node:test reporter. tap prints each failure as it
// happens, so a job cancelled before node's closing summary still shows its errors.
// AGENTICS_TEST_PROFILE=1 prints a per-file duration summary (top 25 slowest files) to stderr.
// AGENTICS_TEST_SHARD=<index>/<total> runs one 1-based round-robin shard of the suite.
// AGENTICS_TEST_SUMMARY=<path> writes test counts and skip reasons for all groups to
// <path> as one JSON document (see SummaryDocument), including after a failing group
// and, with zero counts, for a shard that owns no files. When GITHUB_STEP_SUMMARY is
// also set, the same results are appended to it as Markdown.
// AGENTICS_TEST_COVERAGE=<directory> collects coverage of the files under src/ and
// writes one LCOV report per group there, as fast.lcov and heavy.lcov.
// By default, fast pure-logic suites run at max(4, cpus - 1), while process-launching
// suites (Windows Jobs, CLI shims, git workspaces, POSIX roots) run in a separate group
// at bounded concurrency with known long-tail files scheduled first.
import { once } from "node:events";
import {
  appendFileSync,
  globSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { PassThrough, type Readable } from "node:stream";
import { run as runTests } from "node:test";
import * as testReporters from "node:test/reporters";
import type {
  SummaryDocument,
  SummaryGroup,
  TestSummary,
} from "../evals/scripts/summary-reporter.ts";

const MINIMUM = 4;
const PROCESS_MAX = 8;
const PROCESS_MIN_WINDOWS = 2;

export function concurrency(
  cpus = availableParallelism(),
  override?: string,
): number {
  if (override !== undefined) {
    if (!/^[1-9]\d*$/.test(override) || !Number.isSafeInteger(Number(override)))
      throw new Error(
        "AGX_TEST_CONCURRENCY or AGENTICS_TEST_CONCURRENCY must be a positive safe integer",
      );
    return Number(override);
  }
  return Math.max(MINIMUM, cpus - 1);
}

/** Computes concurrency for the process-launching test group. */
export function processConcurrency(
  cpus = availableParallelism(),
  platform: NodeJS.Platform = process.platform,
  fastLimit = concurrency(cpus),
  override?: string,
  explicitOverall?: string,
): number {
  if (override !== undefined && override !== "") {
    if (!/^[1-9]\d*$/.test(override) || !Number.isSafeInteger(Number(override)))
      throw new Error(
        "AGENTICS_TEST_PROCESS_CONCURRENCY must be a positive safe integer",
      );
    return Number(override);
  }
  if (explicitOverall !== undefined) return fastLimit;
  if (platform === "win32") {
    return Math.min(
      fastLimit,
      Math.max(
        PROCESS_MIN_WINDOWS,
        Math.min(PROCESS_MAX, Math.floor(cpus / 2)),
      ),
    );
  }
  return Math.min(
    fastLimit,
    Math.max(MINIMUM, Math.min(PROCESS_MAX, cpus - 1)),
  );
}

const REPORTERS = new Set(["spec", "tap", "dot", "junit", "lcov"]);

/**
 * Turns the optional timeout, reporter and profile overrides into node --test
 * flags, plus the summary reporter when `summaryDestination` is given and
 * coverage with an lcov reporter when `coverageDestination` is given.
 */
export function extraFlags(
  env: {
    AGENTICS_TEST_TIMEOUT?: string;
    AGENTICS_TEST_REPORTER?: string;
    AGENTICS_TEST_PROFILE?: string;
  },
  summaryDestination?: string,
  coverageDestination?: string,
): string[] {
  const flags: string[] = [];
  const timeout = env.AGENTICS_TEST_TIMEOUT;
  if (timeout !== undefined && timeout !== "") {
    if (!/^[1-9]\d*$/.test(timeout) || !Number.isSafeInteger(Number(timeout)))
      throw new Error("AGENTICS_TEST_TIMEOUT must be a positive safe integer");
    flags.push(`--test-timeout=${timeout}`);
  }
  // node drops its default console reporter as soon as any reporter is named,
  // and needs one destination per reporter when there are several.
  const addsReporter =
    env.AGENTICS_TEST_PROFILE === "1" ||
    summaryDestination !== undefined ||
    coverageDestination !== undefined;
  const reporter = env.AGENTICS_TEST_REPORTER;
  if (reporter !== undefined && reporter !== "") {
    if (!REPORTERS.has(reporter))
      throw new Error(
        "AGENTICS_TEST_REPORTER must be one of spec, tap, dot, junit, lcov",
      );
    if (addsReporter) {
      flags.push(
        `--test-reporter=${reporter}`,
        "--test-reporter-destination=stdout",
      );
    } else {
      flags.push(`--test-reporter=${reporter}`);
    }
  } else if (addsReporter) {
    flags.push("--test-reporter=spec", "--test-reporter-destination=stdout");
  }
  if (env.AGENTICS_TEST_PROFILE === "1") {
    const profileUrl = new URL(
      "../evals/scripts/profile-reporter.ts",
      import.meta.url,
    ).href;
    flags.push(
      `--test-reporter=${profileUrl}`,
      "--test-reporter-destination=stderr",
    );
  }
  if (summaryDestination !== undefined) {
    const summaryUrl = new URL(
      "../evals/scripts/summary-reporter.ts",
      import.meta.url,
    ).href;
    flags.push(
      `--test-reporter=${summaryUrl}`,
      `--test-reporter-destination=${summaryDestination}`,
    );
  }
  if (coverageDestination !== undefined) {
    // Without the include, node also reports files that tests load from temporary directories.
    flags.push(
      "--experimental-test-coverage",
      "--test-coverage-include=src/**",
      "--test-reporter=lcov",
      `--test-reporter-destination=${coverageDestination}`,
    );
  }
  return flags;
}

const PROCESS_HEAVY_PATTERNS: readonly RegExp[] = [
  /^src\/evals\/process\//,
  /^src\/evals\/compare\//,
  /^src\/evals\/cli\/verbs\//,
  /^src\/evals\/workspace\//,
  /^src\/evals\/testing\/(?:owned-process|run-cli)\.test\.ts$/,
  /^src\/evals\/provider\/(?:windows-native-io|run|stage).*\.test\.ts$/,
  /^src\/evals\/storage\/(?:posix-root|windows-).*\.test\.ts$/,
  /^src\/evals\/platform\/(?:testing\/fs-fixtures|windows-).*\.test\.ts$/,
  /^src\/evals\/cycle\/(?:parallel|source)\.test\.ts$/,
  /^src\/evals\/dispatch\/probe\.test\.ts$/,
  /^src\/evals\/run\/launch-progress\.test\.ts$/,
];

const LONG_TAIL_PATTERNS: readonly RegExp[] = [
  // Ordered by measured Windows CI duration so single-runner scheduling starts
  // long tails first and 3-way round-robin sharding balances each shard evenly.
  // posix-root.test.ts sits ahead of verbs-dispatch-queue.test.ts (for POSIX)
  // while offsetting run.test.ts on Windows where posix-root skips immediately.
  /^src\/evals\/process\/windows-startup\.test\.ts$/,
  /^src\/evals\/cycle\/source\.test\.ts$/,
  /^src\/evals\/cli\/verbs\/run\.test\.ts$/,
  /^src\/evals\/process\/windows\.test\.ts$/,
  /^src\/evals\/process\/testing\/windows-containment\.test\.ts$/,
  /^src\/evals\/storage\/posix-root\.test\.ts$/,
  /^src\/evals\/process\/testing\/windows-containment-checkpoint\.test\.ts$/,
  /^src\/evals\/compare\/progress\/verbs-contract\.test\.ts$/,
  /^src\/evals\/compare\/progress\/verbs-observe-trigger\.test\.ts$/,
  /^src\/evals\/cli\/verbs\/stamps\.test\.ts$/,
  /^src\/evals\/compare\/progress\/verbs-dispatch-queue\.test\.ts$/,
  /^src\/evals\/compare\/progress\/verbs-run-cycle\.test\.ts$/,
  /^src\/evals\/process\/testing\/windows-containment-reserved\.test\.ts$/,
  /^src\/evals\/process\/resolve\.test\.ts$/,
  /^src\/evals\/process\/windows-fidelity\.test\.ts$/,
  /^src\/evals\/workspace\/hooks-acceptance\.test\.ts$/,
  /^src\/evals\/workspace\/stage-capture-checks\.test\.ts$/,
  /^src\/evals\/compare\/shims\/shim-reader\.test\.ts$/,
  /^src\/evals\/process\/testing\/windows-containment-outbound-witness\.test\.ts$/,
  /^src\/evals\/process\/windows-concurrent\.test\.ts$/,
  /^src\/evals\/storage\/windows-publication\.test\.ts$/,
  /^src\/evals\/cli\/verbs\/cycle-part1\.test\.ts$/,
  /^src\/evals\/cli\/verbs\/decide\.test\.ts$/,
  /^src\/evals\/platform\/testing\/fs-fixtures\.test\.ts$/,
  /^src\/evals\/workspace\/bundled-workspace-fixtures\.test\.ts$/,
  /^src\/evals\/cli\/verbs\/view\.test\.ts$/,
  /^src\/evals\/workspace\/hook-bridge\.test\.ts$/,
  /^src\/evals\/compare\/run-scenario\.test\.ts$/,
  /^src\/evals\/provider\/windows-native-io\.test\.ts$/,
  /^src\/evals\/dispatch\/probe\.test\.ts$/,
  /^src\/evals\/platform\/windows-file-identity\.test\.ts$/,
  /^src\/evals\/process\/windows-backup\.test\.ts$/,
  /^src\/evals\/testing\/owned-process\.test\.ts$/,
  /^src\/evals\/workspace\/integration\.test\.ts$/,
  /^src\/evals\/cli\/verbs\/quality\.test\.ts$/,
  /^src\/evals\/process\/testing\/windows-containment-inbound\.test\.ts$/,
  /^src\/evals\/cli\/verbs\/dispatch\.test\.ts$/,
  /^src\/evals\/cli\/verbs\/run-progress\.test\.ts$/,
  /^src\/evals\/process\/windows-handle-isolation\.test\.ts$/,
  /^src\/evals\/compare\/progress\/verbs-/,
  /^src\/evals\/cli\/verbs\/cycle-part[345]\.test\.ts$/,
  /^src\/evals\/cli\/verbs\/.*-progress\.test\.ts$/,
  /^src\/evals\/process\/testing\/windows-containment.*\.test\.ts$/,
  /^src\/evals\/process\/windows.*\.test\.ts$/,
  /^src\/evals\/cli\/verbs\/queue\.test\.ts$/,
  /^src\/evals\/cli\/verbs\/settings\.test\.ts$/,
  // Heaviest pure-logic suites (ordered so fast-group shards balance too).
  // The parts of one split suite stay first and adjacent, so that four shards each take one.
  /^src\/evals\/report\/coverage-selection-\d\.test\.ts$/,
  /^src\/evals\/baseline\/baseline\.test\.ts$/,
  /^src\/evals\/packet\/golden\.test\.ts$/,
  /^src\/evals\/packet\/legacy-part3\.test\.ts$/,
  /^src\/evals\/observation\/run\.test\.ts$/,
  /^src\/evals\/cycle\/run-part1\.test\.ts$/,
  /^src\/evals\/run\/run-chunking\.test\.ts$/,
  /^src\/evals\/packet\/batch-write\.test\.ts$/,
  /^src\/evals\/run\/hook-turns\.test\.ts$/,
  /^src\/evals\/run\/run\.test\.ts$/,
  /^src\/evals\/packet\/root\.test\.ts$/,
  /^src\/evals\/cycle\/hook-preflight\.test\.ts$/,
  /^src\/evals\/cycle\/run-part3\.test\.ts$/,
  /^src\/evals\/report\/workspace-smoke\.test\.ts$/,
  /^src\/evals\/runs\/stored-evidence\.test\.ts$/,
  /^src\/evals\/run\/grading-evidence\.test\.ts$/,
  /^src\/evals\/packet\/controlled-input\.test\.ts$/,
  /^src\/evals\/cycle\/preflight\.test\.ts$/,
  /^src\/evals\/reader\/server\.test\.ts$/,
  /^src\/evals\/packet\/configuration-part4\.test\.ts$/,
  /^src\/evals\/cycle\/inventory\.test\.ts$/,
  /^src\/evals\/run\/grading-input\.test\.ts$/,
  /^src\/evals\/run\/run.*\.test\.ts$/,
  // Heaviest tools suites, ordered by measured CI duration on Linux and Windows, so that single-runner
  // test:tools starts the long tails first and the sharded CI runs deal them to different shards.
  /^src\/entrypoint\/stage\.test\.ts$/,
  /^src\/scripts\/setup-worktree\.test\.ts$/,
  /^src\/scripts\/scaffold-protection\.test\.ts$/,
  /^src\/scripts\/pr-version-fields\.test\.ts$/,
  /^src\/scripts\/ci-hook-repair\.test\.ts$/,
  /^src\/scripts\/ci-scope\.test\.ts$/,
  /^src\/scripts\/analysis-tools\.test\.ts$/,
  /^src\/scripts\/mutation-gremlins\.test\.ts$/,
  /^src\/release\/plugin\.e2e\.test\.ts$/,
  /^src\/entrypoint\/polluter\.test\.ts$/,
  /^src\/release\/workflow\.test\.ts$/,
  /^src\/scripts\/ci-summary\.test\.ts$/,
  /^src\/release\/recovery-evidence\.test\.ts$/,
  /^src\/scripts\/cloud-setup\.test\.ts$/,
  /^src\/release\/commands\/bundle\.test\.ts$/,
  /^src\/scripts\/ci-hook-transition\.test\.ts$/,
  /^src\/entrypoint\/contract\.test\.ts$/,
  /^src\/scripts\/ci-workflow\.test\.ts$/,
  /^src\/scripts\/fixture-capture\.test\.ts$/,
  /^src\/scripts\/migration\.test\.ts$/,
  /^src\/scripts\/mutation-stryker\.test\.ts$/,
  /^src\/release\/level-parity\.test\.ts$/,
  /^src\/scripts\/ci-published-hooks\.test\.ts$/,
  /^src\/release\/action\.test\.ts$/,
  /^src\/release\/workflow-mutations\.test\.ts$/,
  /^src\/conformance\/domains\/skills\/flow-shell\.test\.ts$/,
  /^src\/scripts\/mutation-report\.test\.ts$/,
  /^src\/conformance\/domains\/hooks\/index\.test\.ts$/,
  /^src\/conformance\/domains\/skills\/index\.test\.ts$/,
];

function normalizeRelative(filePath: string, cwd = process.cwd()): string {
  const rel = path.isAbsolute(filePath)
    ? path.relative(cwd, filePath)
    : filePath;
  return rel.replaceAll("\\", "/").replace(/^\.\//, "");
}

/** Reports whether a test file launches real OS processes, Jobs, CLI shims, or git repos. */
export function isProcessHeavyTest(
  filePath: string,
  cwd = process.cwd(),
): boolean {
  const normalized = normalizeRelative(filePath, cwd);
  return PROCESS_HEAVY_PATTERNS.some((pattern) => pattern.test(normalized));
}

function longTailRank(filePath: string, cwd = process.cwd()): number {
  const normalized = normalizeRelative(filePath, cwd);
  const index = LONG_TAIL_PATTERNS.findIndex((pattern) =>
    pattern.test(normalized),
  );
  return index === -1 ? LONG_TAIL_PATTERNS.length : index;
}

export interface ShardSpec {
  readonly index: number;
  readonly total: number;
}

/** Parses AGENTICS_TEST_SHARD="<index>/<total>" (1-based) or returns undefined when unset. */
export function parseShard(override?: string): ShardSpec | undefined {
  if (override === undefined || override === "") return undefined;
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(override);
  if (!match)
    throw new Error(
      "AGENTICS_TEST_SHARD must be <index>/<total> with positive safe integers",
    );
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (
    !Number.isSafeInteger(index) ||
    !Number.isSafeInteger(total) ||
    index > total
  ) {
    throw new Error(
      "AGENTICS_TEST_SHARD must be <index>/<total> with 1 <= index <= total",
    );
  }
  return { index, total };
}

/** Selects one round-robin shard of an already-sorted file list. */
export function selectShard(
  files: readonly string[],
  shard?: ShardSpec,
): string[] {
  if (!shard || shard.total === 1) return [...files];
  return files.filter((_, i) => i % shard.total === shard.index - 1);
}

/** Orders test files with known long-tail files first, then lexicographically. */
export function orderLongTailFirst(
  files: readonly string[],
  cwd = process.cwd(),
): string[] {
  return [...files].sort((a, b) => {
    const rankDiff = longTailRank(a, cwd) - longTailRank(b, cwd);
    if (rankDiff !== 0) return rankDiff;
    return a.localeCompare(b);
  });
}

/** Splits test files into fast pure-logic and process-heavy groups, scheduling long-tail files first. */
export function partitionTestFiles(
  files: readonly string[],
  cwd = process.cwd(),
): { fast: string[]; heavy: string[] } {
  const fast: string[] = [];
  const heavy: string[] = [];
  for (const file of files) {
    if (isProcessHeavyTest(file, cwd)) heavy.push(file);
    else fast.push(file);
  }
  return {
    fast: orderLongTailFirst(fast, cwd),
    heavy: orderLongTailFirst(heavy, cwd),
  };
}

/** Expands glob patterns relative to cwd while preserving literal file paths. */
export function expandPatterns(
  patterns: readonly string[],
  cwd = process.cwd(),
): string[] {
  const seen = new Set<string>();
  const resolved: string[] = [];
  for (const pattern of patterns) {
    const hasGlob = /[*?[\]{}]/.test(pattern);
    if (!hasGlob) {
      if (!seen.has(pattern)) {
        seen.add(pattern);
        resolved.push(pattern);
      }
      continue;
    }
    const matches = globSync(pattern, { cwd }).sort();
    if (matches.length === 0) {
      if (!seen.has(pattern)) {
        seen.add(pattern);
        resolved.push(pattern);
      }
      continue;
    }
    for (const match of matches) {
      if (!seen.has(match)) {
        seen.add(match);
        resolved.push(match);
      }
    }
  }
  return resolved;
}

type ReporterName = "spec" | "tap" | "dot" | "junit" | "lcov";

function createBuiltinReporter(name: ReporterName) {
  if (name === "spec") return new testReporters.spec();
  if (name === "lcov") return new testReporters.lcov();
  if (name === "tap") return testReporters.tap;
  if (name === "dot") return testReporters.dot;
  return testReporters.junit;
}

export interface ReporterTarget {
  readonly reporter: Parameters<PassThrough["compose"]>[0];
  readonly onChunk: (chunk: string | Uint8Array) => void | Promise<void>;
  readonly highWaterMark?: number;
}

export async function writeStream(
  dest: NodeJS.WriteStream,
  chunk: string | Uint8Array,
): Promise<void> {
  if (!dest.write(chunk)) await once(dest, "drain");
}

/**
 * Fans out a `node:test` event stream to every reporter through piped `PassThrough` taps so delivery pauses whenever
 * any blocked tap applies backpressure. Returns whether any non-todo test failure or stream error occurred.
 */
export async function fanOutTestStream(
  stream: Readable,
  targets: readonly ReporterTarget[],
  onStreamError: (error: Error) => void = (error) => {
    console.error(error.message);
  },
): Promise<boolean> {
  const taps: PassThrough[] = [];
  const consumers: Promise<void>[] = [];
  for (const target of targets) {
    const tap = new PassThrough({
      objectMode: true,
      ...(target.highWaterMark !== undefined
        ? { highWaterMark: target.highWaterMark }
        : {}),
    });
    taps.push(tap);
    const composed = tap.compose(target.reporter);
    consumers.push(
      (async () => {
        try {
          for await (const chunk of composed) {
            await target.onChunk(chunk as string | Uint8Array);
          }
        } finally {
          stream.unpipe(tap);
        }
      })(),
    );
  }

  let failed = false;
  stream.on("error", (error: Error) => {
    failed = true;
    onStreamError(error);
    for (const tap of taps) {
      stream.unpipe(tap);
      if (!tap.writableEnded && !tap.destroyed) tap.end();
    }
  });
  stream.on("data", (event: { type?: string; data?: { todo?: unknown } }) => {
    if (event.type === "test:fail" && !event.data?.todo) failed = true;
  });
  for (const tap of taps) stream.pipe(tap);

  const settled = await Promise.allSettled(consumers);
  const rejected = settled.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (rejected !== undefined) throw rejected.reason;
  return failed;
}

// Uses node:test run() directly because the `node --test` CLI sorts positional
// file arguments alphabetically before scheduling, defeating long-tail ordering.
async function runNodeTest(
  limit: number,
  files: readonly string[],
  env: NodeJS.ProcessEnv,
  {
    timeoutMs,
    reporterName,
    profile,
    collectSummary,
    coveragePath,
  }: {
    timeoutMs?: number;
    reporterName: ReporterName;
    profile: boolean;
    collectSummary: boolean;
    coveragePath?: string;
  },
): Promise<{ exitCode: number; summary?: TestSummary }> {
  const profileReporter = profile
    ? (await import("../evals/scripts/profile-reporter.ts")).default
    : undefined;
  const summaryReporter = collectSummary
    ? (await import("../evals/scripts/summary-reporter.ts")).default
    : undefined;

  const normalizedFiles = files.map((file) => path.normalize(file));
  // run() collects into its own NODE_V8_COVERAGE directory, but a test process
  // given an env that still names an outer run's directory writes there instead.
  if (coveragePath !== undefined) {
    env = { ...env };
    delete env.NODE_V8_COVERAGE;
  }
  const stream = runTests({
    files: normalizedFiles.length > 0 ? normalizedFiles : undefined,
    concurrency: limit,
    timeout: timeoutMs,
    coverage: coveragePath !== undefined,
    coverageIncludeGlobs: coveragePath !== undefined ? ["src/**"] : undefined,
    env,
  });

  const targets: ReporterTarget[] = [
    {
      reporter: createBuiltinReporter(reporterName),
      onChunk: (chunk) => writeStream(process.stdout, chunk),
    },
  ];
  if (profileReporter !== undefined) {
    targets.push({
      reporter: profileReporter,
      onChunk: (chunk) => writeStream(process.stderr, chunk),
    });
  }
  const summaryChunks: string[] = [];
  if (summaryReporter !== undefined) {
    targets.push({
      reporter: summaryReporter,
      onChunk: (chunk) => {
        summaryChunks.push(String(chunk));
      },
    });
  }
  const lcovChunks: string[] = [];
  if (coveragePath !== undefined) {
    targets.push({
      reporter: new testReporters.lcov(),
      onChunk: (chunk) => {
        lcovChunks.push(String(chunk));
      },
    });
  }

  const failed = await fanOutTestStream(stream, targets);

  if (coveragePath !== undefined && lcovChunks.length > 0) {
    writeFileSync(coveragePath, lcovChunks.join(""));
  }

  let summary: TestSummary | undefined;
  if (collectSummary && summaryChunks.length > 0) {
    try {
      summary = JSON.parse(summaryChunks.join("")) as TestSummary;
    } catch {
      summary = undefined;
    }
  }
  return { exitCode: failed ? 1 : 0, summary };
}

interface TestGroup {
  readonly name: SummaryGroup["name"];
  readonly limit: number;
  readonly files: number;
  readonly args: readonly string[];
}

async function writeSummary(
  destination: string,
  shard: ShardSpec | undefined,
  exitCode: number,
  groups: SummaryGroup[],
  summaries: readonly TestSummary[],
): Promise<void> {
  // Loaded on demand so that a run without a summary works from a copy of this
  // file alone, with no sibling modules.
  const { mergeSummaries, renderMarkdown } =
    await import("../evals/scripts/summary-reporter.ts");
  const document: SummaryDocument = {
    schemaVersion: 1,
    platform: process.platform,
    ok: exitCode === 0 && groups.every((group) => group.reported),
    exitCode,
    shard: shard ? `${shard.index}/${shard.total}` : null,
    groups,
    ...mergeSummaries(summaries),
  };
  mkdirSync(path.dirname(destination), { recursive: true });
  writeFileSync(destination, `${JSON.stringify(document, null, 2)}\n`);
  const jobSummary = process.env.GITHUB_STEP_SUMMARY;
  if (jobSummary)
    appendFileSync(jobSummary, renderMarkdown(document, process.env.RUNNER_OS));
}

function coverageReportPath(
  directory: string,
  group: SummaryGroup["name"],
): string {
  return path.join(directory, `${group}.lcov`);
}

/** Sums the records node writes separately for each loaded instance of one module. */
async function coalesceCoverageReport(file: string): Promise<void> {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    // Whoever merges the reports names a report that node never wrote.
    return;
  }
  const { coalesceReport } = await import("./ci-evals-coverage.ts");
  const coalesced = coalesceReport(text);
  if (coalesced !== undefined) writeFileSync(file, coalesced);
}

/** Runs groups in order, stopping at the first failure, and writes the summary if one was requested. */
async function runGroups(
  groups: readonly TestGroup[],
  shard: ShardSpec | undefined,
  summaryPath: string | undefined,
  coverageDir: string | undefined,
): Promise<number> {
  const env = { ...process.env };
  // A test that launches this script itself must not overwrite this run's summary
  // or coverage reports, nor load the profile reporter from a standalone copy.
  delete env.AGENTICS_TEST_SUMMARY;
  delete env.AGENTICS_TEST_COVERAGE;
  delete env.AGENTICS_TEST_PROFILE;
  const timeoutRaw = process.env.AGENTICS_TEST_TIMEOUT;
  const timeoutMs =
    timeoutRaw !== undefined && timeoutRaw !== ""
      ? Number(timeoutRaw)
      : undefined;
  const reporterRaw = process.env.AGENTICS_TEST_REPORTER;
  const reporterName: ReporterName =
    reporterRaw !== undefined && reporterRaw !== ""
      ? (reporterRaw as ReporterName)
      : "spec";
  const profile = process.env.AGENTICS_TEST_PROFILE === "1";

  const results: SummaryGroup[] = [];
  const summaries: TestSummary[] = [];
  let exitCode = 0;
  for (const group of groups) {
    const { name, files } = group;
    if (exitCode !== 0) {
      results.push({ name, files, exitCode: null, reported: false });
      continue;
    }
    const coverage = coverageDir && coverageReportPath(coverageDir, name);
    const runResult = await runNodeTest(group.limit, group.args, env, {
      timeoutMs,
      reporterName,
      profile,
      collectSummary: summaryPath !== undefined,
      coveragePath: coverage,
    });
    exitCode = runResult.exitCode;
    if (coverage) {
      try {
        await coalesceCoverageReport(coverage);
      } catch (error) {
        console.error(`could not finish the coverage report: ${String(error)}`);
        exitCode ||= 1;
      }
    }
    const { summary } = runResult;
    if (summary) summaries.push(summary);
    results.push({ name, files, exitCode, reported: summary !== undefined });
  }
  if (summaryPath !== undefined) {
    try {
      await writeSummary(summaryPath, shard, exitCode, results, summaries);
    } catch (error) {
      console.error(`could not write the test summary: ${String(error)}`);
      return exitCode || 1;
    }
  }
  return exitCode;
}

async function main(patterns: string[]): Promise<number> {
  let fastLimit: number;
  let heavyLimit: number;
  let shard: ShardSpec | undefined;
  const summaryPath = process.env.AGENTICS_TEST_SUMMARY
    ? path.resolve(process.env.AGENTICS_TEST_SUMMARY)
    : undefined;
  const coverageDir = process.env.AGENTICS_TEST_COVERAGE
    ? path.resolve(process.env.AGENTICS_TEST_COVERAGE)
    : undefined;
  try {
    // A consumer must never read an earlier run's counts or reports as this run's.
    if (summaryPath !== undefined) rmSync(summaryPath, { force: true });
    if (coverageDir !== undefined) {
      // node does not create the directory of a reporter destination.
      mkdirSync(coverageDir, { recursive: true });
      for (const name of ["fast", "heavy"] as const)
        rmSync(coverageReportPath(coverageDir, name), { force: true });
    }
    const cpus = availableParallelism();
    const overallConcurrency =
      process.env.AGX_TEST_CONCURRENCY ?? process.env.AGENTICS_TEST_CONCURRENCY;
    fastLimit = concurrency(cpus, overallConcurrency);
    heavyLimit = processConcurrency(
      cpus,
      process.platform,
      fastLimit,
      process.env.AGENTICS_TEST_PROCESS_CONCURRENCY,
      overallConcurrency,
    );
    // Called only to reject an invalid timeout or reporter before any tests
    // run; each group builds its own flags.
    extraFlags(process.env);
    shard = parseShard(process.env.AGENTICS_TEST_SHARD);
  } catch (error) {
    console.error(String(error));
    return 2;
  }
  const files = expandPatterns(patterns);
  const partitioned = partitionTestFiles(files);
  const scriptsOnly =
    files.length > 0 &&
    files.every((file) =>
      normalizeRelative(file).startsWith("src/evals/scripts/"),
    );
  if (scriptsOnly && shard && shard.index !== 1) {
    console.error(
      `[shard ${shard.index}/${shard.total}] skipping scripts suite (owned by shard 1/${shard.total})`,
    );
    return runGroups([], shard, summaryPath, coverageDir);
  }
  const fast = scriptsOnly
    ? partitioned.fast
    : selectShard(partitioned.fast, shard);
  const heavy = scriptsOnly
    ? partitioned.heavy
    : selectShard(partitioned.heavy, shard);
  if (shard && files.length > 0 && fast.length === 0 && heavy.length === 0) {
    console.error(
      `[shard ${shard.index}/${shard.total}] no files assigned in this shard`,
    );
    return runGroups([], shard, summaryPath, coverageDir);
  }
  const groups: TestGroup[] = [];
  if (fast.length > 0 || heavy.length === 0)
    groups.push({
      name: "fast",
      limit: fastLimit,
      files: fast.length,
      args: fast.length > 0 ? fast : patterns,
    });
  if (heavy.length > 0)
    groups.push({
      name: "heavy",
      limit: heavyLimit,
      files: heavy.length,
      args: heavy,
    });
  return runGroups(groups, shard, summaryPath, coverageDir);
}

if (import.meta.main)
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
