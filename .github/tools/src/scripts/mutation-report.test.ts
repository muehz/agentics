import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import type { TestContext } from "node:test";
import { parseWeeklyRecord, type WeeklyRecord } from "./mutation-record.ts";
import { ENGINE_TARGETS } from "./mutation-source.ts";
import { evalsRoster, weeklyTargets } from "./mutation-weekly.ts";
import {
  goTarget,
  gremlinsResult,
  strykerReport,
} from "./testing/mutation-reports.ts";
import {
  strykerSection,
  gremlinsSection,
  render,
  cell,
  collect,
  entriesMarkdown,
  applyLedger,
} from "./mutation-report.ts";

const weeklyFile = ".github/tools/src/conformance/weekly-example.ts";
const goFixtureFile = "weekly_fixture.go";
const restFixturePackage = "./internal/weeklyfixture";

function weeklyFixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-summary-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const artifacts = path.join(dir, "artifacts");
  const record = path.join(dir, "record.json");
  const ledger = path.join(dir, "ledger.json");
  const preload = path.join(dir, "preload.mjs");
  const calls = path.join(dir, "gh-calls");
  const responses = path.join(dir, "gh-responses.json");
  const goSources = weeklyTargets
    .filter(({ tool }) => tool === "gremlins")
    .map(({ target }) => {
      const { pkg, file } = goTarget(target, restFixturePackage, goFixtureFile);
      return path.posix.join("hooks/go", pkg, file);
    });
  const env = {
    ...process.env,
    NODE_OPTIONS: "",
    GH_TOKEN: "",
    GITHUB_RUN_ID: "420",
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_RUN_NUMBER: "20",
    GITHUB_REPOSITORY: "owner/repo",
    GITHUB_SHA: execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim(),
    GITHUB_EVENT_NAME: "schedule",
    GITHUB_REF: "refs/heads/main",
    GITHUB_WORKFLOW_REF:
      "owner/repo/.github/workflows/validate.yml@refs/heads/main",
    DEFAULT_BRANCH: "main",
    GREMLINS_VERSION: "v0.6.0",
  };
  fs.writeFileSync(ledger, "[]");
  fs.writeFileSync(
    preload,
    `import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
const { spawnSync, execFileSync } = cp;
cp.spawnSync = (command, ...args) => command === 'go'
  ? { status: 0, stdout: 'github.com/muehz/agentics/hooks/go/internal/weeklyfixture\\n' }
  : spawnSync(command, ...args);
cp.execFileSync = (command, args, ...rest) => {
  if (command === 'git' && args[0] === 'cat-file' && args[1] === 'blob') {
    const sources = ${JSON.stringify(goSources)};
    const prefix = ${JSON.stringify(env.GITHUB_SHA + ":")};
    if (args[2]?.startsWith(prefix) && sources.includes(args[2].slice(prefix.length))) {
      return 'package weeklyfixture\\nvar sum = 1 + 2\\n';
    }
  }
  if (command !== 'gh') return execFileSync(command, args, ...rest);
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
  const fixture = JSON.parse(fs.readFileSync(${JSON.stringify(responses)}, 'utf8'));
  if (args[0] === 'api' && Object.hasOwn(fixture, args.at(-1))) {
    return JSON.stringify(fixture[args.at(-1)]);
  }
  if (args[0] === 'run' && args[1] === 'download' && fixture.record) {
    const folder = args[args.indexOf('--dir') + 1];
    fs.writeFileSync(path.join(folder, 'record.json'), JSON.stringify(fixture.record));
    return '';
  }
  throw new Error('unexpected fixture command: ' + JSON.stringify(args));
};
syncBuiltinESMExports();
`,
  );
  const paths: Record<string, string> = {
    conformance: weeklyFile,
    commands: ".github/tools/src/release/commands/weekly-example.ts",
    "release-rest": ".github/tools/src/release/weekly-example.ts",
    "tools-rest": ".github/tools/src/scripts/weekly-example.ts",
  };
  for (const { tool, target, id } of weeklyTargets) {
    const folder = path.join(artifacts, `mutation-420-2-${id}`);
    fs.mkdirSync(folder, { recursive: true });
    const { pkg, file } = goTarget(target, restFixturePackage, goFixtureFile);
    const statuses = [
      "Survived",
      "Survived",
      "Killed",
      "NoCoverage",
      "Timeout",
      "Ignored",
      "CompileError",
    ];
    const raw = JSON.stringify(
      tool === "gremlins"
        ? {
            packages: [
              {
                pkg,
                baseline: { pkg, ok: true },
                result: gremlinsResult([
                  {
                    file_name: file,
                    mutations: [
                      {
                        line: 2,
                        column: 13,
                        type: "ARITHMETIC_BASE",
                        status: "KILLED",
                      },
                    ],
                  },
                ]),
              },
            ],
          }
        : strykerReport(target, {
            [paths[id]!]: {
              source: "// first\na++\na++",
              mutants:
                id === "conformance"
                  ? statuses.map((status, i) => ({
                      id: String(i),
                      status,
                      mutatorName: "UpdateOperator",
                      location: { start: { line: i === 0 ? 2 : 3 } },
                    }))
                  : [],
            },
          }),
    );
    fs.writeFileSync(path.join(folder, `${tool}.json`), raw);
    fs.writeFileSync(
      path.join(folder, "receipt.json"),
      JSON.stringify({
        run: "420",
        attempt: "2",
        tool,
        target,
        success: true,
        sha256: createHash("sha256").update(raw).digest("hex"),
      }),
    );
  }
  const invoke = (
    options: string[] = [],
    out = record,
    token = "",
    extra: NodeJS.ProcessEnv = {},
  ) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        pathToFileURL(preload).href,
        path.join(import.meta.dirname, "mutation-report.ts"),
        "--weekly",
        "--dir",
        artifacts,
        "--record",
        out,
        "--ledger",
        ledger,
        ...options,
      ],
      { encoding: "utf8", env: { ...env, GH_TOKEN: token, ...extra } },
    );
  return { artifacts, record, ledger, calls, responses, env, invoke };
}

test("weekly CLI reports a complete first run as unclassified and writes a seed record", (t) => {
  const { invoke, record, env } = weeklyFixture(t);
  const run = invoke();
  assert.equal(run.status, 0, run.stderr);
  const seed = JSON.parse(fs.readFileSync(record, "utf8"));
  assert.equal(seed.complete, true);
  assert.deepEqual(seed.counts, {
    killed: 10,
    survived: 2,
    uncovered: 1,
    timedOut: 1,
    excluded: 1,
    nonviable: 1,
  });
  assert.match(
    run.stdout,
    new RegExp(`Current run 420, attempt 2.*${env.GITHUB_SHA}`),
  );
  assert.match(run.stdout, /No baseline: weekly history unavailable/);
  assert.match(run.stdout, /Unclassified survivors: 2/);
  assert.doesNotMatch(run.stdout, /New survivors:/);
  assert.match(run.stdout, /Configured test exclusions/);
});

