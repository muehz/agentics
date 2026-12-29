import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { evalsRoster, weeklyTargets } from "./mutation-weekly.ts";
import { ENGINE_TARGETS } from "./mutation-source.ts";
import {
  createWeeklyRecord,
  writeWeeklyRecord,
  comparable,
  recordName,
  parseWeeklyRecord,
} from "./mutation-record.ts";
import { EXCLUDED_TEST_FILES } from "./mutation-config-values.ts";
import { parseStrykerShard } from "./mutation-shards.ts";
import {
  goTarget,
  gremlinsResult,
  strykerReport,
  strykerTarget,
} from "./testing/mutation-reports.ts";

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
  const sourceFile = strykerTarget("tools-rest-1");
  report(
    dir,
    "tools-rest-1",
    strykerReport("tools-rest-1", {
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
  for (const { tool, id, target } of weeklyTargets) {
    if (tool === "stryker") {
      report(
        fixture.dir,
        id,
        strykerReport(target, {
          [strykerTarget(target, ".github/tools/src/release/commands/a.ts")]: {
            source: "x",
            mutants: [],
          },
        }),
      );
    } else {
      const { pkg, file } = goTarget(target, "./internal/other");
      report(fixture.dir, id, {
        packages: [
          {
            pkg,
            baseline: { pkg, ok: true },
            result:
              id !== "hook"
                ? gremlinsResult(undefined, file)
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
    .map(({ target }) => {
      const { pkg, file } = goTarget(target, "./internal/other");
      return env.GITHUB_SHA + ":hooks/go/" + pkg.slice(2) + "/" + file;
    });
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
  assert.deepEqual(record.tools, { gremlins: "v0.6.0", stryker: "10.2.0" });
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

// The literal pins the default roster's record bytes. Any change to its serialized evidence, including a new field, a
// reordered key or a changed target, breaks comparison with published records. A sharded target's fixture names real
// files of its shard, so its report digest follows the shard's files and is replaced on both sides.
const shardDigest = "f".repeat(64);
function isShardedTarget(target: string): boolean {
  return (
    target.startsWith("flow-") ||
    target.startsWith("shellwords-") ||
    parseStrykerShard(target) !== undefined
  );
}
const pinnedDefaultRecord = {
  format: 1,
  run: "417",
  attempt: "2",
  runNumber: 115,
  repository: "owner/repo",
  branch: "main",
  event: "schedule",
  workflow: ".github/workflows/validate.yml",
  sha: "dddddddddddddddddddddddddddddddddddddddd",
  tools: {
    gremlins: "v0.6.0",
    stryker: "10.2.0",
  },
  targets: [
    ...[
      "shellwords-1",
      "shellwords-2",
      "shellwords-3",
      "shellwords-4",
      "shellwords-5",
    ].map((target) => ({ tool: "gremlins", target, id: target })),
    {
      tool: "gremlins",
      target: "./internal/commandguard",
      id: "commandguard",
    },
    {
      tool: "gremlins",
      target: "./internal/secretsguard",
      id: "secretsguard",
    },
    {
      tool: "gremlins",
      target: "./cmd/hook",
      id: "hook",
    },
    ...["flow-1", "flow-2", "flow-3"].map((target) => ({
      tool: "gremlins",
      target,
      id: target,
    })),
    {
      tool: "gremlins",
      target: "./internal/conformance",
      id: "go-conformance",
    },
    {
      tool: "gremlins",
      target: "rest",
      id: "rest",
    },
    ...["conformance-1", "conformance-2", "conformance-3", "conformance-4"].map(
      (target) => ({ tool: "stryker", target, id: target }),
    ),
    {
      tool: "stryker",
      target: ".github/tools/src/release/commands",
      id: "commands",
    },
    ...["release-rest-1", "release-rest-2"].map((target) => ({
      tool: "stryker",
      target,
      id: target,
    })),
    ...["tools-rest-1", "tools-rest-2", "tools-rest-3", "tools-rest-4"].map(
      (target) => ({ tool: "stryker", target, id: target }),
    ),
  ],
  settings: {
    gremlins: [
      "unleash",
      "--workers",
      "4",
      "--output",
      "<report>",
      "--exclude-files",
      "/",
      "<package>",
    ],
    typescript: "7.1.2",
    tapRunner: "10.2.0",
    stryker: {
      checkers: [],
      checkerNodeArgs: [],
      plugins: ["@stryker-mutator/*"],
      appendPlugins: [],
      dryRunOnly: false,
      ignorePatterns: [],
      ignoreStatic: false,
      ignorers: [],
      mutator: {
        plugins: null,
        excludedMutations: [],
        legacyDecorators: true,
      },
      testFiles: [],
      testRunnerNodeArgs: [],
      disableBail: false,
      allowEmpty: false,
      maxConcurrentTestRunners: 9007199254740991,
      maxTestRunnerReuse: 0,
      inPlace: false,
      symlinkNodeModules: true,
      timeoutMS: 5000,
      timeoutFactor: 1.5,
      testRunner: "tap",
      mutate: [
        ".github/tools/src/**/*.ts",
        "!.github/tools/src/**/*.test.ts",
        "!.github/tools/src/**/testing/**",
        "!.github/tools/src/evals/**",
        "!.github/tools/src/scripts/mutation-config.ts",
        "!.github/tools/src/scripts/mutation-config-values.ts",
        "!.github/tools/src/scripts/mutation-source.ts",
      ],
      coverageAnalysis: "perTest",
      disableTypeChecks:
        "**/{test,src,lib}/**/*.{js,ts,jsx,tsx,mjs,mts,cts,cjs}",
      tsconfigFile: "stryker.no-tsconfig.json",
      reporters: ["clear-text", "progress-append-only", "json"],
      jsonReporter: {
        fileName: "reports/mutation/stryker.json",
      },
      tempDirName: ".stryker-tmp",
      concurrency: 4,
      dryRunTimeoutMinutes: 30,
      tap: {
        nodeArgs: ["--test-reporter=tap"],
        forceBail: true,
      },
      fresh: true,
    },
  },
  exclusions: [
    ".github/tools/src/conformance/domains/tools/exec.test.ts",
    ".github/tools/src/release/action.test.ts",
    ".github/tools/src/release/level-parity.test.ts",
    ".github/tools/src/release/plugin.e2e.test.ts",
    ".github/tools/src/release/plugin.test.ts",
    ".github/tools/src/release/zero-deps.test.ts",
  ],
  issues: [],
  counts: {
    killed: 12,
    survived: 2,
    uncovered: 0,
    timedOut: 0,
    excluded: 0,
    nonviable: 1,
  },
  receipts: [
    ...[
      "shellwords-1",
      "shellwords-2",
      "shellwords-3",
      "shellwords-4",
      "shellwords-5",
    ].map((target) => ({
      run: "417",
      attempt: "2",
      tool: "gremlins",
      target,
      success: true,
      sha256: shardDigest,
    })),
    {
      run: "417",
      attempt: "2",
      tool: "gremlins",
      target: "./internal/commandguard",
      success: true,
      sha256:
        "d67110b3e136cd9e6f8ff4af1bfa93c8e27f6594fa99e18f56a4b784b6014547",
    },
    {
      run: "417",
      attempt: "2",
      tool: "gremlins",
      target: "./internal/secretsguard",
      success: true,
      sha256:
        "0322f87f241512ac854e192dce80471bb452256685c858cd881ece591f38ce99",
    },
    {
      run: "417",
      attempt: "2",
      tool: "gremlins",
      target: "./cmd/hook",
      success: true,
      sha256:
        "332a042e7d847850806278ffd4c960f4288e29a973d4a1cd8852b0d41e64cf9e",
    },
    ...["flow-1", "flow-2", "flow-3"].map((target) => ({
      run: "417",
      attempt: "2",
      tool: "gremlins",
      target,
      success: true,
      sha256: shardDigest,
    })),
    {
      run: "417",
      attempt: "2",
      tool: "gremlins",
      target: "./internal/conformance",
      success: true,
      sha256:
        "c2aba9b73cc356b2d43f89f045139ac7cb8bb571ff670b7c7e3e690259f589b6",
    },
    {
      run: "417",
      attempt: "2",
      tool: "gremlins",
      target: "rest",
      success: true,
      sha256:
        "780cf893bedcc2dfb4cd93ca5b0ea596abd21a827d2be3d1c8c8587966aaa5c1",
    },
    ...["conformance-1", "conformance-2", "conformance-3", "conformance-4"].map(
      (target) => ({
        run: "417",
        attempt: "2",
        tool: "stryker",
        target,
        success: true,
        sha256: shardDigest,
      }),
    ),
    {
      run: "417",
      attempt: "2",
      tool: "stryker",
      target: ".github/tools/src/release/commands",
      success: true,
      sha256:
        "3d1fa2160b1abb9b3da40caf1a8c8b4d76ea9eb20f0e3c48176b4e9c75252432",
    },
    ...["release-rest-1", "release-rest-2"].map((target) => ({
      run: "417",
      attempt: "2",
      tool: "stryker",
      target,
      success: true,
      sha256: shardDigest,
    })),
    ...["tools-rest-1", "tools-rest-2", "tools-rest-3", "tools-rest-4"].map(
      (target) => ({
        run: "417",
        attempt: "2",
        tool: "stryker",
        target,
        success: true,
        sha256: shardDigest,
      }),
    ),
  ],
  survivors: [
    {
      tool: "gremlins",
      file: "hooks/go/cmd/hook/code.go",
      mutator: "CONDITIONALS_NEGATION",
      source: "x != y",
      count: 2,
      lines: [1, 3],
    },
  ],
  complete: true,
};

test("the default roster writes the pinned record bytes", (t) => {
  const { dir, file } = matrix(t);
  const record = createWeeklyRecord(dir, env, goList, git);
  for (const receipt of record.receipts)
    if (isShardedTarget(receipt.target)) receipt.sha256 = shardDigest;
  writeWeeklyRecord(file, record);
  assert.equal(
    fs.readFileSync(file, "utf8"),
    JSON.stringify(pinnedDefaultRecord) + "\n",
  );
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
  assert.ok(current.settings.gremlins!.includes("--exclude-files"));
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
  return strykerReport("tools-rest-1", {
    [strykerTarget("tools-rest-1")]: {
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
    report(dir, "tools-rest-1", { ...raw, framework });
    const current = createWeeklyRecord(dir, env, goList, git);
    assert.equal(
      current.complete,
      false,
      JSON.stringify(framework) ?? "missing framework",
    );
    assert.match(
      current.issues.join("\n"),
      /stryker tools-rest-1: invalid framework/,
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
    {
      mutator: {
        plugins: null,
        excludedMutations: ["UpdateOperator"],
        legacyDecorators: true,
      },
    },
    {
      mutator: {
        plugins: null,
        excludedMutations: [],
        legacyDecorators: false,
      },
    },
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
    report(dir, "tools-rest-1", {
      ...raw,
      config: { ...raw.config, ...damage },
    });
    const current = createWeeklyRecord(dir, env, goList, git);
    assert.equal(current.complete, false, JSON.stringify(damage));
    assert.match(
      current.issues.join("\n"),
      /stryker tools-rest-1: invalid measurement settings/,
    );
    assert.equal(current.counts.survived, 3);
  }
  report(dir, "tools-rest-1", { ...raw, config: undefined });
  const missing = createWeeklyRecord(dir, env, goList, git);
  assert.equal(missing.complete, false);
  assert.match(
    missing.issues.join("\n"),
    /stryker tools-rest-1: invalid measurement settings/,
  );
  assert.equal(missing.counts.survived, 3);
  report(dir, "tools-rest-1", {
    ...raw,
    config: { ...raw.config, incremental: false, force: false },
  });
  const fresh = createWeeklyRecord(dir, env, goList, git);
  assert.deepEqual(fresh.issues, []);
  assert.equal(fresh.settings.typescript, "7.1.2");
  assert.equal(fresh.settings.tapRunner, "10.2.0");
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
    report(dir, "tools-rest-1", {
      ...raw,
      config: { ...raw.config, tap: { ...raw.config.tap, ...damage } },
    });
    const current = createWeeklyRecord(dir, env, goList, git);
    assert.equal(current.complete, false, JSON.stringify(damage));
    assert.match(
      current.issues.join("\n"),
      /stryker tools-rest-1: invalid measurement settings/,
    );
  }
  const testFiles = [".github/tools/src/scripts/another.test.ts"];
  report(dir, "tools-rest-1", {
    ...raw,
    config: { ...raw.config, tap: { ...raw.config.tap, testFiles } },
  });
  const changed = createWeeklyRecord(dir, env, goList, git);
  assert.deepEqual(changed.issues, []);
  assert.equal(comparable(changed, baseline), true);
});

const evals = { roster: evalsRoster };
const rehearsal = { roster: evalsRoster, rehearsal: true };
const dispatch = { ...env, GITHUB_EVENT_NAME: "workflow_dispatch" };
const noGit = () => {
  throw new Error("the engine roster binds no Go sources");
};

function engineMatrix(t: TestContext, testFiles?: (id: string) => unknown) {
  const fixture = temp(t);
  for (const { id, sources, tests } of ENGINE_TARGETS) {
    const raw = strykerReport(id, {
      [sources[0]!]: {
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
    const value = {
      ...raw,
      config: {
        ...raw.config,
        tap: { ...raw.config.tap, testFiles: testFiles?.(id) ?? tests },
      },
    };
    const folder = path.join(fixture.dir, "evals-mutation-417-2-" + id);
    fs.mkdirSync(folder, { recursive: true });
    const bytes = JSON.stringify(value);
    fs.writeFileSync(path.join(folder, "stryker.json"), bytes);
    fs.writeFileSync(
      path.join(folder, "receipt.json"),
      JSON.stringify({
        run: "417",
        attempt: "2",
        tool: "stryker",
        target: id,
        success: true,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      }),
    );
  }
  return fixture;
}

test("an engine record carries only the Stryker toolchain and binds no Go sources", (t) => {
  const { dir, file } = engineMatrix(t);
  const record = createWeeklyRecord(dir, env, undefined, noGit, evals);
  assert.deepEqual(record.issues, []);
  assert.equal(record.complete, true);
  assert.deepEqual(record.tools, { stryker: "10.2.0" });
  assert.equal("gremlins" in record.settings, false);
  assert.deepEqual(record.targets, evalsRoster.targets);
  assert.equal(record.counts.survived, 4);
  assert.deepEqual(
    record.survivors.map((group) => group.file),
    ENGINE_TARGETS.map(({ sources }) => sources[0]),
  );
  assert.equal(recordName(record, evalsRoster), "evals-weekly-record-417-2");
  writeWeeklyRecord(file, record, evals);
  assert.deepEqual(
    parseWeeklyRecord(JSON.parse(fs.readFileSync(file, "utf8")), evals),
    record,
  );
  const { tools: _tools, ...rest } = record;
  for (const tools of [
    { gremlins: "v0.6.0", stryker: "10.2.0" },
    { stryker: "unknown" },
  ])
    assert.throws(
      () => parseWeeklyRecord({ ...rest, tools }, evals),
      /invalid weekly metadata/,
    );
});

test("each roster's reader rejects the other roster's record", (t) => {
  const engineRecord = createWeeklyRecord(
    engineMatrix(t).dir,
    env,
    undefined,
    noGit,
    evals,
  );
  const defaultRecord = createWeeklyRecord(matrix(t).dir, env, goList, git);
  assert.throws(() => parseWeeklyRecord(engineRecord), /invalid weekly/);
  assert.throws(
    () => parseWeeklyRecord(defaultRecord, evals),
    /invalid weekly/,
  );
  // With matching toolchains the targets still differ.
  assert.throws(
    () => parseWeeklyRecord({ ...engineRecord, tools: defaultRecord.tools }),
    /incompatible weekly/,
  );
  assert.throws(
    () =>
      parseWeeklyRecord({ ...defaultRecord, tools: engineRecord.tools }, evals),
    /incompatible weekly/,
  );
  assert.equal(comparable(engineRecord, defaultRecord), false);
  assert.equal(comparable(defaultRecord, engineRecord), false);
});

test("an engine survivor may name only an engine source and only Stryker", (t) => {
  const record = createWeeklyRecord(
    engineMatrix(t).dir,
    env,
    undefined,
    noGit,
    evals,
  );
  const group = record.survivors[0]!;
  for (const damage of [
    { tool: "gremlins", file: "hooks/go/cmd/hook/code.go" },
    { file: ".github/tools/src/scripts/c.ts" },
    { file: ".github/tools/src/evals/bank/structure.test.ts" },
  ])
    assert.throws(
      () =>
        parseWeeklyRecord(
          {
            ...record,
            survivors: [{ ...group, ...damage }, ...record.survivors.slice(1)],
          },
          evals,
        ),
      /invalid weekly survivor/,
    );
});

test("an engine target may run only its own listed tests", (t) => {
  const other = ENGINE_TARGETS[0]!.tests[0]!;
  for (const files of [
    [".github/tools/src/scripts/ci-last-green.test.ts"],
    [other],
    [],
  ]) {
    const { dir } = engineMatrix(t, (id) =>
      id === "evals-digest" ? files : undefined,
    );
    const record = createWeeklyRecord(dir, env, undefined, noGit, evals);
    assert.deepEqual(
      record.issues,
      ["stryker evals-digest: invalid measurement settings"],
      JSON.stringify(files),
    );
  }
  const { dir } = engineMatrix(t, (id) =>
    id === "evals-digest" ? [ENGINE_TARGETS[1]!.tests[1]!] : undefined,
  );
  assert.deepEqual(
    createWeeklyRecord(dir, env, undefined, noGit, evals).issues,
    [],
  );
});

for (const kind of ["sources", "tests"] as const)
  test(`an engine record is bound to its targets' ${kind}, not only their ids`, (t) => {
    const create = () =>
      createWeeklyRecord(engineMatrix(t).dir, env, undefined, noGit, evals);
    const prior = create();
    // A target's files must exist on disk, so the selection changes by dropping one.
    const files = ENGINE_TARGETS.find(({ id }) => id === "evals-record")![
      kind
    ] as string[];
    const dropped = files.pop()!;
    t.after(() => files.push(dropped));
    const current = create();
    assert.deepEqual(current.issues, []);
    assert.deepEqual(current.targets, prior.targets);
    assert.equal(comparable(current, prior), false);
    assert.throws(
      () => parseWeeklyRecord(prior, evals),
      /incompatible weekly format, targets or settings/,
    );
    assert.deepEqual(parseWeeklyRecord(current, evals), current);
  });

test("the default roster's settings carry no engine selection", (t) => {
  const record = createWeeklyRecord(matrix(t).dir, env, goList, git);
  assert.deepEqual(Object.keys(record.settings), [
    "gremlins",
    "typescript",
    "tapRunner",
    "stryker",
  ]);
});

test("only an engine rehearsal's current record may come from a manual dispatch", (t) => {
  const { dir, file } = engineMatrix(t);
  const record = createWeeklyRecord(dir, dispatch, undefined, noGit, rehearsal);
  assert.equal(record.event, "workflow_dispatch");
  assert.equal(record.complete, true);
  writeWeeklyRecord(file, record, rehearsal);
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(parseWeeklyRecord(stored, rehearsal), record);
  // Downloaded records are read without the rehearsal option.
  assert.throws(
    () => parseWeeklyRecord(stored, evals),
    /invalid weekly metadata/,
  );
  assert.throws(
    () => writeWeeklyRecord(file, record, evals),
    /invalid weekly metadata/,
  );
  for (const [overrides, options] of [
    [dispatch, evals],
    [dispatch, {}],
    [env, rehearsal],
  ] as const)
    assert.throws(
      () => createWeeklyRecord(dir, overrides, undefined, noGit, options),
      /invalid weekly metadata/,
    );
  assert.throws(
    () =>
      createWeeklyRecord(matrix(t).dir, dispatch, goList, git, {
        rehearsal: true,
      }),
    /--rehearsal requires --roster evals/,
  );
  // A rehearsal compares with scheduled records, never with another dispatch.
  const scheduled = createWeeklyRecord(dir, env, undefined, noGit, evals);
  assert.equal(comparable(record, scheduled), true);
  assert.equal(comparable(record, record), false);
  assert.equal(comparable(scheduled, record), false);
});
