import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { weeklyTargets } from "./mutation-weekly.ts";
import {
  createWeeklyRecord,
  writeWeeklyRecord,
  comparable,
  recordName,
  parseWeeklyRecord,
} from "./mutation-record.ts";
import { EXCLUDED_TEST_FILES } from "./mutation-config-values.ts";
import { gremlinsResult, strykerReport } from "./testing/mutation-reports.ts";

const env = {
  GITHUB_RUN_ID: "417",
  GITHUB_RUN_ATTEMPT: "2",
  GITHUB_RUN_NUMBER: "115",
  GITHUB_REPOSITORY: "owner/repo",
  GITHUB_REF: "refs/heads/main",
  GITHUB_EVENT_NAME: "schedule",
  GITHUB_SHA: "d".repeat(40),
  GITHUB_WORKFLOW_REF:
    "owner/repo/.github/workflows/validate.yml@refs/heads/main",
  GREMLINS_VERSION: "v0.6.0",
};

function temp(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-record-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "raw");
  fs.mkdirSync(dir);
  return { dir, file: path.join(root, "weekly", "record.json") };
}

function report(dir: string, id: string, value: unknown) {
  const { tool, target } = weeklyTargets.find((entry) => entry.id === id)!;
  const folder = path.join(dir, "mutation-417-2-" + id);
  fs.mkdirSync(folder, { recursive: true });
  const raw = JSON.stringify(value);
  fs.writeFileSync(path.join(folder, tool + ".json"), raw);
  fs.writeFileSync(
    path.join(folder, "receipt.json"),
    JSON.stringify({
      run: "417",
      attempt: "2",
      tool,
      target,
      success: true,
      sha256: createHash("sha256").update(raw).digest("hex"),
    }),
  );
}

function run(dir: string, file: string, overrides: NodeJS.ProcessEnv = {}) {
  return spawnSync(
    process.execPath,
    [
      path.join(import.meta.dirname, "mutation-report.ts"),
      "--weekly",
      "--dir",
      dir,
      "--record",
      file,
    ],
    { encoding: "utf8", env: { ...process.env, ...env, ...overrides } },
  );
}

test("weekly reporting retains repeated raw identities and display lines even for incomplete results", (t) => {
  const { dir, file } = temp(t);
  const sourceFile = ".github/tools/src/scripts/example.ts";
  report(
    dir,
    "tools-rest",
    strykerReport("tools-rest", {
      [sourceFile]: {
        source: "  x++  \nfoo\nx++",
        mutants: [1, 1, 3].map((line, i) => ({
          id: String(i),
          status: "Survived",
          mutatorName: "UpdateOperator",
          location: { start: { line } },
        })),
      },
    }),
  );
  const result = run(dir, file);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(fs.existsSync(file), result.stderr);
  const record = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(record.complete, false);
  assert.match(record.issues.join("\n"), /gremlins rest: missing artifact/);
  assert.equal(record.counts.survived, 3);
  assert.deepEqual(record.survivors, [
    {
      tool: "stryker",
      file: sourceFile,
      mutator: "UpdateOperator",
      source: "x++",
      count: 3,
      lines: [1, 1, 3],
    },
  ]);
});

test("weekly CLI requires scheduled run metadata and reports failed current writes", (t) => {
  const { dir, file } = temp(t);
  for (const override of [
    { GITHUB_RUN_NUMBER: "" },
    { GITHUB_RUN_ID: "417a" },
    { GITHUB_RUN_ATTEMPT: "0" },
    { GITHUB_SHA: "HEAD" },
    { GITHUB_EVENT_NAME: "workflow_dispatch" },
    {
      GITHUB_WORKFLOW_REF: env.GITHUB_WORKFLOW_REF.replace("validate", "other"),
    },
    { GITHUB_REPOSITORY: "different/repo" },
    { GITHUB_REF: "refs/tags/main" },
    { GREMLINS_VERSION: "" },
  ]) {
    const result = run(dir, file, override);
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /invalid weekly metadata/,
      JSON.stringify(override),
    );
    assert.equal(fs.existsSync(file), false);
  }
  fs.writeFileSync(path.dirname(file), "not a directory");
  const failed = run(dir, file);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /cannot write weekly record/);
});

