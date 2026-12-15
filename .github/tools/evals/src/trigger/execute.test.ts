import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { writeRoutingFixture } from "../compare/routing/fixture.ts";
import type { Config, Provider } from "../cycle/config.ts";
import type { AttemptFunc, AttemptRequest } from "./attempt.ts";
import {
  execute,
  formatSummary,
  runFleetAttempts,
  type Summary,
} from "./execute.ts";
import { executeFleet } from "./fleet-execute.ts";
import { preflight, type FleetPlan, type Plan } from "./preflight.ts";
import type { Query } from "./queries.ts";

const windows = process.platform === "win32";
const golden = fileURLToPath(
  new URL("fixtures/trigger-results.golden.json", import.meta.url),
);

const roots: string[] = [];
after(() => {
  for (const root of roots)
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

function scratch(): string {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "agentics-execute-"));
  roots.push(root);
  return root;
}

const claude: Provider = { name: "claude", model: "m" };
const codex: Provider = { name: "codex", model: "gpt" };
const roster = [
  { name: "gate", description: "Checks readiness." },
  { name: "ops", description: "Runs incidents." },
];

function query(id: string, shouldTrigger: boolean, split: string): Query {
  return { id, query: `text of ${id}`, shouldTrigger, split };
}

// Twelve development queries (six positive) then eight holdout (four positive).
function twentyQueries(): Query[] {
  const queries: Query[] = [];
  for (let i = 1; i <= 12; i++)
    queries.push(
      query(`q${String(i).padStart(2, "0")}`, i <= 6, "development"),
    );
  for (let i = 1; i <= 8; i++) queries.push(query(`h${i}`, i <= 4, "holdout"));
  return queries;
}

function planFor(
  out: string,
  queries: Query[],
  providers: Provider[] = [claude],
): Plan {
  const config: Config = {
    repoRoot: "unused",
    skill: "gate",
    providers,
    outputDir: out,
    timeout: 7_000_000_000n,
    baseline: "",
    baselineSet: false,
    ref: "",
    outputDefaulted: false,
  };
  return { config, providers, queries: { version: 4n, queries }, roster };
}

const queryId = (request: AttemptRequest) => request.query.slice(8);

function answering(answers: Record<string, string>): AttemptFunc {
  return async (_signal, request) => ({
    selection: answers[queryId(request)] ?? "NONE",
    stdoutPath: join(request.evidenceDir, "stdout.txt"),
    stderrPath: join(request.evidenceDir, "stderr.txt"),
  });
}

const readResults = (out: string) =>
  readFileSync(join(out, "trigger-results.json"), "utf8");

function fleetPlan(out: string, scenarioConcurrency = 1): FleetPlan {
  const { config, providers } = planFor(out, [], [codex, claude]);
  const split = "development";
  return {
    config: { ...config, skill: "", scenarioConcurrency },
    providers,
    roster,
    split,
    missingBanks: [],
    banks: roster.map(({ name }, index) => ({
      skill: name,
      version: 1n,
      queries: [
        {
          id: "same",
          query: "route this",
          shouldTrigger: true,
          split,
          position: 2,
        },
        {
          id: "other",
          query: "and this",
          shouldTrigger: false,
          split,
          position: 17 + index,
        },
      ],
    })),
  };
}

test("fleet classifies repeated IDs against each owner in lane, bank, query and attempt order", async () => {
  const plan = fleetPlan(scratch());
  const requests: AttemptRequest[] = [];
  const run = await runFleetAttempts(
    new AbortController().signal,
    plan,
    async (_signal, request) => {
      requests.push(request);
      return {
        selection: request.evidenceDir.endsWith("attempt-3") ? "NONE" : "gate",
        stdoutPath: join(request.evidenceDir, "stdout.txt"),
        stderrPath: join(request.evidenceDir, "stderr.txt"),
      };
    },
  );
  assert.equal(run.error, null);
  assert.equal(run.attempts.length, 24);
  const expected = [
    ["gate", "same", true, "hit", "hit", "miss"],
    [
      "gate",
      "other",
      false,
      "false_positive",
      "false_positive",
      "correct_negative",
    ],
    ["ops", "same", true, "miss", "miss", "miss"],
    [
      "ops",
      "other",
      false,
      "correct_negative",
      "correct_negative",
      "correct_negative",
    ],
  ];
  assert.deepEqual(
    run.attempts.map((a) => [
      a.provider,
      a.requestedModel,
      a.skill,
      a.queryId,
      a.shouldTrigger,
      a.attempt,
      a.outcome,
    ]),
    [codex, claude].flatMap(({ name, model }) =>
      expected.flatMap(([skill, id, label, ...outcomes]) =>
        outcomes.map((outcome, i) => [
          name,
          model,
          skill,
          id,
          label,
          i + 1,
          outcome,
        ]),
      ),
    ),
  );
  const paths = ["codex", "claude"].flatMap((lane) =>
    [
      "bank-1/query-2",
      "bank-1/query-17",
      "bank-2/query-2",
      "bank-2/query-18",
    ].flatMap((query) => [1, 2, 3].map((n) => `${lane}/${query}/attempt-${n}`)),
  );
  assert.deepEqual(
    run.attempts.map((a) => a.stdoutPath),
    paths.map((path) => path + "/stdout.txt"),
  );
  assert.deepEqual(
    run.attempts.map((a) => a.stderrPath),
    paths.map((path) => path + "/stderr.txt"),
  );
  assert.deepEqual(
    requests.map((r) => r.evidenceDir),
    paths.map((path) => join(plan.config.outputDir, path)),
  );
  for (const [i, request] of requests.entries()) {
    assert.equal(request.roster, plan.roster);
    assert.equal(request.timeout, plan.config.timeout);
    assert.equal(request.query, i % 6 < 3 ? "route this" : "and this");
    assert.equal(run.attempts[i]!.split, "development");
  }
});

