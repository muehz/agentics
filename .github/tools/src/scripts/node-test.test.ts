import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { Readable } from "node:stream";
import test from "node:test";
import * as testReporters from "node:test/reporters";
import { fileURLToPath } from "node:url";
import {
  concurrency,
  expandPatterns,
  extraFlags,
  fanOutTestStream,
  isProcessHeavyTest,
  orderLongTailFirst,
  parseShard,
  partitionTestFiles,
  processConcurrency,
  selectShard,
} from "./node-test.ts";

function cleanLauncherEnv(
  overrides: Record<string, string> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.AGX_TEST_CONCURRENCY;
  // Fixture runs must not append to the summary of the CI job running this suite.
  delete env.GITHUB_STEP_SUMMARY;
  delete env.RUNNER_OS;
  for (const key of Object.keys(env)) {
    if (key.startsWith("AGENTICS_TEST_")) delete env[key];
  }
  return { ...env, ...overrides };
}

test("timeout and reporter overrides become node --test flags", () => {
  assert.deepEqual(extraFlags({}), []);
  assert.deepEqual(
    extraFlags({ AGENTICS_TEST_TIMEOUT: "", AGENTICS_TEST_REPORTER: "" }),
    [],
  );
  assert.deepEqual(
    extraFlags({
      AGENTICS_TEST_TIMEOUT: "60000",
      AGENTICS_TEST_REPORTER: "tap",
    }),
    ["--test-timeout=60000", "--test-reporter=tap"],
  );
});

test("invalid timeout and reporter overrides are rejected", () => {
  for (const value of ["0", "-1", "1.5", "abc", "1e3"])
    assert.throws(
      () => extraFlags({ AGENTICS_TEST_TIMEOUT: value }),
      /AGENTICS_TEST_TIMEOUT must be a positive safe integer/,
    );
  for (const value of ["TAP", "./custom.mjs", "spec,tap"])
    assert.throws(
      () => extraFlags({ AGENTICS_TEST_REPORTER: value }),
      /AGENTICS_TEST_REPORTER must be one of/,
    );
});

test("a two-CPU runner still runs four test files at once", () => {
  assert.equal(concurrency(1), 4);
  assert.equal(concurrency(2), 4);
  assert.equal(concurrency(5), 4);
});

test("a larger machine keeps Node's default of one fewer than its CPUs", () => {
  assert.equal(concurrency(6), 5);
  assert.equal(concurrency(24), 23);
});

test("an explicit concurrency limit can run fewer than four files", () => {
  assert.equal(concurrency(24, "2"), 2);
  assert.equal(concurrency(24, "1"), 1);
});

test("invalid concurrency limits are rejected", () => {
  for (const value of ["", "0", "-1", "1.5", "two", "9007199254740992"])
    assert.throws(() => concurrency(24, value), /positive safe integer/);
});

test("the launcher honors a serial limit across real test files and prefers AGX_TEST_CONCURRENCY over AGENTICS_TEST_CONCURRENCY", (t) => {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), "agentics-test-concurrency-"),
  );
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const events = path.join(dir, "events.txt");
  const files = ["a", "b"].map((name) => {
    const file = path.join(dir, `${name}.test.cjs`);
    fs.writeFileSync(
      file,
      `const fs = require('node:fs');
const test = require('node:test');
test('${name}', async () => {
  fs.appendFileSync(${JSON.stringify(events)}, '${name}:start\\n');
  await new Promise(resolve => setTimeout(resolve, 200));
  fs.appendFileSync(${JSON.stringify(events)}, '${name}:end\\n');
});
`,
    );
    return file;
  });
  for (const overrides of [
    { AGX_TEST_CONCURRENCY: "1" },
    { AGENTICS_TEST_CONCURRENCY: "1" },
    { AGX_TEST_CONCURRENCY: "1", AGENTICS_TEST_CONCURRENCY: "4" },
  ] as Record<string, string>[]) {
    fs.rmSync(events, { force: true });
    const result = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "node-test.ts"), ...files],
      {
        env: cleanLauncherEnv(overrides),
        encoding: "utf8",
        timeout: 15000,
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const rows = fs.readFileSync(events, "utf8").trim().split("\n");
    let running = 0;
    let peak = 0;
    for (const row of rows) {
      running += row.endsWith(":start") ? 1 : -1;
      peak = Math.max(peak, running);
    }
    assert.equal(rows.length, 4);
    assert.equal(running, 0);
    assert.equal(peak, 1, `test files overlapped: ${rows.join(", ")}`);
  }
});

test("the tools and evals test scripts run through the unified launcher", () => {
  const toolsPkg = JSON.parse(
    fs.readFileSync(
      path.join(import.meta.dirname, "../../../../.github/tools/package.json"),
      "utf8",
    ),
  );
  assert.equal(
    toolsPkg.scripts.test,
    'node src/scripts/node-test.ts "src/boundaries/**/*.test.ts" "src/conformance/**/*.test.ts" "src/coverage/**/*.test.ts" "src/entrypoint/**/*.test.ts" "src/plugin/**/*.test.ts" "src/release/**/*.test.ts" "src/scripts/**/*.test.ts" "src/skill-examples/**/*.test.ts"',
  );
  assert.equal(
    toolsPkg.scripts["test:evals"],
    'node src/evals/scripts/check-tracked-javascript.ts src/evals && node src/scripts/node-test.ts "src/evals/**/*.test.ts"',
  );
  const rootPkg = JSON.parse(
    fs.readFileSync(
      path.join(import.meta.dirname, "../../../../package.json"),
      "utf8",
    ),
  );
  assert.equal(
    rootPkg.scripts["test:evals"],
    "npm --prefix .github/tools run test:evals",
  );
});

