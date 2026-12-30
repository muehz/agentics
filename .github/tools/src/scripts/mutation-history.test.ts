import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  createWeeklyRecord,
  recordName,
  type WeeklyRecord,
} from "./mutation-record.ts";
import { lookupHistory } from "./mutation-history.ts";
import { defaultRoster, evalsRoster, type Roster } from "./mutation-weekly.ts";

const env = {
  GITHUB_REPOSITORY: "owner/repo",
  GITHUB_EVENT_NAME: "schedule",
  GITHUB_REF: "refs/heads/main",
  GITHUB_WORKFLOW_REF:
    "owner/repo/.github/workflows/validate.yml@refs/heads/main",
  DEFAULT_BRANCH: "main",
  GITHUB_RUN_NUMBER: "20",
  GITHUB_RUN_ID: "120",
  GITHUB_RUN_ATTEMPT: "2",
  GITHUB_SHA: "a".repeat(40),
  GREMLINS_VERSION: "v0.6.0",
};
const template = createWeeklyRecord("", env);
const engineTemplate = createWeeklyRecord("", env, undefined, undefined, {
  roster: evalsRoster,
});
function record(
  number: number,
  attempt = 1,
  base: WeeklyRecord = template,
): WeeklyRecord {
  const run = String(100 + number);
  return {
    ...structuredClone(base),
    run,
    runNumber: number,
    attempt: String(attempt),
    sha: number === 20 ? env.GITHUB_SHA : "b".repeat(40),
    complete: true,
    issues: [],
    receipts: base.targets.map(({ tool, target }) => ({
      tool,
      target,
      run,
      attempt: String(attempt),
      success: true,
      sha256: "d".repeat(64),
    })),
  };
}
const current = record(20, 2);
function run(r: WeeklyRecord) {
  return {
    id: Number(r.run),
    run_number: r.runNumber,
    run_attempt: Number(r.attempt),
    status: "completed",
    conclusion: "failure",
    head_sha: r.sha,
    head_branch: r.branch,
    repository: { full_name: r.repository },
    head_repository: { full_name: r.repository },
    path: r.workflow,
    event: r.event,
  };
}
function pages(field: string, ...groups: unknown[][]) {
  return JSON.stringify(
    groups.map((group) => ({
      total_count: groups.flat().length,
      [field]: group,
    })),
  );
}

function fixture(
  records: WeeklyRecord[],
  runs = pages("workflow_runs", records.map(run)),
  roster: Roster = defaultRoster,
) {
  const api = new Map<string, string>();
  const files = new Map<string, string>();
  const calls: string[][] = [];
  const base = "repos/owner/repo/actions/";
  api.set(
    "workflows/validate.yml/runs?event=schedule&branch=main&per_page=100",
    runs,
  );
  for (const r of records) {
    const name = recordName(r, roster);
    api.set(
      `runs/${r.run}/attempts/${r.attempt}/jobs?per_page=100`,
      pages(
        "jobs",
        [],
        [
          {
            name: "Weekly checks / " + roster.job,
            run_id: Number(r.run),
            run_attempt: Number(r.attempt),
            head_sha: r.sha,
            status: "completed",
            conclusion: "success",
            steps: [{ name: roster.publishStep, conclusion: "success" }],
          },
        ],
      ),
    );
    api.set(
      `runs/${r.run}/artifacts?name=${name}&per_page=100`,
      pages("artifacts", [
        {
          name,
          expired: false,
          workflow_run: {
            id: Number(r.run),
            head_sha: r.sha,
            head_branch: r.branch,
          },
        },
      ]),
    );
    files.set(name, JSON.stringify(r));
  }
  function gh(args: string[]) {
    calls.push(args);
    if (args[0] === "api") {
      const endpoint = args
        .find((arg) => arg.startsWith(base))
        ?.slice(base.length);
      const response = endpoint && api.get(endpoint);
      if (!response) throw new Error("no API response");
      return response;
    }
    const value = (flag: string) => args[args.indexOf(flag) + 1]!;
    fs.writeFileSync(
      path.join(value("--dir"), "record.json"),
      files.get(value("--name"))!,
    );
    return "";
  }
  return { gh, calls, api, files };
}