test("fleet shares each provider cap across banks and orders failures despite reversed completion", async () => {
  const run = async (concurrency: number) => {
    const plan = fleetPlan(scratch(), concurrency);
    const lanes = new Map(
      plan.providers.map(({ name }) => {
        let release!: () => void;
        const ready = new Promise<void>((resolve) => {
          release = resolve;
        });
        const lane = { active: 0, peak: 0, ready, release };
        return [name, lane] as const;
      }),
    );
    const failed: string[] = [];
    const result = await runFleetAttempts(
      new AbortController().signal,
      plan,
      async (signal, request) => {
        const lane = lanes.get(request.provider.name)!;
        lane.active++;
        lane.peak = Math.max(lane.peak, lane.active);
        try {
          if (request.evidenceDir.endsWith(join("query-2", "attempt-1"))) {
            // Keep the first bank in flight until the same lane reaches the second.
            const first = request.evidenceDir.endsWith(
              join("bank-1", "query-2", "attempt-1"),
            );
            if (!first) lane.release();
            else if (concurrency > 1) await lane.ready;
            const failure = first ? "first" : "second";
            failed.push(`${request.provider.name}/${failure}`);
            throw new Error(failure);
          }
          return await answering({})(signal, request);
        } finally {
          lane.active--;
        }
      },
    );
    for (const [name, lane] of lanes) {
      assert.equal(lane.peak, concurrency);
      assert.deepEqual(
        failed.filter((s) => s.startsWith(name)),
        concurrency === 1
          ? [`${name}/first`, `${name}/second`]
          : [`${name}/second`, `${name}/first`],
      );
    }
    return result;
  };
  const serial = await run(1);
  const parallel = await run(2);
  assert.equal(parallel.attempts.length, 24);
  assert.deepEqual(parallel.attempts, serial.attempts);
  assert.equal(parallel.cancelled, false);
  assert.deepEqual(
    parallel.attempts
      .filter((a) => a.outcome === "failed")
      .map((a) => [a.skill, a.error, a.observedSelection]),
    [
      ["gate", "first", ""],
      ["ops", "second", ""],
      ["gate", "first", ""],
      ["ops", "second", ""],
    ],
  );
  assert.equal(parallel.error?.message, serial.error?.message);
  assert.equal(
    parallel.error?.message,
    [
      "codex/gate/same/1: first",
      "codex/ops/same/1: second",
      "claude/gate/same/1: first",
      "claude/ops/same/1: second",
    ].join("\n"),
  );
});

test("progress receives the actual attempt directory and a unique scenario in both modes", async () => {
  const out = scratch();
  const plan = fleetPlan(out);
  const starts: unknown[] = [];
  const ends: unknown[] = [];
  const requests: AttemptRequest[] = [];
  const progress = {
    start(info: unknown) {
      starts.push(info);
      throw new Error("observer");
    },
    end(info: unknown) {
      ends.push(info);
      throw new Error("observer");
    },
  };
  const attempt: AttemptFunc = (signal, request) => {
    requests.push(request);
    return answering({})(signal, request);
  };
  const signal = new AbortController().signal;
  const fleet = await runFleetAttempts(signal, plan, attempt, progress);
  const single = await execute(
    signal,
    planFor(join(out, "single"), [query("same", true, "development")]),
    attempt,
    progress,
  );
  assert.equal(fleet.error, null);
  assert.equal(single.error, null);
  const expected = [...fleet.attempts, ...single.report.attempts].map(
    (record, i) => ({
      provider: requests[i]!.provider,
      queryId: record.queryId,
      scenario:
        "skill" in record
          ? `${record.skill}/${record.queryId}`
          : record.queryId,
      attempt: record.attempt,
      evidenceDir: requests[i]!.evidenceDir,
    }),
  );
  assert.equal(expected.length, 27);
  assert.deepEqual(starts, expected);
  assert.deepEqual(ends, expected);
});