function pairedHistory(
  responses: string,
  current: WeeklyRecord,
  count: number,
) {
  const priorRun = 419;
  const priorAttempt = 3;
  const priorSha = "b".repeat(40);
  const artifact = `weekly-mutation-${priorRun}-${priorAttempt}`;
  const prior: WeeklyRecord = {
    ...current,
    run: String(priorRun),
    attempt: String(priorAttempt),
    runNumber: 19,
    sha: priorSha,
    receipts: current.receipts.map((receipt) => ({
      ...receipt,
      run: String(priorRun),
      attempt: String(priorAttempt),
    })),
    // The same identity moves to different lines and has a different multiplicity.
    survivors: [
      { ...current.survivors[0]!, lines: Array<number>(count).fill(19), count },
    ],
    counts: { ...current.counts, survived: count },
  };
  const root = "repos/owner/repo/actions/";
  fs.writeFileSync(
    responses,
    JSON.stringify({
      [`${root}workflows/validate.yml/runs?event=schedule&branch=main&per_page=100`]:
        [
          {
            total_count: 1,
            workflow_runs: [
              {
                id: priorRun,
                run_number: 19,
                run_attempt: priorAttempt,
                status: "completed",
                head_sha: priorSha,
                head_branch: "main",
                path: current.workflow,
                event: "schedule",
                repository: { full_name: current.repository },
                head_repository: { full_name: current.repository },
              },
            ],
          },
        ],
      [`${root}runs/${priorRun}/artifacts?name=${artifact}&per_page=100`]: [
        {
          total_count: 1,
          artifacts: [
            {
              name: artifact,
              expired: false,
              workflow_run: {
                id: priorRun,
                head_sha: priorSha,
                head_branch: "main",
              },
            },
          ],
        },
      ],
      [`${root}runs/${priorRun}/attempts/${priorAttempt}/jobs?per_page=100`]: [
        {
          total_count: 1,
          jobs: [
            {
              name: "Weekly checks / Weekly mutation evidence",
              status: "completed",
              conclusion: "success",
              run_id: priorRun,
              run_attempt: priorAttempt,
              head_sha: priorSha,
              steps: [
                {
                  name: "Publish weekly mutation record",
                  conclusion: "success",
                },
              ],
            },
          ],
        },
      ],
      record: prior,
    }),
  );
  return priorSha;
}

test("weekly CLI compares the published attempt by count and shows file and current lines", (t) => {
  const { invoke, record, ledger, calls, responses } = weeklyFixture(t);
  const first = invoke();
  assert.equal(first.status, 0, first.stderr);
  const current: WeeklyRecord = JSON.parse(fs.readFileSync(record, "utf8"));
  const sha = pairedHistory(responses, current, 1);
  const compared = invoke([], record, "fixture");
  assert.equal(compared.status, 0, compared.stderr);
  assert.match(
    compared.stdout,
    new RegExp(`Baseline run 419, attempt 3.*${sha}`),
  );
  assert.match(
    compared.stdout,
    /\*\*New survivors: 1\*\* · Existing survivors: 1/,
  );
  const row = compared.stdout
    .split("\n")
    .find((line) => line.includes(weeklyFile));
  assert.equal(
    row,
    `| stryker | ${weeklyFile} | 2, 3 | UpdateOperator | a++ | **1** | 1 |`,
  );
  assert.match(
    compared.stdout,
    /Killed 10, survived 2, timed out 1, uncovered 1, excluded 1, nonviable 1/,
  );
  assert.match(fs.readFileSync(calls, "utf8"), /"run","download","419"/);

  const { tool, file, mutator, source } = current.survivors[0]!;
  fs.writeFileSync(
    ledger,
    JSON.stringify([
      { tool, file, mutator, source, reason: "equivalent" },
      {
        tool,
        file,
        mutator,
        source: "different",
        reason: "<img src=x> | **unchecked**",
      },
    ]),
  );
  const filtered = invoke([], record, "fixture");
  assert.equal(filtered.status, 0, filtered.stderr);
  assert.match(filtered.stdout, /New survivors: 0\*\* · Existing survivors: 0/);
  assert.match(filtered.stdout, /Matched equivalents: 2/);
  assert.match(filtered.stdout, /Stale ledger entries \(1\)/);
  assert.match(
    filtered.stdout,
    /&#60;img src=x&#62; &#124; &#42;&#42;unchecked&#42;&#42;/,
  );
  assert.doesNotMatch(filtered.stdout, /<img|\*\*unchecked\*\*/);
  assert.equal(JSON.parse(fs.readFileSync(record, "utf8")).counts.survived, 2);
});

test("weekly CLI rejects a missing or invalid ledger before consulting history", (t) => {
  const { invoke, record, ledger, calls } = weeklyFixture(t);
  fs.unlinkSync(ledger);
  for (const [content, diagnosis] of [
    [undefined, "missing file"],
    ["[", "malformed JSON"],
    ["[{}]", "invalid tool"],
  ] as const) {
    if (content !== undefined) fs.writeFileSync(ledger, content);
    const run = invoke([], record, "fixture");
    assert.equal(run.status, 1, run.stderr);
    const diagnostic: WeeklyRecord = JSON.parse(
      fs.readFileSync(record, "utf8"),
    );
    assert.equal(diagnostic.complete, false);
    assert.equal(diagnostic.receipts.length, weeklyTargets.length);
    assert.match(
      run.stdout,
      new RegExp(`weekly equivalence ledger.*: ${diagnosis}`),
    );
    assert.match(run.stdout, /Unclassified survivors: 2/);
    assert.doesNotMatch(
      run.stdout,
      /New survivors:|Matched equivalents:|Stale ledger entries/,
    );
    assert.equal(fs.existsSync(calls), false);
  }
});

test("weekly CLI withholds history when workflow outcomes or matrix artifacts are incomplete", (t) => {
  const { invoke, record, artifacts, calls, ledger } = weeklyFixture(t);
  fs.writeFileSync(
    ledger,
    JSON.stringify([
      {
        tool: "stryker",
        file: weeklyFile,
        mutator: "UpdateOperator",
        source: "a++",
        reason: "equivalent",
      },
    ]),
  );
  const cases = [
    {
      flags: ["--matrix-result", "failure"],
      issue: /mutation matrix did not succeed/,
    },
    {
      flags: ["--download-outcome", "failure"],
      issue: /mutation artifact download did not succeed/,
    },
    {
      flags: ["--download-outcome", ""],
      issue: /mutation artifact download did not succeed/,
    },
    {
      flags: [],
      issue: /gremlins .\/internal\/shellwords: missing artifact/,
      missing: true,
    },
  ];
  for (const { flags, issue, missing } of cases) {
    if (missing)
      fs.renameSync(
        path.join(artifacts, "mutation-420-2-shellwords"),
        path.join(path.dirname(artifacts), "moved"),
      );
    const run = invoke(flags, record, "fixture");
    assert.equal(run.status, 1, run.stderr);
    const diagnostic: WeeklyRecord = JSON.parse(
      fs.readFileSync(record, "utf8"),
    );
    assert.equal(diagnostic.complete, false);
    assert.equal(
      diagnostic.receipts.length,
      weeklyTargets.length - Number(missing ?? false),
    );
    assert.match(run.stdout, issue);
    assert.match(run.stdout, /Observed terminal outcomes \(partial\)/);
    assert.match(run.stdout, /Unclassified survivors: 2/);
    assert.ok(
      run.stdout.includes(
        `| stryker | ${weeklyFile} | 2, 3 | UpdateOperator | a++ | 2 |`,
      ),
    );
    assert.doesNotMatch(
      run.stdout,
      /New survivors:|Matched equivalents:|Stale ledger entries/,
    );
    assert.equal(fs.existsSync(calls), false);
  }
  fs.renameSync(artifacts, path.join(path.dirname(artifacts), "unavailable"));
  const unavailable = invoke([], record, "fixture");
  assert.equal(unavailable.status, 1, unavailable.stderr);
  assert.match(
    unavailable.stdout,
    /Unclassified survivors: none observed in partial evidence/,
  );
  assert.doesNotMatch(unavailable.stdout, /New survivors:/);
  assert.equal(fs.existsSync(calls), false);
});

