#!/usr/bin/env node
// Runs gremlins mutation testing on the hooks/go packages the mutation workflow's gremlins legs name.
//   TARGET=<package|flow-<n>|shellwords-<n>|rest> node .github/tools/src/scripts/ci-mutation-hooks.ts
// `flow-<n>` and `shellwords-<n>` mutate the nth file shard of packages too large for one leg to finish in time.
// `rest` mutates every package of the module that has Go files, except the packages other legs cover and the test
// helpers in ./internal/hosttest. Any other TARGET is the one package to mutate. The gremlins leg runs no `npm ci`,
// so this module imports Node built-ins only.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export interface CommandResult {
  status: number | null;
  stdout: string;
  error?: Error;
  signal?: NodeJS.Signals | null;
}
// `capture` pipes stdout into the result; without it the child writes straight to this process's output.
export type CommandRun = (
  command: string,
  args: string[],
  options: { cwd?: string; capture?: boolean },
) => CommandResult;
export type Report = (message: string) => void;

const ROOT = path.resolve(import.meta.dirname, "../../../..");
/** Module path in the Go inventory and gremlins output. */
export const MODULE_PREFIX = "github.com/muehz/agentics/hooks/go";
/** The package the `flow-<n>` targets split by file. */
export const FLOW = "./internal/flow";
/** The number of `flow-<n>` targets. */
export const FLOW_SHARDS = 3;
/** The package the `shellwords-<n>` targets split by file. */
export const SHELLWORDS = "./internal/shellwords";
/** The number of `shellwords-<n>` targets. */
export const SHELLWORDS_SHARDS = 5;
/** Packages split by file into `<name>-1`..`<name>-<shards>` targets. */
export const SHARDED_PACKAGES: Readonly<
  Record<string, { readonly pkg: string; readonly shards: number }>
> = {
  flow: { pkg: FLOW, shards: FLOW_SHARDS },
  shellwords: { pkg: SHELLWORDS, shards: SHELLWORDS_SHARDS },
};
const EXCLUDED = new Set([
  SHELLWORDS,
  "./internal/commandguard",
  "./internal/secretsguard",
  "./cmd/hook",
  "./internal/conformance",
  FLOW,
  "./internal/hosttest",
]);

/** One package a gremlins target mutates, limited to `files` when the target is a file shard. */
export interface TargetPackage {
  pkg: string;
  files: string[] | null;
}

function nativeRun(
  command: string,
  args: string[],
  options: { cwd?: string; capture?: boolean },
): CommandResult {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    stdio: ["inherit", options.capture ? "pipe" : "inherit", "inherit"],
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    error: result.error,
    signal: result.signal,
  };
}

// The exit status a failed command leaves for the step, reporting why when the status alone does not say.
function failure(name: string, result: CommandResult, report: Report): number {
  if (result.error) {
    report(`ci-mutation-hooks: cannot start ${name}: ${result.error.message}`);
    return 1;
  }
  if (result.signal) {
    report(`ci-mutation-hooks: ${name} was killed by ${result.signal}`);
    return 1;
  }
  return result.status && result.status !== 0 ? result.status : 1;
}

/** Lists the packages shared by the rest leg and the independent weekly check, or returns a failure status. */
export function restPackages(
  run: CommandRun = nativeRun,
  report: Report = console.error,
): string[] | number {
  const listing = run(
    "go",
    ["list", "-f", "{{if .GoFiles}}{{.ImportPath}}{{end}}", "./..."],
    { cwd: path.join(ROOT, "hooks", "go"), capture: true },
  );
  if (listing.error || listing.signal || listing.status !== 0) {
    return failure("go", listing, report);
  }
  const packages = listing.stdout
    .split(/\r?\n/)
    .filter((line) => line !== "")
    .map((line) =>
      line.startsWith(MODULE_PREFIX)
        ? `.${line.slice(MODULE_PREFIX.length)}`
        : line,
    )
    .filter((line) => !EXCLUDED.has(line));
  const duplicate = packages.find((pkg, i) => packages.indexOf(pkg) !== i);
  if (duplicate) {
    report(`ci-mutation-hooks: duplicate package ${duplicate}`);
    return 1;
  }
  if (packages.length === 0) {
    report(
      "ci-mutation-hooks: no packages left to mutate after the exclusions",
    );
    return 1;
  }
  return packages;
}