for (const stop of [0, 4, 24]) {
  test(`fleet records only started work and reports cancellation after ${stop} of 24 starts`, async () => {
    const controller = new AbortController();
    const plan = fleetPlan(scratch(), stop === 4 ? 2 : 1);
    const started: string[] = [];
    if (stop === 0) controller.abort();
    const result = await runFleetAttempts(
      controller.signal,
      plan,
      async (signal, request) => {
        started.push(request.evidenceDir);
        if (started.length === stop) {
          controller.abort();
          if (stop === 4) throw new Error("interrupted");
        }
        return answering({})(signal, request);
      },
    );
    assert.equal(started.length, stop);
    assert.equal(result.attempts.length, stop);
    assert.equal(
      result.error?.message,
      stop === 4
        ? "claude/gate/same/2: interrupted\ncontext canceled"
        : "context canceled",
    );
    assert.equal(result.cancelled, true);
  });
}

function summary(over: Partial<Summary> = {}): Summary {
  return {
    provider: "claude",
    split: "development",
    attempts: 0,
    hits: 0,
    misses: 0,
    falsePositives: 0,
    correctNegatives: 0,
    failures: 0,
    triggerRate: 0,
    falsePositiveRate: 0,
    missDetails: [],
    falsePositiveDetails: [],
    ...over,
  };
}

const existsText = windows ? "The file exists." : "file exists";
const fleetFiles = [
  "trigger-fleet.json",
  "trigger-fleet.md",
  "trigger-fleet.html",
];

for (const file of [".trigger-reserved", ...fleetFiles]) {
  test(`fleet refuses existing ${file} before launch and closes earlier outputs`, async () => {
    const out = scratch();
    const existing = join(out, file);
    writeFileSync(existing, "prior evidence");
    let launches = 0;
    const closed = new Set<number>();
    const { report, error } = await executeFleet(
      new AbortController().signal,
      fleetPlan(out),
      async () => {
        launches++;
        throw new Error("unreachable");
      },
      undefined,
      {
        write: writeFileSync,
        close(fd) {
          closeSync(fd);
          closed.add(fd);
        },
      },
    );
    assert.equal(launches, 0);
    assert.equal(error?.message, `open ${existing}: ${existsText}`);
    assert.equal(report, null);
    assert.equal(readFileSync(existing, "utf8"), "prior evidence");
    assert.equal(closed.size, Math.max(0, fleetFiles.indexOf(file)));
    if (file === ".trigger-reserved")
      assert.deepEqual(readdirSync(out), [file]);
  });
}

for (const stop of [0, 2, 24, null]) {
  test(`fleet publishes started attempts after transport failure or cancellation (abort at ${stop ?? "never"})`, async () => {
    const out = join(scratch(), "fleet");
    const controller = new AbortController();
    if (stop === 0) controller.abort();
    let calls = 0;
    const starts: string[] = [];
    const { report, error } = await executeFleet(
      controller.signal,
      fleetPlan(out),
      async (signal, request) => {
        calls++;
        if (calls === stop) controller.abort();
        if (calls === 1) throw new Error("transport failure");
        return answering({})(signal, request);
      },
      {
        start(info) {
          starts.push(info.scenario);
        },
        end() {},
      },
    );
    const count = stop ?? 24;
    assert.equal(calls, count);
    assert.equal(starts.length, count);
    const failures = count === 0 ? 0 : 1;
    assert.equal(
      error?.message,
      [
        ...(failures ? ["codex/gate/same/1: transport failure"] : []),
        ...(stop === null ? [] : ["context canceled"]),
      ].join("\n"),
    );
    assert.ok(report);
    assert.equal(report.attempts.length, count);
    assert.equal(report.cancelled, stop !== null);
    assert.equal(report.complete, count === 24);
    const json = JSON.parse(
      readFileSync(join(out, "trigger-fleet.json"), "utf8"),
    );
    assert.equal(json.complete, count === 24);
    assert.equal(json.cancelled, stop !== null);
    assert.equal(json.attempts.length, count);
    assert.equal(json.lanes[0].failures, failures);
    assert.equal(json.lanes[1].attempts, count === 24 ? 12 : 0);
    for (const name of ["trigger-fleet.md", "trigger-fleet.html"]) {
      const text = readFileSync(join(out, name), "utf8");
      assert.equal(text.includes("Cancelled"), stop !== null);
      assert.ok(
        text.includes(
          `${count === 24 ? "Complete" : "Incomplete"} · ${count} of 24 attempts recorded`,
        ),
      );
      assert.ok(text.includes(failures ? "1 failure" : "0 failures"));
    }
    if (!windows) {
      assert.equal(statSync(out).mode & 0o777, 0o700);
      for (const name of [".trigger-reserved", ...fleetFiles])
        assert.equal(statSync(join(out, name)).mode & 0o777, 0o600);
    }
  });
}

