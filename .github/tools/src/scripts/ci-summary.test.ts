import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import YAML from "yaml";
import {
  findInterpreter,
  requireInterpreter,
} from "../entrypoint/interpreters.ts";
import {
  SUMMARY_JOBS,
  JOB_ORDER,
  expectedJobResult,
  planFor,
  validateSelection,
} from "./ci-areas.ts";
import { platformArtifactName, type PlatformReceipt } from "./ci-platforms.ts";
import { runSummary } from "./ci-summary.ts";

interface TestJob {
  result: string;
  outputs?: Record<string, unknown>;
}
interface ScopeJob extends TestJob {
  outputs: Record<string, unknown>;
}
type TestJobId = (typeof ALL)[number];
type TestNeeds = Record<TestJobId, TestJob> & {
  scope: ScopeJob;
  [id: string]: TestJob;
};
interface NeedsOptions {
  event?: string;
  mode?: string;
  complete?: string;
  scopeResult?: string;
  reason?: string;
  nativeResult?: string;
  postMergeResult?: string;
  expectedTag?: string;
  ref?: string;
  sha?: string;
  releaseSha?: string;
  createdAt?: string;
  publishedAt?: string;
  run?: string;
  attempt?: string;
  repair?: boolean;
}
const ROOT = path.resolve(import.meta.dirname, "../../../..");
const SCRIPT = path.join(import.meta.dirname, "ci-summary.ts");
const CHEAP = [
  "validate-claude-native",
  "validate-antigravity-native",
  "conformance",
  "format",
  "shellcheck",
  "gh-aw-lock-drift",
] as const;
const NATIVE = ["go-suite", "ts-suite"] as const;
const ANALYSIS = ["go-analysis", "tools-analysis"] as const;
const PUBLISHED_HOOKS = [
  "published-hooks-linux",
  "published-hooks-windows",
] as const;
const POST_MERGE = ["manual"] as const;
const PR_ONLY = [
  "pr-metadata",
  "pr-version-fields",
  "published-hooks-select",
] as const;
const ALL = [
  "scope",
  ...CHEAP,
  ...NATIVE,
  ...ANALYSIS,
  ...PUBLISHED_HOOKS,
  ...POST_MERGE,
  ...PR_ONLY,
] as const;
const IDS = {
  base: "a".repeat(40),
  head: "b".repeat(40),
  merge: "c".repeat(40),
};
const RELEASE_SHA = "d".repeat(40);
const BASELINE_SHA = "e".repeat(40);
const PUBLISHED_AT = "2026-05-10T10:00:00Z";
const CREATED_AT = "2026-05-10T10:00:01Z";
const DEFAULT_TAG = "v1.2.3";
const REPAIR_TAG = "v1.2.4";
const BASELINE_TAG = "v1.2.2";
const DEFAULT_PR_NUMBER = "17";
const DEFAULT_PR_REF = `refs/pull/${DEFAULT_PR_NUMBER}/merge`;
const MAIN_REF = "refs/heads/main";
const DEFAULT_RUN = { run: "12345678901234567890", attempt: "2" };

// Matches one summary row by its display name, ignoring the status icon.
function row(id: TestJobId, expected: string, actual: string): RegExp {
  const label = SUMMARY_JOBS[id][0].replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  return new RegExp(
    `^\\| [^|]+ \\| ${label} \\| ${expected} \\| ${actual} \\|$`,
    "m",
  );
}

function job(result: string, outputs: Record<string, unknown>): ScopeJob;
function job(result: string): TestJob;
function job(result: string, outputs?: Record<string, unknown>): TestJob {
  return { result, ...(outputs ? { outputs } : {}) };
}

function withSchedule(needs: TestNeeds): TestNeeds {
  const { outputs } = needs.scope;
  outputs.effective_selection = [
    "mode",
    "complete",
    "base",
    "head",
    "merge",
    "reason",
    "areas",
    "shards",
    "ts_shards",
    "race",
  ]
    .map((field) => outputs[field] ?? "")
    .join("|");
  return needs;
}

function hostOutputs(
  platform: "linux" | "windows",
  {
    event,
    ref,
    sha,
    run,
    attempt,
    expectedTag = "",
    tag = DEFAULT_TAG,
    releaseSha = "",
    createdAt = "",
    publishedAt = PUBLISHED_AT,
    repair = false,
  }: {
    event: string;
    ref: string;
    sha: string;
    run: string;
    attempt: string;
    expectedTag?: string;
    tag?: string;
    releaseSha?: string;
    createdAt?: string;
    publishedAt?: string;
    repair?: boolean;
  },
): Record<string, unknown> {
  const fields = platform === "linux" ? "8" : "4";
  if (repair) {
    return {
      mode: "repair",
      platform,
      event: "pull_request",
      ref,
      run,
      attempt,
      dispatch_sha: sha,
      expected_tag: "",
      tag: BASELINE_TAG,
      release_sha: "",
      created_at: "",
      published_at: "",
      fields,
      digests: "6",
      rehearsed: platform === "linux" ? "true" : "false",
      repair_tag: REPAIR_TAG,
      baseline_tag: BASELINE_TAG,
      baseline_sha: BASELINE_SHA,
      result:
        platform === "linux"
          ? `repair verified, ${REPAIR_TAG} still unavailable`
          : "repair matrix verified",
    };
  }
  const recovery = event === "workflow_dispatch" && expectedTag !== "";
  return {
    mode: recovery ? "recovery" : "ordinary",
    platform,
    event,
    ref,
    run,
    attempt,
    dispatch_sha: sha,
    expected_tag: recovery ? expectedTag : "",
    tag: recovery ? expectedTag : tag,
    release_sha: recovery ? releaseSha : "",
    created_at: recovery ? createdAt : "",
    published_at: publishedAt,
    fields,
    digests: "6",
    rehearsed: "false",
    repair_tag: "",
    baseline_tag: "",
    baseline_sha: "",
    result: recovery ? "recovery verified" : "published",
  };
}

function makeNeeds({
  event = "pull_request",
  mode = "full",
  complete = "false",
  scopeResult = "success",
  reason = event === "pull_request" ? "unknown-path" : "event-full",
  nativeResult,
  postMergeResult,
  expectedTag = "",
  ref = event === "pull_request" ? DEFAULT_PR_REF : MAIN_REF,
  sha = event === "pull_request" ? IDS.merge : IDS.head,
  releaseSha = RELEASE_SHA,
  createdAt = CREATED_AT,
  publishedAt = PUBLISHED_AT,
  run = DEFAULT_RUN.run,
  attempt = DEFAULT_RUN.attempt,
  repair = false,
}: NeedsOptions = {}): TestNeeds {
  const needs: Record<string, TestJob> & { scope: ScopeJob } = {
    scope: job(scopeResult, {
      mode,
      complete,
      ...(event === "pull_request" ? IDS : { base: "", head: "", merge: "" }),
      reason,
      // Empty areas are absent from toJSON(needs) on asset and full runs.
      shards: mode === "asset-only" ? "[]" : '["hooks"]',
      ts_shards: mode === "asset-only" ? "[]" : '["ts-tools"]',
      race: mode === "asset-only" ? "false" : "true",
      ts_coverage: "false",
    }),
  };
  for (const id of CHEAP) needs[id] = job("success");
  for (const id of [...NATIVE, ...ANALYSIS])
    needs[id] = job(nativeResult || "success");
  const hooksRequired =
    event === "pull_request" ||
    event === "push" ||
    (event === "workflow_dispatch" && expectedTag !== "");
  needs["published-hooks-linux"] = hooksRequired
    ? job(
        "success",
        hostOutputs("linux", {
          event,
          ref,
          sha,
          run,
          attempt,
          expectedTag,
          releaseSha,
          createdAt,
          publishedAt,
          repair,
        }),
      )
    : job("skipped");
  needs["published-hooks-windows"] = hooksRequired
    ? job(
        "success",
        hostOutputs("windows", {
          event,
          ref,
          sha,
          run,
          attempt,
          expectedTag,
          releaseSha,
          createdAt,
          publishedAt,
          repair,
        }),
      )
    : job("skipped");
  for (const id of POST_MERGE)
    needs[id] = job(
      postMergeResult ||
        (event === "schedule" || event === "workflow_dispatch"
          ? "success"
          : "skipped"),
    );
  for (const id of PR_ONLY) {
    if (id === "published-hooks-select") {
      needs[id] =
        event === "pull_request"
          ? job(
              "success",
              repair
                ? {
                    mode: "repair",
                    tooling: "base",
                    repair_tag: REPAIR_TAG,
                    target_sha: RELEASE_SHA,
                    baseline_tag: BASELINE_TAG,
                    baseline_sha: BASELINE_SHA,
                    pr_number: DEFAULT_PR_NUMBER,
                    pr_title: `fix(release): recover ${REPAIR_TAG} rebuild hooks`,
                    base_sha: IDS.base,
                    head_sha: IDS.head,
                    merge_sha: IDS.merge,
                  }
                : { mode: "ordinary", tooling: "base" },
            )
          : job("skipped");
    } else {
      needs[id] = job(event === "pull_request" ? "success" : "skipped");
    }
  }
  // The loops above initialize every member of ALL; scope always carries outputs.
  return withSchedule(needs as TestNeeds);
}

// Reads the file in one call instead of checking it first, so nothing can change
// between the check and the read. A missing path or a directory yields "".
function readIfFile(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if (
      error !== null &&
      typeof error === "object" &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "EISDIR")
    )
      return "";
    throw error;
  }
}

