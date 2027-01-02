import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  mergeSummaries,
  renderMarkdown,
  type SummaryDocument,
  type TestSummary,
} from "./summary-reporter.ts";

/** Runs real test files under node --test with only the summary reporter attached. */
function summarize(
  t: test.TestContext,
  files: Record<string, string>,
): TestSummary {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentics-summary-reporter-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, source] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), source);
  }
  const destination = path.join(root, "summary.json");
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const reporter = pathToFileURL(
    path.join(import.meta.dirname, "summary-reporter.ts"),
  ).href;
  const result = spawnSync(
    process.execPath,
    [
      "--test",
      `--test-reporter=${reporter}`,
      `--test-reporter-destination=${destination}`,
      ...Object.keys(files).filter((name) => name.endsWith(".test.cjs")),
    ],
    { cwd: root, env, encoding: "utf8", timeout: 30_000 },
  );
  assert.ifError(result.error);
  return JSON.parse(fs.readFileSync(destination, "utf8"));
}

test("one pass, one failure and one skip yield those counts and the reason", (t) => {
  const summary = summarize(t, {
    "nested/mixed.test.cjs": `
const test = require('node:test');
test('passes', () => {});
test('fails', () => { throw new Error('expected failure'); });
test('skips', { skip: 'needs a different host' }, () => {});
`,
  });
  assert.deepEqual(summary, {
    executed: 2,
    passed: 1,
    failed: 1,
    skipped: 1,
    todo: 0,
    skipReasons: { "needs a different host": 1 },
    files: {
      "nested/mixed.test.cjs": { passed: 1, failed: 1, skipped: 1 },
    },
  });
});

test("a skip without a message is still counted under a placeholder reason", (t) => {
  const summary = summarize(t, {
    "bare.test.cjs": `
const test = require('node:test');
test('runtime skip', (t) => { t.skip(); });
`,
  });
  assert.equal(summary.skipped, 1);
  assert.deepEqual(summary.skipReasons, { "(no reason given)": 1 });
});

test("suites and parents of subtests are not counted as executed tests", (t) => {
  const summary = summarize(t, {
    "tree.test.cjs": `
const { test, describe, it } = require('node:test');
describe('suite', () => { it('inner', () => {}); });
test('parent', async (t) => { await t.test('child', () => {}); });
`,
  });
  assert.equal(summary.executed, 2);
  assert.equal(summary.passed, 2);
});

test("a parent whose only subtest skipped gives its file no passed test", (t) => {
  const summary = summarize(t, {
    "hollow.test.cjs": `
const test = require('node:test');
test('parent', async (t) => { await t.test('child', { skip: 'other host' }, () => {}); });
`,
  });
  assert.deepEqual(summary.files["hollow.test.cjs"], {
    passed: 0,
    failed: 0,
    skipped: 1,
  });
});

test("a skipped suite is one skip and a failing suite hook is a failure", (t) => {
  const summary = summarize(t, {
    "suites.test.cjs": `
const { describe, it, before } = require('node:test');
describe.skip('off', () => { it('never', () => {}); });
describe('broken setup', () => {
  before(() => { throw new Error('hook'); });
  it('cancelled', () => {});
});
`,
  });
  assert.equal(summary.passed, 0);
  assert.equal(summary.skipped, 1);
  // The cancelled test and the suite whose own hook threw.
  assert.equal(summary.failed, 2);
});

test("a todo test is neither passed nor failed", (t) => {
  const summary = summarize(t, {
    "todo.test.cjs": `
const test = require('node:test');
test('later', { todo: 'not yet' }, () => { throw new Error('x'); });
`,
  });
  assert.equal(summary.todo, 1);
  assert.equal(summary.passed, 0);
  assert.equal(summary.failed, 0);
});

test("a file that registers no test is listed with no passed test", (t) => {
  const summary = summarize(t, { "empty.test.cjs": "\n" });
  assert.equal(summary.executed, 0);
  assert.deepEqual(summary.files, {
    "empty.test.cjs": { passed: 0, failed: 0, skipped: 0 },
  });
});

test("a file that cannot load is a failure", (t) => {
  const summary = summarize(t, {
    "broken.test.cjs": "throw new Error('cannot load');\n",
  });
  assert.equal(summary.failed, 1);
  assert.deepEqual(summary.files, {
    "broken.test.cjs": { passed: 0, failed: 1, skipped: 0 },
  });
});

test("tests registered by a helper module count towards the test file that ran them", (t) => {
  const summary = summarize(t, {
    "shared/define.cjs": `
const test = require('node:test');
exports.define = () => test('from helper', () => {});
`,
    "uses-helper.test.cjs": `require('./shared/define.cjs').define();\n`,
  });
  assert.deepEqual(summary.files, {
    "uses-helper.test.cjs": { passed: 1, failed: 0, skipped: 0 },
  });
});

test("summaries of two groups sum, including shared reasons", () => {
  const merged = mergeSummaries([
    {
      executed: 3,
      passed: 2,
      failed: 1,
      skipped: 2,
      todo: 0,
      skipReasons: { "windows only": 2 },
      files: { "a.test.ts": { passed: 2, failed: 1, skipped: 2 } },
    },
    {
      executed: 1,
      passed: 1,
      failed: 0,
      skipped: 2,
      todo: 1,
      skipReasons: { "windows only": 1, "needs git": 1 },
      files: { "b.test.ts": { passed: 1, failed: 0, skipped: 2 } },
    },
  ]);
  assert.deepEqual(merged, {
    executed: 4,
    passed: 3,
    failed: 1,
    skipped: 4,
    todo: 1,
    skipReasons: { "needs git": 1, "windows only": 3 },
    files: {
      "a.test.ts": { passed: 2, failed: 1, skipped: 2 },
      "b.test.ts": { passed: 1, failed: 0, skipped: 2 },
    },
  });
});

test("the Markdown summary shows the OS, counts, reasons and the files that skipped", () => {
  const document: SummaryDocument = {
    schemaVersion: 1,
    platform: "win32",
    ok: false,
    exitCode: 1,
    shard: "2/3",
    groups: [
      { name: "fast", files: 2, exitCode: 1, reported: true },
      { name: "heavy", files: 4, exitCode: null, reported: false },
    ],
    executed: 6,
    passed: 5,
    failed: 1,
    skipped: 3,
    todo: 0,
    skipReasons: { "posix | only\nhosts": 3 },
    files: {
      "src/clean.test.ts": { passed: 4, failed: 1, skipped: 0 },
      "src/partial.test.ts": { passed: 1, failed: 0, skipped: 3 },
    },
  };
  const markdown = renderMarkdown(document, "Windows");
  assert.match(markdown, /Windows \(win32\)/);
  assert.match(markdown, /shard 2\/3/);
  assert.match(markdown, /\| 6 \| 5 \| 1 \| 3 \| 0 \|/);
  assert.match(markdown, /\| posix \\\| only hosts \| 3 \|/);
  assert.match(markdown, /\| src\/partial\.test\.ts \| 1 \| 3 \|/);
  assert.doesNotMatch(markdown, /src\/clean\.test\.ts/);
  assert.match(markdown, /heavy: not run/);
});
