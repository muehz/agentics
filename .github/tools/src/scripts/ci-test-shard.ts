#!/usr/bin/env node

import assert from "node:assert/strict";
import { globSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { run as runTests } from "node:test";
import * as testReporters from "node:test/reporters";
import timings from "./ci-test-timing.ts";
import {
  fanOutTestStream,
  orderLongTailFirst,
  selectShard,
  writeStream,
  type ReporterTarget,
} from "./node-test.ts";

const WORKSPACE = ".github/tools";

// The shard count of each plan. A workflow matrix that passes a shard number must cover exactly these.
const plans = {
  tools: 3,
  "coverage-tools": 4,
} as const;

type Plan = keyof typeof plans;

function isExcluded(file: string): boolean {
  return file.replaceAll("\\", "/").startsWith("src/evals/");
}

// Deals the files out in long-tail-first order, so the slowest ones land on different shards.
export function partitionTests(plan: Plan, files: string[]): string[][] {
  const eligible = files
    .map((name) => name.replaceAll("\\", "/"))
    .filter((file) => !isExcluded(file))
    .sort();
  const ordered = orderLongTailFirst(eligible);
  const total = plans[plan];
  const shards = Array.from({ length: total }, (_, index) =>
    selectShard(ordered, { index: index + 1, total }),
  );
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
  const count = plans[selected];
  const workspace = WORKSPACE;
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

  const files = partitionTests(
    selected,
    globSync("src/**/*.test.ts", { cwd: workspace }),
  )[Number(shard) - 1]!;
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
    const targets: ReporterTarget[] = [
      {
        reporter: new testReporters.spec(),
        onChunk: (chunk) => writeStream(process.stdout, chunk),
      },
      {
        reporter: timings,
        onChunk: (chunk) => writeStream(process.stderr, chunk),
      },
    ];
    const lcovChunks: string[] = [];
    if (coverage) {
      targets.push({
        reporter: new testReporters.lcov(),
        onChunk: (chunk) => {
          lcovChunks.push(String(chunk));
        },
      });
    }
    const failed = await fanOutTestStream(stream, targets);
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