test("weekly CLI names every affected target before truncating repeated issues", (t) => {
  const { artifacts, ledger, record, invoke } = weeklyFixture(t);
  const noisy = path.join(artifacts, "mutation-420-2-shellwords");
  for (let i = 0; i < 40; i++) {
    fs.writeFileSync(
      path.join(noisy, `extra-${String(i).padStart(2, "0")}.txt`),
      "",
    );
  }
  fs.renameSync(
    path.join(artifacts, "mutation-420-2-tools-rest"),
    path.join(path.dirname(artifacts), "removed"),
  );
  fs.unlinkSync(ledger);
  const run = invoke([], record, "fixture");
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stdout, /weekly equivalence ledger: missing file/);
  assert.match(run.stdout, /stryker tools-rest: missing artifact/);
  assert.match(
    run.stdout,
    /gremlins .\/internal\/shellwords: unexpected extra-00\.txt \(40 issues\)/,
  );
  assert.match(run.stdout, /9 more entries omitted/);
  assert.doesNotMatch(run.stdout, /extra-39\.txt/);
});

test("weekly CLI surfaces a failed write even when all current reports are present", (t) => {
  const { invoke, record, calls } = weeklyFixture(t);
  fs.mkdirSync(record);
  const run = invoke([], record, "fixture");
  assert.equal(run.status, 1);
  assert.match(run.stderr, /cannot write weekly record/);
  assert.match(run.stdout, /Weekly report failed: cannot write weekly record/);
  assert.doesNotMatch(run.stdout, /New survivors:/);
  assert.equal(fs.existsSync(calls), false);
});

test("the default roster writes no publishable output and refuses a rehearsal", (t) => {
  const { invoke, record, calls } = weeklyFixture(t);
  const output = path.join(path.dirname(record), "output");
  const run = invoke([], record, "", { GITHUB_OUTPUT: output });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(fs.existsSync(output), false);
  fs.rmSync(record);
  const refused = invoke(["--rehearsal"], record, "fixture", {
    GITHUB_OUTPUT: output,
    GITHUB_EVENT_NAME: "workflow_dispatch",
  });
  assert.equal(refused.status, 1);
  assert.equal(
    refused.stdout,
    "## Weekly mutation testing\n\nWeekly report failed: --rehearsal requires --roster evals. Survivor classification unavailable.\n",
  );
  assert.equal(fs.existsSync(record), false);
  assert.equal(fs.existsSync(output), false);
  assert.equal(fs.existsSync(calls), false);
});

const engineFile = ENGINE_TARGETS[1]!.sources[0]!;

function engineFixture(t: TestContext, event = "schedule") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-engine-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const artifacts = path.join(dir, "artifacts");
  const record = path.join(dir, "record.json");
  const ledger = path.join(dir, "ledger.json");
  const output = path.join(dir, "output");
  const preload = path.join(dir, "preload.mjs");
  const calls = path.join(dir, "gh-calls");
  const responses = path.join(dir, "gh-responses.json");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_OPTIONS: "",
    GITHUB_RUN_ID: "420",
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_RUN_NUMBER: "20",
    GITHUB_REPOSITORY: "owner/repo",
    GITHUB_SHA: "c".repeat(40),
    GITHUB_EVENT_NAME: event,
    GITHUB_REF: "refs/heads/main",
    GITHUB_WORKFLOW_REF:
      "owner/repo/.github/workflows/validate.yml@refs/heads/main",
    DEFAULT_BRANCH: "main",
    GITHUB_OUTPUT: output,
    GH_TOKEN: "fixture",
  };
  delete env.GREMLINS_VERSION;
  fs.writeFileSync(ledger, "[]");
  fs.writeFileSync(
    responses,
    JSON.stringify({
      "repos/owner/repo/actions/workflows/validate.yml/runs?event=schedule&branch=main&per_page=100":
        [{ total_count: 0, workflow_runs: [] }],
    }),
  );
  fs.writeFileSync(
    preload,
    `import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
const { execFileSync } = cp;
cp.execFileSync = (command, args, ...rest) => {
  if (command === 'git') throw new Error('the engine roster runs no git command');
  if (command !== 'gh') return execFileSync(command, args, ...rest);
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
  const fixture = JSON.parse(fs.readFileSync(${JSON.stringify(responses)}, 'utf8'));
  if (args[0] === 'api' && Object.hasOwn(fixture, args.at(-1))) {
    return JSON.stringify(fixture[args.at(-1)]);
  }
  if (args[0] === 'run' && args[1] === 'download' && fixture.record) {
    const folder = args[args.indexOf('--dir') + 1];
    fs.writeFileSync(path.join(folder, 'record.json'), JSON.stringify(fixture.record));
    return '';
  }
  throw new Error('unexpected fixture command: ' + JSON.stringify(args));
};
syncBuiltinESMExports();
`,
  );
  const write = (id: string, statuses: string[] = [], name = id) => {
    const { sources, tests } = ENGINE_TARGETS.find((e) => e.id === id)!;
    const report = strykerReport(id, {
      [sources[0]!]: {
        source: "// first\na++\nb--\nc\nd",
        mutants: statuses.map((status, i) => ({
          id: String(i),
          status,
          mutatorName: i === 2 ? "BooleanLiteral" : "UpdateOperator",
          location: { start: { line: i + 2 } },
        })),
      },
    });
    const raw = JSON.stringify({
      ...report,
      config: {
        ...report.config,
        tap: { ...report.config.tap, testFiles: tests },
      },
    });
    const folder = path.join(artifacts, `evals-mutation-420-2-${name}`);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "stryker.json"), raw);
    fs.writeFileSync(
      path.join(folder, "receipt.json"),
      JSON.stringify({
        run: "420",
        attempt: "2",
        tool: "stryker",
        target: id,
        success: true,
        sha256: createHash("sha256").update(raw).digest("hex"),
      }),
    );
    return folder;
  };
  for (const { id } of ENGINE_TARGETS)
    write(
      id,
      id === "evals-digest"
        ? ["Survived", "Survived", "Survived", "Killed"]
        : [],
    );
  const invoke = (options: string[] = ["--ledger", ledger]) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        pathToFileURL(preload).href,
        path.join(import.meta.dirname, "mutation-report.ts"),
        "--weekly",
        "--roster",
        "evals",
        "--dir",
        artifacts,
        "--record",
        record,
        ...options,
      ],
      { encoding: "utf8", env },
    );
  const outputs = () =>
    fs.existsSync(output) ? fs.readFileSync(output, "utf8") : "";
  return {
    artifacts,
    record,
    ledger,
    output,
    calls,
    responses,
    write,
    invoke,
    outputs,
  };
}