test("importing the launcher from evaluated code does not run it", () => {
  const script = path.join(import.meta.dirname, "node-test.ts");
  const source = `
    import { pathToFileURL } from "node:url";
    const launcher = await import(pathToFileURL(process.argv[1]).href);
    console.log(launcher.concurrency(2));
  `;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", source, script, "missing.test.ts"],
    { encoding: "utf8", timeout: 10_000, env: cleanLauncherEnv() },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "4");
});

test("the launcher discovers tests by glob and propagates child exits", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentics-node-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const script = path.join(import.meta.dirname, "node-test.ts");
  const fixtureDir = path.join(root, "src", "nested");
  fs.mkdirSync(fixtureDir, { recursive: true });
  const fixture = path.join(fixtureDir, "fixture.test.ts");
  // The subprocess is a new test runner, not a child file of this runner.
  const env = cleanLauncherEnv();
  for (const fail of [false, true]) {
    fs.writeFileSync(
      fixture,
      `import test from 'node:test'; test('nested fixture ran', () => { ${fail ? "throw new Error('expected failure');" : ""} });\n`,
    );
    const result = spawnSync(process.execPath, [script, "src/**/*.test.ts"], {
      cwd: root,
      encoding: "utf8",
      timeout: 10_000,
      env,
    });
    assert.ifError(result.error);
    assert.equal(result.status, fail ? 1 : 0, result.stdout + result.stderr);
    assert.match(result.stdout, /nested fixture ran/);
  }
});

test("processConcurrency caps Windows heavy suites while respecting overrides", () => {
  assert.equal(processConcurrency(2, "win32", 4), 2);
  assert.equal(processConcurrency(4, "win32", 4), 2);
  assert.equal(processConcurrency(12, "win32", 11), 6);
  assert.equal(processConcurrency(24, "win32", 23), 8);
  assert.equal(processConcurrency(2, "linux", 4), 4);
  assert.equal(processConcurrency(24, "linux", 23), 8);
  assert.equal(processConcurrency(24, "win32", 23, "3"), 3);
  assert.equal(processConcurrency(24, "win32", 2, undefined, "2"), 2);
  for (const value of ["0", "-1", "1.5", "abc"]) {
    assert.throws(
      () => processConcurrency(24, "win32", 23, value),
      /AGENTICS_TEST_PROCESS_CONCURRENCY must be a positive safe integer/,
    );
  }
});

test("isProcessHeavyTest and partitionTestFiles isolate evals process suites and front-load long tails", () => {
  assert.equal(isProcessHeavyTest("src/evals/process/windows.test.ts"), true);
  assert.equal(
    isProcessHeavyTest(
      "src\\evals\\compare\\progress\\verbs-run-cycle.test.ts",
    ),
    true,
  );
  assert.equal(isProcessHeavyTest("src/evals/cli/verbs/run.test.ts"), true);
  assert.equal(
    isProcessHeavyTest("src/evals/storage/posix-root.test.ts"),
    true,
  );
  assert.equal(
    isProcessHeavyTest("src/evals/workspace/integration.test.ts"),
    true,
  );
  assert.equal(isProcessHeavyTest("src/evals/bank/subject.test.ts"), false);
  assert.equal(
    isProcessHeavyTest("src/evals/results/scorecard.test.ts"),
    false,
  );
  assert.equal(isProcessHeavyTest("src/evals/run/run.test.ts"), false);
  assert.equal(isProcessHeavyTest("src/process/windows.test.ts"), false);
  assert.equal(isProcessHeavyTest("src/scripts/node-test.test.ts"), false);

  const { fast, heavy } = partitionTestFiles([
    "src/evals/results/scorecard.test.ts",
    "src/evals/run/run.test.ts",
    "src/evals/cli/verbs/check.test.ts",
    "src/evals/storage/posix-root.test.ts",
    "src/evals/compare/progress/verbs-dispatch-queue.test.ts",
  ]);
  assert.deepEqual(fast, [
    "src/evals/run/run.test.ts",
    "src/evals/results/scorecard.test.ts",
  ]);
  assert.deepEqual(heavy, [
    "src/evals/storage/posix-root.test.ts",
    "src/evals/compare/progress/verbs-dispatch-queue.test.ts",
    "src/evals/cli/verbs/check.test.ts",
  ]);
});

test("partitionTestFiles and orderLongTailFirst front-load heavy tools suites without marking them process-heavy", () => {
  const toolsSuites = [
    "src/boundaries/rules.test.ts",
    "src/conformance/domains/skills/index.test.ts",
    "src/entrypoint/stage.test.ts",
    "src/release/commands/bundle.test.ts",
    "src/scripts/analysis-tools.test.ts",
    "src/scripts/node-test.test.ts",
    "src/scripts/setup-worktree.test.ts",
  ];
  for (const file of toolsSuites) {
    assert.equal(isProcessHeavyTest(file), false, file);
  }
  const { fast, heavy } = partitionTestFiles(toolsSuites);
  assert.deepEqual(heavy, []);
  const expected = [
    "src/entrypoint/stage.test.ts",
    "src/scripts/setup-worktree.test.ts",
    "src/scripts/analysis-tools.test.ts",
    "src/release/commands/bundle.test.ts",
    "src/conformance/domains/skills/index.test.ts",
    "src/boundaries/rules.test.ts",
    "src/scripts/node-test.test.ts",
  ];
  assert.deepEqual(fast, expected);
  assert.deepEqual(orderLongTailFirst([...toolsSuites].reverse()), expected);
});

