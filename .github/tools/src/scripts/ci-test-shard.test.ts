import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestEvent } from "node:test/reporters";
import { partitionTests } from "./ci-test-shard.ts";
import timings from "./ci-test-timing.ts";

const repo = path.resolve(import.meta.dirname, "../../../..");
const launcher = path.join(import.meta.dirname, "ci-test-shard.ts");

test("each CI plan assigns every non-evals workspace test file once", () => {
  for (const [workspace, plan, count] of [
    [".github/tools", "windows-tools", 3],
    [".github/tools", "coverage-tools", 1],
  ] as const) {
    const allFiles = fs
      .globSync("src/**/*.test.ts", { cwd: path.join(repo, workspace) })
      .map((file) => file.replaceAll("\\", "/"))
      .sort();
    const files = allFiles.filter((file) => !file.startsWith("src/evals/"));
    assert.ok(
      allFiles.length > files.length,
      "workspace must contain src/evals/ test files to verify exclusion",
    );
    const shards = partitionTests(plan, allFiles);
    assert.equal(shards.length, count, plan);
    assert.deepEqual(shards.flat().sort(), files, plan);
    assert.deepEqual(
      partitionTests(plan, [...allFiles].reverse()),
      shards,
      plan,
    );
    assert.throws(
      () => partitionTests(plan, [...files, files[0]!]),
      /duplicate test file/,
    );
  }
});

test("the Windows tools plan splits scripts, conformance and boundaries, and the rest while excluding src/evals/", () => {
  const shards = partitionTests("windows-tools", [
    "src/release/plugin.test.ts",
    "src/boundaries/rules.test.ts",
    "src/scripts/ci-test-shard.test.ts",
    "src/conformance/registry.test.ts",
    "src/evals/process/windows.test.ts",
    "src\\evals\\cli\\verbs\\run.test.ts",
  ]);
  assert.deepEqual(shards, [
    ["src/scripts/ci-test-shard.test.ts"],
    ["src/boundaries/rules.test.ts", "src/conformance/registry.test.ts"],
    ["src/release/plugin.test.ts"],
  ]);
  assert.deepEqual(
    partitionTests("coverage-tools", [
      "src/release/plugin.test.ts",
      "src/evals/process/windows.test.ts",
      "src\\evals\\scripts\\check-tracked-javascript.test.ts",
    ]),
    [["src/release/plugin.test.ts"]],
  );
});

test("the shard launcher rejects invalid selections, excludes src/evals/, and reports file starts and exits", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentics-ci-shard-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [area, body] of [
    ["scripts", "throw new Error('selected fixture failed');"],
    ["conformance", "throw new Error('wrong shard');"],
    ["release", ""],
    ["evals", "throw new Error('evals must be excluded');"],
  ] as const) {
    const dir = path.join(root, ".github", "tools", "src", area);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "fixture.test.ts"),
      `import test from 'node:test'; test('${area} fixture', () => { ${body} });`,
    );
  }
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [launcher, ...args], {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 10_000,
    });
  const invalid = run("windows-tools", "4", "2");
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /invalid CI test shard/);
  // Evals run in their own workflows, so no tools shard plan runs the evals suite.
  for (const plan of ["windows-evals", "coverage-evals"]) {
    const unknown = run(plan, "1", plan.startsWith("coverage-") ? "1" : "2");
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /unknown CI test plan/);
  }
  const shard3 = run("windows-tools", "3", "2");
  assert.ifError(shard3.error);
  assert.equal(shard3.status, 0, shard3.stdout + shard3.stderr);
  assert.match(shard3.stdout, /release fixture/);
  assert.doesNotMatch(shard3.stdout, /evals must be excluded/);
  const result = run("windows-tools", "1", "2");
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /selected fixture failed/);
  assert.doesNotMatch(result.stdout, /wrong shard/);
  const file = JSON.stringify(path.join("src", "scripts", "fixture.test.ts"));
  assert.ok(result.stderr.includes(`START ${file}`), result.stderr);
  assert.ok(result.stderr.includes(`FINISH ${file}`), result.stderr);
  assert.match(result.stderr, /ms failed/);
});