function matrix(t: TestContext, line = 3) {
  const fixture = temp(t);
  const files: Record<string, string> = {
    conformance: "conformance/a",
    commands: "release/commands/a",
    "release-rest": "release/b",
    "tools-rest": "scripts/c",
  };
  for (const { tool, id, target } of weeklyTargets) {
    if (tool === "stryker") {
      report(
        fixture.dir,
        id,
        strykerReport(target, {
          [".github/tools/src/" + files[id] + ".ts"]: {
            source: "x",
            mutants: [],
          },
        }),
      );
    } else {
      const pkg = id === "rest" ? "./internal/other" : target;
      report(fixture.dir, id, {
        packages: [
          {
            pkg,
            baseline: { pkg, ok: true },
            result:
              id !== "hook"
                ? gremlinsResult()
                : gremlinsResult([
                    {
                      file_name: "code.go",
                      mutations: [
                        {
                          line: 1,
                          column: 5,
                          status: "LIVED",
                          type: "CONDITIONALS_NEGATION",
                        },
                        {
                          line,
                          column: 3,
                          status: "LIVED",
                          type: "CONDITIONALS_NEGATION",
                        },
                        {
                          line: 1,
                          column: 5,
                          status: "NOT VIABLE",
                          type: "ARITHMETIC_BASE",
                        },
                      ],
                    },
                  ]),
          },
        ],
      });
    }
  }
  return fixture;
}
const goList = () => ({
  status: 0,
  stdout: "github.com/muehz/agentics/hooks/go/internal/other\n",
});
function git(...args: string[]) {
  if (args[0] === "rev-parse") return env.GITHUB_SHA + "\n";
  assert.deepEqual(args.slice(0, 2), ["cat-file", "blob"]);
  const paths = weeklyTargets
    .filter((t) => t.tool === "gremlins")
    .map(
      ({ target }) =>
        env.GITHUB_SHA +
        ":hooks/go/" +
        (target === "rest" ? "internal/other" : target.slice(2)) +
        "/code.go",
    );
  assert.ok(paths.includes(args[2]!));
  if (args[2] !== env.GITHUB_SHA + ":hooks/go/cmd/hook/code.go")
    return "package test\na + b\n";
  return "  x != y\r\n// move\nx != y \n";
}

test("weekly Go lines resolve against the tested commit and retain verified receipts", (t) => {
  const { dir, file } = matrix(t);
  const record = createWeeklyRecord(dir, env, goList, git);
  assert.deepEqual(record.issues, []);
  assert.equal(record.complete, true);
  assert.equal(record.format, 1);
  assert.equal(record.repository, "owner/repo");
  assert.equal(record.branch, "main");
  assert.equal(record.workflow, ".github/workflows/validate.yml");
  assert.equal(record.event, "schedule");
  assert.equal(record.sha, env.GITHUB_SHA);
  assert.equal(record.runNumber, 115);
  assert.equal(record.run, "417");
  assert.equal(record.attempt, "2");
  assert.deepEqual(record.tools, { gremlins: "v0.6.0", stryker: "10.1.1" });
  assert.equal(record.counts.nonviable, 1);
  assert.deepEqual(record.survivors, [
    {
      tool: "gremlins",
      file: "hooks/go/cmd/hook/code.go",
      mutator: "CONDITIONALS_NEGATION",
      source: "x != y",
      count: 2,
      lines: [1, 3],
    },
  ]);
  assert.deepEqual(
    record.receipts,
    weeklyTargets.map(({ id }) =>
      JSON.parse(
        fs.readFileSync(
          path.join(dir, "mutation-417-2-" + id, "receipt.json"),
          "utf8",
        ),
      ),
    ),
  );
  writeWeeklyRecord(file, record);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), record);
});