test("the launcher executes long-tail files ahead of alphabetically earlier files", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentics-longtail-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const orderFile = path.join(root, "order.txt");
  const scriptsDir = path.join(root, "src", "scripts");
  fs.mkdirSync(scriptsDir, { recursive: true });
  for (const name of ["aaa.test.ts", "setup-worktree.test.ts"]) {
    fs.writeFileSync(
      path.join(scriptsDir, name),
      `import fs from "node:fs";
import test from "node:test";
test(${JSON.stringify(name)}, () => {
  fs.appendFileSync(${JSON.stringify(orderFile)}, ${JSON.stringify(name + "\n")});
});
`,
    );
  }
  const result = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "node-test.ts"), "src/**/*.test.ts"],
    {
      cwd: root,
      encoding: "utf8",
      timeout: 15_000,
      env: cleanLauncherEnv({ AGX_TEST_CONCURRENCY: "1" }),
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(fs.readFileSync(orderFile, "utf8").trim().split("\n"), [
    "setup-worktree.test.ts",
    "aaa.test.ts",
  ]);
});

test("extraFlags enables profile reporter on stderr when AGENTICS_TEST_PROFILE=1", () => {
  const flags = extraFlags({ AGENTICS_TEST_PROFILE: "1" });
  assert.equal(flags[0], "--test-reporter=spec");
  assert.equal(flags[1], "--test-reporter-destination=stdout");
  assert.match(flags[2] ?? "", /src\/evals\/scripts\/profile-reporter\.ts$/);
  const reporterUrl = (flags[2] ?? "").replace(/^--test-reporter=/, "");
  assert.equal(fs.existsSync(fileURLToPath(reporterUrl)), true);
  assert.equal(flags[3], "--test-reporter-destination=stderr");

  const withTap = extraFlags({
    AGENTICS_TEST_REPORTER: "tap",
    AGENTICS_TEST_PROFILE: "1",
  });
  assert.equal(withTap[0], "--test-reporter=tap");
  assert.equal(withTap[1], "--test-reporter-destination=stdout");
});

test("expandPatterns resolves globs deterministically and keeps literal paths", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentics-expand-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "b.test.ts"), "");
  fs.writeFileSync(path.join(root, "a.test.ts"), "");
  assert.deepEqual(expandPatterns(["*.test.ts", "literal.test.ts"], root), [
    "a.test.ts",
    "b.test.ts",
    "literal.test.ts",
  ]);
});

test("four eval shards each take one part of the split campaign selection suite", () => {
  const tools = fileURLToPath(new URL("../..", import.meta.url));
  const files = fs
    .globSync("src/evals/**/*.test.ts", { cwd: tools })
    .map((file) => file.replaceAll("\\", "/"));
  const { fast } = partitionTestFiles(files, tools);
  for (const index of [1, 2, 3, 4]) {
    const parts = selectShard(fast, { index, total: 4 }).filter((file) =>
      file.startsWith("src/evals/report/coverage-selection-"),
    );
    assert.equal(parts.length, 1, `shard ${index}: ${parts.join(", ")}`);
  }
});

test("parseShard validates shard specs and selectShard partitions every file exactly once", () => {
  assert.equal(parseShard(undefined), undefined);
  assert.equal(parseShard(""), undefined);
  assert.deepEqual(parseShard("1/3"), { index: 1, total: 3 });
  assert.deepEqual(parseShard("3/3"), { index: 3, total: 3 });
  for (const invalid of ["0/3", "4/3", "1/0", "abc", "1/2/3", "-1/3"]) {
    assert.throws(() => parseShard(invalid), /AGENTICS_TEST_SHARD/);
  }
  const files = ["a", "b", "c", "d", "e", "f", "g"];
  const s1 = selectShard(files, { index: 1, total: 3 });
  const s2 = selectShard(files, { index: 2, total: 3 });
  const s3 = selectShard(files, { index: 3, total: 3 });
  assert.deepEqual(s1, ["a", "d", "g"]);
  assert.deepEqual(s2, ["b", "e"]);
  assert.deepEqual(s3, ["c", "f"]);
  assert.deepEqual([...s1, ...s2, ...s3].sort(), [...files].sort());
});

test("src/evals/scripts suites only execute on shard 1 when sharded", (t) => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "agentics-scripts-shard-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scriptsDir = path.join(root, "src", "evals", "scripts");
  fs.mkdirSync(scriptsDir, { recursive: true });
  fs.writeFileSync(
    path.join(scriptsDir, "check.test.ts"),
    "import test from 'node:test'; test('evals script ran', () => {});\n",
  );
  const launcher = path.join(import.meta.dirname, "node-test.ts");
  const shard2 = spawnSync(
    process.execPath,
    [launcher, "src/evals/scripts/**/*.test.ts"],
    {
      cwd: root,
      encoding: "utf8",
      timeout: 10_000,
      env: cleanLauncherEnv({ AGENTICS_TEST_SHARD: "2/3" }),
    },
  );
  assert.ifError(shard2.error);
  assert.equal(shard2.status, 0, shard2.stdout + shard2.stderr);
  assert.match(shard2.stderr, /skipping scripts suite/);
  assert.doesNotMatch(shard2.stdout, /evals script ran/);

  const shard1 = spawnSync(
    process.execPath,
    [launcher, "src/evals/scripts/**/*.test.ts"],
    {
      cwd: root,
      encoding: "utf8",
      timeout: 10_000,
      env: cleanLauncherEnv({ AGENTICS_TEST_SHARD: "1/3" }),
    },
  );
  assert.ifError(shard1.error);
  assert.equal(shard1.status, 0, shard1.stdout + shard1.stderr);
  assert.match(shard1.stdout, /evals script ran/);
});