/**
 * Splits the top-level non-test Go files of a package folder, the files gremlins mutates in the whole package, into
 * `count` sorted shards. Mutant count grows with code size, so each file goes, largest first, to the shard with the
 * fewest lines so far. A new file therefore needs no edit, and neither line endings nor listing order change the
 * result.
 */
export function fileShards(dir: string, count: number): string[][] {
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".go") && !name.endsWith("_test.go"))
    .map((name) => ({
      name,
      lines: fs.readFileSync(path.join(dir, name), "utf8").split("\n").length,
    }))
    .sort((a, b) => b.lines - a.lines || (a.name < b.name ? -1 : 1));
  const shards = Array.from({ length: count }, () => ({
    files: [] as string[],
    lines: 0,
  }));
  for (const { name, lines } of files) {
    const lightest = shards.reduce((min, shard) =>
      shard.lines < min.lines ? shard : min,
    );
    lightest.files.push(name);
    lightest.lines += lines;
  }
  return shards.map(({ files }) => files.sort());
}

const DEFAULT_MODULE_DIR = path.join(ROOT, "hooks", "go");
const repoPackageShards = new Map<string, readonly (readonly string[])[]>();

/** Resolves a target to its packages for the leg and the independent weekly check, or returns a failure status. */
export function targetPackages(
  target: string,
  run: CommandRun = nativeRun,
  report: Report = console.error,
  moduleDir = DEFAULT_MODULE_DIR,
): TargetPackage[] | number {
  if (target === "rest") {
    const packages = restPackages(run, report);
    return typeof packages === "number"
      ? packages
      : packages.map((pkg) => ({ pkg, files: null }));
  }
  const shard = /^([a-z]+)-(\d+)$/.exec(target);
  const spec =
    shard && Object.hasOwn(SHARDED_PACKAGES, shard[1]!)
      ? SHARDED_PACKAGES[shard[1]!]
      : undefined;
  if (!spec) return [{ pkg: target, files: null }];
  const index = /^[1-9]\d*$/.test(shard![2]!) ? Number(shard![2]) - 1 : -1;
  let files: readonly string[] | undefined;
  if (index >= 0) {
    try {
      let shards: readonly (readonly string[])[] | undefined;
      if (moduleDir === DEFAULT_MODULE_DIR) {
        shards = repoPackageShards.get(spec.pkg);
        if (!shards) {
          shards = fileShards(path.join(moduleDir, spec.pkg), spec.shards);
          repoPackageShards.set(spec.pkg, shards);
        }
      } else {
        shards = fileShards(path.join(moduleDir, spec.pkg), spec.shards);
      }
      files = shards[index];
    } catch (error) {
      report(`ci-mutation-hooks: cannot list ${spec.pkg}: ${String(error)}`);
      return 1;
    }
  }
  if (!files?.length) {
    report(`ci-mutation-hooks: ${target} has no files`);
    return 1;
  }
  return [{ pkg: spec.pkg, files: [...files] }];
}

// Returns the exit status of the step.
export function mutateHooks(
  env: NodeJS.ProcessEnv = process.env,
  run: CommandRun = nativeRun,
  report: Report = console.error,
): number {
  const target = env.TARGET ?? "";
  if (target === "") {
    report("ci-mutation-hooks: TARGET is not set");
    return 1;
  }
  const packages = targetPackages(target, run, report);
  if (typeof packages === "number") return packages;
  const { pkg, files } = packages[0]!;
  const result = run(
    "node",
    [
      ".github/tools/src/scripts/mutation-gremlins.ts",
      ...(files
        ? ["--files", pkg, ...files]
        : ["--packages", ...packages.map((entry) => entry.pkg)]),
    ],
    {},
  );
  if (result.error || result.signal || result.status !== 0) {
    return failure("node", result, report);
  }
  return 0;
}

if (import.meta.main) process.exitCode = mutateHooks();