test("unresolvable Go files or lines and wrong checkouts disqualify the weekly result", (t) => {
  const { dir } = matrix(t, 4);
  const pastEnd = createWeeklyRecord(dir, env, goList, git);
  assert.equal(pastEnd.complete, false);
  assert.match(
    pastEnd.issues.join("\n"),
    /gremlins .\/cmd\/hook: invalid source location hooks\/go\/cmd\/hook\/code.go:4/,
  );
  assert.equal(pastEnd.counts.survived, 2);
  assert.deepEqual(pastEnd.survivors[0]?.lines, [1]);
  const absent = createWeeklyRecord(dir, env, goList, (...args) => {
    if (args[0] === "rev-parse") return env.GITHUB_SHA;
    throw new Error("missing file");
  });
  assert.equal(absent.complete, false);
  assert.match(
    absent.issues.join("\n"),
    /gremlins .\/cmd\/hook: missing source hooks\/go\/cmd\/hook\/code.go/,
  );
  assert.deepEqual(absent.survivors, []);
  const wrong = createWeeklyRecord(dir, env, goList, () => "c".repeat(40));
  assert.equal(wrong.complete, false);
  assert.match(wrong.issues.join("\n"), /checkout does not match/);
  assert.deepEqual(wrong.survivors, []);
});

test("comparison requires complete like-for-like tools, settings, scope and test exclusions across ordinary source edits", (t) => {
  const { dir } = matrix(t);
  const current = createWeeklyRecord(dir, env, goList, git);
  const prior = structuredClone(current);
  prior.sha = "a".repeat(40);
  prior.run = "410";
  prior.runNumber = 110;
  for (const receipt of prior.receipts) {
    receipt.run = prior.run;
    receipt.sha256 = "3".repeat(64);
  }
  prior.survivors[0]!.source = "other code";
  assert.equal(comparable(current, prior), true);
  prior.tools.gremlins = "v0.5.0";
  assert.equal(comparable(current, prior), false);
  prior.tools.gremlins = current.tools.gremlins;
  prior.tools.stryker = "10.0.0";
  assert.equal(comparable(current, prior), false);
  prior.tools.stryker = current.tools.stryker;
  assert.equal(recordName(current), "weekly-mutation-417-2");
  assert.deepEqual(current.exclusions, Object.keys(EXCLUDED_TEST_FILES).sort());
  assert.equal(current.settings.stryker.fresh, true);
  assert.equal(current.settings.stryker.coverageAnalysis, "perTest");
  assert.equal("testFiles" in current.settings.stryker.tap, false);
  assert.ok(current.settings.gremlins.includes("--exclude-files"));
  const excluded = structuredClone(prior);
  excluded.exclusions.push("other.test.ts");
  assert.equal(comparable(current, excluded), false);
  const changed = structuredClone(prior);
  changed.settings.stryker.concurrency++;
  assert.equal(comparable(current, changed), false);
  assert.equal(
    comparable(current, { ...prior, targets: prior.targets.slice(1) }),
    false,
  );
  assert.equal(comparable(current, { ...prior, complete: false }), false);
  assert.equal(comparable({ ...current, complete: false }, prior), false);
});

test("reader and writer refuse stale, duplicated, malformed or missing receipt evidence", (t) => {
  const { dir, file } = matrix(t);
  const valid = createWeeklyRecord(dir, env, goList, git);
  const roundTrip = parseWeeklyRecord(JSON.parse(JSON.stringify(valid)));
  assert.deepEqual(roundTrip, valid);
  for (const damage of [
    { attempt: "1" },
    { run: "777" },
    { success: false },
    { sha256: "short" },
    { tool: "stryker" },
    { target: "./cmd/hooks" },
    { unknown: "unexpected" },
    valid.receipts[1],
  ]) {
    const record = structuredClone(valid);
    Object.assign(record.receipts[0]!, damage);
    assert.throws(() => parseWeeklyRecord(record), /invalid weekly receipt/);
    assert.throws(
      () => writeWeeklyRecord(file, record),
      /invalid weekly receipt/,
    );
    assert.equal(fs.existsSync(file), false);
  }
  valid.receipts.pop();
  assert.throws(() => parseWeeklyRecord(valid), /missing weekly receipt/);
  valid.complete = false;
  valid.issues = ["missing receipt"];
  assert.equal(parseWeeklyRecord(valid).complete, false);
  valid.complete = true;
  assert.throws(() => parseWeeklyRecord(valid), /invalid weekly completeness/);
});