const weeklyRun = { run: "12345678901234567890", attempt: "2" };
const weeklyReceipts: PlatformReceipt[] = [
  ["go", "ubuntu-latest", "tests"],
  ["go", "ubuntu-latest", "race"],
  ["go", "ubuntu-latest", "fuzz"],
  ["go", "xcode-27", "tests"],
  ["go", "windows-latest", "tests"],
  ["ts", "ubuntu-latest", "", "ts-tools", "1"],
  ["ts", "ubuntu-latest", "", "ts-tools", "2"],
  ["ts", "ubuntu-latest", "", "ts-tools", "3"],
  ["ts", "xcode-27", "", "ts-tools", "1"],
  ["ts", "xcode-27", "", "ts-tools", "2"],
  ["ts", "xcode-27", "", "ts-tools", "3"],
  ["ts", "windows-latest", "", "ts-tools", "1"],
  ["ts", "windows-latest", "", "ts-tools", "2"],
  ["ts", "windows-latest", "", "ts-tools", "3"],
  ["dispatch", "windows-latest"],
  ["smoke", "macos-15-intel"],
  ["smoke", "windows-11-arm"],
].map(([suite = "", os = "", check = "", workspace = "", shard = ""]) => ({
  ...weeklyRun,
  suite,
  os,
  check,
  workspace,
  shard,
  conclusion: "success",
}));

function receiptLabel({ suite, os, check, workspace, shard }: PlatformReceipt) {
  return [suite, os, check, workspace, shard].filter(Boolean).join("/");
}

function invoke(
  needs: unknown,
  event = "pull_request",
  options: {
    summaryFile?: string;
    env?: NodeJS.ProcessEnv;
    damage?: (directory: string) => void;
  } = {},
) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "agentics-ci-summary-"),
  );
  const needsFile = path.join(directory, "needs.json");
  const summaryFile = options.summaryFile || path.join(directory, "summary.md");
  fs.writeFileSync(needsFile, JSON.stringify(needs));
  const platformDir = path.join(directory, "ci-platforms");
  if (event === "schedule") {
    for (const receipt of weeklyReceipts) {
      const dir = path.join(platformDir, platformArtifactName(receipt));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "receipt.json"), JSON.stringify(receipt));
    }
    options.damage?.(platformDir);
  }
  const result = runSummary(
    [
      "--needs-env",
      "AGX_CI_NEEDS_JSON",
      "--event-name-env",
      "GITHUB_EVENT_NAME",
      "--summary-env",
      "GITHUB_STEP_SUMMARY",
    ],
    {
      ...process.env,
      AGX_CI_NEEDS_JSON: fs.readFileSync(needsFile, "utf8"),
      GITHUB_EVENT_NAME: event,
      GITHUB_STEP_SUMMARY: summaryFile,
      GITHUB_RUN_ID: weeklyRun.run,
      GITHUB_RUN_ATTEMPT: weeklyRun.attempt,
      GITHUB_REF: event === "pull_request" ? DEFAULT_PR_REF : MAIN_REF,
      GITHUB_SHA: event === "pull_request" ? IDS.merge : IDS.head,
      AGX_EXPECTED_RELEASE_TAG: "",
      AGX_REPAIR_APPROVAL_OUTCOME: "skipped",
      AGX_REPAIR_APPROVAL_JSON: "{}",
      AGX_PLATFORM_DIR: platformDir,
      AGX_PLATFORM_DOWNLOAD: event === "schedule" ? "success" : "skipped",
      ...options.env,
    },
  );
  const summary = readIfFile(summaryFile);
  fs.rmSync(directory, { recursive: true, force: true });
  return { ...result, summary };
}

function assertRed(
  result: { status: number | null; stdout: string; stderr: string },
  pattern: RegExp,
): void {
  assert.equal(
    result.status,
    1,
    `expected exit 1, got ${result.status}: ${result.stderr}`,
  );
  assert.match(`${result.stdout}\n${result.stderr}`, pattern);
}

test("weekly Summary names each missing receipt despite successful aggregate jobs", () => {
  for (const receipt of weeklyReceipts) {
    const identity = receiptLabel(receipt);
    const result = invoke(makeNeeds({ event: "schedule" }), "schedule", {
      damage: (dir) =>
        fs.rmSync(path.join(dir, platformArtifactName(receipt)), {
          recursive: true,
        }),
    });
    assertRed(
      result,
      new RegExp("Missing weekly platform receipt for " + identity),
    );
    assert.ok(
      result.summary.includes(
        "Missing weekly platform receipt for " + identity,
      ),
    );
  }
});

test("weekly Summary validates the artifact name, directory and receipt contents", () => {
  const shard = weeklyReceipts.find(
    (receipt) => receipt.os === "windows-latest" && receipt.shard === "3",
  )!;
  const artifact = platformArtifactName(shard);
  const cases: [string, (dir: string, file: string) => void, RegExp][] = [
    [
      "wrong name",
      (dir) => fs.renameSync(dir, dir + "-other"),
      /artifact name.*ts\/windows-latest\/ts-tools\/3/,
    ],
    [
      "missing file",
      (_, file) => fs.unlinkSync(file),
      /Malformed platform artifact/,
    ],
    [
      "extra file",
      (dir) => fs.writeFileSync(path.join(dir, "other"), ""),
      /Malformed platform artifact/,
    ],
    [
      "broken JSON",
      (_, file) => fs.writeFileSync(file, "{"),
      /Malformed platform artifact/,
    ],
    [
      "empty",
      (_, file) => fs.writeFileSync(file, ""),
      /Malformed platform artifact/,
    ],
    [
      "bad record",
      (_, file) => fs.writeFileSync(file, "{}"),
      /Malformed platform receipt/,
    ],
    [
      "duplicate",
      (_, file) =>
        fs.writeFileSync(file, JSON.stringify({ ...shard, shard: "2" })),
      /Duplicate weekly platform receipt for ts\/windows-latest\/ts-tools\/2/,
    ],
    [
      "unexpected",
      (_, file) =>
        fs.writeFileSync(file, JSON.stringify({ ...shard, shard: "4" })),
      /Unexpected weekly platform ts\/windows-latest\/ts-tools\/4/,
    ],
    [
      "old run",
      (_, file) =>
        fs.writeFileSync(file, JSON.stringify({ ...shard, run: "1" })),
      /belongs to run 1/,
    ],
    [
      "old attempt",
      (_, file) =>
        fs.writeFileSync(file, JSON.stringify({ ...shard, attempt: "1" })),
      /belongs to attempt 1/,
    ],
    ...["failure", "skipped", "cancelled"].map(
      (conclusion): (typeof cases)[number] => [
        conclusion,
        (_, file) =>
          fs.writeFileSync(file, JSON.stringify({ ...shard, conclusion })),
        new RegExp("ts/windows-latest/ts-tools/3 concluded " + conclusion),
      ],
    ),
  ];
  for (const [label, change, problem] of cases) {
    const result = invoke(makeNeeds({ event: "schedule" }), "schedule", {
      damage: (dir) =>
        change(
          path.join(dir, artifact),
          path.join(dir, artifact, "receipt.json"),
        ),
    });
    assertRed(result, problem);
    assert.match(result.summary, problem, label);
    assert.match(result.summary, /ts\/windows-latest\/ts-tools\/3/, label);
  }
});

test("weekly Summary rejects incomplete downloads and still names missing legs after a job failure", () => {
  for (const outcome of ["failure", "skipped", "cancelled", ""]) {
    const result = invoke(makeNeeds({ event: "schedule" }), "schedule", {
      env: { AGX_PLATFORM_DOWNLOAD: outcome },
    });
    assertRed(result, /platform-download/);
  }
  for (const directory of ["missing", "empty", "unexpected"]) {
    const needs = makeNeeds({ event: "schedule", postMergeResult: "failure" });
    const result = invoke(needs, "schedule", {
      env: { AGX_PLATFORM_DOWNLOAD: "failure" },
      damage: (dir) => {
        fs.rmSync(dir, { recursive: true });
        if (directory !== "missing") fs.mkdirSync(dir);
        if (directory === "unexpected")
          fs.writeFileSync(path.join(dir, "receipt.json"), "{}");
      },
    });
    assertRed(result, /post-merge-job:manual/);
    assert.match(result.summary, /platform-download/);
    assert.equal(
      result.summary.match(/Missing weekly platform receipt for/g)?.length,
      weeklyReceipts.length,
    );
    assert.match(result.summary, /smoke\/windows-11-arm/);
    if (directory === "unexpected")
      assert.match(result.summary, /Malformed platform artifact/);
  }
});

test("weekly Summary binds evidence to the runner's run and attempt", () => {
  for (const [env, problem] of [
    [{ GITHUB_RUN_ID: "99" }, /belongs to run .*expected 99/],
    [{ GITHUB_RUN_ATTEMPT: "3" }, /belongs to attempt .*expected 3/],
    [{ GITHUB_RUN_ID: "" }, /positive decimal strings/],
    [{ GITHUB_RUN_ATTEMPT: "" }, /positive decimal strings/],
    [{ AGX_PLATFORM_DIR: "" }, /Missing weekly platform receipt/],
  ] as const) {
    assertRed(
      invoke(makeNeeds({ event: "schedule" }), "schedule", { env }),
      problem,
    );
  }
});

function omitDispatchReceipt(dir: string) {
  const dispatch = weeklyReceipts.find(
    (receipt) => receipt.suite === "dispatch",
  )!;
  fs.rmSync(path.join(dir, platformArtifactName(dispatch)), {
    recursive: true,
  });
}

test("a renamed weekly job reports both job errors and the missing receipt safely", () => {
  for (const [name, diagnostic] of [
    ["native-checks", "unknown-job:native-checks"],
    ["native`\n## injected", "unknown-job:invalid-name"],
  ] as const) {
    const needs = makeNeeds({ event: "schedule" });
    needs[name] = needs.manual;
    Reflect.deleteProperty(needs, "manual");
    const result = invoke(needs, "schedule", { damage: omitDispatchReceipt });
    assert.equal(result.status, 1);
    for (const output of [result.stderr, result.summary]) {
      assert.ok(output.includes(diagnostic), output);
      assert.match(output, /missing-job:manual/);
      assert.match(
        output,
        /Missing weekly platform receipt for dispatch\/windows-latest/,
      );
      assert.doesNotMatch(output, /injected/);
    }
  }
});