// Publishes `prior` as the engine record of scheduled run 419, attempt 3.
function engineHistory(responses: string, current: WeeklyRecord) {
  const priorSha = "b".repeat(40);
  const artifact = "evals-weekly-record-419-3";
  const keep = current.survivors.find((group) => group.source === "a++")!;
  const prior: WeeklyRecord = {
    ...current,
    run: "419",
    attempt: "3",
    runNumber: 19,
    sha: priorSha,
    event: "schedule",
    receipts: current.receipts.map((receipt) => ({
      ...receipt,
      run: "419",
      attempt: "3",
    })),
    survivors: [{ ...keep, lines: [9] }],
    counts: { ...current.counts, survived: 1 },
  };
  const root = "repos/owner/repo/actions/";
  fs.writeFileSync(
    responses,
    JSON.stringify({
      [`${root}workflows/validate.yml/runs?event=schedule&branch=main&per_page=100`]:
        [
          {
            total_count: 1,
            workflow_runs: [
              {
                id: 419,
                run_number: 19,
                run_attempt: 3,
                status: "completed",
                head_sha: priorSha,
                head_branch: "main",
                path: current.workflow,
                event: "schedule",
                repository: { full_name: current.repository },
                head_repository: { full_name: current.repository },
              },
            ],
          },
        ],
      [`${root}runs/419/artifacts?name=${artifact}&per_page=100`]: [
        {
          total_count: 1,
          artifacts: [
            {
              name: artifact,
              expired: false,
              workflow_run: {
                id: 419,
                head_sha: priorSha,
                head_branch: "main",
              },
            },
          ],
        },
      ],
      [`${root}runs/419/attempts/3/jobs?per_page=100`]: [
        {
          total_count: 1,
          jobs: [
            {
              name: "Weekly checks / Weekly engine mutation evidence",
              status: "completed",
              conclusion: "success",
              run_id: 419,
              run_attempt: 3,
              head_sha: priorSha,
              steps: [
                {
                  name: "Publish weekly engine mutation record",
                  conclusion: "success",
                },
              ],
            },
          ],
        },
      ],
      record: prior,
    }),
  );
}

function engineLedger(file: string) {
  fs.writeFileSync(
    file,
    JSON.stringify([
      {
        tool: "stryker",
        file: engineFile,
        mutator: "BooleanLiteral",
        source: "c",
        reason: "equivalent",
      },
    ]),
  );
}

test("a first scheduled engine run reports without a baseline and may be published", (t) => {
  const { invoke, record, outputs, calls } = engineFixture(t);
  const run = invoke([]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(
    run.stdout,
    /^## Weekly engine mutation testing\n\nCurrent run 420, attempt 2/,
  );
  assert.doesNotMatch(run.stdout, /rehearsal/i);
  assert.match(run.stdout, /No baseline: no earlier completed weekly run/);
  assert.match(run.stdout, /Unclassified survivors: 3/);
  assert.doesNotMatch(run.stdout, /New survivors:/);
  assert.equal(outputs(), "publishable=true\n");
  const seed: WeeklyRecord = JSON.parse(fs.readFileSync(record, "utf8"));
  assert.deepEqual(seed.tools, { stryker: "10.1.1" });
  assert.deepEqual(seed.targets, evalsRoster.targets);
  assert.equal(parseWeeklyRecord(seed, { roster: evalsRoster }).complete, true);
  assert.match(fs.readFileSync(calls, "utf8"), /event=schedule/);
});

test("a scheduled engine run separates new survivors, known survivors and reviewed equivalents", (t) => {
  const { invoke, record, ledger, responses, outputs } = engineFixture(t);
  assert.equal(invoke().status, 0);
  engineHistory(responses, JSON.parse(fs.readFileSync(record, "utf8")));
  engineLedger(ledger);
  const run = invoke();
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Baseline run 419, attempt 3/);
  assert.match(run.stdout, /\*\*New survivors: 1\*\* · Existing survivors: 1/);
  assert.match(run.stdout, /Matched equivalents: 1/);
  const rows = run.stdout
    .split("\n")
    .filter((line) => line.includes(engineFile));
  assert.deepEqual(rows, [
    `| stryker | ${engineFile} | 3 | UpdateOperator | b-- | **1** | 0 |`,
    `| stryker | ${engineFile} | 2 | UpdateOperator | a++ | 0 | 1 |`,
  ]);
  assert.equal(outputs(), "publishable=true\npublishable=true\n");
});

test("a dispatched engine rehearsal compares with the scheduled record and publishes nothing", (t) => {
  const scheduled = engineFixture(t);
  assert.equal(scheduled.invoke().status, 0);
  const prior = JSON.parse(fs.readFileSync(scheduled.record, "utf8"));
  const { invoke, record, ledger, responses, outputs, calls } = engineFixture(
    t,
    "workflow_dispatch",
  );
  engineHistory(responses, prior);
  engineLedger(ledger);
  const run = invoke(["--ledger", ledger, "--rehearsal"]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stdout,
    /^## Weekly engine mutation testing \(rehearsal\)\n\nRehearsal from a manual dispatch\. This record is not published/,
  );
  assert.match(run.stdout, /Baseline run 419, attempt 3/);
  assert.match(run.stdout, /\*\*New survivors: 1\*\* · Existing survivors: 1/);
  assert.match(run.stdout, /Matched equivalents: 1/);
  assert.equal(outputs(), "publishable=false\n");
  assert.match(fs.readFileSync(calls, "utf8"), /event=schedule/);
  const stored = JSON.parse(fs.readFileSync(record, "utf8"));
  assert.equal(stored.event, "workflow_dispatch");
  assert.equal(stored.complete, true);
  // Baseline lookups read records without the rehearsal option and refuse this one.
  assert.throws(
    () => parseWeeklyRecord(stored, { roster: evalsRoster }),
    /invalid weekly metadata/,
  );
  // A dispatched run without --rehearsal is not a scheduled record either.
  fs.rmSync(record);
  const unmarked = invoke();
  assert.equal(unmarked.status, 1);
  assert.match(
    unmarked.stdout,
    /Weekly report failed: invalid weekly metadata/,
  );
  assert.equal(outputs(), "publishable=false\npublishable=false\n");
});