test("stored metadata and measurement definitions are independently checked on read", (t) => {
  const { dir } = matrix(t);
  const record = createWeeklyRecord(dir, env, goList, git);
  assert.throws(() => parseWeeklyRecord(null), /invalid weekly record/);
  for (const field of Object.keys(record)) {
    const partial: Record<string, unknown> = { ...record };
    delete partial[field];
    assert.throws(
      () => parseWeeklyRecord(partial),
      /invalid weekly record/,
      field,
    );
  }
  for (const damage of [
    { sha: "" },
    { branch: " " },
    { repository: "repo" },
    { workflow: "other.yml" },
    { event: "pull_request" },
    { runNumber: 0 },
    { runNumber: "115" },
    { attempt: 1 },
    { run: 417 },
    { tools: { gremlins: "v0.6.0" } },
    { tools: { ...record.tools, stryker: "unknown" } },
  ])
    assert.throws(
      () => parseWeeklyRecord({ ...record, ...damage }),
      /invalid weekly metadata/,
    );
  for (const damage of [
    { format: 2 },
    { targets: record.targets.slice(1) },
    {
      settings: {
        ...record.settings,
        stryker: { ...record.settings.stryker, fresh: false },
      },
    },
    { settings: {} },
  ])
    assert.throws(
      () => parseWeeklyRecord({ ...record, ...damage }),
      /incompatible weekly/,
    );
  assert.throws(
    () => parseWeeklyRecord({ ...record, exclusions: [false] }),
    /invalid weekly exclusions/,
  );
  const older = parseWeeklyRecord({
    ...record,
    exclusions: [],
    tools: { ...record.tools, stryker: "10.0.0" },
  });
  assert.equal(comparable(record, older), false);
});

test("stored survivor counts must agree with distinct raw identities and positive display lines", (t) => {
  const { dir } = matrix(t);
  const record = createWeeklyRecord(dir, env, goList, git);
  const group = record.survivors[0]!;
  for (const damage of [
    { file: "hooks/go/../code.go" },
    { file: "code.go" },
    { file: "hooks/go/a_test.go" },
    { tool: "stryker" },
    { tool: "other" },
    { mutator: " " },
    { source: "  x" },
    { source: "a\nb" },
    { lines: [1, 0] },
    { count: 0 },
    { count: 1 },
    { count: 2.5 },
  ])
    assert.throws(
      () =>
        parseWeeklyRecord({ ...record, survivors: [{ ...group, ...damage }] }),
      /invalid weekly survivor/,
    );
  assert.throws(
    () => parseWeeklyRecord({ ...record, survivors: [group, group] }),
    /duplicate weekly survivor/,
  );
  for (const damage of [
    { killed: -1 },
    { timedOut: 1.5 },
    { nonviable: "1" },
    { survived: 3 },
    { unexpected: 0 },
  ])
    assert.throws(
      () =>
        parseWeeklyRecord({
          ...record,
          counts: { ...record.counts, ...damage },
        }),
      /invalid weekly counts/,
    );
});

function producer() {
  return strykerReport("tools-rest", {
    ".github/tools/src/scripts/c.ts": {
      source: "x++",
      mutants: [
        {
          id: "0",
          status: "Survived",
          mutatorName: "UpdateOperator",
          location: { start: { line: 1, column: 1 } },
        },
      ],
    },
  });
}