test("an omitted weekly job cannot hide a missing receipt", () => {
  const needs = makeNeeds({ event: "schedule" });
  Reflect.deleteProperty(needs, "manual");
  const result = invoke(needs, "schedule", { damage: omitDispatchReceipt });
  assertRed(result, /missing-job:manual/);
  assert.match(result.summary, /missing-job:manual/);
  assert.match(
    result.summary,
    /Missing weekly platform receipt for dispatch\/windows-latest/,
  );
});

function areaNeeds({
  areas,
  goSuite = planFor(areas.split(",")).shards.length ? "success" : "skipped",
  tsSuite = planFor(areas.split(",")).tsShards.length ? "success" : "skipped",
}: {
  areas: string;
  goSuite?: string;
  tsSuite?: string;
}): TestNeeds {
  const needs = makeNeeds({
    mode: "area-scoped",
    complete: "true",
    reason: "area-scoped",
  });
  needs.scope.outputs.areas = areas;
  needs.scope.outputs.shards = JSON.stringify(planFor(areas.split(",")).shards);
  needs.scope.outputs.ts_shards = JSON.stringify(
    planFor(areas.split(",")).tsShards,
  );
  needs.scope.outputs.race = String(planFor(areas.split(",")).race);
  needs["go-suite"] = job(goSuite);
  needs["ts-suite"] = job(tsSuite);
  needs["go-analysis"] = job(goSuite);
  needs["tools-analysis"] = job(tsSuite);
  return withSchedule(needs);
}

test("a hooks change on a pull request expects the Go suite to run", () => {
  const result = invoke(areaNeeds({ areas: "hooks" }));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.summary, /Areas: `hooks`/);
  assert.match(result.summary, row("go-suite", "success", "success"));
  assertRed(
    invoke(areaNeeds({ areas: "hooks", goSuite: "skipped" })),
    /native-job:go-suite/,
  );
  const failed = areaNeeds({ areas: "hooks" });
  failed["go-suite"] = job("failure");
  const failure = invoke(failed);
  assertRed(failure, /native-job:go-suite/);
  assert.doesNotMatch(failure.stderr, /weekly platform/);
});

test("weekly Summary reports a failed fuzz receipt even with successful Go jobs", () => {
  const receipt = weeklyReceipts.find((r) => r.check === "fuzz")!;
  const result = invoke(makeNeeds({ event: "schedule" }), "schedule", {
    damage: (directory) =>
      fs.writeFileSync(
        path.join(directory, platformArtifactName(receipt), "receipt.json"),
        JSON.stringify({ ...receipt, conclusion: "failure" }),
      ),
  });
  assertRed(result, /go\/ubuntu-latest\/fuzz concluded failure/);
  assert.match(result.summary, /go\/ubuntu-latest\/fuzz concluded failure/);
  assert.doesNotMatch(result.summary, /Weekly platforms:/);
});

test("a skills-only pull request expects the Go suite and no TypeScript suite", () => {
  const ok = invoke(areaNeeds({ areas: "skills" }));
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.summary, row("ts-suite", "skipped", "skipped"));
  assert.match(ok.summary, row("go-suite", "success", "success"));
  // Each job that ran for a skills-only change is a violation, so the scope rule cannot drift back.
  assertRed(
    invoke(areaNeeds({ areas: "skills", tsSuite: "success" })),
    /native-job:ts-suite/,
  );
});

test("a tools-only change expects no Go suite, and a ran Go suite is a violation", () => {
  const ok = invoke(areaNeeds({ areas: "tools" }));
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.summary, row("go-suite", "skipped", "skipped"));
  assertRed(
    invoke(areaNeeds({ areas: "tools", goSuite: "success" })),
    /native-job:go-suite/,
  );
});

test("area-scoped requires the shards output to equal the recomputed plan", () => {
  const wrong: Record<string, [string, string]> = {
    "wrong shards for a tools-only plan": ["tools", '["hooks"]'],
    "an empty selection": ["hooks", "[]"],
    "whitespace in the serialization": ["hooks", '[ "hooks" ]'],
  };
  for (const [areas, shards] of Object.values(wrong)) {
    const needs = areaNeeds({
      areas,
    });
    needs.scope.outputs.shards = shards;
    assertRed(invoke(needs), /selector-invalid-shards/);
  }
  const absent = areaNeeds({ areas: "tools" });
  delete absent.scope.outputs.shards;
  assertRed(invoke(absent), /selector-invalid-output/);
});

test("TypeScript suite failures are required and missing jobs fail closed", () => {
  const failed = makeNeeds();
  failed["ts-suite"].result = "failure";
  assertRed(invoke(failed), /native-job:ts-suite/);
  const missing = makeNeeds();
  Reflect.deleteProperty(missing, "ts-suite");
  assertRed(invoke(missing), /missing-job:ts-suite/);
});

test("asset-only changes allow the TypeScript suite to skip", () => {
  const needs = makeNeeds({
    mode: "asset-only",
    complete: "true",
    reason: "eligible",
    nativeResult: "skipped",
  });
  const result = invoke(needs);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.summary, row("ts-suite", "skipped", "skipped"));
});

test("TypeScript shards are recomputed from validated areas", () => {
  for (const [areas, shards] of [
    ["tools", "[]"],
    // The retired eval engine shard is no longer a plan output.
    ["evals", '["ts-evals"]'],
    ["hooks", "[]"],
    ["evals", '["ts-tools","ts-tools"]'],
  ] as const) {
    const needs = areaNeeds({
      areas,
    });
    needs.scope.outputs.ts_shards = shards;
    assertRed(invoke(needs), /selector-invalid-ts-shards/);
  }
  const absent = areaNeeds({ areas: "tools" });
  delete absent.scope.outputs.ts_shards;
  assertRed(invoke(absent), /selector-invalid-output/);
});

test("area-scoped is rejected with an empty, unsorted, duplicated, or unknown areas value", () => {
  for (const areas of [
    "",
    "tools,hooks",
    "hooks,hooks",
    "docs",
    "hooks,",
    ",hooks",
  ]) {
    assertRed(invoke(areaNeeds({ areas })), /selector-invalid-output/);
  }
  const absent = areaNeeds({ areas: "hooks" });
  delete absent.scope.outputs.areas;
  assertRed(invoke(absent), /selector-invalid-output/);
});

test("area-scoped with a wrong reason or complete flag is rejected", () => {
  const reason = areaNeeds({ areas: "hooks" });
  reason.scope.outputs.reason = "other-path";
  assertRed(invoke(reason), /selector-invalid-reason/);
  const complete = areaNeeds({ areas: "hooks" });
  complete.scope.outputs.complete = "false";
  assertRed(invoke(complete), /selector-invalid-output/);
});

test("area-scoped from a failed scope job is rejected", () => {
  const needs = areaNeeds({ areas: "hooks" });
  needs.scope.result = "failure";
  assertRed(invoke(needs), /selector-invalid-output/);
});

test("scoped modes are rejected on schedule and manual runs, and on a push that reports no validated commit", () => {
  for (const event of ["schedule", "workflow_dispatch"]) {
    const scoped = makeNeeds({
      event,
      mode: "area-scoped",
      complete: "true",
      reason: "area-scoped",
    });
    assertRed(invoke(scoped, event), /selector-forbidden-area-mode/);
    const asset = makeNeeds({
      event,
      mode: "asset-only",
      complete: "true",
      reason: "eligible",
    });
    assertRed(invoke(asset, event), /selector-forbidden-asset-mode/);
  }
  const push = makeNeeds({
    event: "push",
    mode: "area-scoped",
    complete: "true",
    reason: "event-full",
  });
  assertRed(invoke(push, "push"), /selector-forbidden-area-mode/);
});

// A scoped push: base is the last validated commit, head is the pushed commit, and there is no merge commit.
function pushNeeds({
  areas,
  mode = "area-scoped",
}: {
  areas?: string;
  mode?: string;
}): TestNeeds {
  const list = areas ? areas.split(",") : [];
  const plan = planFor(list);
  const needs = makeNeeds({
    event: "push",
    mode,
    complete: "true",
    reason: mode === "asset-only" ? "eligible" : "area-scoped",
  });
  needs.scope.outputs.base = IDS.base;
  needs.scope.outputs.head = IDS.head;
  delete needs.scope.outputs.merge;
  if (mode === "area-scoped") {
    needs.scope.outputs.areas = areas;
    needs.scope.outputs.shards = JSON.stringify(plan.shards);
    needs.scope.outputs.ts_shards = JSON.stringify(plan.tsShards);
    needs.scope.outputs.race = String(plan.race);
  }
  needs["go-suite"] = job(plan.shards.length > 0 ? "success" : "skipped");
  needs["ts-suite"] = job(plan.tsShards.length > 0 ? "success" : "skipped");
  needs["go-analysis"] = job(needs["go-suite"].result);
  needs["tools-analysis"] = job(needs["ts-suite"].result);
  for (const id of POST_MERGE) needs[id] = job("skipped");
  return withSchedule(needs);
}

test("a scoped push never runs the macOS and Windows jobs, whatever its areas", () => {
  for (const areas of ["evals", "tools", "skills", "hooks", "evals,hooks"]) {
    const result = invoke(pushNeeds({ areas }), "push");
    assert.equal(result.status, 0, `${areas}: ${result.stderr}`);
    assert.match(result.summary, row("manual", "skipped", "skipped"));
  }
});

test("a scoped push that runs a macOS or Windows job is a violation", () => {
  for (const id of POST_MERGE) {
    for (const areas of ["hooks", "tools"]) {
      const ran = pushNeeds({ areas });
      ran[id] = job("success");
      assertRed(invoke(ran, "push"), new RegExp(`post-merge-job:${id}`));
    }
  }
});