for (const operation of ["write", "close"]) {
  test(`fleet keeps the report and sibling files when the first ${operation} fails`, async () => {
    const out = scratch();
    let writes = 0;
    let closes = 0;
    let launches = 0;
    const { report, error } = await executeFleet(
      new AbortController().signal,
      fleetPlan(out),
      async (signal, request) => {
        if (++launches === 1) throw new Error("transport failure");
        return answering({})(signal, request);
      },
      undefined,
      {
        write(fd, text) {
          if (++writes === 1 && operation === "write")
            throw new Error("disk full");
          writeFileSync(fd, text);
        },
        close(fd) {
          closeSync(fd);
          if (++closes === 1 && operation === "close")
            throw new Error("disk full");
        },
      },
    );
    assert.equal(
      error?.message,
      [
        "codex/gate/same/1: transport failure",
        `${operation} ${join(out, "trigger-fleet.json")}: disk full`,
      ].join("\n"),
    );
    assert.equal(report?.attempts.length, 24);
    assert.equal(writes, 3);
    assert.equal(closes, 3);
    const json = readFileSync(join(out, "trigger-fleet.json"), "utf8");
    if (operation === "write") assert.equal(json, "");
    else assert.equal(JSON.parse(json).lanes[0].failures, 1);
    assert.match(
      readFileSync(join(out, "trigger-fleet.md"), "utf8"),
      /^# Fleet trigger report/,
    );
    assert.match(
      readFileSync(join(out, "trigger-fleet.html"), "utf8"),
      /^<!doctype html>/,
    );
  });
}

// oracle: TestExecuteClassificationsAndSerialization
test("one provider and twenty queries classify every attempt and summarise each split", async () => {
  const out = join(scratch(), "out");
  const { report, error } = await execute(
    new AbortController().signal,
    planFor(out, twentyQueries()),
    answering({
      q01: "gate",
      q02: "gate",
      q03: "gate",
      q04: "gate",
      q05: "NONE",
      q06: "ops",
      q07: "gate",
      h1: "gate",
      h2: "gate",
      h3: "gate",
      h4: "NONE",
      h5: "gate",
      h6: "gate",
    }),
  );
  assert.equal(error, null);
  assert.equal(report.complete, true);
  assert.equal(report.expectedAttempts, 60);
  assert.equal(report.attempts.length, 60);
  assert.deepEqual(
    report.attempts.map((a) => `${a.queryId}/${a.attempt}`),
    twentyQueries().flatMap((q) => [1, 2, 3].map((k) => `${q.id}/${k}`)),
  );
  const parsed = JSON.parse(readResults(out));
  assert.equal(parsed.version, 1);
  assert.equal(parsed.query_set_version, 4);
  assert.equal(parsed.skill, "gate");
  assert.equal(parsed.complete, true);
  assert.equal(parsed.expected_attempts, 60);
  assert.equal(parsed.attempts.length, 60);
  assert.deepEqual(parsed.summaries, [
    {
      provider: "claude",
      split: "development",
      attempts: 36,
      hits: 12,
      misses: 6,
      false_positives: 3,
      correct_negatives: 15,
      failures: 0,
      trigger_rate: 12 / 18,
      false_positive_rate: 3 / 18,
      misses_detail: [
        { query_id: "q05", observed_selection: "NONE" },
        { query_id: "q05", observed_selection: "NONE" },
        { query_id: "q05", observed_selection: "NONE" },
        { query_id: "q06", observed_selection: "ops" },
        { query_id: "q06", observed_selection: "ops" },
        { query_id: "q06", observed_selection: "ops" },
      ],
      false_positive_details: [
        { query_id: "q07", observed_selection: "gate" },
        { query_id: "q07", observed_selection: "gate" },
        { query_id: "q07", observed_selection: "gate" },
      ],
    },
    {
      provider: "claude",
      split: "holdout",
      attempts: 24,
      hits: 9,
      misses: 3,
      false_positives: 6,
      correct_negatives: 6,
      failures: 0,
      trigger_rate: 0.75,
      false_positive_rate: 0.5,
      misses_detail: [
        { query_id: "h4", observed_selection: "NONE" },
        { query_id: "h4", observed_selection: "NONE" },
        { query_id: "h4", observed_selection: "NONE" },
      ],
      false_positive_details: [
        { query_id: "h5", observed_selection: "gate" },
        { query_id: "h5", observed_selection: "gate" },
        { query_id: "h5", observed_selection: "gate" },
        { query_id: "h6", observed_selection: "gate" },
        { query_id: "h6", observed_selection: "gate" },
        { query_id: "h6", observed_selection: "gate" },
      ],
    },
  ]);
  assert.deepEqual(
    parsed.attempts.slice(0, 1).concat(parsed.attempts.slice(12, 13)),
    [
      {
        query_id: "q01",
        split: "development",
        provider: "claude",
        requested_model: "m",
        attempt: 1,
        observed_selection: "gate",
        outcome: "hit",
        stdout_path: "claude/query-01/attempt-1/stdout.txt",
        stderr_path: "claude/query-01/attempt-1/stderr.txt",
      },
      {
        query_id: "q05",
        split: "development",
        provider: "claude",
        requested_model: "m",
        attempt: 1,
        observed_selection: "NONE",
        outcome: "miss",
        stdout_path: "claude/query-05/attempt-1/stdout.txt",
        stderr_path: "claude/query-05/attempt-1/stderr.txt",
      },
    ],
  );
  assert.deepEqual(
    [...new Set(parsed.attempts.map((a: { outcome: string }) => a.outcome))],
    ["hit", "miss", "false_positive", "correct_negative"],
  );
  for (const name of ["rubric.json", "scorecard.json", "summary.md"])
    assert.equal(existsSync(join(out, name)), false, name);
});