test("timings formats dequeue and complete events only for matching relative test files", async () => {
  const rel = path.join("src", "scripts", "example.test.ts");
  const abs = path.resolve(process.cwd(), rel);
  async function* feed(): AsyncIterable<TestEvent> {
    yield {
      type: "test:start",
      data: { name: rel, file: abs, nesting: 0 },
    } as TestEvent;
    yield {
      type: "test:dequeue",
      data: { name: rel, nesting: 0 },
    } as TestEvent;
    yield {
      type: "test:dequeue",
      data: { name: "nested test", file: abs, nesting: 1 },
    } as TestEvent;
    yield {
      type: "test:dequeue",
      data: { name: rel, file: abs, nesting: 0 },
    } as TestEvent;
    yield {
      type: "test:complete",
      data: {
        name: rel,
        file: abs,
        nesting: 0,
        testNumber: 1,
        details: { duration_ms: 12.6, passed: true },
      },
    } as TestEvent;
    yield {
      type: "test:complete",
      data: {
        name: rel,
        file: abs,
        nesting: 0,
        testNumber: 2,
        details: { duration_ms: 4.2, passed: false },
      },
    } as TestEvent;
  }
  const lines: string[] = [];
  for await (const line of timings(feed())) lines.push(line);
  assert.deepEqual(lines, [
    `START ${JSON.stringify(rel)}\n`,
    `FINISH ${JSON.stringify(rel)} 13ms passed\n`,
    `FINISH ${JSON.stringify(rel)} 4ms failed\n`,
  ]);
});

test("the instrumented shard writes LCOV for the files it exercises and skips src/evals/", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentics-ci-coverage-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const src = path.join(root, ".github", "tools", "src");
  fs.mkdirSync(path.join(src, "evals"), { recursive: true });
  fs.writeFileSync(path.join(src, "fixture.ts"), "export const value = 1;\n");
  fs.writeFileSync(
    path.join(src, "fixture.test.ts"),
    "import test from 'node:test'; import assert from 'node:assert/strict'; import { value } from './fixture.ts'; test('covered', () => assert.equal(value, 1));\n",
  );
  fs.writeFileSync(
    path.join(src, "evals", "excluded.test.ts"),
    "import test from 'node:test'; test('excluded', () => { throw new Error('evals must be excluded'); });\n",
  );
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(
    process.execPath,
    [launcher, "coverage-tools", "1", "1"],
    {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 10_000,
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const report = fs.readFileSync(
    path.join(root, ".github/tools/coverage/lcov.info"),
    "utf8",
  );
  assert.match(report, /^SF:.*fixture\.ts$/m);
  assert.doesNotMatch(report, /^SF:.*fixture\.test\.ts$/m);
  assert.doesNotMatch(report, /^SF:.*evals/m);
});

test("the shard launcher schedules long-tail files first while keeping partitionTests sorted", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentics-ci-order-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scriptsDir = path.join(root, ".github", "tools", "src", "scripts");
  fs.mkdirSync(scriptsDir, { recursive: true });
  for (const name of ["aaa.test.ts", "setup-worktree.test.ts"]) {
    fs.writeFileSync(
      path.join(scriptsDir, name),
      `import test from 'node:test'; test(${JSON.stringify(name)}, () => {});\n`,
    );
  }
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  // coverage-tools uses concurrency 1, making START order deterministic.
  const result = spawnSync(
    process.execPath,
    [launcher, "coverage-tools", "1", "1"],
    {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 10_000,
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const longTail = JSON.stringify(
    path.join("src", "scripts", "setup-worktree.test.ts"),
  );
  const alpha = JSON.stringify(path.join("src", "scripts", "aaa.test.ts"));
  const longTailAt = result.stderr.indexOf(`START ${longTail}`);
  const alphaAt = result.stderr.indexOf(`START ${alpha}`);
  assert.ok(longTailAt >= 0 && alphaAt >= 0, result.stderr);
  assert.ok(longTailAt < alphaAt, result.stderr);
});