test("the latest comparable scheduled publication wins across pages despite unrelated run failure", () => {
  const winner = record(12, 3);
  const stale = record(14);
  const partial = record(14, 2);
  partial.complete = false;
  partial.issues = ["missing target"];
  const changed = record(13);
  changed.tools.stryker = "0.0.0";
  const { gh, calls } = fixture(
    [winner, stale, partial, changed, record(7)],
    pages(
      "workflow_runs",
      [
        run(record(7)),
        run(stale),
        run(changed),
        run(current),
        run(record(21)),
        { ...run(record(19)), repository: { full_name: "other/repo" } },
        { ...run(record(18)), event: "workflow_dispatch" },
        { ...run(record(17)), head_repository: { full_name: "fork/repo" } },
      ],
      [
        run(winner),
        run(partial),
        { ...run(record(16)), path: ".github/workflows/other.yml" },
        { ...run(record(15)), head_branch: "topic" },
      ],
    ),
  );
  const result = lookupHistory(current, env, gh);
  assert.ok("baseline" in result, JSON.stringify(result));
  assert.deepEqual(result.baseline, winner);
  for (const args of calls.filter((a) => a[0] === "api")) {
    assert.ok(args.includes("--paginate") && args.includes("--slurp"));
  }
  const downloads = calls.filter((a) => a[0] === "run");
  assert.deepEqual(
    downloads.map((a) => a.slice(0, 7)),
    [partial, changed, winner].map((r) => [
      "run",
      "download",
      r.run,
      "--repo",
      "owner/repo",
      "--name",
      recordName(r),
    ]),
  );
  for (const args of downloads)
    assert.equal(fs.existsSync(args.at(-1)!), false);
});

test("current metadata must match the scheduled Actions context before any lookup", () => {
  for (const key of Object.keys(env)) {
    const { gh, calls } = fixture([record(15)]);
    assert.deepEqual(
      lookupHistory(current, { ...env, [key]: "wrong" }, gh),
      { reason: "current weekly metadata mismatch" },
      key,
    );
    assert.equal(calls.length, 0);
  }
  const partial = { ...current, complete: false, issues: ["failed"] };
  assert.deepEqual(lookupHistory(partial, env, fixture([]).gh), {
    reason: "current weekly metadata mismatch",
  });
});

test("the exact attempt needs one live artifact and a successful publication in that job", () => {
  const prior = record(16, 2);
  const jobs = "runs/116/attempts/2/jobs?per_page=100";
  const artifacts =
    "runs/116/artifacts?name=weekly-mutation-116-2&per_page=100";
  for (const [endpoint, original, replacement] of [
    [jobs, '"conclusion":"success"', '"conclusion":"failure"'],
    [jobs, 'record","conclusion":"success"', 'record","conclusion":"failure"'],
    [jobs, "Publish weekly", "Skip weekly"],
    [jobs, "Weekly mutation evidence", "Other job"],
    [jobs, '"run_attempt":2', '"run_attempt":1'],
    [jobs, '"run_id":116', '"run_id":115'],
    [jobs, prior.sha, current.sha],
    [artifacts, '"expired":false', '"expired":true'],
    [artifacts, "weekly-mutation-116-2", "weekly-mutation-116-1"],
    [artifacts, '"id":116', '"id":115'],
    [artifacts, prior.sha, current.sha],
    [artifacts, '"head_branch":"main"', '"head_branch":"other"'],
  ] as const) {
    const { api, gh, calls } = fixture([prior]);
    const body = api.get(endpoint)!;
    assert.ok(body.includes(original));
    api.set(endpoint, body.replace(original, replacement));
    assert.deepEqual(
      lookupHistory(current, env, gh),
      { reason: "no comparable earlier weekly record" },
      original,
    );
    assert.equal(
      calls.some((call) => call[0] === "run"),
      false,
    );
  }
});

