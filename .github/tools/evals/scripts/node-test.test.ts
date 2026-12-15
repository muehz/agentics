import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import test from "node:test";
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

test("the launcher honors a serial limit across real test files", (t) => {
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
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    AGENTICS_TEST_CONCURRENCY: "1",
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.AGENTICS_TEST_REPORTER;
  delete env.AGENTICS_TEST_TIMEOUT;
  delete env.AGENTICS_TEST_SHARD;
  const result = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "node-test.ts"), ...files],
    {
      env,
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
});

test("the root test script runs both suites through the launcher", () => {
  const scripts = JSON.parse(
    fs.readFileSync(
      path.join(import.meta.dirname, "..", "package.json"),
      "utf8",
    ),
  ).scripts;
  assert.equal(
    scripts.test,
    'node scripts/check-tracked-javascript.ts && node scripts/node-test.ts "scripts/**/*.test.ts" && node scripts/node-test.ts "src/**/*.test.ts"',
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
    { encoding: "utf8", timeout: 10_000 },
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
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  // The outer run's overrides (the Native workflow sets a reporter) must not
  // change how the nested runner prints the fixture's name.
  delete env.AGENTICS_TEST_REPORTER;
  delete env.AGENTICS_TEST_TIMEOUT;
  delete env.AGENTICS_TEST_SHARD;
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

test("isProcessHeavyTest and partitionTestFiles isolate process suites and front-load long tails", () => {
  assert.equal(isProcessHeavyTest("src/process/windows.test.ts"), true);
  assert.equal(
    isProcessHeavyTest("src\\compare\\progress\\verbs-run-cycle.test.ts"),
    true,
  );
  assert.equal(isProcessHeavyTest("src/cli/verbs/run.test.ts"), true);
  assert.equal(isProcessHeavyTest("src/storage/posix-root.test.ts"), true);
  assert.equal(isProcessHeavyTest("src/workspace/integration.test.ts"), true);
  assert.equal(isProcessHeavyTest("src/bank/subject.test.ts"), false);
  assert.equal(isProcessHeavyTest("src/results/scorecard.test.ts"), false);
  assert.equal(isProcessHeavyTest("src/run/run.test.ts"), false);

  const { fast, heavy } = partitionTestFiles([
    "src/results/scorecard.test.ts",
    "src/run/run.test.ts",
    "src/cli/verbs/check.test.ts",
    "src/storage/posix-root.test.ts",
    "src/compare/progress/verbs-dispatch-queue.test.ts",
  ]);
  assert.deepEqual(fast, [
    "src/run/run.test.ts",
    "src/results/scorecard.test.ts",
  ]);
  assert.deepEqual(heavy, [
    "src/storage/posix-root.test.ts",
    "src/compare/progress/verbs-dispatch-queue.test.ts",
    "src/cli/verbs/check.test.ts",
  ]);
});

test("extraFlags enables profile reporter on stderr when AGENTICS_TEST_PROFILE=1", () => {
  const flags = extraFlags({ AGENTICS_TEST_PROFILE: "1" });
  assert.equal(flags[0], "--test-reporter=spec");
  assert.equal(flags[1], "--test-reporter-destination=stdout");
  assert.match(flags[2] ?? "", /profile-reporter\.ts$/);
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