test("an asset-only push skips every native and post-merge job", () => {
  const needs = pushNeeds({ mode: "asset-only" });
  const result = invoke(needs, "push");
  assert.equal(result.status, 0, result.stderr);
  for (const id of [...NATIVE, ...POST_MERGE]) {
    const ran = pushNeeds({ mode: "asset-only" });
    ran[id] = job("success");
    assertRed(invoke(ran, "push"), new RegExp(`job:${id}`));
  }
});

test("a scoped push must name its base and head and must not name a merge", () => {
  const withMerge = pushNeeds({ areas: "evals" });
  withMerge.scope.outputs.merge = IDS.merge;
  assertRed(invoke(withMerge, "push"), /selector-invalid-identity/);
  for (const name of ["base", "head"]) {
    const missing = pushNeeds({ areas: "evals" });
    delete missing.scope.outputs[name];
    assertRed(invoke(missing, "push"), /selector-invalid-identity/);
  }
});

test("complete provider selections preserve successful summary bytes and job order", () => {
  const fullPush = makeNeeds({ event: "push" });
  for (const key of ["base", "head", "merge"])
    delete fullPush.scope.outputs[key];
  const cases: [string, TestNeeds][] = [
    ["pull_request", makeNeeds()],
    [
      "pull_request",
      makeNeeds({
        mode: "asset-only",
        complete: "true",
        reason: "eligible",
        nativeResult: "skipped",
      }),
    ],
    ["pull_request", areaNeeds({ areas: "skills" })],
    ["pull_request", areaNeeds({ areas: "hooks,tools" })],
    ["push", pushNeeds({ areas: "evals" })],
    ["push", pushNeeds({ mode: "asset-only" })],
    ["push", fullPush],
    ["schedule", makeNeeds({ event: "schedule" })],
    ["workflow_dispatch", makeNeeds({ event: "workflow_dispatch" })],
  ];
  for (const [event, needs] of cases) {
    const selection = validateSelection(needs.scope, event);
    const result = invoke(needs, event);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "ci-summary: success\n");
    assert.equal(result.stderr, "");
    const rows = JOB_ORDER.map((id) => {
      const expected = expectedJobResult(id, event, selection);
      const actual = needs[id].result;
      assert.equal(actual, expected, id);
      return `| ${expected === "success" ? "✅" : "➖"} | ${SUMMARY_JOBS[id][0]} | ${expected} | ${actual} |`;
    });
    assert.equal(
      result.summary,
      [
        "## ✅ Validation passed",
        "",
        "| | Check | Expected | Actual |",
        "| --- | --- | --- | --- |",
        ...rows,
        "",
        ...(event === "schedule"
          ? [
              "Weekly platforms: " +
                weeklyReceipts.map(receiptLabel).join(", "),
              "",
            ]
          : []),
        ...(event === "pull_request" || event === "push"
          ? [
              "<details><summary>Published hooks</summary>",
              "",
              "Mode: `ordinary`  ",
              `Event: \`${event}\`  `,
              `Run: \`${weeklyRun.run}\`  `,
              `Attempt: \`${weeklyRun.attempt}\`  `,
              `Ref: \`${event === "pull_request" ? DEFAULT_PR_REF : MAIN_REF}\`  `,
              `Dispatch SHA: \`${event === "pull_request" ? IDS.merge : IDS.head}\`  `,
              `Tag: \`${DEFAULT_TAG}\`  `,
              `Published at: \`${PUBLISHED_AT}\`  `,
              "Linux x64: `success` (`8` fields, `published`)  ",
              "Windows x64: `success` (`4` fields, `published`)",
              "",
              "</details>",
              "",
            ]
          : []),
        "<details><summary>Change selection</summary>",
        "",
        `Event: \`${event}\`  `,
        `Mode: \`${selection.mode}\`  `,
        `Reason: \`${selection.reason}\`  `,
        `Areas: \`${selection.areas}\`  `,
        `Base: \`${selection.base}\`  `,
        `Head: \`${selection.head}\`  `,
        `Merge: \`${selection.merge}\``,
        "",
        "</details>",
        "",
      ].join("\n"),
    );
  }
});

test("missing or contradictory reduced evidence requires every native suite", () => {
  const asset = () =>
    makeNeeds({
      mode: "asset-only",
      complete: "true",
      reason: "eligible",
      nativeResult: "skipped",
    });
  const tools = () => areaNeeds({ areas: "tools" });
  const cases: [() => TestNeeds, string, unknown, string][] = [
    [tools, "race", undefined, "output"],
    [tools, "race", "true", "race"],
    [() => areaNeeds({ areas: "hooks" }), "race", "false", "race"],
    [asset, "race", undefined, "output"],
    [asset, "race", true, "output"],
    [asset, "race", "true", "race"],
    [asset, "areas", "tools", "output"],
    [asset, "shards", undefined, "output"],
    [asset, "shards", '["hooks"]', "shards"],
    [asset, "ts_shards", undefined, "output"],
    [asset, "ts_shards", "[ ]", "ts-shards"],
    [asset, "base", "0".repeat(40), "identity"],
    [tools, "head", IDS.merge, "identity"],
    // An aggregate go-suite success can still hide omitted race/fuzz legs.
    [() => makeNeeds(), "race", "false", "race"],
  ];
  for (const [fixture, key, value, diagnostic] of cases) {
    const needs = fixture();
    const outputs = needs.scope.outputs;
    if (value === undefined) delete outputs[key];
    else outputs[key] = value;
    const errors = [
      "selector-invalid-" + diagnostic,
      ...NATIVE.filter((id) => needs[id].result !== "success").map(
        (id) => `native-job:${id}`,
      ),
      ...ANALYSIS.filter((id) => needs[id].result !== "success").map(
        (id) => `analysis-job:${id}`,
      ),
    ];
    const result = invoke(needs);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `ci-summary: ${errors.join(",")}\n`);
    for (const id of [...NATIVE, ...ANALYSIS])
      assert.match(result.summary, row(id, "success", needs[id].result));
  }
});

test("absent or disagreeing job publication requires full coverage after raw validation", () => {
  for (const change of ["missing", "truncated", "disagreeing"]) {
    const needs = areaNeeds({ areas: "tools" });
    const proof = String(needs.scope.outputs.effective_selection);
    if (change === "missing") delete needs.scope.outputs.effective_selection;
    else
      needs.scope.outputs.effective_selection =
        change === "truncated"
          ? proof.slice(0, -2)
          : proof.replace("|tools|", "|hooks|");
    const result = invoke(needs);
    assert.equal(result.status, 1);
    assert.equal(
      result.stderr,
      "ci-summary: selector-invalid-schedule,native-job:go-suite,analysis-job:go-analysis\n",
    );
    assert.match(result.summary, row("go-suite", "success", "skipped"));
    assert.match(result.summary, row("ts-suite", "success", "success"));
    needs["go-suite"].result = "success";
    needs["go-analysis"].result = "success";
    const full = invoke(needs);
    assert.equal(full.stderr, "ci-summary: selector-invalid-schedule\n");
    assert.match(full.summary, row("go-suite", "success", "success"));
  }
});

test("raw diagnostics precede complete proof comparison", () => {
  const needs = areaNeeds({ areas: "tools" });
  delete needs.scope.outputs.head;
  const result = invoke(needs);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(
    result.stderr,
    "ci-summary: selector-invalid-identity,native-job:go-suite,analysis-job:go-analysis\n",
  );
  assert.match(result.summary, row("go-suite", "success", "skipped"));
  assert.match(result.summary, row("ts-suite", "success", "success"));
});

test("proof matching follows Actions case folding after strict raw validation", () => {
  const needs = areaNeeds({ areas: "tools" });
  needs.scope.outputs.effective_selection = String(
    needs.scope.outputs.effective_selection,
  ).toUpperCase();
  const result = invoke(needs);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "ci-summary: success\n");
  assert.equal(result.stderr, "");
  needs.scope.outputs.head = String(needs.scope.outputs.head).toUpperCase();
  const invalid = invoke(needs);
  assert.equal(invalid.status, 1);
  assert.equal(
    invalid.stderr,
    "ci-summary: selector-invalid-identity,native-job:go-suite,analysis-job:go-analysis\n",
  );
});

test("existing rejection diagnostics precede full-coverage job violations", () => {
  const cases: [string, unknown, string][] = [
    ["mode", "partial", "mode"],
    ["complete", false, "complete"],
    ["complete", "false", "output"],
    ["head", undefined, "identity"],
    ["merge", "not-a-sha", "identity"],
    ["reason", "eligible", "reason"],
    ["areas", "tools,hooks", "output"],
    ["shards", '["hooks"]', "shards"],
    ["ts_shards", "[]", "ts-shards"],
  ];
  for (const [key, value, diagnostic] of cases) {
    const needs = areaNeeds({ areas: "tools" });
    if (value === undefined) delete needs.scope.outputs[key];
    else needs.scope.outputs[key] = value;
    const reason = "selector-invalid-" + diagnostic;
    const result = invoke(needs);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(
      result.stderr,
      `ci-summary: ${reason},native-job:go-suite,analysis-job:go-analysis\n`,
    );
    for (const id of NATIVE)
      assert.match(result.summary, row(id, "success", needs[id].result));
  }
});

test("a failed scope retains diagnostic precedence across all job families", () => {
  const needs = makeNeeds({ scopeResult: "failure" });
  needs.scope.outputs.complete = "true";
  for (const id of [
    "format",
    "gh-aw-lock-drift",
    "ts-suite",
    "go-suite",
    "manual",
    "pr-metadata",
  ])
    needs[id]!.result = "failure";
  const errors = [
    "selector-failed",
    "selector-invalid-output",
    "required-job:format",
    "required-job:gh-aw-lock-drift",
    "native-job:go-suite",
    "native-job:ts-suite",
    "post-merge-job:manual",
    "pr-only-job:pr-metadata",
  ];
  const result = invoke(needs);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, `ci-summary: ${errors.join(",")}\n`);
});