test("the downloaded record must match the run and settings before comparing", () => {
  const prior = record(16);
  const { gh, files } = fixture([prior]);
  for (const content of [
    record(15),
    { ...record(15), runNumber: 16 },
    record(16, 2),
    { ...prior, runNumber: 15 },
    { ...prior, sha: current.sha },
    { ...prior, tools: { ...prior.tools, gremlins: "v1.0.0" } },
    { ...prior, settings: {} },
    { ...prior, targets: [] },
    { ...prior, exclusions: ["changed.ts"] },
    { ...prior, format: 2 },
    { ...prior, receipts: [] },
  ]) {
    files.set(recordName(prior), JSON.stringify(content));
    assert.deepEqual(lookupHistory(current, env, gh), {
      reason: "no comparable earlier weekly record",
    });
  }
  files.set(recordName(prior), "{truncated");
  assert.deepEqual(lookupHistory(current, env, gh), {
    reason: "no comparable earlier weekly record",
  });
});

test("a record of the thirteen-target roster before sharding shellwords and TypeScript areas is no comparable baseline", () => {
  const prior = record(16);
  const { gh, files } = fixture([prior]);
  const collapsed = [
    {
      tool: "gremlins" as const,
      target: "./internal/shellwords",
      id: "shellwords",
    },
    ...prior.targets.filter(
      ({ target }) =>
        !target.startsWith("shellwords-") &&
        !target.startsWith("conformance-") &&
        !target.startsWith("release-rest-") &&
        !target.startsWith("tools-rest-"),
    ),
    {
      tool: "stryker" as const,
      target: ".github/tools/src/conformance",
      id: "conformance",
    },
    { tool: "stryker" as const, target: "release-rest", id: "release-rest" },
    { tool: "stryker" as const, target: "tools-rest", id: "tools-rest" },
  ];
  assert.equal(collapsed.length, 13);
  files.set(
    recordName(prior),
    JSON.stringify({
      ...prior,
      targets: collapsed,
      receipts: collapsed.map(({ tool, target }) => ({
        tool,
        target,
        run: prior.run,
        attempt: prior.attempt,
        success: true,
        sha256: "d".repeat(64),
      })),
    }),
  );
  assert.deepEqual(lookupHistory(current, env, gh), {
    reason: "no comparable earlier weekly record",
  });
});

test("broken or ambiguous pages cannot silently select an older baseline", () => {
  const prior = record(12);
  const older = record(10);
  const runs = [run(older), run(prior)];
  for (const raw of [
    JSON.stringify([{ total_count: 3, workflow_runs: runs }]),
    JSON.stringify([
      { total_count: 2, workflow_runs: runs },
      { message: "denied" },
    ]),
    pages("workflow_runs", runs, [{ ...run(prior), id: 111 }]),
    pages("workflow_runs", runs, [{ ...run(prior), head_sha: current.sha }]),
    pages("workflow_runs", runs, [{ ...run(prior), run_number: 11 }]),
    pages("workflow_runs", runs, [{ ...run(prior), run_attempt: null }]),
    "not json",
  ]) {
    const { gh } = fixture([prior, older], raw);
    assert.deepEqual(lookupHistory(current, env, gh), {
      reason: "weekly history unavailable",
    });
  }
  const { gh, api, files } = fixture([prior, older]);
  for (const [endpoint, value] of api) {
    if (!endpoint.startsWith("runs/112/")) continue;
    const rows = JSON.parse(value);
    const [page] = rows.slice(-1);
    api.set(
      endpoint,
      JSON.stringify([
        { ...page, total_count: 2 },
        { ...page, total_count: 2 },
      ]),
    );
    assert.deepEqual(lookupHistory(current, env, gh), {
      reason: "weekly history unavailable",
    });
    api.set(endpoint, value);
  }
  const jobs = "runs/112/attempts/1/jobs?per_page=100";
  const body = api.get(jobs)!;
  const rows = JSON.parse(body);
  const steps = rows.at(-1).jobs[0].steps;
  steps.push(...steps);
  api.set(jobs, JSON.stringify(rows));
  assert.deepEqual(lookupHistory(current, env, gh), {
    reason: "weekly history unavailable",
  });
  api.set(jobs, body);
  files.delete(recordName(prior));
  assert.deepEqual(lookupHistory(current, env, gh), {
    reason: "weekly history unavailable",
  });
  assert.deepEqual(
    lookupHistory(current, env, () => {
      throw new Error("private diagnostic");
    }),
    { reason: "weekly history unavailable" },
  );
});