test("the routing fixture's results document equals the Go golden byte for byte", async () => {
  const root = scratch();
  const fixture = writeRoutingFixture(join(root, "fixture"));
  const out = join(root, "trig");
  const plan = await preflight({
    repoRoot: fixture.repo,
    skill: fixture.skill,
    providers: [{ name: "claude", model: "m" }],
    outputDir: out,
    timeout: 600_000_000_000n,
    baseline: "",
    baselineSet: false,
    ref: "",
    outputDefaulted: false,
  });
  const { error } = await execute(
    new AbortController().signal,
    plan,
    async (_signal, request) => ({
      selection: /ROUTE:(\S+)$/.exec(request.query)![1]!,
      stdoutPath: join(request.evidenceDir, "stdout.txt"),
      stderrPath: join(request.evidenceDir, "stderr.txt"),
    }),
  );
  assert.equal(error, null);
  const expected = readFileSync(golden);
  const escapedOut = JSON.stringify(out).slice(1, -1);
  const written = readResults(out).split(escapedOut).join("<out>");
  assert.equal(Buffer.compare(Buffer.from(written, "utf8"), expected), 0);
  const goldenText = expected.toString("utf8");
  assert.equal(goldenText.includes("<out>"), false);
  assert.equal(goldenText.includes(escapedOut), false);
  assert.equal(goldenText.includes(root), false);
});

test("formatSummary prints Go's line with ties rounded to even", () => {
  assert.equal(
    formatSummary(
      summary({
        attempts: 36,
        hits: 1,
        misses: 7,
        falsePositives: 1,
        correctNegatives: 2,
        failures: 25,
        triggerRate: 0.125,
        falsePositiveRate: 1 / 3,
      }),
    ),
    "claude/development: attempts=36 hits=1 misses=7 false_positives=1 correct_negatives=2 failures=25 trigger_rate=0.1250 false_positive_rate=0.3333 misses_detail=[] false_positive_details=[]",
  );
  const rates = (triggerRate: number) =>
    /trigger_rate=(\S+)/.exec(formatSummary(summary({ triggerRate })))![1];
  assert.equal(rates(0.03125), "0.0312");
  assert.equal(rates(0.09375), "0.0938");
  assert.equal(rates(2 / 3), "0.6667");
  assert.equal(rates(0), "0.0000");
  assert.equal(rates(1), "1.0000");
});

test("formatSummary prints detail lists as Go's %v of a struct slice", () => {
  const line = formatSummary(
    summary({
      split: "holdout",
      misses: 2,
      missDetails: [
        { queryId: "q3", observedSelection: "NONE" },
        { queryId: "q7", observedSelection: "gate" },
      ],
    }),
  );
  assert.equal(line.endsWith("\n"), false);
  assert.equal(
    line,
    "claude/holdout: attempts=0 hits=0 misses=2 false_positives=0 correct_negatives=0 failures=0 trigger_rate=0.0000 false_positive_rate=0.0000 misses_detail=[{q3 NONE} {q7 gate}] false_positive_details=[]",
  );
});

test("an attempt that throws is recorded as failed and the others still run", async () => {
  const out = join(scratch(), "out");
  let calls = 0;
  const inner = answering({ q01: "gate" });
  const { report, error } = await execute(
    new AbortController().signal,
    planFor(out, twentyQueries()),
    async (signal, request) => {
      calls++;
      if (calls === 4) throw new Error("boom");
      return inner(signal, request);
    },
  );
  assert.equal(calls, 60);
  assert.equal(report.attempts.length, 60);
  assert.equal(report.complete, true);
  const failed = report.attempts[3]!;
  assert.equal(failed.queryId, "q02");
  assert.equal(failed.attempt, 1);
  assert.equal(failed.outcome, "failed");
  assert.equal(failed.error, "boom");
  assert.equal(failed.observedSelection, "");
  assert.equal(error?.message, "claude/q02/1: boom");
  assert.equal(report.summaries[0]!.failures, 1);
});