test("a push whose validated commit is not an ancestor runs in full and passes", () => {
  const needs = makeNeeds({ event: "push", reason: "base-not-ancestor" });
  needs.scope.outputs.base = IDS.base;
  needs.scope.outputs.head = IDS.head;
  delete needs.scope.outputs.merge;
  const result = invoke(needs, "push");
  assert.equal(result.status, 0, result.stderr);
});

test("other-path is an accepted full reason and still expects the native families to run", () => {
  const result = invoke(makeNeeds({ reason: "other-path" }));
  assert.equal(result.status, 0, result.stderr);
});

test("asset-only PR requires exact selector outputs and skips every native family", () => {
  const result = invoke(
    makeNeeds({
      mode: "asset-only",
      complete: "true",
      reason: "eligible",
      nativeResult: "skipped",
    }),
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.summary, row("scope", "success", "success"));
  assert.match(result.summary, row("go-suite", "skipped", "skipped"));
  assert.match(result.summary, /Mode: `asset-only`/);
  assert.match(result.summary, /Reason: `eligible`/);
  for (const value of Object.values(IDS))
    assert.match(result.summary, new RegExp(value));
});

test("a run that is not a pull request has no identity outputs and still passes", () => {
  // GitHub omits empty step outputs from toJSON(needs), so base, head, and merge are absent.
  for (const event of ["push", "schedule", "workflow_dispatch"]) {
    const needs = makeNeeds({ event });
    for (const name of ["base", "head", "merge"])
      delete needs.scope.outputs[name];
    const result = invoke(needs, event);
    assert.equal(result.status, 0, `${event}: ${result.stderr}`);
  }
});

test("full PR and backstop runs require successful native families", () => {
  for (const [event, reason] of [
    ["pull_request", "unknown-path"],
    ["push", "event-full"],
    ["schedule", "event-full"],
    ["workflow_dispatch", "event-full"],
  ] as const) {
    const result = invoke(makeNeeds({ event, reason }), event);
    assert.equal(result.status, 0, `${event}: ${result.stderr}`);
    assert.match(result.summary, /Expected \| Actual/);
    assert.match(result.summary, row("go-suite", "success", "success"));
    assert.match(
      result.summary,
      event === "schedule" || event === "workflow_dispatch"
        ? row("manual", "success", "success")
        : row("manual", "skipped", "skipped"),
    );
    for (const id of PR_ONLY) {
      const expected = event === "pull_request" ? "success" : "skipped";
      assert.match(
        result.summary,
        row(id, expected, expected),
        `${event}: ${id} row`,
      );
    }
  }
});

test("each cheap family failure is reported distinctly", () => {
  for (const id of CHEAP) {
    for (const status of ["failure", "skipped", "cancelled"]) {
      const needs = makeNeeds();
      needs[id].result = status;
      assertRed(invoke(needs), new RegExp(`required-job:${id}`));
    }
  }
});

test("each native family failure is reported distinctly", () => {
  for (const event of ["pull_request", "push"]) {
    for (const id of NATIVE) {
      for (const status of ["failure", "skipped", "cancelled"]) {
        const needs = makeNeeds({ event });
        needs[id].result = status;
        assertRed(invoke(needs, event), new RegExp(`native-job:${id}`));
      }
    }
  }
});

test("asset-only accepts only skipped native families", () => {
  for (const id of NATIVE) {
    const needs = makeNeeds({
      mode: "asset-only",
      complete: "true",
      reason: "eligible",
      nativeResult: "skipped",
    });
    needs[id].result = "success";
    assertRed(invoke(needs), new RegExp(`native-job:${id}`));
  }
});

test("post-merge families skip on pull requests and pushes, and run on schedule and manual dispatch", () => {
  for (const id of POST_MERGE) {
    for (const status of ["success", "failure", "cancelled"]) {
      const needs = makeNeeds();
      needs[id].result = status;
      assertRed(invoke(needs), new RegExp(`post-merge-job:${id}`));
    }
    const ran = makeNeeds({ event: "push" });
    ran[id].result = "success";
    assertRed(invoke(ran, "push"), new RegExp(`post-merge-job:${id}`));
    const assetOnly = makeNeeds({
      mode: "asset-only",
      complete: "true",
      reason: "eligible",
      nativeResult: "skipped",
    });
    assetOnly[id].result = "success";
    assertRed(invoke(assetOnly), new RegExp(`post-merge-job:${id}`));
    for (const event of ["schedule", "workflow_dispatch"]) {
      for (const status of ["failure", "skipped", "cancelled"]) {
        const needs = makeNeeds({ event });
        needs[id].result = status;
        assertRed(invoke(needs, event), new RegExp(`post-merge-job:${id}`));
      }
    }
  }
});

test("every event requires both analyses on full runs", () => {
  for (const event of [
    "pull_request",
    "push",
    "schedule",
    "workflow_dispatch",
  ]) {
    for (const id of ANALYSIS) {
      for (const status of ["failure", "cancelled", "skipped"]) {
        const needs = makeNeeds({ event });
        needs[id].result = status;
        const result = invoke(needs, event);
        assert.equal(result.status, 1, `${event} ${id} ${status}`);
        assert.equal(result.stderr, `ci-summary: analysis-job:${id}\n`);
        assert.match(result.summary, row(id, "success", status));
      }
    }
  }
});

test("Summary rejects an analysis skip even when the selected suite passed", () => {
  for (const [areas, id] of [
    ["skills", "go-analysis"],
    ["tools", "tools-analysis"],
  ] as const) {
    const needs = areaNeeds({ areas });
    needs[id].result = "skipped";
    assertRed(invoke(needs), new RegExp(`analysis-job:${id}`));
  }
});

test("every event requires the suite, analysis and manual job results even when skipped", () => {
  for (const event of [
    "pull_request",
    "push",
    "schedule",
    "workflow_dispatch",
  ]) {
    for (const id of [...NATIVE, ...ANALYSIS, ...POST_MERGE]) {
      const needs = makeNeeds({ event });
      Reflect.deleteProperty(needs, id);
      assertRed(invoke(needs, event), new RegExp(`missing-job:${id}`));
    }
  }
});

test("an unknown event is rejected", () => {
  assertRed(invoke(makeNeeds({ event: "release" }), "release"), /event-input/);
});

test("selector failure remains red when native fallback succeeds", () => {
  for (const scopeResult of ["failure", "cancelled", "skipped"]) {
    const needs = makeNeeds({ scopeResult });
    assertRed(invoke(needs), /selector-failed/);
  }
});

test("scope output tampering cannot authorize asset-only skips", () => {
  const invalidMode = makeNeeds();
  invalidMode.scope.outputs.mode = "partial";
  assertRed(invoke(invalidMode), /selector-invalid-mode/);

  const invalidShape = makeNeeds();
  Object.assign(invalidShape.scope, { outputs: null });
  assertRed(invoke(invalidShape), /selector-invalid-output/);

  const nonStringComplete = makeNeeds();
  nonStringComplete.scope.outputs.complete = true;
  assertRed(invoke(nonStringComplete), /selector-invalid-complete/);

  const incomplete = makeNeeds({
    mode: "asset-only",
    complete: "false",
    reason: "eligible",
    nativeResult: "skipped",
  });
  assertRed(invoke(incomplete), /selector-invalid-output/);

  const missingIdentity = makeNeeds({ mode: "full", complete: "false" });
  missingIdentity.scope.outputs.base = "";
  assertRed(invoke(missingIdentity), /selector-invalid-identity/);

  const invalidIdentity = makeNeeds({ mode: "full", complete: "false" });
  invalidIdentity.scope.outputs.head = "Z".repeat(40);
  assertRed(invoke(invalidIdentity), /selector-invalid-identity/);

  const arrayIdentity = makeNeeds({ mode: "full", complete: "false" });
  arrayIdentity.scope.outputs.merge = [IDS.merge];
  assertRed(invoke(arrayIdentity), /selector-invalid-identity/);

  const arbitraryReason = makeNeeds({
    mode: "full",
    complete: "false",
    reason: "trust-me",
  });
  assertRed(invoke(arbitraryReason), /selector-invalid-reason/);

  const forbiddenBackstop = makeNeeds({
    event: "schedule",
    mode: "asset-only",
    complete: "true",
    reason: "eligible",
    nativeResult: "skipped",
  });
  assertRed(
    invoke(forbiddenBackstop, "schedule"),
    /selector-forbidden-asset-mode/,
  );
});

test("each PR-only job is required on PRs and skipped only on backstops", () => {
  for (const id of PR_ONLY) {
    for (const status of ["failure", "cancelled", "skipped"]) {
      const pr = makeNeeds();
      pr[id].result = status;
      assertRed(invoke(pr), new RegExp(`pr-only-job:${id}$`, "m"));
    }

    for (const event of ["push", "schedule", "workflow_dispatch"]) {
      const backstop = makeNeeds({ event });
      backstop[id].result = "success";
      assertRed(invoke(backstop, event), new RegExp(`pr-only-job:${id}$`, "m"));
    }
  }
});