test("incomplete engine evidence fails with each named problem and is never publishable", (t) => {
  const cases: [
    string,
    (f: ReturnType<typeof engineFixture>) => void,
    string,
  ][] = [
    [
      "missing report",
      ({ artifacts }) =>
        fs.rmSync(path.join(artifacts, "evals-mutation-420-2-evals-record"), {
          recursive: true,
        }),
      "stryker evals-record: missing artifact",
    ],
    [
      "duplicate report",
      ({ write }) => write("evals-digest", ["Survived"], "evals-digest-copy"),
      "duplicate report for evals-digest: evals-mutation-420-2-evals-digest-copy",
    ],
    [
      "unfinished mutants",
      ({ write }) => write("evals-bank", ["Killed", "Pending"]),
      'stryker evals-bank: unfinished "Pending" mutant status',
    ],
    [
      "tool failure",
      ({ artifacts }) =>
        fs.writeFileSync(
          path.join(
            artifacts,
            "evals-mutation-420-2-evals-results",
            "stryker-error.txt",
          ),
          "Original build failed\n",
        ),
      "stryker evals-results: tool failure (stryker-error.txt)",
    ],
  ];
  for (const event of ["schedule", "workflow_dispatch"])
    for (const [label, damage, issue] of cases) {
      const fixture = engineFixture(t, event);
      damage(fixture);
      const run = fixture.invoke(
        event === "schedule"
          ? ["--ledger", fixture.ledger]
          : ["--ledger", fixture.ledger, "--rehearsal"],
      );
      assert.equal(run.status, 1, label);
      assert.ok(run.stdout.includes("- " + issue), label + "\n" + run.stdout);
      assert.match(run.stdout, /Observed terminal outcomes \(partial\)/);
      assert.equal(fixture.outputs(), "publishable=false\n", label);
      const diagnostic = JSON.parse(fs.readFileSync(fixture.record, "utf8"));
      assert.equal(diagnostic.complete, false, label);
      assert.equal(diagnostic.issues.length, 1, label);
      assert.ok(diagnostic.issues[0].startsWith(issue), label);
      assert.equal(diagnostic.event, event, label);
      assert.equal(fs.existsSync(fixture.calls), false, label);
    }
});

test("survivors alone never fail an engine run", (t) => {
  const { write, invoke, outputs } = engineFixture(t);
  for (const { id } of ENGINE_TARGETS) write(id, ["Survived", "Survived"]);
  const run = invoke();
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Unclassified survivors: 8/);
  assert.equal(outputs(), "publishable=true\n");
});

test("falsy report artifacts retain the existing no-result classification", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-falsy-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const scope = path.join(dir, "scope.json");
  const result = path.join(dir, "stryker.json");
  fs.writeFileSync(
    scope,
    JSON.stringify({ stryker: [".github/tools/src/a.ts"], gremlins: [] }),
  );
  for (const value of [false, 0, "", null]) {
    fs.writeFileSync(result, JSON.stringify(value));
    const run = spawnSync(
      process.execPath,
      [
        path.join(import.meta.dirname, "mutation-report.ts"),
        "--scope",
        scope,
        "--stryker",
        result,
      ],
      { encoding: "utf8", timeout: 10000 },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Stryker: no result/);
  }
});

const result = {
  files: {
    ".github/tools/src/a.ts": {
      source: "const x = 1;\nif (a || b) {\n",
      mutants: [
        {
          mutatorName: "LogicalOperator",
          status: "Survived",
          replacement: "a && b",
          location: { start: { line: 2 } },
        },
        {
          mutatorName: "BooleanLiteral",
          status: "Killed",
          replacement: "false",
          location: { start: { line: 1 } },
        },
        {
          mutatorName: "BlockStatement",
          status: "Timeout",
          replacement: "{}",
          location: { start: { line: 2 } },
        },
        {
          mutatorName: "StringLiteral",
          status: "NoCoverage",
          replacement: '""',
          location: { start: { line: 1 } },
        },
      ],
    },
  },
};

test("a survivor renders as one row with the original line and the replacement", () => {
  const section = strykerSection(result);
  assert.deepEqual(section.rows, [
    {
      tool: "stryker",
      file: ".github/tools/src/a.ts",
      line: 2,
      mutator: "LogicalOperator",
      original: "if (a || b) {",
      mutated: "a && b",
    },
  ]);
  assert.deepEqual(section.counts, {
    killed: 1,
    survived: 1,
    timeout: 1,
    noCoverage: 1,
    errors: 0,
  });
});

test("the Markdown escapes the pipe in code and counts timeouts apart from kills", () => {
  const markdown = render({ stryker: { inScope: true, results: [result] } });
  assert.match(
    markdown,
    /\| `\.github\/tools\/src\/a\.ts` \| 2 \| LogicalOperator \| `if \(a \\\|\\\| b\) \{` \| `a && b` \|/,
  );
  assert.match(
    markdown,
    /killed 1, survived 1, timed out 1, not covered 1, errors 0/,
  );
});

test("an in-scope tool with no result file says no result", () => {
  assert.match(
    render({ stryker: { inScope: true, results: [] } }),
    /Stryker: no result/,
  );
});

test("an empty scope says no in-scope change", () => {
  assert.match(
    render({ stryker: { inScope: false, results: [] } }),
    /Stryker: no in-scope change/,
  );
});

test("a missing scope file says no result, not no in-scope change", () => {
  const missing = path.join(os.tmpdir(), "mutation-no-such-scope.json");
  const run = spawnSync(
    process.execPath,
    [`${import.meta.dirname}/mutation-report.ts`, "--scope", missing],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 0);
  assert.match(run.stdout, /Scope: no result/);
  assert.doesNotMatch(run.stdout, /no in-scope change/);
});

test("a cell keeps backticks and pipes safe and never spans lines", () => {
  assert.equal(cell("a|b"), "`a\\|b`");
  assert.equal(cell("x `y` z"), "``x `y` z``");
  assert.equal(cell("`edge`"), "`` `edge` ``");
  assert.equal(cell("a\nb"), "`a b`");
});