test("an active rerun can only use its most recent completed attempt", () => {
  const completed = record(17, 2);
  const active = record(17, 3);
  const older = record(13);
  const raw = pages("workflow_runs", [
    run(older),
    { ...run(active), status: "in_progress" },
    { ...run(record(18)), status: "queued" },
  ]);
  const { gh, api } = fixture([active, completed, older], raw);
  const endpoint = "runs/117/attempts/2";
  api.set(endpoint, JSON.stringify(run(completed)));
  assert.deepEqual(lookupHistory(current, env, gh), { baseline: completed });
  for (const response of [
    run(active),
    run(older),
    { ...run(completed), status: "in_progress" },
  ]) {
    api.set(endpoint, JSON.stringify(response));
    assert.deepEqual(lookupHistory(current, env, gh), {
      reason: "weekly history unavailable",
    });
  }
});

test("unrelated artifacts on the same run cannot hide the matching record", () => {
  const prior = record(16);
  const { gh, api } = fixture([prior]);
  const key = "runs/116/artifacts?name=weekly-mutation-116-1&per_page=100";
  const [page] = JSON.parse(api.get(key)!);
  api.set(
    key,
    pages("artifacts", [{ name: "raw-mutation-report" }], page.artifacts),
  );
  assert.deepEqual(lookupHistory(current, env, gh), { baseline: prior });
});

test("first scheduled run reports absent history and makes one fixed-host read", () => {
  const { gh, calls } = fixture([current]);
  assert.deepEqual(lookupHistory(current, env, gh), {
    reason: "no earlier completed weekly run",
  });
  assert.deepEqual(calls, [
    [
      "api",
      "--hostname",
      "github.com",
      "--paginate",
      "--slurp",
      "repos/owner/repo/actions/workflows/validate.yml/runs?event=schedule&branch=main&per_page=100",
    ],
  ]);
});

test("missing run identity cannot turn an unknown newer result into a skipped week", () => {
  const older = record(10);
  for (const bad of [
    { path: null },
    { event: null },
    { head_sha: "unknown" },
    { head_branch: null },
    { repository: {} },
    { head_repository: {} },
  ]) {
    const { gh } = fixture(
      [older],
      pages("workflow_runs", [run(older), { ...run(record(12)), ...bad }]),
    );
    assert.deepEqual(lookupHistory(current, env, gh), {
      reason: "weekly history unavailable",
    });
  }
});

const evals = { roster: evalsRoster };
function engineRecord(number: number, attempt = 1) {
  return record(number, attempt, engineTemplate);
}
const engineCurrent = engineRecord(20, 2);

test("the engine roster selects its own latest publication and ignores the Go toolchain", () => {
  const winner = engineRecord(12, 3);
  const { gh, calls } = fixture(
    [winner, engineRecord(7)],
    undefined,
    evalsRoster,
  );
  const result = lookupHistory(
    engineCurrent,
    { ...env, GREMLINS_VERSION: "" },
    gh,
    evals,
  );
  assert.deepEqual(result, { baseline: winner });
  assert.deepEqual(
    calls.filter((a) => a[0] === "run").map((a) => a[6]),
    ["evals-weekly-record-112-3"],
  );
});