test("missing, malformed, and incomplete needs data fails nonzero", () => {
  const unknown = makeNeeds();
  unknown.untrusted = { result: "failure" };
  assertRed(invoke(unknown), /unknown-job:untrusted/);

  const unknownSuccess = makeNeeds();
  unknownSuccess.untrusted = { result: "success" };
  assertRed(invoke(unknownSuccess), /unknown-job:untrusted/);

  const valid = makeNeeds();
  Reflect.deleteProperty(valid, "go-suite");
  assertRed(invoke(valid), /missing-job:go-suite/);

  const missingResult = makeNeeds();
  Reflect.deleteProperty(missingResult.format, "result");
  assertRed(invoke(missingResult), /invalid-job:format/);

  const malformed = makeNeeds();
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "agentics-ci-summary-malformed-"),
  );
  const summaryFile = path.join(directory, "summary.md");
  const result = runSummary(
    [
      "--needs-env",
      "AGX_CI_NEEDS_JSON",
      "--event-name-env",
      "GITHUB_EVENT_NAME",
      "--summary-env",
      "GITHUB_STEP_SUMMARY",
    ],
    {
      ...process.env,
      AGX_CI_NEEDS_JSON: "{",
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_STEP_SUMMARY: summaryFile,
    },
  );
  assertRed(result, /invalid-json/);
  fs.rmSync(directory, { recursive: true, force: true });
  assert.equal(Object.keys(malformed).length, ALL.length);
});

test("invalid CLI inputs and summary writes fail nonzero", () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "agentics-ci-summary-cli-"),
  );
  assertRed(runSummary([], process.env), /cli-input/);
  // Also verify the CLI entrypoint process wiring for both failure and success.
  const cliFail = spawnSync(process.execPath, [SCRIPT], {
    cwd: ROOT,
    encoding: "utf8",
    env: process.env,
  });
  assertRed(cliFail, /cli-input/);
  const summaryFile = path.join(directory, "cli-summary.md");
  const cliOk = spawnSync(
    process.execPath,
    [
      SCRIPT,
      "--needs-env",
      "AGX_CI_NEEDS_JSON",
      "--event-name-env",
      "GITHUB_EVENT_NAME",
      "--summary-env",
      "GITHUB_STEP_SUMMARY",
    ],
    {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        AGX_CI_NEEDS_JSON: JSON.stringify(makeNeeds()),
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_STEP_SUMMARY: summaryFile,
        GITHUB_RUN_ID: weeklyRun.run,
        GITHUB_RUN_ATTEMPT: weeklyRun.attempt,
        GITHUB_REF: DEFAULT_PR_REF,
        GITHUB_SHA: IDS.merge,
        AGX_EXPECTED_RELEASE_TAG: "",
        AGX_REPAIR_APPROVAL_OUTCOME: "skipped",
        AGX_REPAIR_APPROVAL_JSON: "{}",
      },
    },
  );
  assert.equal(cliOk.status, 0, cliOk.stderr);
  assert.equal(cliOk.stdout, "ci-summary: success\n");
  assert.match(readIfFile(summaryFile), /^## ✅ Validation passed$/m);
  const writeFailure = invoke(makeNeeds(), "pull_request", {
    summaryFile: directory,
  });
  assertRed(writeFailure, /summary-write/);
  fs.rmSync(directory, { recursive: true, force: true });
});

test("the summary leads with the verdict and marks the job that differs", () => {
  const passed = invoke(makeNeeds());
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.summary, /^## ✅ Validation passed$/m);
  assert.doesNotMatch(passed.summary, /Problems:/);
  assert.match(passed.summary, /^\| ✅ \| PR \/ Version fields \|/m);
  assert.match(passed.summary, /^\| ➖ \| Manual \|/m);

  const failing = makeNeeds();
  failing.format = job("failure");
  const failed = invoke(failing);
  assertRed(failed, /required-job:format/);
  assert.match(failed.summary, /^## ❌ Validation failed$/m);
  assert.match(failed.summary, /^Problems: `required-job:format`$/m);
  assert.match(
    failed.summary,
    /^\| ❌ \| Check \/ Format \| success \| failure \|$/m,
  );
});

test("a pull request summary shows the release level the PR metadata job computed", () => {
  for (const level of ["none", "patch", "minor", "major"]) {
    const needs = makeNeeds();
    needs["pr-metadata"] = job("success", { level });
    const result = invoke(needs);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(
      result.summary.split("\n").includes(`Release level: **${level}**`),
      result.summary,
    );
  }
});

test("the release level is left out off pull requests and when it is not a known level", () => {
  const push = makeNeeds({ event: "push" });
  push["pr-metadata"] = job("skipped", { level: "minor" });
  const pushed = invoke(push, "push");
  assert.equal(pushed.status, 0, pushed.stderr);
  assert.doesNotMatch(pushed.summary, /Release level/);
  for (const level of ["", "Minor", "minor\n## injected", 1]) {
    const needs = makeNeeds();
    needs["pr-metadata"] = job("success", { level });
    const result = invoke(needs);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.summary, /Release level|injected/);
  }
});

interface VerdictJob {
  needs: string[];
  if: string;
  steps: {
    env: Record<string, string>;
    run: string;
    if?: string;
    "continue-on-error"?: unknown;
  }[];
}

const VERDICT_ENV = {
  SUMMARY: "${{ needs.validation-summary.result }}",
  MUTATION: "${{ needs.weekly-mutation.result }}",
  PUBLISHED: "${{ needs.weekly-mutation.outputs.published }}",
  ENGINE: "${{ needs.evals-native.result }}",
  ENGINE_MUTATION: "${{ needs.engine-mutation.result }}",
};

function assertVerdict(verdict: VerdictJob) {
  assert.ok(
    verdict.needs.includes("engine-mutation"),
    "the verdict must wait for the engine mutation comparison",
  );
  assert.deepEqual(verdict.needs, [
    "validation-summary",
    "weekly-mutation",
    "evals-native",
    "engine-mutation",
  ]);
  assert.equal(
    verdict.if,
    "${{ !cancelled() && github.event_name == 'schedule' }}",
  );
  const [check, ...rest] = verdict.steps;
  assert.deepEqual(rest, []);
  assert.equal(
    check!.env.ENGINE_MUTATION,
    VERDICT_ENV.ENGINE_MUTATION,
    "the verdict must read the engine mutation comparison result",
  );
  assert.deepEqual(check!.env, VERDICT_ENV);
  assert.equal(
    check!.run,
    Object.keys(VERDICT_ENV)
      .map((key) => `test "$${key}" = success`)
      .join(" && "),
    "the verdict must require each result to be success",
  );
  assert.equal(check!.if, undefined);
  assert.equal(check!["continue-on-error"], undefined);
}

test("the weekly verdict requires every independent result and a successful publication", async (t) => {
  const { jobs } = YAML.parse(
    fs.readFileSync(path.join(ROOT, ".github/workflows/validate.yml"), "utf8"),
  );
  assert.deepEqual(jobs["validation-summary"].needs, JOB_ORDER);
  const verdict = jobs["weekly-verdict"];
  assert.ok(verdict, "missing schedule-only final verdict");
  assertVerdict(verdict);
  for (const [name, edit, expected] of [
    [
      "the engine comparison dropped from needs",
      (mutant: VerdictJob) => {
        mutant.needs = mutant.needs.filter(
          (need: string) => need !== "engine-mutation",
        );
      },
      /the verdict must wait for the engine mutation comparison/,
    ],
    [
      "the engine comparison result dropped from the check",
      (mutant: VerdictJob) => {
        delete mutant.steps[0]!.env.ENGINE_MUTATION;
      },
      /the verdict must read the engine mutation comparison result/,
    ],
    [
      "the engine comparison result left untested",
      (mutant: VerdictJob) => {
        mutant.steps[0]!.run = mutant.steps[0]!.run.replace(
          ' && test "$ENGINE_MUTATION" = success',
          "",
        );
      },
      /the verdict must require each result to be success/,
    ],
  ] as const) {
    const mutant = structuredClone(verdict);
    edit(mutant);
    assert.throws(() => assertVerdict(mutant), expected, name);
  }
  const [check] = verdict.steps;
  await t.test(
    "the Bash step fails unless every result is success",
    {
      skip: requireInterpreter("bash"),
    },
    () => {
      const bash = findInterpreter("bash")!;
      const results = ["success", "failure", "skipped", "cancelled", ""];
      for (const key of Object.keys(check.env)) {
        for (const result of results) {
          const env = {
            SUMMARY: "success",
            MUTATION: "success",
            PUBLISHED: "success",
            ENGINE: "success",
            ENGINE_MUTATION: "success",
            [key]: result,
          };
          const run = spawnSync(bash, ["-c", check.run], {
            env: { ...process.env, ...env },
          });
          assert.equal(
            run.status,
            result === "success" ? 0 : 1,
            key + "=" + result,
          );
        }
      }
    },
  );
});

test("every summary label names the job's display name in validate.yml", () => {
  const workflow = fs.readFileSync(
    path.join(ROOT, ".github/workflows/validate.yml"),
    "utf8",
  );
  const jobs = (
    YAML.parse(workflow) as {
      jobs: Record<
        string,
        {
          name: string;
          strategy?: { matrix?: { include?: { label: string }[] } };
        }
      >;
    }
  ).jobs;
  for (const id of ALL) {
    const job = jobs[id];
    assert.ok(job, `${id} job is missing`);
    // A job with one leg per label lists every leg's name.
    const legs = job.strategy?.matrix?.include?.map((leg) => leg.label);
    // A sharded suite's legs differ only in the OS and shard suffix, which the summary leaves off.
    const name = job.name.includes("${{ matrix.label }}")
      ? job.name.replace("${{ matrix.label }}", legs!.join(", "))
      : job.name.replace(" (${{ matrix.os }}, ${{ matrix.shard }}/3)", "");
    assert.equal(SUMMARY_JOBS[id][0], name, id);
  }
});

test("validate-antigravity-native uses the expected label and follows validate-claude-native in the summary", () => {
  assert.equal(
    SUMMARY_JOBS["validate-antigravity-native"][0],
    "Check / Antigravity plugin",
  );
  const passed = invoke(makeNeeds());
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(
    passed.summary,
    row("validate-antigravity-native", "success", "success"),
  );
  const lines = passed.summary.split("\n");
  const claudeIndex = lines.findIndex((line) =>
    line.includes("| Check / Claude plugin (strict) |"),
  );
  const antigravityIndex = lines.findIndex((line) =>
    line.includes("| Check / Antigravity plugin |"),
  );
  assert.ok(claudeIndex >= 0, "Claude plugin row must appear in summary");
  assert.equal(
    antigravityIndex,
    claudeIndex + 1,
    "Antigravity plugin row must immediately follow Claude plugin row",
  );
});