test("summary flags keep a visible reporter and add one destination per reporter", () => {
  const reporterFlag =
    /^--test-reporter=file:.*\/src\/evals\/scripts\/summary-reporter\.ts$/;

  const alone = extraFlags({}, "group.json");
  assert.deepEqual(alone.slice(0, 2), [
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
  ]);
  assert.match(alone[2] ?? "", reporterFlag);
  assert.deepEqual(alone.slice(3), ["--test-reporter-destination=group.json"]);

  const all = extraFlags(
    { AGENTICS_TEST_REPORTER: "tap", AGENTICS_TEST_PROFILE: "1" },
    "group.json",
  );
  assert.equal(all.length, 6);
  assert.deepEqual(all.slice(0, 2), [
    "--test-reporter=tap",
    "--test-reporter-destination=stdout",
  ]);
  assert.match(all[2] ?? "", /profile-reporter\.ts$/);
  assert.equal(all[3], "--test-reporter-destination=stderr");
  assert.match(all[4] ?? "", reporterFlag);
  assert.equal(all[5], "--test-reporter-destination=group.json");
});

test("without a summary destination the flags are the ones used before summaries existed", () => {
  const env: NodeJS.ProcessEnv = { GITHUB_STEP_SUMMARY: "job-summary.md" };
  assert.deepEqual(extraFlags(env), []);
  assert.deepEqual(extraFlags({ ...env, AGENTICS_TEST_REPORTER: "tap" }), [
    "--test-reporter=tap",
  ]);
  const profiled = extraFlags({ ...env, AGENTICS_TEST_PROFILE: "1" });
  assert.equal(profiled.length, 4);
  assert.ok(!profiled.some((flag) => flag.includes("summary-reporter")));
});

/** Lays out fixture test files under a fresh root and runs the launcher over them. */
function launchFixture(
  t: test.TestContext,
  files: Record<string, string>,
  env: (root: string) => Record<string, string>,
) {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentics-summary-launch-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, source] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), source);
  }
  const result = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "node-test.ts"), "src/**/*.test.ts"],
    {
      cwd: root,
      encoding: "utf8",
      timeout: 60_000,
      env: cleanLauncherEnv(env(root)),
    },
  );
  assert.ifError(result.error);
  const read = (name: string) => fs.readFileSync(path.join(root, name), "utf8");
  return { root, result, read };
}

// Only the second path matches a process-heavy pattern, so the two fixtures land in different groups.
const FAST_FIXTURE = "src/plain.test.ts";
const HEAVY_FIXTURE = "src/evals/process/fixture.test.ts";

test("one summary covers both groups and is appended to the job summary", (t) => {
  const { result, read } = launchFixture(
    t,
    {
      [FAST_FIXTURE]: `import test from 'node:test';
test('fast pass', () => {});
test('fast skip', { skip: 'needs a different host' }, () => {});
`,
      [HEAVY_FIXTURE]: `import test from 'node:test';
test('heavy pass one', () => {});
test('heavy pass two', () => {});
test('heavy skip', { skip: 'needs a different host' }, () => {});
`,
      "job-summary.md": "earlier step\n",
    },
    (root) => ({
      AGENTICS_TEST_SUMMARY: "out/summary.json",
      GITHUB_STEP_SUMMARY: path.join(root, "job-summary.md"),
      RUNNER_OS: "FixtureOS",
    }),
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /fast pass/);
  assert.match(result.stdout, /heavy pass one/);
  assert.deepEqual(JSON.parse(read("out/summary.json")), {
    schemaVersion: 1,
    platform: process.platform,
    ok: true,
    exitCode: 0,
    shard: null,
    groups: [
      { name: "fast", files: 1, exitCode: 0, reported: true },
      { name: "heavy", files: 1, exitCode: 0, reported: true },
    ],
    executed: 3,
    passed: 3,
    failed: 0,
    skipped: 2,
    todo: 0,
    skipReasons: { "needs a different host": 2 },
    files: {
      [HEAVY_FIXTURE]: { passed: 2, failed: 0, skipped: 1 },
      [FAST_FIXTURE]: { passed: 1, failed: 0, skipped: 1 },
    },
  });
  const markdown = read("job-summary.md");
  assert.match(markdown, /^earlier step\n/);
  assert.match(markdown, /FixtureOS/);
  assert.match(markdown, /\| 3 \| 3 \| 0 \| 2 \| 0 \|/);
  assert.match(markdown, /needs a different host \| 2 \|/);
  assert.match(markdown, /src\/plain\.test\.ts/);
});

test("a failing first group still writes the summary and records the failure", (t) => {
  const { result, read } = launchFixture(
    t,
    {
      [FAST_FIXTURE]: `import test from 'node:test';
test('fast fail', () => { throw new Error('expected failure'); });
`,
      [HEAVY_FIXTURE]: `import test from 'node:test';
test('heavy never runs', () => {});
`,
    },
    () => ({ AGENTICS_TEST_SUMMARY: "summary.json" }),
  );
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /heavy never runs/);
  const summary = JSON.parse(read("summary.json"));
  assert.equal(summary.ok, false);
  assert.equal(summary.exitCode, 1);
  assert.equal(summary.failed, 1);
  assert.deepEqual(summary.groups, [
    { name: "fast", files: 1, exitCode: 1, reported: true },
    { name: "heavy", files: 1, exitCode: null, reported: false },
  ]);
  assert.deepEqual(Object.keys(summary.files), [FAST_FIXTURE]);
});

test("the summary reporter runs beside the tap and profile reporters", (t) => {
  const { result, read } = launchFixture(
    t,
    {
      [FAST_FIXTURE]: `import test from 'node:test';
test('combined pass', () => {
  if (process.env.AGENTICS_TEST_SUMMARY !== undefined)
    throw new Error('AGENTICS_TEST_SUMMARY leaked into a test process');
  if (process.env.AGENTICS_TEST_PROFILE !== undefined)
    throw new Error('AGENTICS_TEST_PROFILE leaked into a test process');
});
`,
    },
    () => ({
      AGENTICS_TEST_SUMMARY: "summary.json",
      AGENTICS_TEST_REPORTER: "tap",
      AGENTICS_TEST_PROFILE: "1",
    }),
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^TAP version 13/);
  assert.match(result.stdout, /ok 1 - combined pass/);
  assert.match(result.stderr, /\[test-profile\] 1 files/);
  assert.equal(JSON.parse(read("summary.json")).passed, 1);
});