test("an unreadable result file counts as no result", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-bad-"));
  const file = path.join(dir, "scope.json");
  fs.writeFileSync(file, "{ cut off");
  try {
    const run = spawnSync(
      process.execPath,
      [`${import.meta.dirname}/mutation-report.ts`, "--scope", file],
      {
        encoding: "utf8",
      },
    );
    assert.equal(run.status, 0);
    assert.match(run.stdout, /Scope: no result/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const combined = {
  packages: [
    {
      pkg: "./internal/toolname",
      baseline: { ok: true },
      result: {
        files: [
          {
            file_name: "toolname.go",
            mutations: [
              {
                type: "CONDITIONALS_BOUNDARY",
                status: "LIVED",
                line: 2,
                column: 5,
              },
              {
                type: "CONDITIONALS_NEGATION",
                status: "KILLED",
                line: 2,
                column: 5,
              },
              {
                type: "ARITHMETIC_BASE",
                status: "TIMED OUT",
                line: 1,
                column: 1,
              },
            ],
          },
        ],
      },
    },
    {
      pkg: "./cmd/hook",
      baseline: {
        ok: false,
        reason: "fails after a comment-only change: FAIL",
      },
    },
  ],
};

test("a lived gremlins mutant renders with the repository path and the source line", () => {
  const read = (file: string) =>
    file === "hooks/go/internal/toolname/toolname.go"
      ? "a\n\tif i >= 0 {\n"
      : "";
  const section = gremlinsSection(combined, read);
  assert.deepEqual(section.rows, [
    {
      tool: "gremlins",
      file: "hooks/go/internal/toolname/toolname.go",
      line: 2,
      mutator: "CONDITIONALS_BOUNDARY",
      original: "if i >= 0 {",
      mutated: "—",
    },
  ]);
  assert.deepEqual(section.counts, {
    killed: 1,
    survived: 1,
    timeout: 1,
    noCoverage: 0,
    errors: 0,
  });
  assert.deepEqual(section.baseline, [
    "`./internal/toolname`: passed both baseline phases",
    "`./cmd/hook`: excluded: fails after a comment-only change: FAIL; no result",
  ]);
});

test("the report lists the excluded Stryker test files with their reasons", () => {
  const markdown = render({ stryker: { inScope: true, results: [] } });
  assert.match(markdown, /### Excluded Stryker test files/);
  assert.match(markdown, /`\.github\/tools\/src\/release\/action\.test\.ts`: /);
});

test("the gremlins part renders counts, a survivor row, and the baseline list", () => {
  const markdown = render({
    stryker: { inScope: false, results: [] },
    gremlins: {
      inScope: true,
      results: [
        {
          packages: [
            {
              pkg: "./internal/toolname",
              baseline: { ok: true },
              result: {
                files: [
                  {
                    file_name: "toolname.go",
                    mutations: [
                      {
                        type: "CONDITIONALS_BOUNDARY",
                        status: "LIVED",
                        line: 1,
                      },
                      {
                        type: "ARITHMETIC_BASE",
                        status: "NOT COVERED",
                        line: 1,
                      },
                      { type: "ARITHMETIC_BASE", status: "SKIPPED", line: 1 },
                      {
                        type: "ARITHMETIC_BASE",
                        status: "NOT VIABLE",
                        line: 1,
                      },
                      { type: "ARITHMETIC_BASE", status: "TIMED OUT", line: 1 },
                    ],
                  },
                ],
              },
            },
            {
              pkg: "./cmd/hook",
              baseline: { ok: false, reason: "fails in phase 1" },
            },
          ],
        },
      ],
    },
  });
  assert.match(markdown, /### gremlins\n/);
  assert.match(
    markdown,
    /killed 0, survived 1, timed out 1, not covered 1, errors 1/,
  );
  assert.match(markdown, /hooks\/go\/internal\/toolname\/toolname\.go/);
  assert.match(
    markdown,
    /- `\.\/internal\/toolname`: passed both baseline phases/,
  );
  assert.match(markdown, /- `\.\/cmd\/hook`: excluded: fails in phase 1/);
  assert.doesNotMatch(markdown, /### Excluded Stryker test files/);
});

test("a gremlins run with no result file and an empty gremlins scope say so", () => {
  const none = { inScope: false, results: [] };
  assert.match(
    render({ stryker: none, gremlins: { inScope: true, results: [] } }),
    /### gremlins: no result/,
  );
  assert.match(
    render({ stryker: none, gremlins: none }),
    /### gremlins: no in-scope change/,
  );
});

test("main reads the file after --gremlins", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-main-"));
  try {
    const scope = path.join(dir, "scope.json");
    const result = path.join(dir, "gremlins.json");
    fs.writeFileSync(
      scope,
      JSON.stringify({
        stryker: [],
        gremlins: [{ pkg: "./internal/toolname", changed: ["toolname.go"] }],
      }),
    );
    fs.writeFileSync(
      result,
      JSON.stringify({
        packages: [{ pkg: "./internal/toolname", baseline: { ok: true } }],
      }),
    );
    const run = spawnSync(
      process.execPath,
      [
        `${import.meta.dirname}/mutation-report.ts`,
        "--scope",
        scope,
        "--gremlins",
        result,
      ],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 0);
    assert.match(run.stdout, /passed both baseline phases/);
    assert.doesNotMatch(run.stdout, /gremlins: no result/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a mutation on a line past the end of the file does not stop the report", () => {
  const section = gremlinsSection(
    {
      packages: [
        {
          pkg: "./internal/toolname",
          baseline: { ok: true },
          result: {
            files: [
              {
                file_name: "toolname.go",
                mutations: [{ type: "X", status: "LIVED", line: 99999 }],
              },
            ],
          },
        },
      ],
    },
    () => "one line",
  );
  assert.equal(section.rows[0]!.original, "");
});

test("a package with a baseline pass and a gremlins error lists the error", () => {
  const section = gremlinsSection(
    {
      packages: [
        {
          pkg: "./internal/toolname",
          baseline: { ok: true },
          error: "gremlins exited 1",
        },
      ],
    },
    () => "",
  );
  assert.deepEqual(section.baseline, [
    "`./internal/toolname`: passed both baseline phases; no result, gremlins exited 1",
  ]);
});

const GREMLINS_OK = JSON.stringify({
  packages: [
    {
      pkg: "./internal/shellwords",
      baseline: { ok: true },
      result: { files: [] },
    },
  ],
});

function entryFolder(
  t: import("node:test").TestContext,
  files: Record<string, Record<string, string>>,
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-dir-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [folder, contents] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, folder));
    for (const [name, text] of Object.entries(contents))
      fs.writeFileSync(path.join(dir, folder, name), text);
  }
  return dir;
}

test("--dir collects every result file below the folder", (t) => {
  const dir = entryFolder(t, {
    "mutation-0": {
      "gremlins.json": GREMLINS_OK,
      "entry.txt": "gremlins ./internal/shellwords\n",
    },
    "mutation-5": { "stryker.json": "{}" },
    "mutation-9": {
      "stryker-skipped.txt": "no tests in .github/tools/src/plugin\n",
      "entry.txt": "stryker .github/tools/src/plugin\n",
    },
    "mutation-10": { "entry.txt": "stryker tools-rest\n" },
  });
  assert.deepEqual(collect(dir), {
    stryker: [path.join(dir, "mutation-5", "stryker.json")],
    gremlins: [path.join(dir, "mutation-0", "gremlins.json")],
    entries: [
      { name: "gremlins ./internal/shellwords", status: "result" },
      { name: "mutation-5", status: "result" },
      {
        name: "stryker .github/tools/src/plugin",
        status: "no tests in .github/tools/src/plugin",
      },
      { name: "stryker tools-rest", status: "no result" },
    ],
  });
});

test("a gremlins.json whose package has an error and no result is no result", (t) => {
  const dir = entryFolder(t, {
    "mutation-0": {
      "entry.txt": "gremlins ./cmd/hook\n",
      "gremlins.json": JSON.stringify({
        packages: [
          {
            pkg: "./cmd/hook",
            baseline: { ok: true },
            error: "gremlins exited 1",
          },
        ],
      }),
    },
  });
  assert.deepEqual(collect(dir).entries, [
    { name: "gremlins ./cmd/hook", status: "no result" },
  ]);
});

test("one failed package makes a gremlins entry no result", (t) => {
  const dir = entryFolder(t, {
    "mutation-0": {
      "entry.txt": "gremlins rest\n",
      "gremlins.json": JSON.stringify({
        packages: [
          { pkg: "./a", baseline: { ok: true }, result: { files: [] } },
          { pkg: "./b", baseline: { ok: false, reason: "fails" } },
        ],
      }),
    },
  });
  assert.equal(collect(dir).entries[0]!.status, "no result");
});

test("a result file that does not parse is no result", (t) => {
  const dir = entryFolder(t, {
    "mutation-0": { "entry.txt": "stryker tools-rest\n", "stryker.json": "{" },
    "mutation-1": { "entry.txt": "gremlins rest\n", "gremlins.json": "{" },
    "mutation-2": { "entry.txt": "gremlins rest\n", "gremlins.json": "{}" },
  });
  assert.deepEqual(
    collect(dir).entries.map((entry) => entry.status),
    ["no result", "no result", "no result"],
  );
});

test("the entry list names a missing entry as no result", () => {
  const markdown = entriesMarkdown(
    [{ name: "stryker tools-rest", status: "result" }],
    11,
  );
  assert.match(markdown, /- stryker tools-rest: result/);
  assert.match(markdown, /- 10 of 11 entries uploaded nothing: no result/);
});

test("--dir with --full merges the folder and lists the matrix entries", (t) => {
  const dir = entryFolder(t, {
    "mutation-0": {
      "entry.txt": "gremlins ./internal/shellwords\n",
      "gremlins.json": GREMLINS_OK,
    },
  });
  const run = spawnSync(
    process.execPath,
    [
      `${import.meta.dirname}/mutation-report.ts`,
      "--dir",
      dir,
      "--full",
      "--expect",
      "3",
    ],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /### Matrix entries/);
  assert.match(run.stdout, /- gremlins \.\/internal\/shellwords: result/);
  assert.match(run.stdout, /- 2 of 3 entries uploaded nothing: no result/);
  assert.match(run.stdout, /passed both baseline phases/);
});

test("collect orders entries by number and accepts a missing folder", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-order-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ["mutation-10", "mutation-2", "mutation-1"]) {
    fs.mkdirSync(path.join(dir, name));
  }
  assert.deepEqual(
    collect(dir).entries.map((entry) => entry.name),
    ["mutation-1", "mutation-2", "mutation-10"],
  );
  assert.deepEqual(collect(path.join(dir, "absent")), {
    stryker: [],
    gremlins: [],
    entries: [],
  });
});

const strykerRows = [
  {
    tool: "stryker",
    file: ".github/tools/src/a.ts",
    line: 2,
    mutator: "LogicalOperator",
    original: "if (a || b) {",
    mutated: "a && b",
  },
  {
    tool: "stryker",
    file: ".github/tools/src/a.ts",
    line: 9,
    mutator: "BooleanLiteral",
    original: "return true;",
    mutated: "false",
  },
];

test("a ledger entry drops its survivor, and an unmatched entry is stale", () => {
  const ledger = [
    {
      tool: "stryker",
      file: ".github/tools/src/a.ts",
      mutator: "LogicalOperator",
      source: "if (a || b) {",
      reason: "r",
    },
    {
      tool: "gremlins",
      file: "hooks/go/x.go",
      mutator: "ARITHMETIC_BASE",
      source: "n + 1",
      reason: "r",
    },
  ];
  const out = applyLedger(strykerRows, ledger);
  assert.deepEqual(
    out.rows.map((r) => r.line),
    [9],
  );
  assert.equal(out.dropped, 1);
  assert.deepEqual(
    out.stale.map((e) => e.file),
    ["hooks/go/x.go"],
  );
});

test("a ledger entry for another tool or another source line drops nothing", () => {
  const base = {
    file: ".github/tools/src/a.ts",
    mutator: "LogicalOperator",
    source: "if (a || b) {",
    reason: "r",
  };
  for (const entry of [
    { ...base, tool: "gremlins" },
    { ...base, tool: "stryker", file: ".github/tools/src/b.ts" },
    { ...base, tool: "stryker", mutator: "BooleanLiteral" },
    { ...base, tool: "stryker", source: "if (a) {" },
  ]) {
    const out = applyLedger(strykerRows, [entry]);
    assert.equal(out.dropped, 0);
    assert.equal(out.rows.length, 2);
    assert.equal(out.stale.length, 1);
  }
});

test("a ledger source with surrounding whitespace still matches", () => {
  const out = applyLedger(strykerRows, [
    {
      tool: "stryker",
      file: ".github/tools/src/a.ts",
      mutator: "LogicalOperator",
      source: "  if (a || b) {  ",
      reason: "r",
    },
  ]);
  assert.equal(out.dropped, 1);
});

const equivalentLedger = [
  {
    tool: "stryker",
    file: ".github/tools/src/a.ts",
    mutator: "LogicalOperator",
    source: "if (a || b) {",
    reason: "both operands are always equal",
  },
];

test("the Stryker summary drops the recorded survivor and counts it", () => {
  const markdown = render({
    stryker: { inScope: true, results: [result] },
    ledger: equivalentLedger,
  });
  assert.match(markdown, /dropped as equivalent 1/);
  assert.match(markdown, /No surviving mutants\./);
  assert.doesNotMatch(markdown, /LogicalOperator \|/);
});

test("the summary says dropped as equivalent 0 when the ledger is empty", () => {
  const markdown = render({ stryker: { inScope: true, results: [result] } });
  assert.match(markdown, /dropped as equivalent 0/);
  assert.match(markdown, /LogicalOperator/);
});

test("the gremlins summary drops a recorded survivor", () => {
  // render reads the real source file, so the ledger takes its line from the same file.
  const source = fs
    .readFileSync(
      `${import.meta.dirname}/../../../../hooks/go/internal/toolname/toolname.go`,
      "utf8",
    )
    .split("\n")[1];
  const input = {
    stryker: { inScope: false, results: [] },
    gremlins: { inScope: true, results: [combined] },
    ledger: [
      {
        tool: "gremlins",
        file: "hooks/go/internal/toolname/toolname.go",
        mutator: "CONDITIONALS_BOUNDARY",
        source,
        reason: "r",
      },
    ],
  };
  assert.match(
    render(input),
    /dropped as equivalent 1\n\nNo surviving mutants\./,
  );
  assert.match(
    render({ ...input, ledger: [] }),
    /dropped as equivalent 0\n\n\| File/,
  );
});

test("a full run lists a ledger entry that matched nothing as stale", () => {
  const stale = {
    tool: "stryker",
    file: ".github/tools/src/gone.ts",
    mutator: "BooleanLiteral",
    source: "return true;",
    reason: "the code was removed",
  };
  const input = {
    stryker: { inScope: true, results: [result] },
    ledger: [...equivalentLedger, stale],
  };
  const full = render({ ...input, full: true });
  assert.match(full, /### Stale ledger entries/);
  assert.match(
    full,
    /- stryker \.github\/tools\/src\/gone\.ts BooleanLiteral: the code was removed/,
  );
  assert.doesNotMatch(full, /both operands are always equal/);
  assert.doesNotMatch(render(input), /Stale ledger entries/);
});

test("a full run with every entry matched has no stale section", () => {
  const markdown = render({
    stryker: { inScope: true, results: [result] },
    ledger: equivalentLedger,
    full: true,
  });
  assert.doesNotMatch(markdown, /Stale ledger entries/);
});

test("main reads a --ledger file and a missing or broken ledger is empty", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-ledger-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const scope = path.join(dir, "scope.json");
  const stryker = path.join(dir, "stryker.json");
  fs.writeFileSync(scope, JSON.stringify({ stryker: ["x"], gremlins: [] }));
  fs.writeFileSync(stryker, JSON.stringify(result));
  const good = path.join(dir, "good.json");
  fs.writeFileSync(good, JSON.stringify(equivalentLedger));
  const broken = path.join(dir, "broken.json");
  fs.writeFileSync(broken, "{not json");
  const run = (ledger: string) =>
    spawnSync(
      process.execPath,
      [
        `${import.meta.dirname}/mutation-report.ts`,
        "--scope",
        scope,
        "--stryker",
        stryker,
        "--ledger",
        ledger,
      ],
      { encoding: "utf8" },
    );
  assert.match(run(good).stdout, /dropped as equivalent 1/);
  const notArray = path.join(dir, "object.json");
  fs.writeFileSync(notArray, "{}");
  for (const ledger of [broken, notArray, path.join(dir, "absent.json")]) {
    const out = run(ledger);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /dropped as equivalent 0/);
  }
});

test("the committed ledgers are JSON arrays", () => {
  for (const name of [
    "mutation-equivalents.json",
    "mutation-evals-equivalents.json",
  ]) {
    const ledger = JSON.parse(
      fs.readFileSync(`${import.meta.dirname}/${name}`, "utf8"),
    );
    assert.ok(Array.isArray(ledger), name);
  }
});

test("a full run does not call a matched gremlins ledger entry stale", () => {
  const file = "hooks/go/internal/toolname/toolname.go";
  const source = fs
    .readFileSync(path.join(import.meta.dirname, "../../../..", file), "utf8")
    .split("\n")[0];
  const gremlins = {
    inScope: true,
    results: [
      {
        packages: [
          {
            pkg: "./internal/toolname",
            baseline: { ok: true },
            result: {
              files: [
                {
                  file_name: "toolname.go",
                  mutations: [
                    { type: "LEDGER_PROBE", status: "LIVED", line: 1 },
                  ],
                },
              ],
            },
          },
        ],
      },
    ],
  };
  const stryker = { inScope: false, results: [] };
  const entry = {
    tool: "gremlins",
    file,
    mutator: "LEDGER_PROBE",
    source,
    reason: "r",
  };
  const matched = render({ full: true, stryker, gremlins, ledger: [entry] });
  assert.doesNotMatch(matched, /Stale ledger entries/);
  assert.match(matched, /dropped as equivalent 1/);
  const stale = render({
    full: true,
    stryker,
    gremlins,
    ledger: [{ ...entry, mutator: "OTHER" }],
  });
  assert.match(stale, /Stale ledger entries/);
  assert.match(stale, /1 of 1 ledger entries matched no survivor/);
});

test("a ledger entry without a source text does not stop the report", () => {
  const out = render({
    stryker: { inScope: true, results: [result] },
    ledger: [{ tool: "stryker", file: "x", mutator: "y", reason: "r" }],
  });
  assert.match(out, /dropped as equivalent 0/);
});

test("a failed Stryker run shows its error in the summary and in the entry list", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-err-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "mutation-0"));
  fs.writeFileSync(
    path.join(dir, "mutation-0", "stryker-error.txt"),
    "12:01 ERROR DryRunExecutor One or more tests failed\n",
  );
  assert.equal(
    collect(dir).entries[0]!.status,
    "no result: 12:01 ERROR DryRunExecutor One or more tests failed",
  );
  const scope = path.join(dir, "scope.json");
  fs.writeFileSync(scope, JSON.stringify({ stryker: ["x"], gremlins: [] }));
  const run = spawnSync(
    process.execPath,
    [
      `${import.meta.dirname}/mutation-report.ts`,
      "--scope",
      scope,
      "--stryker",
      path.join(dir, "mutation-0", "stryker.json"),
    ],
    { encoding: "utf8" },
  );
  assert.match(run.stdout, /### Stryker: no result/);
  assert.match(run.stdout, /ERROR DryRunExecutor One or more tests failed/);
});