function repairApprovalEnv(overrides: Record<string, unknown> = {}) {
  return {
    AGX_REPAIR_APPROVAL_OUTCOME: "success",
    AGX_REPAIR_APPROVAL_JSON: JSON.stringify({
      verified: "true",
      unpublished: "true",
      tag: REPAIR_TAG,
      pr_number: DEFAULT_PR_NUMBER,
      base_sha: IDS.base,
      head_sha: IDS.head,
      merge_sha: IDS.merge,
      run: weeklyRun.run,
      attempt: weeklyRun.attempt,
      ...overrides,
    }),
  };
}

test("docs-only PRs and docs-only pushes still require both Linux and Windows published-hook hosts", () => {
  const docsPr = makeNeeds({
    mode: "asset-only",
    complete: "true",
    reason: "eligible",
    nativeResult: "skipped",
  });
  assert.equal(invoke(docsPr).status, 0);
  const docsPush = pushNeeds({ mode: "asset-only" });
  assert.equal(invoke(docsPush, "push").status, 0);
  for (const [label, event, make] of [
    ["docs PR", "pull_request", () => structuredClone(docsPr)],
    ["docs push", "push", () => structuredClone(docsPush)],
  ] as const) {
    for (const host of PUBLISHED_HOOKS) {
      for (const state of ["skipped", "failure", "cancelled"]) {
        const broken = make();
        broken[host] = job(state);
        assertRed(
          invoke(broken, event),
          new RegExp(`published-hooks-job:${host}`),
        );
      }
      const dropped = make();
      Reflect.deleteProperty(dropped, host);
      assertRed(invoke(dropped, event), new RegExp(`missing-job:${host}`));
    }
    assert.ok(label);
  }
});

test("fresh tagged main dispatches confirm recovery after both resumed and higher-replacement releases", () => {
  for (const [label, sha, releaseSha] of [
    ["resumed release at tagged commit", RELEASE_SHA, RELEASE_SHA],
    ["later compatible main commit", IDS.head, RELEASE_SHA],
  ] as const) {
    const needs = makeNeeds({
      event: "workflow_dispatch",
      expectedTag: DEFAULT_TAG,
      ref: MAIN_REF,
      sha,
      releaseSha,
      createdAt: CREATED_AT,
      publishedAt: PUBLISHED_AT,
    });
    const result = invoke(needs, "workflow_dispatch", {
      env: {
        GITHUB_REF: MAIN_REF,
        GITHUB_SHA: sha,
        AGX_EXPECTED_RELEASE_TAG: DEFAULT_TAG,
      },
    });
    assert.equal(result.status, 0, `${label}: ${result.stderr}`);
    assert.equal(
      result.stdout,
      `ci-summary: recovery verified (${DEFAULT_TAG})\n`,
    );
    assert.match(
      result.summary,
      new RegExp(
        `^## ✅ Validation passed: recovery verified \\(${DEFAULT_TAG}\\)$`,
        "m",
      ),
    );
    assert.match(
      result.summary,
      new RegExp(
        `Published hooks: \\*\\*recovery verified \\(${DEFAULT_TAG}\\)\\*\\*`,
      ),
    );
    for (const needle of [
      `Run: \`${weeklyRun.run}\``,
      `Attempt: \`${weeklyRun.attempt}\``,
      `Ref: \`${MAIN_REF}\``,
      `Dispatch SHA: \`${sha}\``,
      `Expected tag: \`${DEFAULT_TAG}\``,
      `Release SHA: \`${releaseSha}\``,
      `Created at: \`${CREATED_AT}\``,
      `Published at: \`${PUBLISHED_AT}\``,
      "Linux x64: `success` (`8` fields, `recovery verified`)",
      "Windows x64: `success` (`4` fields, `recovery verified`)",
    ]) {
      assert.ok(result.summary.includes(needle), `${label}: missing ${needle}`);
    }
  }
});

test("recovery Summary rejects dropped, failed, skipped, stale, mismatched or wrong-ref evidence", () => {
  const fresh = () =>
    makeNeeds({
      event: "workflow_dispatch",
      expectedTag: DEFAULT_TAG,
      ref: MAIN_REF,
      sha: IDS.head,
      releaseSha: RELEASE_SHA,
      createdAt: CREATED_AT,
      publishedAt: PUBLISHED_AT,
    });
  const baseEnv = {
    GITHUB_REF: MAIN_REF,
    GITHUB_SHA: IDS.head,
    AGX_EXPECTED_RELEASE_TAG: DEFAULT_TAG,
  };

  const cases: [
    string,
    (needs: TestNeeds, env: Record<string, string>) => void,
    RegExp,
  ][] = [
    [
      "dropped Linux host",
      (needs) => Reflect.deleteProperty(needs, "published-hooks-linux"),
      /missing-job:published-hooks-linux/,
    ],
    [
      "dropped Windows host",
      (needs) => Reflect.deleteProperty(needs, "published-hooks-windows"),
      /missing-job:published-hooks-windows/,
    ],
    [
      "skipped Linux host",
      (needs) => {
        needs["published-hooks-linux"] = job("skipped");
      },
      /published-hooks-job:published-hooks-linux/,
    ],
    [
      "failed Windows host",
      (needs) => {
        needs["published-hooks-windows"] = job("failure");
      },
      /published-hooks-job:published-hooks-windows/,
    ],
    [
      "stale rerun created before publication",
      (needs) => {
        for (const host of PUBLISHED_HOOKS)
          needs[host].outputs!.created_at = "2026-05-10T09:59:59Z";
      },
      /recovery-stale-run:linux/,
    ],
    [
      "stale rerun created at exact publication second",
      (needs) => {
        for (const host of PUBLISHED_HOOKS)
          needs[host].outputs!.created_at = PUBLISHED_AT;
      },
      /recovery-stale-run:linux/,
    ],
    [
      "impossible created_at date",
      (needs) => {
        needs["published-hooks-linux"].outputs!.created_at =
          "2026-02-30T10:00:01Z";
      },
      /recovery-invalid-created-at:linux/,
    ],
    [
      "missing published_at timestamp",
      (needs) => {
        needs["published-hooks-windows"].outputs!.published_at = "";
      },
      /recovery-invalid-published-at:windows/,
    ],
    [
      "substituted run on Linux",
      (needs) => {
        needs["published-hooks-linux"].outputs!.run = "999";
      },
      /published-hooks-run-mismatch:linux/,
    ],
    [
      "future attempt on Windows",
      (needs) => {
        needs["published-hooks-windows"].outputs!.attempt = "3";
      },
      /published-hooks-attempt-mismatch:windows/,
    ],
    [
      "zero attempt on Windows",
      (needs) => {
        needs["published-hooks-windows"].outputs!.attempt = "0";
      },
      /published-hooks-attempt-mismatch:windows/,
    ],
    [
      "malformed attempt on Linux",
      (needs) => {
        needs["published-hooks-linux"].outputs!.attempt = "abc";
      },
      /published-hooks-attempt-mismatch:linux/,
    ],
    [
      "empty attempt on Windows",
      (needs) => {
        needs["published-hooks-windows"].outputs!.attempt = "";
      },
      /published-hooks-attempt-mismatch:windows/,
    ],
    [
      "wrong dispatch ref",
      (needs, env) => {
        env.GITHUB_REF = "refs/heads/other";
        for (const host of PUBLISHED_HOOKS)
          needs[host].outputs!.ref = "refs/heads/other";
      },
      /recovery-invalid-ref/,
    ],
    [
      "substituted host ref",
      (needs) => {
        needs["published-hooks-windows"].outputs!.ref = "refs/tags/main";
      },
      /published-hooks-ref-mismatch:windows/,
    ],
    [
      "substituted dispatch SHA",
      (needs) => {
        needs["published-hooks-linux"].outputs!.dispatch_sha = "f".repeat(40);
      },
      /published-hooks-sha-mismatch:linux/,
    ],
    [
      "substituted release SHA between hosts",
      (needs) => {
        needs["published-hooks-windows"].outputs!.release_sha = "f".repeat(40);
      },
      /recovery-host-mismatch:release_sha/,
    ],
    [
      "non-canonical expected tag",
      (needs, env) => {
        env.AGX_EXPECTED_RELEASE_TAG = "v01.2.3";
        for (const host of PUBLISHED_HOOKS) {
          needs[host].outputs!.expected_tag = "v01.2.3";
          needs[host].outputs!.tag = "v01.2.3";
        }
      },
      /recovery-invalid-tag/,
    ],
    [
      "mismatched host tag",
      (needs) => {
        needs["published-hooks-windows"].outputs!.tag = "v1.2.2";
      },
      /recovery-tag-mismatch:windows/,
    ],
    [
      "mismatched created_at between hosts",
      (needs) => {
        needs["published-hooks-windows"].outputs!.created_at =
          "2026-05-10T10:00:02Z";
      },
      /recovery-host-mismatch:created_at/,
    ],
    [
      "wrong field count on Linux",
      (needs) => {
        needs["published-hooks-linux"].outputs!.fields = "4";
      },
      /published-hooks-fields-mismatch:linux/,
    ],
    [
      "wrong digest count on Windows",
      (needs) => {
        needs["published-hooks-windows"].outputs!.digests = "5";
      },
      /published-hooks-digests-mismatch:windows/,
    ],
    [
      "repair mode substituted on recovery dispatch",
      (needs) => {
        needs["published-hooks-linux"].outputs!.mode = "repair";
      },
      /published-hooks-mode-mismatch:linux/,
    ],
  ];

  for (const [label, mutate, expected] of cases) {
    const needs = fresh();
    const env = { ...baseEnv };
    mutate(needs, env);
    const result = invoke(needs, "workflow_dispatch", { env });
    assertRed(result, expected);
    assert.doesNotMatch(result.summary, /recovery verified/, label);
  }
});