test("a failed attempt's raw object holds an empty selection and its error; a successful one has no error key", async () => {
  const out = join(scratch(), "out");
  let calls = 0;
  await execute(
    new AbortController().signal,
    planFor(out, [query("q1", true, "development")]),
    async (_signal, request) => {
      calls++;
      if (calls === 1) throw new Error("went wrong");
      return {
        selection: "gate",
        stdoutPath: join(request.evidenceDir, "x"),
        stderrPath: join(request.evidenceDir, "y"),
      };
    },
  );
  const raw = readResults(out);
  assert.ok(
    raw.includes(
      '"attempt":1,"observed_selection":"","outcome":"failed","error":"went wrong","stdout_path"',
    ),
  );
  assert.ok(
    raw.includes(
      '"attempt":2,"observed_selection":"gate","outcome":"hit","stdout_path"',
    ),
  );
  assert.equal(raw.split('"error"').length, 2);
});

test("the document escapes <, > and & and U+2028 in requested_model and error", async () => {
  const out = join(scratch(), "out");
  await execute(
    new AbortController().signal,
    planFor(
      out,
      [query("q1", true, "development")],
      [{ name: "claude", model: "m<&>" }],
    ),
    async () => {
      throw new Error("a<b>&c\u2028");
    },
  );
  const raw = readResults(out);
  assert.ok(raw.includes('"requested_model":"m\\u003c\\u0026\\u003e"'));
  assert.ok(raw.includes('"error":"a\\u003cb\\u003e\\u0026c\\u2028"'));
  assert.equal(raw.endsWith("}\n"), true);
  assert.equal(raw.split("\n").length, 2);
});

test("negative: results file is written after cancellation", async () => {
  const out = join(scratch(), "out");
  const controller = new AbortController();
  let calls = 0;
  const inner = answering({});
  const { report, error } = await execute(
    controller.signal,
    planFor(out, twentyQueries()),
    async (signal, request) => {
      calls++;
      if (calls === 5) controller.abort(new Error("interrupt signal received"));
      return inner(signal, request);
    },
  );
  assert.equal(calls, 5);
  assert.equal(report.attempts.length, 5);
  assert.equal(report.complete, false);
  assert.equal(error?.message, "context canceled");
  const parsed = JSON.parse(readResults(out));
  assert.equal(parsed.attempts.length, 5);
  assert.equal(parsed.complete, false);
});

// oracle: TestExecuteFailureAndCancellationEvidence
test("negative: a failed attempt that cancels the run joins both errors and keeps the evidence", async () => {
  const out = join(scratch(), "out");
  const controller = new AbortController();
  const { report, error } = await execute(
    controller.signal,
    planFor(out, twentyQueries()),
    async () => {
      controller.abort();
      throw new Error("distinctive fake attempt failure");
    },
  );
  assert.ok(error instanceof AggregateError);
  assert.deepEqual(
    error.errors.map((e: Error) => e.message),
    ["claude/q01/1: distinctive fake attempt failure", "context canceled"],
  );
  assert.equal(report.complete, false);
  assert.equal(report.attempts.length, 1);
  assert.equal(report.attempts[0]!.outcome, "failed");
  assert.equal(report.attempts[0]!.observedSelection, "");
  assert.equal(report.summaries[0]!.failures, 1);
  assert.equal(report.summaries[0]!.correctNegatives, 0);
  assert.ok(readResults(out).includes("distinctive fake attempt failure"));
});

test("an abort during the last attempt leaves the run complete and still reports the cancellation", async () => {
  const out = join(scratch(), "out");
  const controller = new AbortController();
  const inner = answering({});
  const { report, error } = await execute(
    controller.signal,
    planFor(out, [query("q1", false, "development")]),
    async (signal, request) => {
      if (request.evidenceDir.endsWith("attempt-3")) controller.abort();
      return inner(signal, request);
    },
  );
  assert.equal(report.attempts.length, 3);
  assert.equal(report.complete, true);
  assert.equal(error?.message, "context canceled");
});

test("a signal aborted before the run launches nothing and still writes the document", async () => {
  const out = join(scratch(), "out");
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const { report, error } = await execute(
    controller.signal,
    planFor(out, twentyQueries()),
    async (signal, request) => {
      calls++;
      return answering({})(signal, request);
    },
  );
  assert.equal(calls, 0);
  assert.equal(report.complete, false);
  assert.equal(error?.message, "context canceled");
  assert.equal(
    readResults(out),
    '{"version":1,"query_set_version":4,"skill":"gate","complete":false,"expected_attempts":60,"attempts":[],"summaries":[' +
      '{"provider":"claude","split":"development","attempts":0,"hits":0,"misses":0,"false_positives":0,"correct_negatives":0,"failures":0,"trigger_rate":0,"false_positive_rate":0,"misses_detail":[],"false_positive_details":[]},' +
      '{"provider":"claude","split":"holdout","attempts":0,"hits":0,"misses":0,"false_positives":0,"correct_negatives":0,"failures":0,"trigger_rate":0,"false_positive_rate":0,"misses_detail":[],"false_positive_details":[]}]}\n',
  );
});

