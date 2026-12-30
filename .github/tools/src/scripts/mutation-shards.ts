// Deterministic line-balanced file sharding shared by the Stryker runner and the weekly verifier.
// This module runs in cold-start weekly verification jobs without `npm ci`, so it imports Node built-ins and
// local zero-dependency modules only.

import fs from "node:fs";
import path from "node:path";
import { isProductionSource, SOURCE_ROOTS } from "./mutation-source.ts";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

/** Composite folder area: one directory minus subtrees run as separate areas. */
export interface BaseArea {
  readonly dir: string;
  readonly without: readonly string[];
}

/**
 * A "rest" area is a folder minus the subfolders that run as areas of their own. Each area is one or more legs of
 * the full run, and a leg that cannot finish inside the job time limit saves no result, so large folders are split.
 */
export const REST: Record<string, BaseArea> = {
  "tools-rest": {
    dir: SOURCE_ROOTS[0],
    without: [".github/tools/src/conformance", ".github/tools/src/release"],
  },
  "release-rest": {
    dir: ".github/tools/src/release",
    without: [".github/tools/src/release/commands"],
  },
};

/** Sharded TypeScript area partitioned by line count into `<prefix>-1`..`<prefix>-<shards>`. */
export interface ShardedArea {
  readonly dir: string;
  readonly without?: readonly string[];
  readonly shards: number;
}

const CONFORMANCE = `${SOURCE_ROOTS[0]}/conformance`;
const RELEASE = REST["release-rest"]!.dir;

/** TypeScript areas split by file into balanced weekly matrix legs. */
export const STRYKER_SHARDS: Readonly<Record<string, ShardedArea>> = {
  conformance: {
    dir: CONFORMANCE,
    shards: 4,
  },
  "release-rest": {
    dir: RELEASE,
    without: REST["release-rest"]!.without,
    shards: 2,
  },
  "tools-rest": {
    dir: REST["tools-rest"]!.dir,
    without: REST["tools-rest"]!.without,
    shards: 4,
  },
};

/** Parses a `<prefix>-<n>` sharded TypeScript target, rejecting out-of-range shard numbers for known prefixes. */
export function parseStrykerShard(
  target: string,
): { prefix: string; spec: ShardedArea; index: number } | undefined {
  const match = /^([a-z]+(?:-[a-z]+)*)-(\d+)$/.exec(target);
  if (!match) return undefined;
  const prefix = match[1]!;
  if (!Object.hasOwn(STRYKER_SHARDS, prefix)) return undefined;
  const spec = STRYKER_SHARDS[prefix]!;
  const rawIndex = match[2]!;
  const number = Number(rawIndex);
  if (rawIndex.startsWith("0") || number > spec.shards) {
    throw new Error(`unknown shard ${target}; expected 1..${spec.shards}`);
  }
  return { prefix, spec, index: number - 1 };
}

/**
 * Splits repository-relative files into `count` sorted shards. Mutant count grows with code size, so each file goes,
 * largest first, to the shard with the fewest lines so far. A new file therefore needs no edit, and neither line
 * endings nor listing order change the result.
 */
export function balanceFileShards(
  files: readonly string[],
  count: number,
  root = ROOT,
): string[][] {
  const weighted = files
    .map((file) => ({
      file,
      lines: fs.readFileSync(path.join(root, file), "utf8").split("\n").length,
    }))
    .sort((a, b) => b.lines - a.lines || (a.file < b.file ? -1 : 1));
  const shards = Array.from({ length: count }, () => ({
    files: [] as string[],
    lines: 0,
  }));
  for (const { file, lines } of weighted) {
    const lightest = shards.reduce((min, shard) =>
      shard.lines < min.lines ? shard : min,
    );
    lightest.files.push(file);
    lightest.lines += lines;
  }
  return shards.map(({ files }) => files.sort());
}

/** Lists the sorted production TypeScript source files belonging to a base area on disk. */
export function baseAreaSources(
  { dir, without }: Pick<ShardedArea, "dir" | "without">,
  root = ROOT,
): string[] {
  return fs
    .globSync(`${dir}/**/*.ts`, { cwd: root })
    .map((file) => file.split("\\").join("/"))
    .filter(
      (file) =>
        isProductionSource(file, "stryker") &&
        !(without ?? []).some((excluded) => file.startsWith(`${excluded}/`)),
    )
    .sort();
}

const repoShards = new Map<string, readonly (readonly string[])[]>();

/** Computes all file shards for one sharded TypeScript area prefix. */
export function strykerShardsFor(prefix: string, root = ROOT): string[][] {
  if (!Object.hasOwn(STRYKER_SHARDS, prefix)) {
    throw new Error(`unknown sharded area ${prefix}`);
  }
  const spec = STRYKER_SHARDS[prefix]!;
  if (root !== ROOT) {
    return balanceFileShards(baseAreaSources(spec, root), spec.shards, root);
  }
  let cached = repoShards.get(prefix);
  if (!cached) {
    cached = balanceFileShards(baseAreaSources(spec, ROOT), spec.shards, ROOT);
    repoShards.set(prefix, cached);
  }
  return cached.map((files) => [...files]);
}

/** Returns the sorted production source files assigned to one sharded TypeScript target. */
export function strykerShardFiles(target: string, root = ROOT): string[] {
  const parsed = parseStrykerShard(target);
  if (!parsed) throw new Error(`unknown sharded area ${target}`);
  const files = strykerShardsFor(parsed.prefix, root)[parsed.index]!;
  if (files.length === 0) throw new Error(`${target} has no files`);
  return files;
}

/** Returns the sharded TypeScript target that owns `file`, or undefined if `file` is not in any sharded area. */
export function strykerShardArea(
  file: string,
  root = ROOT,
): string | undefined {
  const prefix = file.startsWith(`${CONFORMANCE}/`)
    ? "conformance"
    : file.startsWith(`${RELEASE}/`)
      ? "release-rest"
      : "tools-rest";
  const index = strykerShardsFor(prefix, root).findIndex((files) =>
    files.includes(file),
  );
  return index >= 0 ? `${prefix}-${index + 1}` : undefined;
}
