#!/usr/bin/env node

// AGX_TEST_CONCURRENCY (preferred) or AGENTICS_TEST_CONCURRENCY overrides the
// number of concurrent test files (for both groups).
// AGENTICS_TEST_PROCESS_CONCURRENCY overrides concurrency for the process-heavy test group.
// AGENTICS_TEST_TIMEOUT sets a per-test timeout in milliseconds (node --test-timeout).
// AGENTICS_TEST_REPORTER picks a node:test reporter. tap prints each failure as it
// happens, so a job cancelled before node's closing summary still shows its errors.
// AGENTICS_TEST_PROFILE=1 prints a per-file duration summary (top 25 slowest files) to stderr.
// AGENTICS_TEST_SHARD=<index>/<total> runs one 1-based round-robin shard of the suite.
// By default, fast pure-logic suites run at max(4, cpus - 1), while process-launching
// suites (Windows Jobs, CLI shims, git workspaces, POSIX roots) run in a separate group
// at bounded concurrency with known long-tail files scheduled first.
import { globSync } from "node:fs";
import { availableParallelism } from "node:os";
import { spawnSync } from "node:child_process";
import path from "node:path";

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

/** Turns the optional timeout, reporter and profile overrides into node --test flags. */
export function extraFlags(env: {
  AGENTICS_TEST_TIMEOUT?: string;
  AGENTICS_TEST_REPORTER?: string;
  AGENTICS_TEST_PROFILE?: string;
}): string[] {
  const flags: string[] = [];
  const timeout = env.AGENTICS_TEST_TIMEOUT;
  if (timeout !== undefined && timeout !== "") {
    if (!/^[1-9]\d*$/.test(timeout) || !Number.isSafeInteger(Number(timeout)))
      throw new Error("AGENTICS_TEST_TIMEOUT must be a positive safe integer");
    flags.push(`--test-timeout=${timeout}`);
  }
  const reporter = env.AGENTICS_TEST_REPORTER;
  if (reporter !== undefined && reporter !== "") {
    if (!REPORTERS.has(reporter))
      throw new Error(
        "AGENTICS_TEST_REPORTER must be one of spec, tap, dot, junit, lcov",
      );
    if (env.AGENTICS_TEST_PROFILE === "1") {
      flags.push(
        `--test-reporter=${reporter}`,
        "--test-reporter-destination=stdout",
      );
    } else {
      flags.push(`--test-reporter=${reporter}`);
    }
  } else if (env.AGENTICS_TEST_PROFILE === "1") {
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
  const byLongTailThenName = (a: string, b: string) => {
    const rankDiff = longTailRank(a, cwd) - longTailRank(b, cwd);
    if (rankDiff !== 0) return rankDiff;
    return a.localeCompare(b);
  };
  fast.sort(byLongTailThenName);
  heavy.sort(byLongTailThenName);
  return { fast, heavy };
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

function runNodeTest(
  limit: number,
  extra: readonly string[],
  files: readonly string[],
): number {
  const result = spawnSync(
    process.execPath,
    ["--test", `--test-concurrency=${limit}`, ...extra, ...files],
    { stdio: "inherit" },
  );
  if (result.error) {
    console.error(result.error.message);
    return 1;
  }
  return result.status ?? 1;
}

function main(patterns: string[]): number {
  let fastLimit: number;
  let heavyLimit: number;
  let extra: string[];
  let shard: ShardSpec | undefined;
  try {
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
    extra = extraFlags(process.env);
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
    return 0;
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
    return 0;
  }
  if (fast.length > 0 && heavy.length > 0) {
    const fastStatus = runNodeTest(fastLimit, extra, fast);
    if (fastStatus !== 0) return fastStatus;
    return runNodeTest(heavyLimit, extra, heavy);
  }
  if (heavy.length > 0) return runNodeTest(heavyLimit, extra, heavy);
  return runNodeTest(fastLimit, extra, fast.length > 0 ? fast : patterns);
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