test("two providers report attempts and summaries provider-major, then query, then attempt", async () => {
  const out = join(scratch(), "out");
  const seen: string[] = [];
  const inner = answering({});
  const { report, error } = await execute(
    new AbortController().signal,
    planFor(out, twentyQueries(), [claude, codex]),
    async (signal, request) => {
      seen.push(`${request.provider.name}/${queryId(request)}`);
      return inner(signal, request);
    },
  );
  assert.equal(error, null);
  assert.equal(seen.length, 120);
  assert.equal(report.expectedAttempts, 120);
  const order = (name: string) =>
    twentyQueries().flatMap((q) => [1, 2, 3].map(() => `${name}/${q.id}`));
  assert.deepEqual(
    [...seen].sort(),
    [...order("claude"), ...order("codex")].sort(),
  );
  assert.deepEqual(
    report.attempts.map((a) => `${a.provider}/${a.queryId}`),
    [...order("claude"), ...order("codex")],
  );
  assert.deepEqual(
    report.attempts.slice(0, 60).map((a) => a.provider),
    Array(60).fill("claude"),
  );
  assert.deepEqual(
    report.summaries.map((s) => `${s.provider}/${s.split}`),
    [
      "claude/development",
      "claude/holdout",
      "codex/development",
      "codex/holdout",
    ],
  );
});

test("parallel trigger runs concurrently up to scenarioConcurrency and matches serial output byte for byte", async () => {
  const queries = twentyQueries().slice(0, 4);
  const serialOut = join(scratch(), "serial");
  const parallelOut = join(scratch(), "parallel");
  const serialPlan = planFor(serialOut, queries, [claude, codex]);
  serialPlan.config.scenarioConcurrency = 1;
  const parallelPlan = planFor(parallelOut, queries, [claude, codex]);
  parallelPlan.config.scenarioConcurrency = 4;

  const answerOf = (request: AttemptRequest) =>
    queryId(request) === "q01" || queryId(request) === "q03" ? "gate" : "NONE";

  const serial = await execute(
    new AbortController().signal,
    serialPlan,
    async (_signal, request) => ({
      selection: answerOf(request),
      stdoutPath: join(request.evidenceDir, "stdout.txt"),
      stderrPath: join(request.evidenceDir, "stderr.txt"),
    }),
  );
  assert.equal(serial.error, null);

  let inFlight = 0;
  let peak = 0;
  const parallel = await execute(
    new AbortController().signal,
    parallelPlan,
    async (_signal, request) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      // Reverse latency so later queries finish before earlier ones.
      const idx = Number(queryId(request).slice(1));
      await new Promise((resolve) => setTimeout(resolve, (5 - idx) * 10));
      inFlight--;
      return {
        selection: answerOf(request),
        stdoutPath: join(request.evidenceDir, "stdout.txt"),
        stderrPath: join(request.evidenceDir, "stderr.txt"),
      };
    },
  );
  assert.equal(parallel.error, null);
  assert.ok(
    peak >= 4 && peak <= 8,
    `expected peak concurrency 4..8, got ${peak}`,
  );
  assert.equal(readResults(parallelOut), readResults(serialOut));
});

test("each attempt gets its own evidence directory and the plan's request fields", async () => {
  const out = join(scratch(), "out");
  const requests: AttemptRequest[] = [];
  const signals: AbortSignal[] = [];
  const controller = new AbortController();
  const plan = planFor(out, twentyQueries());
  const inner = answering({});
  const { report } = await execute(
    controller.signal,
    plan,
    async (signal, request) => {
      requests.push(request);
      signals.push(signal);
      return inner(signal, request);
    },
  );
  assert.equal(
    requests[0]!.evidenceDir,
    join(out, "claude", "query-01", "attempt-1"),
  );
  assert.equal(
    requests[29]!.evidenceDir,
    join(out, "claude", "query-10", "attempt-3"),
  );
  assert.equal(
    report.attempts[0]!.stdoutPath,
    "claude/query-01/attempt-1/stdout.txt",
  );
  assert.equal(
    report.attempts[29]!.stderrPath,
    "claude/query-10/attempt-3/stderr.txt",
  );
  assert.equal(requests[0]!.roster, plan.roster);
  assert.equal(requests[0]!.query, "text of q01");
  assert.deepEqual(requests[0]!.provider, { name: "claude", model: "m" });
  assert.equal(requests[0]!.timeout, 7_000_000_000n);
  assert.ok(signals.every((signal) => signal === controller.signal));
});

