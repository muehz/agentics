#!/usr/bin/env node

import assert from "node:assert/strict";
import { once } from "node:events";
import { globSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { run as runTests } from "node:test";
import * as testReporters from "node:test/reporters";
import timings from "./ci-test-timing.ts";
import { orderLongTailFirst } from "./node-test.ts";

const plans = {
  "windows-tools": { workspace: ".github/tools", count: 3 },
  "coverage-tools": { workspace: ".github/tools", count: 1 },
} as const;

type Plan = keyof typeof plans;

function shardFor(plan: Plan, file: string): number {
  if (plan === "coverage-tools") return 1;
  const area = file.split("/")[1];
  if (area === "scripts") return 1;
  if (area === "conformance" || area === "boundaries") return 2;
  return 3;
}

function isExcluded(file: string): boolean {
  return file.replaceAll("\\", "/").startsWith("src/evals/");
}

export function partitionTests(plan: Plan, files: string[]): string[][] {
  const shards: string[][] = Array.from(
    { length: plans[plan].count },
    () => [],
  );
  const eligible = files
    .map((name) => name.replaceAll("\\", "/"))
    .filter((file) => !isExcluded(file))
    .sort();
  for (const file of eligible) {
    shards[shardFor(plan, file) - 1]!.push(file);
  }
  assert(
    shards.every((shard) => shard.length > 0),
    `${plan}: empty test shard`,
  );
  assert.equal(
    new Set(shards.flat()).size,
    eligible.length,
    `${plan}: duplicate test file`,
  );
  return shards;
}

async function main(args: string[]): Promise<number> {
  const [plan, shard, workers] = args;
  assert(plan && Object.hasOwn(plans, plan), "unknown CI test plan");
  const selected = plan as Plan;
  const { workspace, count } = plans[selected];
  assert(
    shard && /^[1-4]$/.test(shard) && Number(shard) <= count,
    "invalid CI test shard",
  );
  const coverage = selected.startsWith("coverage-");
  assert(
    args.length === 3 &&
      (coverage ? workers === "1" : workers === "2" || workers === "4"),
    "invalid CI test concurrency",
  );

  const files = orderLongTailFirst(
    partitionTests(
      selected,
      globSync("src/**/*.test.ts", { cwd: workspace }).filter(
        (file) => !isExcluded(file),
      ),
    )[Number(shard) - 1]!,
  );
  console.log(
    `Test plan ${selected}, shard ${shard}/${count}, ${files.length} files, concurrency ${workers}`,
  );
  if (coverage) {
    mkdirSync(path.join(workspace, "coverage"), { recursive: true });
  }

  // Use node:test run() directly from workspace so long-tail-first file order
  // is preserved (`node --test` CLI sorts positional arguments alphabetically)
  // and ci-test-timing's path.relative(process.cwd(), file) matches event names.
  const previousCwd = process.cwd();
  process.chdir(workspace);
  try {
    const stream = runTests({
      files: files.map((file) => path.normalize(file)),
      concurrency: Number(workers),
      coverage,
      coverageExcludeGlobs: coverage
        ? ["**/*.test.ts", "**/testing/**"]
        : undefined,
    });
    const taps: PassThrough[] = [];
    const consumers: Promise<void>[] = [];
    const addConsumer = (
      reporter: Parameters<PassThrough["compose"]>[0],
      onChunk: (chunk: string | Uint8Array) => void | Promise<void>,
    ) => {
      const tap = new PassThrough({ objectMode: true });
      taps.push(tap);
      const composed = tap.compose(reporter);
      consumers.push(
        (async () => {
          for await (const chunk of composed) {
            await onChunk(chunk as string | Uint8Array);
          }
        })(),
      );
    };
    const writeStream = async (
      dest: NodeJS.WriteStream,
      chunk: string | Uint8Array,
    ) => {
      if (!dest.write(chunk)) await once(dest, "drain");
    };
    addConsumer(new testReporters.spec(), (chunk) =>
      writeStream(process.stdout, chunk),
    );
    addConsumer(timings, (chunk) => writeStream(process.stderr, chunk));
    const lcovChunks: string[] = [];
    if (coverage) {
      addConsumer(new testReporters.lcov(), (chunk) => {
        lcovChunks.push(String(chunk));
      });
    }
    let failed = false;
    stream.on("data", (event: { type?: string; data?: { todo?: unknown } }) => {
      if (event.type === "test:fail" && !event.data?.todo) failed = true;
      for (const tap of taps) tap.write(event);
    });
    stream.on("error", (error: Error) => {
      failed = true;
      console.error(error.message);
      for (const tap of taps) tap.end();
    });
    stream.on("end", () => {
      for (const tap of taps) tap.end();
    });
    await Promise.all(consumers);
    if (coverage && lcovChunks.length > 0) {
      writeFileSync("coverage/lcov.info", lcovChunks.join(""));
    }
    return failed ? 1 : 0;
  } finally {
    process.chdir(previousCwd);
  }
}

if (import.meta.main) {
  void main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error);
      process.exitCode = 1;
    },
  );
}