for (const [label, mine, own, other] of [
  ["engine", engineRecord(20, 2), evalsRoster, defaultRoster],
  ["default", current, defaultRoster, evalsRoster],
] as const) {
  const options = { roster: own };
  const prior = record(16, 1, own === evalsRoster ? engineTemplate : template);
  const foreign = record(
    16,
    1,
    own === evalsRoster ? template : engineTemplate,
  );

  test(`${label} history rejects the other roster's record, artifact name, job and publish step`, () => {
    assert.deepEqual(
      lookupHistory(mine, env, fixture([prior], undefined, own).gh, options),
      { baseline: prior },
    );
    const misfiled = fixture([prior], undefined, own);
    misfiled.files.set(recordName(prior, own), JSON.stringify(foreign));
    assert.deepEqual(lookupHistory(mine, env, misfiled.gh, options), {
      reason: "no comparable earlier weekly record",
    });
    const artifacts = `runs/116/artifacts?name=${recordName(prior, own)}&per_page=100`;
    for (const [endpoint, original, replacement] of [
      [artifacts, recordName(prior, own), recordName(prior, other)],
      ["runs/116/attempts/1/jobs?per_page=100", own.job, other.job],
      [
        "runs/116/attempts/1/jobs?per_page=100",
        own.publishStep,
        other.publishStep,
      ],
    ] as const) {
      const { api, gh, calls } = fixture([prior], undefined, own);
      const body = api.get(endpoint)!;
      assert.ok(body.includes(original), original);
      api.set(endpoint, body.replaceAll(original, replacement));
      assert.deepEqual(
        lookupHistory(mine, env, gh, options),
        { reason: "no comparable earlier weekly record" },
        replacement,
      );
      assert.equal(
        calls.some((call) => call[0] === "run"),
        false,
      );
    }
    // A publication of the other roster on the same run is never downloaded.
    const { gh, calls } = fixture([foreign], undefined, other);
    assert.deepEqual(lookupHistory(mine, env, gh, options), {
      reason: "weekly history unavailable",
    });
    assert.equal(
      calls.some((call) => call[0] === "run"),
      false,
    );
  });
}

test("a rehearsal compares with the latest scheduled engine record and never with a dispatch", () => {
  const dispatchEnv = { ...env, GITHUB_EVENT_NAME: "workflow_dispatch" };
  const rehearsal = { roster: evalsRoster, rehearsal: true };
  const current = {
    ...engineRecord(20, 2),
    event: "workflow_dispatch" as const,
  };
  const scheduled = engineRecord(12);
  const dispatched = {
    ...engineRecord(14),
    event: "workflow_dispatch" as const,
  };
  const { gh, files, calls } = fixture(
    [scheduled, dispatched],
    undefined,
    evalsRoster,
  );
  assert.deepEqual(lookupHistory(current, dispatchEnv, gh, rehearsal), {
    baseline: scheduled,
  });
  assert.deepEqual(
    calls.filter((a) => a[0] === "run").map((a) => a[2]),
    ["112"],
  );
  // A dispatched record published under a scheduled run's name is still refused.
  files.set(
    recordName(scheduled, evalsRoster),
    JSON.stringify({ ...scheduled, event: "workflow_dispatch" }),
  );
  assert.deepEqual(lookupHistory(current, dispatchEnv, gh, rehearsal), {
    reason: "no comparable earlier weekly record",
  });
  // Without the rehearsal option the current dispatched record is invalid.
  assert.deepEqual(lookupHistory(current, dispatchEnv, gh, evals), {
    reason: "weekly history unavailable",
  });
  assert.deepEqual(lookupHistory(current, env, gh, rehearsal), {
    reason: "current weekly metadata mismatch",
  });
});