test("every attempt failing is still a complete run and joins each failure in order", async () => {
  const out = join(scratch(), "out");
  const { report, error } = await execute(
    new AbortController().signal,
    planFor(out, twentyQueries()),
    async (_signal, request) => {
      throw queryId(request) === "q01"
        ? new Error("a\nb")
        : new Error(`fail ${queryId(request)}`);
    },
  );
  assert.equal(report.complete, true);
  assert.deepEqual(
    report.summaries.map((s) => s.failures),
    [36, 24],
  );
  const expected = twentyQueries().flatMap((q) =>
    [1, 2, 3].map((k) =>
      q.id === "q01"
        ? `claude/q01/${k}: a\nb`
        : `claude/${q.id}/${k}: fail ${q.id}`,
    ),
  );
  assert.equal(error?.message, expected.join("\n"));
  assert.equal(error!.message.split("\n").length, 63);
});

test("summaries store full-precision rates as JSON numbers", async () => {
  const out = join(scratch(), "out");
  let calls = 0;
  await execute(
    new AbortController().signal,
    planFor(out, [
      query("p1", true, "development"),
      query("n2", false, "development"),
      query("n3", false, "development"),
      query("n4", false, "development"),
    ]),
    async (_signal, request) => {
      calls++;
      if (calls === 10) throw new Error("x");
      return {
        selection: calls === 1 || calls === 4 ? "gate" : "NONE",
        stdoutPath: join(request.evidenceDir, "stdout.txt"),
        stderrPath: join(request.evidenceDir, "stderr.txt"),
      };
    },
  );
  const raw = readResults(out);
  assert.ok(raw.includes('"trigger_rate":0.3333333333333333,'));
  assert.ok(raw.includes('"false_positive_rate":0.125,'));
});

// oracle: TestTriggerOutputReservation
test("an existing reservation refuses before any attempt", async () => {
  const out = join(scratch(), "out");
  mkdirSync(out);
  writeFileSync(join(out, ".trigger-reserved"), "held");
  let calls = 0;
  const { report, error } = await execute(
    new AbortController().signal,
    planFor(out, twentyQueries()),
    async () => {
      calls++;
      throw new Error("unreachable");
    },
  );
  assert.equal(calls, 0);
  assert.equal(
    error?.message,
    `open ${join(out, ".trigger-reserved")}: ${existsText}`,
  );
  assert.deepEqual(report.attempts, []);
  assert.deepEqual(report.summaries, []);
  assert.deepEqual(readdirSync(out), [".trigger-reserved"]);
  assert.equal(readFileSync(join(out, ".trigger-reserved"), "utf8"), "held");
});

// oracle: TestExecutePreservesResultWriteError
test("an existing results file refuses before any attempt and keeps its bytes", async () => {
  const out = join(scratch(), "out");
  mkdirSync(out);
  writeFileSync(join(out, "trigger-results.json"), "old");
  let calls = 0;
  const { report, error } = await execute(
    new AbortController().signal,
    planFor(out, twentyQueries()),
    async () => {
      calls++;
      throw new Error("unreachable");
    },
  );
  assert.equal(calls, 0);
  assert.equal(
    error?.message,
    `open ${join(out, "trigger-results.json")}: ${existsText}`,
  );
  assert.deepEqual(report.attempts, []);
  assert.equal(readResults(out), "old");
});

test(
  "the output directory is private and both files are owner-only",
  { skip: windows && "Windows has no POSIX permission bits" },
  async () => {
    const out = join(scratch(), "out");
    await execute(
      new AbortController().signal,
      planFor(out, [query("q1", true, "development")]),
      answering({}),
    );
    assert.equal(statSync(out).mode & 0o777, 0o700);
    assert.equal(statSync(join(out, ".trigger-reserved")).mode & 0o777, 0o600);
    assert.equal(
      statSync(join(out, "trigger-results.json")).mode & 0o777,
      0o600,
    );
  },
);

test("negative: an attempt that throws a non-error is still handed to the end hook as a failure", async () => {
  const out = join(scratch(), "out");
  const ended: unknown[] = [];
  const { report, error } = await execute(
    new AbortController().signal,
    planFor(out, [query("q01", true, "dev")]),
    async () => {
      throw undefined;
    },
    {
      start() {},
      end(_info, failure) {
        ended.push(failure);
      },
    },
  );
  assert.equal(report.attempts[0]!.error, "undefined");
  assert.equal(ended.length, 3);
  for (const failure of ended) {
    assert.ok(failure instanceof Error, "a failure reached the hook as ok");
    assert.equal((failure as Error).message, "undefined");
  }
  assert.equal(error?.message.includes("claude/q01/1: undefined"), true);
});