test("a shard with no assigned files writes a zero-count summary", (t) => {
  const { result, read } = launchFixture(
    t,
    {
      [FAST_FIXTURE]: `import test from 'node:test';
test('belongs to another shard', () => {});
`,
      "summary.json": "left over from an earlier run",
    },
    () => ({
      AGENTICS_TEST_SUMMARY: "summary.json",
      AGENTICS_TEST_SHARD: "3/3",
    }),
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(JSON.parse(read("summary.json")), {
    schemaVersion: 1,
    platform: process.platform,
    ok: true,
    exitCode: 0,
    shard: "3/3",
    groups: [],
    executed: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    todo: 0,
    skipReasons: {},
    files: {},
  });
});

test("GITHUB_STEP_SUMMARY alone leaves the job summary untouched", (t) => {
  const { result, read } = launchFixture(
    t,
    {
      [FAST_FIXTURE]: `import test from 'node:test';
test('plain pass', () => {});
`,
      "job-summary.md": "untouched\n",
    },
    (root) => ({ GITHUB_STEP_SUMMARY: path.join(root, "job-summary.md") }),
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(read("job-summary.md"), "untouched\n");
});

test("coverage flags add an lcov reporter for one group beside a visible reporter", () => {
  const coverage = [
    "--experimental-test-coverage",
    "--test-coverage-include=src/**",
  ];
  assert.deepEqual(extraFlags({}, undefined, "fast.lcov"), [
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    ...coverage,
    "--test-reporter=lcov",
    "--test-reporter-destination=fast.lcov",
  ]);
  const withSummary = extraFlags(
    { AGENTICS_TEST_REPORTER: "tap" },
    "group.json",
    "heavy.lcov",
  );
  assert.deepEqual(withSummary.slice(0, 2), [
    "--test-reporter=tap",
    "--test-reporter-destination=stdout",
  ]);
  assert.match(withSummary[2] ?? "", /summary-reporter\.ts$/);
  assert.deepEqual(withSummary.slice(3), [
    "--test-reporter-destination=group.json",
    ...coverage,
    "--test-reporter=lcov",
    "--test-reporter-destination=heavy.lcov",
  ]);
});

test("each group writes its own lcov report of the sources under src", (t) => {
  const { root, result, read } = launchFixture(
    t,
    {
      "src/shared.ts": `export function pick(value: number) {
  if (value > 1) return "many";
  return "one";
}
`,
      "outside.ts": "export const outside = 1;\n",
      [FAST_FIXTURE]: `import test from 'node:test';
import { pick } from './shared.ts';
import '../outside.ts';
test('fast pass', () => {
  pick(2);
  if (process.env.AGENTICS_TEST_COVERAGE !== undefined)
    throw new Error('the coverage directory leaked into a test process');
});
`,
      [HEAVY_FIXTURE]: `import test from 'node:test';
import { pick } from '../../shared.ts';
test('heavy pass', async () => {
  pick(2);
  const again = await import(new URL('../../shared.ts?again', import.meta.url).href);
  again.pick(0);
});
`,
    },
    // A CI coverage job runs this suite under coverage, so the launcher inherits
    // the outer run's directory. Setting one here covers that without the job.
    (root) => ({
      AGENTICS_TEST_COVERAGE: "out/coverage",
      NODE_V8_COVERAGE: path.join(root, "outer-v8"),
    }),
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /fast pass/);
  assert.deepEqual(fs.readdirSync(path.join(root, "out/coverage")).sort(), [
    "fast.lcov",
    "heavy.lcov",
  ]);
  const sources = (name: string) =>
    (read(`out/coverage/${name}`).match(/^SF:.*$/gm) ?? []).map((line) =>
      line.replaceAll("\\", "/"),
    );
  // A file outside src is left out, and a module loaded twice is one record.
  assert.deepEqual(sources("fast.lcov"), ["SF:src/shared.ts"]);
  assert.deepEqual(sources("heavy.lcov"), ["SF:src/shared.ts"]);
  assert.match(read("out/coverage/fast.lcov"), /^DA:3,0$/m);
  assert.match(read("out/coverage/heavy.lcov"), /^DA:3,1$/m);
});

test("a failing first group leaves no report from an earlier run for the group that did not run", (t) => {
  const { root, result, read } = launchFixture(
    t,
    {
      [FAST_FIXTURE]: `import test from 'node:test';
test('fast fail', () => { throw new Error('expected failure'); });
`,
      [HEAVY_FIXTURE]: `import test from 'node:test';
test('heavy never runs', () => {});
`,
      "coverage/fast.lcov": "left over from an earlier run",
      "coverage/heavy.lcov": "left over from an earlier run",
      "coverage/unrelated.txt": "kept",
    },
    () => ({ AGENTICS_TEST_COVERAGE: "coverage" }),
  );
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(fs.existsSync(path.join(root, "coverage/heavy.lcov")), false);
  assert.equal(read("coverage/unrelated.txt"), "kept");
  const fast = path.join(root, "coverage/fast.lcov");
  if (fs.existsSync(fast))
    assert.doesNotMatch(fs.readFileSync(fast, "utf8"), /earlier run/);
});

test("without AGENTICS_TEST_COVERAGE a test process gets no coverage flags", (t) => {
  const { root, result, read } = launchFixture(
    t,
    {
      [FAST_FIXTURE]: `import fs from 'node:fs';
import test from 'node:test';
test('plain pass', () => {
  fs.writeFileSync('argv.json', JSON.stringify(process.execArgv));
});
`,
    },
    () => ({ AGENTICS_TEST_COVERAGE: "" }),
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  // node always hands its test processes the threshold defaults, so only the
  // flags that switch coverage on are meaningful here.
  assert.doesNotMatch(
    read("argv.json"),
    /experimental-test-coverage|test-coverage-include|lcov/,
  );
  assert.deepEqual(fs.readdirSync(root).sort(), ["argv.json", "src"]);
  assert.doesNotMatch(result.stdout, /coverage report/);
});

test("fanOutTestStream applies backpressure when a reporter stalls and delivers all events once drained", async () => {
  const TOTAL = 2000;
  const bigName = "x".repeat(200);
  let produced = 0;
  const src = new Readable({
    objectMode: true,
    highWaterMark: 4,
    read() {
      if (produced >= TOTAL) {
        this.push(null);
        return;
      }
      produced += 1;
      this.push({
        type: "test:pass",
        data: {
          name: `${bigName}-${produced}`,
          nesting: 0,
          testNumber: produced,
          details: { duration_ms: 1 },
        },
      });
    },
  });

  let producedDuringStall = -1;
  let stalledChunks = 0;
  let fastChunks = 0;
  const failed = await fanOutTestStream(src, [
    {
      reporter: new testReporters.spec(),
      highWaterMark: 4,
      onChunk: async () => {
        stalledChunks += 1;
        if (stalledChunks === 1) {
          await new Promise((resolve) => setTimeout(resolve, 60));
          producedDuringStall = produced;
        }
      },
    },
    {
      reporter: testReporters.tap,
      highWaterMark: 4,
      onChunk: () => {
        fastChunks += 1;
      },
    },
  ]);

  assert.equal(failed, false);
  assert.equal(produced, TOTAL);
  assert.ok(
    producedDuringStall > 0 && producedDuringStall < TOTAL,
    `expected backpressure to pause production while stalled, got ${producedDuringStall}/${TOTAL}`,
  );
  assert.equal(stalledChunks, TOTAL);
  assert.ok(fastChunks >= TOTAL);
});

test("fanOutTestStream tracks non-todo failures, handles stream errors cleanly, and propagates consumer rejections without deadlocking", async () => {
  // Non-todo failure sets failed=true; todo failure stays false.
  for (const [todo, wantFailed] of [
    [false, true],
    [true, false],
  ] as const) {
    const events = [
      {
        type: "test:fail",
        data: {
          name: "case",
          nesting: 0,
          testNumber: 1,
          todo,
          details: { duration_ms: 1, error: new Error("boom") },
        },
      },
    ];
    let idx = 0;
    const src = new Readable({
      objectMode: true,
      read() {
        this.push(idx < events.length ? events[idx++]! : null);
      },
    });
    const failed = await fanOutTestStream(src, [
      { reporter: testReporters.tap, onChunk: () => {} },
    ]);
    assert.equal(failed, wantFailed);
  }

  // Stream error marks run failed, invokes onStreamError, and closes taps so consumers finish.
  const errSrc = new Readable({
    objectMode: true,
    read() {
      process.nextTick(() => this.destroy(new Error("runner crashed")));
    },
  });
  const streamErrors: string[] = [];
  const errFailed = await fanOutTestStream(
    errSrc,
    [{ reporter: testReporters.tap, onChunk: () => {} }],
    (error) => {
      streamErrors.push(error.message);
    },
  );
  assert.equal(errFailed, true);
  assert.deepEqual(streamErrors, ["runner crashed"]);

  // A backpressured consumer throwing unpipes cleanly so sibling reporters settle without deadlock.
  let produced = 0;
  const bigName = "y".repeat(200);
  const rejectSrc = new Readable({
    objectMode: true,
    highWaterMark: 4,
    read() {
      if (produced >= 1000) {
        this.push(null);
        return;
      }
      produced += 1;
      this.push({
        type: "test:pass",
        data: {
          name: `${bigName}-${produced}`,
          nesting: 0,
          testNumber: produced,
          details: { duration_ms: 1 },
        },
      });
    },
  });
  let siblingChunks = 0;
  await assert.rejects(
    () =>
      fanOutTestStream(rejectSrc, [
        {
          reporter: new testReporters.spec(),
          highWaterMark: 4,
          onChunk: async () => {
            await new Promise((resolve) => setTimeout(resolve, 40));
            throw new Error("stalled output failed");
          },
        },
        {
          reporter: testReporters.tap,
          highWaterMark: 4,
          onChunk: () => {
            siblingChunks += 1;
          },
        },
      ]),
    /stalled output failed/,
  );
  assert.equal(produced, 1000);
  assert.ok(siblingChunks >= 1000);
});

test("concurrency, processConcurrency, extraFlags, parseShard, selectShard, and expandPatterns reject malformed inputs and check boundaries", (t) => {
  assert.equal(concurrency(24, "12"), 12);
  for (const value of ["1a", "10x", "01"]) {
    assert.throws(() => concurrency(24, value), /positive safe integer/);
  }

  // Empty process override falls back to defaults; explicit overall bypasses Windows/Linux clamping.
  assert.equal(processConcurrency(6, "linux", 10, ""), 5);
  assert.equal(processConcurrency(6, "linux", 10), 5);
  assert.equal(processConcurrency(2, "win32", 12, undefined, "12"), 12);
  assert.equal(processConcurrency(24, "win32", 23, "12"), 12);
  for (const value of ["1a", "9007199254740992"]) {
    assert.throws(
      () => processConcurrency(24, "win32", 23, value),
      /AGENTICS_TEST_PROCESS_CONCURRENCY must be a positive safe integer/,
    );
  }

  for (const reporter of ["spec", "tap", "dot", "junit", "lcov"]) {
    assert.deepEqual(extraFlags({ AGENTICS_TEST_REPORTER: reporter }), [
      `--test-reporter=${reporter}`,
    ]);
  }
  assert.deepEqual(extraFlags({ AGENTICS_TEST_TIMEOUT: "12" }), [
    "--test-timeout=12",
  ]);
  for (const bad of ["1a", "9007199254740992"]) {
    assert.throws(
      () => extraFlags({ AGENTICS_TEST_TIMEOUT: bad }),
      /AGENTICS_TEST_TIMEOUT must be a positive safe integer/,
    );
  }

  assert.deepEqual(parseShard("10/20"), { index: 10, total: 20 });
  for (const invalid of [
    "1a/3",
    "1/3a",
    "9007199254740992/9007199254740992",
    "1/9007199254740992",
  ]) {
    assert.throws(() => parseShard(invalid), /AGENTICS_TEST_SHARD/);
  }
  assert.deepEqual(selectShard(["a", "b"], undefined), ["a", "b"]);
  assert.deepEqual(selectShard(["a", "b"], { index: 1, total: 1 }), ["a", "b"]);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentics-expand-edge-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "b.test.ts"), "");
  fs.writeFileSync(path.join(root, "a.test.ts"), "");
  assert.deepEqual(
    expandPatterns(
      [
        "literal.test.ts",
        "literal.test.ts",
        "missing-*.test.ts",
        "missing-*.test.ts",
        "*.test.ts",
        "a*.test.ts",
        "?.test.ts",
      ],
      root,
    ),
    ["literal.test.ts", "missing-*.test.ts", "a.test.ts", "b.test.ts"],
  );
  assert.deepEqual(expandPatterns(["?.test.ts"], root), [
    "a.test.ts",
    "b.test.ts",
  ]);
  // Existing literal path without glob metacharacters is preserved once without re-globbing.
  assert.deepEqual(expandPatterns(["b.test.ts", "a.test.ts"], root), [
    "b.test.ts",
    "a.test.ts",
  ]);
});

test("isProcessHeavyTest and orderLongTailFirst enforce anchored patterns and rank ordering", () => {
  const cwd = path.resolve(os.tmpdir(), "agentics-cwd-check");
  assert.equal(
    isProcessHeavyTest(path.join(cwd, "src/evals/process/a.test.ts"), cwd),
    true,
  );
  assert.equal(isProcessHeavyTest("./src/evals/process/a.test.ts", cwd), true);
  assert.equal(isProcessHeavyTest("src/./evals/process/a.test.ts", cwd), false);

  const heavyExamples = [
    { path: "src/evals/process/a.test.ts", anchoredEnd: false },
    { path: "src/evals/compare/a.test.ts", anchoredEnd: false },
    { path: "src/evals/cli/verbs/a.test.ts", anchoredEnd: false },
    { path: "src/evals/workspace/a.test.ts", anchoredEnd: false },
    { path: "src/evals/testing/owned-process.test.ts", anchoredEnd: true },
    { path: "src/evals/testing/run-cli.test.ts", anchoredEnd: true },
    { path: "src/evals/provider/run.test.ts", anchoredEnd: true },
    { path: "src/evals/provider/stage-extra.test.ts", anchoredEnd: true },
    { path: "src/evals/storage/posix-root.test.ts", anchoredEnd: true },
    { path: "src/evals/storage/windows-pub.test.ts", anchoredEnd: true },
    {
      path: "src/evals/platform/testing/fs-fixtures.test.ts",
      anchoredEnd: true,
    },
    { path: "src/evals/platform/windows-extra.test.ts", anchoredEnd: true },
    { path: "src/evals/cycle/parallel.test.ts", anchoredEnd: true },
    { path: "src/evals/cycle/source.test.ts", anchoredEnd: true },
    { path: "src/evals/dispatch/probe.test.ts", anchoredEnd: true },
    { path: "src/evals/run/launch-progress.test.ts", anchoredEnd: true },
  ];
  for (const { path: sample, anchoredEnd } of heavyExamples) {
    assert.equal(isProcessHeavyTest(sample), true, sample);
    assert.equal(
      isProcessHeavyTest(`prefix/${sample}`),
      false,
      `prefix/${sample}`,
    );
    if (anchoredEnd) {
      assert.equal(isProcessHeavyTest(`${sample}.bak`), false, `${sample}.bak`);
    }
  }

  const longTailOrdered = [
    "src/evals/process/windows-startup.test.ts",
    "src/evals/cycle/source.test.ts",
    "src/evals/cli/verbs/run.test.ts",
    "src/evals/process/windows.test.ts",
    "src/evals/process/testing/windows-containment.test.ts",
    "src/evals/storage/posix-root.test.ts",
    "src/evals/process/testing/windows-containment-checkpoint.test.ts",
    "src/evals/compare/progress/verbs-contract.test.ts",
    "src/evals/compare/progress/verbs-observe-trigger.test.ts",
    "src/evals/cli/verbs/stamps.test.ts",
    "src/evals/compare/progress/verbs-dispatch-queue.test.ts",
    "src/evals/compare/progress/verbs-run-cycle.test.ts",
    "src/evals/process/testing/windows-containment-reserved.test.ts",
    "src/evals/process/resolve.test.ts",
    "src/evals/process/windows-fidelity.test.ts",
    "src/evals/workspace/hooks-acceptance.test.ts",
    "src/evals/workspace/stage-capture-checks.test.ts",
    "src/evals/compare/shims/shim-reader.test.ts",
    "src/evals/process/testing/windows-containment-outbound-witness.test.ts",
    "src/evals/process/windows-concurrent.test.ts",
    "src/evals/storage/windows-publication.test.ts",
    "src/evals/cli/verbs/cycle-part1.test.ts",
    "src/evals/cli/verbs/decide.test.ts",
    "src/evals/platform/testing/fs-fixtures.test.ts",
    "src/evals/workspace/bundled-workspace-fixtures.test.ts",
    "src/evals/cli/verbs/view.test.ts",
    "src/evals/workspace/hook-bridge.test.ts",
    "src/evals/compare/run-scenario.test.ts",
    "src/evals/provider/windows-native-io.test.ts",
    "src/evals/dispatch/probe.test.ts",
    "src/evals/platform/windows-file-identity.test.ts",
    "src/evals/process/windows-backup.test.ts",
    "src/evals/testing/owned-process.test.ts",
    "src/evals/workspace/integration.test.ts",
    "src/evals/cli/verbs/quality.test.ts",
    "src/evals/process/testing/windows-containment-inbound.test.ts",
    "src/evals/cli/verbs/dispatch.test.ts",
    "src/evals/cli/verbs/run-progress.test.ts",
    "src/evals/process/windows-handle-isolation.test.ts",
    "src/evals/compare/progress/verbs-other.test.ts",
    "src/evals/cli/verbs/cycle-part3.test.ts",
    "src/evals/cli/verbs/custom-progress.test.ts",
    "src/evals/process/testing/windows-containment-extra.test.ts",
    "src/evals/process/windows-extra.test.ts",
    "src/evals/cli/verbs/queue.test.ts",
    "src/evals/cli/verbs/settings.test.ts",
    "src/evals/baseline/baseline.test.ts",
    "src/evals/packet/golden.test.ts",
    "src/evals/packet/legacy-part3.test.ts",
    "src/evals/observation/run.test.ts",
    "src/evals/cycle/run-part1.test.ts",
    "src/evals/run/run-chunking.test.ts",
    "src/evals/packet/batch-write.test.ts",
    "src/evals/run/hook-turns.test.ts",
    "src/evals/run/run.test.ts",
    "src/evals/packet/root.test.ts",
    "src/evals/cycle/hook-preflight.test.ts",
    "src/evals/cycle/run-part3.test.ts",
    "src/evals/report/workspace-smoke.test.ts",
    "src/evals/runs/stored-evidence.test.ts",
    "src/evals/run/grading-evidence.test.ts",
    "src/evals/packet/controlled-input.test.ts",
    "src/evals/cycle/preflight.test.ts",
    "src/evals/reader/server.test.ts",
    "src/evals/packet/configuration-part4.test.ts",
    "src/evals/cycle/inventory.test.ts",
    "src/evals/run/grading-input.test.ts",
    "src/evals/run/run-extra.test.ts",
    "src/entrypoint/stage.test.ts",
    "src/scripts/setup-worktree.test.ts",
    "src/scripts/scaffold-protection.test.ts",
    "src/scripts/pr-version-fields.test.ts",
    "src/scripts/ci-hook-repair.test.ts",
    "src/scripts/ci-scope.test.ts",
    "src/scripts/analysis-tools.test.ts",
    "src/scripts/mutation-gremlins.test.ts",
    "src/release/plugin.e2e.test.ts",
    "src/entrypoint/polluter.test.ts",
    "src/release/workflow.test.ts",
    "src/scripts/ci-summary.test.ts",
    "src/release/recovery-evidence.test.ts",
    "src/scripts/cloud-setup.test.ts",
    "src/release/commands/bundle.test.ts",
    "src/scripts/ci-hook-transition.test.ts",
    "src/entrypoint/contract.test.ts",
    "src/scripts/ci-workflow.test.ts",
    "src/scripts/fixture-capture.test.ts",
    "src/scripts/migration.test.ts",
    "src/scripts/mutation-stryker.test.ts",
    "src/release/level-parity.test.ts",
    "src/scripts/ci-published-hooks.test.ts",
    "src/release/action.test.ts",
    "src/release/workflow-mutations.test.ts",
    "src/conformance/domains/skills/flow-shell.test.ts",
    "src/scripts/mutation-report.test.ts",
    "src/conformance/domains/hooks/index.test.ts",
    "src/conformance/domains/skills/index.test.ts",
  ];
  assert.deepEqual(
    orderLongTailFirst([...longTailOrdered].reverse()),
    longTailOrdered,
  );

  // Leading/trailing anchor guards and character-class boundaries: unranked files must sort after "000-unranked.test.ts".
  const unrankedPrefixed = longTailOrdered.map((file) => `z/${file}`);
  const unrankedSuffixed = longTailOrdered
    .filter((file) => !file.startsWith("src/evals/compare/progress/verbs-"))
    .map((file) => `${file}.bak`);
  const probeUnranked = [
    "000-unranked.test.ts",
    "src/evals/cli/verbs/cycle-part2.test.ts",
    ...unrankedPrefixed,
    ...unrankedSuffixed,
  ];
  assert.equal(orderLongTailFirst(probeUnranked)[0], "000-unranked.test.ts");

  // Exact verbs-*.test.ts entries must not match .bak ahead of the fallback verbs- prefix pattern.
  const sentinel = "src/evals/process/windows-handle-isolation.test.ts";
  for (const exactVerbs of [
    "src/evals/compare/progress/verbs-contract.test.ts",
    "src/evals/compare/progress/verbs-observe-trigger.test.ts",
    "src/evals/compare/progress/verbs-dispatch-queue.test.ts",
    "src/evals/compare/progress/verbs-run-cycle.test.ts",
  ]) {
    assert.deepEqual(orderLongTailFirst([`${exactVerbs}.bak`, sentinel]), [
      sentinel,
      `${exactVerbs}.bak`,
    ]);
  }
});

test("fanOutTestStream marks data-less test:fail events failed", async () => {
  let sent = false;
  const src = new Readable({
    objectMode: true,
    read() {
      if (sent) {
        this.push(null);
        return;
      }
      sent = true;
      this.push({ type: "test:fail" });
    },
  });
  const failed = await fanOutTestStream(src, [
    { reporter: async function* () {}, onChunk: () => {} },
  ]);
  assert.equal(failed, true);
});