test("applyLedger keeps the first matching duplicate, avoids delimiter collisions, and handles non-string fields", () => {
  assert.deepEqual(
    applyLedger(
      [],
      [{ tool: "stryker", file: "a", mutator: "m", source: "s" }],
    ),
    {
      rows: [],
      dropped: 0,
      stale: [{ tool: "stryker", file: "a", mutator: "m", source: "s" }],
    },
  );
  const ledger = [
    {
      tool: "stryker",
      file: "a:b",
      mutator: "c",
      source: "x",
      reason: "first",
    },
    {
      tool: "stryker",
      file: "a:b",
      mutator: "c",
      source: "  x  ",
      reason: "duplicate",
    },
    {
      tool: "stryker",
      file: "a",
      mutator: "b:c",
      source: "x",
      reason: "different split",
    },
    {
      tool: "stryker",
      file: "a",
      mutator: 42,
      source: "y",
      reason: "non-string mutator",
    },
    {
      tool: "stryker",
      file: "a",
      mutator: "c",
      source: 123,
      reason: "non-string source",
    },
  ];
  const rows = [
    {
      tool: "stryker",
      file: "a:b",
      line: 1,
      mutator: "c",
      original: "x",
      mutated: "z",
    },
    {
      tool: "stryker",
      file: "a",
      line: 2,
      mutator: 42,
      original: "y",
      mutated: "z",
    },
  ];
  const out = applyLedger(rows, ledger);
  assert.equal(out.dropped, 2);
  assert.deepEqual(out.rows, []);
  assert.deepEqual(
    out.stale.map((e) => e.reason),
    ["duplicate", "different split", "non-string source"],
  );
});

test("collect uses a supplied memoized Stryker JSON reader once per file", (t) => {
  const dir = entryFolder(t, {
    "mutation-0": {
      "entry.txt": "stryker one\n",
      "stryker.json": '{"files":{}}',
    },
  });
  const reads: string[] = [];
  const reader = (file: string | undefined) => {
    if (file) reads.push(file);
    return { files: {} };
  };
  const found = collect(dir, undefined, reader);
  assert.equal(found.entries[0]!.status, "result");
  assert.equal(reads.length, 1);
});
