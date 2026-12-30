// Producer-shaped raw reports for weekly mutation checks.
import { targetPackages, type TargetPackage } from "../ci-mutation-hooks.ts";
import { DISABLE_TYPE_CHECKS } from "../mutation-config-values.ts";
import { parseStrykerShard, strykerShardFiles } from "../mutation-shards.ts";
import { areaSources, strykerArgs } from "../mutation-stryker.ts";

interface GoFile {
  file_name: string;
  mutations: readonly { type: string; status?: unknown }[];
}

/**
 * The package a gremlins target reports and the file a fixture names in it: `restPackage` for `rest`, and a real file
 * of the shard for a sharded target, which must not name another shard's file.
 */
export function goTarget(
  target: string,
  restPackage: string,
  file = "code.go",
) {
  if (target === "rest") return { pkg: restPackage, file };
  const [{ pkg, files }] = targetPackages(target) as [TargetPackage];
  return { pkg, file: files?.[0] ?? file };
}

/**
 * A file a Stryker fixture names for `target`: a real file of the shard for a sharded target, or `fallback` (defaulting
 * to the first production file of the target) for an unsharded folder target.
 */
export function strykerTarget(target: string, fallback?: string): string {
  if (parseStrykerShard(target)) return strykerShardFiles(target)[0]!;
  return fallback ?? areaSources(target)[0]!;
}

/** Builds the pinned gremlins JSON payload from raw file observations. */
export function gremlinsResult<F extends readonly GoFile[]>(
  files?: F,
  file = "code.go",
) {
  const observations = files ?? [
    {
      file_name: file,
      mutations: [
        { line: 2, column: 3, type: "ARITHMETIC_BASE", status: "KILLED" },
      ],
    },
  ];
  const rows = observations.flatMap((f) => f.mutations);
  const count = (status: string) =>
    rows.filter((m) => m.status === status).length;
  const killed = count("KILLED"),
    lived = count("LIVED"),
    nonviable = count("NOT VIABLE"),
    uncovered = count("NOT COVERED");
  const statistics: Record<string, number> = {};
  for (const { type } of rows) {
    const key = type
      .toLowerCase()
      .replace("loopctrl", "loop_ctrl")
      .replace("bwassign", "bitwise_assignments");
    statistics[key] = (statistics[key] ?? 0) + 1;
  }
  return {
    go_module: "github.com/muehz/agentics/hooks/go",
    files: observations,
    test_efficacy: killed ? (100 * killed) / (killed + lived) : 0,
    mutations_coverage:
      killed + lived
        ? (100 * (killed + lived)) / (killed + lived + uncovered)
        : 0,
    mutants_total: killed + lived + nonviable,
    mutants_killed: killed,
    mutants_lived: lived,
    mutants_not_viable: nonviable,
    mutants_not_covered: uncovered,
    elapsed_time: 1,
    mutator_statistics: statistics,
  };
}

/** Builds a fresh weekly Stryker report for the requested area. */
export function strykerReport<F>(target: string, files: F) {
  return {
    files,
    schemaVersion: "1.0",
    framework: {
      name: "StrykerJS",
      version: "10.2.0",
      dependencies: { typescript: "7.1.2" },
    },
    config: {
      testRunner: "tap",
      tap: {
        testFiles: [".github/tools/src/scripts/ci-last-green.test.ts"],
        nodeArgs: ["--test-reporter=tap"],
        forceBail: true,
      },
      mutate: strykerArgs({ area: target })[2]!.split(","),
      coverageAnalysis: "perTest",
      disableTypeChecks: DISABLE_TYPE_CHECKS,
      tsconfigFile: "stryker.no-tsconfig.json",
      reporters: ["clear-text", "progress-append-only", "json"],
      jsonReporter: { fileName: "reports/mutation/stryker.json" },
      tempDirName: ".stryker-tmp",
      concurrency: 4,
      dryRunTimeoutMinutes: 30,
      incremental: true,
      incrementalFile: "reports/mutation-incremental/stryker.json",
      force: true,
      checkers: [],
      ignorePatterns: [],
      ignoreStatic: false,
      dryRunOnly: false,
      mutator: {
        plugins: null,
        excludedMutations: [],
        legacyDecorators: true,
      },
      timeoutFactor: 1.5,
      timeoutMS: 5000,
      ignorers: [],
      testFiles: [],
      checkerNodeArgs: [],
      plugins: ["@stryker-mutator/*"],
      appendPlugins: [],
      testRunnerNodeArgs: [],
      disableBail: false,
      allowEmpty: false,
      maxConcurrentTestRunners: Number.MAX_SAFE_INTEGER,
      maxTestRunnerReuse: 0,
      inPlace: false,
      symlinkNodeModules: true,
    },
  };
}
