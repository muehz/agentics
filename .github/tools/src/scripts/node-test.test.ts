import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  concurrency,
  expandPatterns,
  extraFlags,
  isProcessHeavyTest,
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
