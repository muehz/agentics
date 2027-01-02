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

test("the tools test script runs through the unified launcher", () => {
  const toolsPkg = JSON.parse(
    fs.readFileSync(
      path.join(import.meta.dirname, "../../../../.github/tools/package.json"),
      "utf8",
    ),
  );
  assert.equal(
    toolsPkg.scripts.test,
    'node src/scripts/node-test.ts "src/boundaries/**/*.test.ts" "src/conformance/**/*.test.ts" "src/coverage/**/*.test.ts" "src/entrypoint/**/*.test.ts" "src/plugin/**/*.test.ts" "src/promptfoo/**/*.test.ts" "src/release/**/*.test.ts" "src/scripts/**/*.test.ts" "src/skill-examples/**/*.test.ts"',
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
  assert.match(flags[2] ?? "", /src\/scripts\/profile-reporter\.ts$/);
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

test("summary flags keep a visible reporter and add one destination per reporter", () => {
  const reporterFlag =
    /^--test-reporter=file:.*\/src\/scripts\/summary-reporter\.ts$/;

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

const FAST_FIXTURE = "src/plain.test.ts";
const SECOND_FIXTURE = "src/second.test.ts";

test("one summary covers all files and is appended to the job summary", (t) => {
  const { result, read } = launchFixture(
    t,
    {
      [FAST_FIXTURE]: `import test from 'node:test';
test('fast pass', () => {});
test('fast skip', { skip: 'needs a different host' }, () => {});
`,
      [SECOND_FIXTURE]: `import test from 'node:test';
test('second pass one', () => {});
test('second pass two', () => {});
test('second skip', { skip: 'needs a different host' }, () => {});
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
  assert.match(result.stdout, /second pass one/);
  assert.deepEqual(JSON.parse(read("out/summary.json")), {
    schemaVersion: 1,
    platform: process.platform,
    ok: true,
    exitCode: 0,
    shard: null,
    groups: [{ name: "fast", files: 2, exitCode: 0, reported: true }],
    executed: 3,
    passed: 3,
    failed: 0,
    skipped: 2,
    todo: 0,
    skipReasons: { "needs a different host": 2 },
    files: {
      [SECOND_FIXTURE]: { passed: 2, failed: 0, skipped: 1 },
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

test("a failing group still writes the summary and records the failure", (t) => {
  const { result, read } = launchFixture(
    t,
    {
      [FAST_FIXTURE]: `import test from 'node:test';
test('fast fail', () => { throw new Error('expected failure'); });
`,
    },
    () => ({ AGENTICS_TEST_SUMMARY: "summary.json" }),
  );
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const summary = JSON.parse(read("summary.json"));
  assert.equal(summary.ok, false);
  assert.equal(summary.exitCode, 1);
  assert.equal(summary.failed, 1);
  assert.deepEqual(summary.groups, [
    { name: "fast", files: 1, exitCode: 1, reported: true },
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
  ]);
  const sources = (name: string) =>
    (read(`out/coverage/${name}`).match(/^SF:.*$/gm) ?? []).map((line) =>
      line.replaceAll("\\", "/"),
    );
  // A file outside src is left out, and a module loaded twice is one record.
  assert.deepEqual(sources("fast.lcov"), ["SF:src/shared.ts"]);
  assert.match(read("out/coverage/fast.lcov"), /^DA:3,0$/m);
});

test("a failing run removes stale reports from earlier runs while keeping unrelated files", (t) => {
  const { root, result, read } = launchFixture(
    t,
    {
      [FAST_FIXTURE]: `import test from 'node:test';
test('fast fail', () => { throw new Error('expected failure'); });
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

test("orderLongTailFirst enforces anchored patterns and rank ordering", () => {
  const longTailOrdered = [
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
    "src/scripts/mutation-report.test.ts",
    "src/conformance/domains/hooks/index.test.ts",
    "src/conformance/domains/skills/index.test.ts",
  ];
  assert.deepEqual(
    orderLongTailFirst([...longTailOrdered].reverse()),
    longTailOrdered,
  );

  // Leading/trailing anchor guards: unranked files must sort after "000-unranked.test.ts".
  const unrankedPrefixed = longTailOrdered.map((file) => `z/${file}`);
  const unrankedSuffixed = longTailOrdered.map((file) => `${file}.bak`);
  const probeUnranked = [
    "000-unranked.test.ts",
    ...unrankedPrefixed,
    ...unrankedSuffixed,
  ];
  assert.equal(orderLongTailFirst(probeUnranked)[0], "000-unranked.test.ts");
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