test("weekly records require each Stryker producer's pinned framework and TypeScript version", (t) => {
  const { dir } = matrix(t);
  const raw = producer();
  for (const framework of [
    { ...raw.framework, version: "10.0.0" },
    { ...raw.framework, name: "Other" },
    { ...raw.framework, dependencies: { typescript: "6.0.0" } },
    undefined,
  ]) {
    report(dir, "tools-rest", { ...raw, framework });
    const current = createWeeklyRecord(dir, env, goList, git);
    assert.equal(
      current.complete,
      false,
      JSON.stringify(framework) ?? "missing framework",
    );
    assert.match(
      current.issues.join("\n"),
      /stryker tools-rest: invalid framework/,
    );
    assert.equal(current.counts.survived, 3);
    assert.equal(current.survivors.at(-1)?.source, "x++");
  }
});

test("weekly records reject changed or missing Stryker measurement settings with a valid target and receipt", (t) => {
  const { dir } = matrix(t);
  const raw = producer();
  for (const damage of [
    { coverageAnalysis: "all" },
    { ignoreStatic: true },
    { ignoreStatic: undefined },
    { mutator: { plugins: null, excludedMutations: ["UpdateOperator"] } },
    { ignorePatterns: ["*.ts"] },
    { testRunner: "jest" },
    { dryRunOnly: true },
    { timeoutMS: 1 },
    { incremental: undefined },
    { incremental: true, force: false },
    { disableTypeChecks: false },
    { plugins: ["other"] },
    { checkers: ["typescript"] },
    { testRunnerNodeArgs: ["--test-only"] },
  ]) {
    report(dir, "tools-rest", { ...raw, config: { ...raw.config, ...damage } });
    const current = createWeeklyRecord(dir, env, goList, git);
    assert.equal(current.complete, false, JSON.stringify(damage));
    assert.match(
      current.issues.join("\n"),
      /stryker tools-rest: invalid measurement settings/,
    );
    assert.equal(current.counts.survived, 3);
  }
  report(dir, "tools-rest", { ...raw, config: undefined });
  const missing = createWeeklyRecord(dir, env, goList, git);
  assert.equal(missing.complete, false);
  assert.match(
    missing.issues.join("\n"),
    /stryker tools-rest: invalid measurement settings/,
  );
  assert.equal(missing.counts.survived, 3);
  report(dir, "tools-rest", {
    ...raw,
    config: { ...raw.config, incremental: false, force: false },
  });
  const fresh = createWeeklyRecord(dir, env, goList, git);
  assert.deepEqual(fresh.issues, []);
  assert.equal(fresh.settings.typescript, "7.0.2");
  assert.equal(fresh.settings.tapRunner, "10.1.1");
});

test("weekly TAP evidence requires permitted tests and the configured runner while allowing related tests to change", (t) => {
  const { dir } = matrix(t);
  const raw = producer();
  const baseline = createWeeklyRecord(dir, env, goList, git);
  for (const damage of [
    { testFiles: [] },
    { testFiles: [Object.keys(EXCLUDED_TEST_FILES)[0]] },
    { testFiles: [".github/tools/src/scripts/../release/action.test.ts"] },
    { testFiles: [".github/tools/src/scripts/c.ts"] },
    { testFiles: ["other.test.ts"] },
    { testFiles: [...raw.config.tap.testFiles, ...raw.config.tap.testFiles] },
    { forceBail: false },
    { nodeArgs: [] },
  ]) {
    report(dir, "tools-rest", {
      ...raw,
      config: { ...raw.config, tap: { ...raw.config.tap, ...damage } },
    });
    const current = createWeeklyRecord(dir, env, goList, git);
    assert.equal(current.complete, false, JSON.stringify(damage));
    assert.match(
      current.issues.join("\n"),
      /stryker tools-rest: invalid measurement settings/,
    );
  }
  const testFiles = [".github/tools/src/scripts/another.test.ts"];
  report(dir, "tools-rest", {
    ...raw,
    config: { ...raw.config, tap: { ...raw.config.tap, testFiles } },
  });
  const changed = createWeeklyRecord(dir, env, goList, git);
  assert.deepEqual(changed.issues, []);
  assert.equal(comparable(changed, baseline), true);
});