test("ordinary manual, scheduled, push and PR runs cannot certify recovery via expected-release-tag", () => {
  const untagged = invoke(
    makeNeeds({ event: "workflow_dispatch" }),
    "workflow_dispatch",
  );
  assert.equal(untagged.status, 0, untagged.stderr);
  assert.doesNotMatch(untagged.summary, /recovery verified|repair verified/);

  for (const event of ["pull_request", "push", "schedule"]) {
    const result = invoke(makeNeeds({ event }), event, {
      env: { AGX_EXPECTED_RELEASE_TAG: DEFAULT_TAG },
    });
    assertRed(result, /unexpected-recovery-tag/);
    assert.doesNotMatch(result.summary, /recovery verified/);
  }
});

test("eligible repair PR reports repair verified separately only with live approval, rehearsal and both hosts", () => {
  const repairNeeds = makeNeeds({ event: "pull_request", repair: true });
  const passed = invoke(repairNeeds, "pull_request", {
    env: repairApprovalEnv(),
  });
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(
    passed.stdout,
    `ci-summary: repair verified, ${REPAIR_TAG} still unavailable\n`,
  );
  assert.match(
    passed.summary,
    new RegExp(
      `^## ✅ Validation passed: repair verified, ${REPAIR_TAG} still unavailable$`,
      "m",
    ),
  );
  assert.match(
    passed.summary,
    new RegExp(
      `Published hooks: \\*\\*repair verified, ${REPAIR_TAG} still unavailable\\*\\*`,
    ),
  );
  assert.ok(passed.summary.includes(`Baseline tag: \`${BASELINE_TAG}\``));
  assert.ok(passed.summary.includes(`Baseline SHA: \`${BASELINE_SHA}\``));
  assert.ok(passed.summary.includes("Rehearsed: `true`"));

  const negativeCases: [
    string,
    (needs: TestNeeds, env: Record<string, string>) => void,
    RegExp,
  ][] = [
    [
      "withdrawn approval at Summary",
      (_, env) => {
        env.AGX_REPAIR_APPROVAL_OUTCOME = "failure";
      },
      /repair-approval-failed/,
    ],
    [
      "skipped approval check at Summary",
      (_, env) => {
        env.AGX_REPAIR_APPROVAL_OUTCOME = "skipped";
      },
      /repair-approval-failed/,
    ],
    [
      "approval on wrong head SHA",
      (_, env) => {
        Object.assign(env, repairApprovalEnv({ head_sha: "f".repeat(40) }));
      },
      /repair-approval-mismatch/,
    ],
    [
      "approval on wrong run",
      (_, env) => {
        Object.assign(env, repairApprovalEnv({ run: "999" }));
      },
      /repair-approval-mismatch/,
    ],
    [
      "approval on earlier attempt",
      (_, env) => {
        Object.assign(env, repairApprovalEnv({ attempt: "1" }));
      },
      /repair-approval-mismatch/,
    ],
    [
      "tag published before Summary",
      (_, env) => {
        Object.assign(env, repairApprovalEnv({ unpublished: "false" }));
      },
      /repair-approval-mismatch/,
    ],
    [
      "missing rehearsal on Linux",
      (needs) => {
        needs["published-hooks-linux"].outputs!.rehearsed = "false";
      },
      /repair-rehearsal-missing/,
    ],
    [
      "missing Windows host",
      (needs) => {
        needs["published-hooks-windows"] = job("skipped");
      },
      /published-hooks-job:published-hooks-windows/,
    ],
    [
      "first-rollout base claiming repair exception",
      (needs) => {
        needs["published-hooks-select"].outputs!.tooling = "first-rollout";
      },
      /repair-untrusted-tooling/,
    ],
    [
      "replayed old PR ref",
      (_, env) => {
        env.GITHUB_REF = "refs/pull/99/merge";
      },
      /repair-pr-mismatch/,
    ],
    [
      "replayed old PR merge SHA",
      (_, env) => {
        env.GITHUB_SHA = "f".repeat(40);
      },
      /repair-sha-mismatch/,
    ],
  ];
  for (const [label, mutate, expected] of negativeCases) {
    const needs = makeNeeds({ event: "pull_request", repair: true });
    const env = repairApprovalEnv();
    mutate(needs, env);
    const result = invoke(needs, "pull_request", { env });
    assertRed(result, expected);
    assert.doesNotMatch(result.summary, /repair verified/, label);
  }
});

test("ordinary PRs and pushes cannot smuggle repair outputs or pass while V is unavailable", () => {
  const ordinaryPr = makeNeeds({ event: "pull_request" });
  ordinaryPr["published-hooks-linux"].outputs!.mode = "repair";
  assertRed(
    invoke(ordinaryPr, "pull_request"),
    /published-hooks-mode-mismatch:linux/,
  );

  const ordinaryPush = makeNeeds({ event: "push" });
  ordinaryPush["published-hooks-windows"].outputs!.mode = "repair";
  assertRed(
    invoke(ordinaryPush, "push"),
    /published-hooks-mode-mismatch:windows/,
  );

  for (const event of ["pull_request", "push"]) {
    const unavailable = makeNeeds({ event });
    unavailable["published-hooks-linux"] = job("failure");
    unavailable["published-hooks-windows"] = job("failure");
    assertRed(
      invoke(unavailable, event),
      /published-hooks-job:published-hooks-linux,published-hooks-job:published-hooks-windows/,
    );
  }
});

test("re-running failed jobs accepts earlier-attempt passing host outputs of the same fresh run", () => {
  // Ordinary PR and push with one or both hosts reused from attempt 1 under attempt 2.
  for (const event of ["pull_request", "push"] as const) {
    for (const reused of [
      ["published-hooks-windows"],
      ["published-hooks-linux", "published-hooks-windows"],
    ] as const) {
      const needs = makeNeeds({ event });
      for (const host of reused) needs[host].outputs!.attempt = "1";
      const result = invoke(needs, event);
      assert.equal(
        result.status,
        0,
        `${event} (${reused.join(",")}): ${result.stderr}`,
      );
    }
  }

  // Fresh recovery dispatch (created_at > published_at) with reused attempt-1 host outputs under attempt 2.
  const freshRerun = makeNeeds({
    event: "workflow_dispatch",
    expectedTag: DEFAULT_TAG,
    ref: MAIN_REF,
    sha: IDS.head,
    releaseSha: RELEASE_SHA,
    createdAt: CREATED_AT,
    publishedAt: PUBLISHED_AT,
  });
  freshRerun["published-hooks-linux"].outputs!.attempt = "1";
  const recovered = invoke(freshRerun, "workflow_dispatch", {
    env: {
      GITHUB_REF: MAIN_REF,
      GITHUB_SHA: IDS.head,
      AGX_EXPECTED_RELEASE_TAG: DEFAULT_TAG,
    },
  });
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.equal(
    recovered.stdout,
    `ci-summary: recovery verified (${DEFAULT_TAG})\n`,
  );

  // Stale original run (created_at <= published_at) remains rejected even when attempt 2 passes.
  const staleRerun = makeNeeds({
    event: "workflow_dispatch",
    expectedTag: DEFAULT_TAG,
    ref: MAIN_REF,
    sha: IDS.head,
    releaseSha: RELEASE_SHA,
    createdAt: "2026-05-10T09:59:59Z",
    publishedAt: PUBLISHED_AT,
  });
  staleRerun["published-hooks-linux"].outputs!.attempt = "1";
  assertRed(
    invoke(staleRerun, "workflow_dispatch", {
      env: {
        GITHUB_REF: MAIN_REF,
        GITHUB_SHA: IDS.head,
        AGX_EXPECTED_RELEASE_TAG: DEFAULT_TAG,
      },
    }),
    /recovery-stale-run:linux/,
  );

  // Ordinary PR rejects future, zero, or malformed host attempts.
  for (const badAttempt of ["3", "0", "abc", ""]) {
    const bad = makeNeeds({ event: "pull_request" });
    bad["published-hooks-linux"].outputs!.attempt = badAttempt;
    assertRed(
      invoke(bad, "pull_request"),
      /published-hooks-attempt-mismatch:linux/,
    );
  }
});

test("a failed host with empty outputs reports the job failure without spurious cross-host mismatches", () => {
  const scenarios: [string, TestNeeds, string, Record<string, string>?][] = [
    ["ordinary PR", makeNeeds({ event: "pull_request" }), "pull_request"],
    [
      "recovery dispatch",
      makeNeeds({
        event: "workflow_dispatch",
        expectedTag: DEFAULT_TAG,
        ref: MAIN_REF,
        sha: IDS.head,
        releaseSha: RELEASE_SHA,
        createdAt: CREATED_AT,
        publishedAt: PUBLISHED_AT,
      }),
      "workflow_dispatch",
      {
        GITHUB_REF: MAIN_REF,
        GITHUB_SHA: IDS.head,
        AGX_EXPECTED_RELEASE_TAG: DEFAULT_TAG,
      },
    ],
    [
      "repair PR",
      makeNeeds({ event: "pull_request", repair: true }),
      "pull_request",
      repairApprovalEnv(),
    ],
  ];
  for (const [label, needs, event, env] of scenarios) {
    needs["published-hooks-windows"] = job("failure", {});
    const result = invoke(needs, event, { env });
    assertRed(result, /published-hooks-job:published-hooks-windows/);
    assert.doesNotMatch(
      result.stderr,
      /host-mismatch/,
      `${label}: unexpected host-mismatch in ${result.stderr}`,
    );
    assert.doesNotMatch(
      result.summary,
      /host-mismatch/,
      `${label}: unexpected host-mismatch in summary`,
    );
  }
});
