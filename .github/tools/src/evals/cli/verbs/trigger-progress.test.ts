import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, test } from "node:test";
import { writeRoutingFixture } from "../../compare/routing/fixture.ts";
import { routingQueryIds } from "../../compare/routing/fixture.ts";
import type { ProviderRequest, ProviderResult } from "../../provider/types.ts";
import type { ProgressEvent } from "../../progress/events.ts";
import type { openProgress as openSink } from "../../progress/sink.ts";
import { validateProgressLine } from "../../progress/validate.ts";
import { request, type Transport } from "../../run/run.ts";
import { runAttempt } from "../../trigger/attempt.ts";
import {
  execute,
  runFleetAttempts,
  type AttemptProgress,
} from "../../trigger/execute.ts";
import { preflight, type FleetPlan } from "../../trigger/preflight.ts";
import { parseCycleFlags } from "../cycle-flags.ts";
import { fakeIo } from "../testing/fake-io.ts";
import {
  createTriggerProgress,
  runTrigger,
  type TriggerDependencies,
} from "./trigger.ts";

const temps: string[] = [];
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agentics-trigger-progress-"));
  temps.push(dir);
  return dir;
}

const fixture = writeRoutingFixture(join(tempDir(), "fixture"));
const noBank = writeRoutingFixture(join(tempDir(), "no-bank"), {
  bank: "none",
});

const resultDocument = (text: string): string =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "",
    structured_output: { selection: text },
  });

/** What one fake provider call does; the number is the call's position from 1. */
type Behavior = (call: number) => Partial<ProviderResult> & { answer?: string };

/** A transport that answers like a lane without launching one. */
function scripted(behavior: Behavior): Transport {
  let call = 0;
  return async (given: ProviderRequest): Promise<ProviderResult> => {
    call++;
    const { answer = "gate", ...result } = behavior(call);
    writeSync(given.stdout.fd, resultDocument(answer));
    closeSync(given.stdout.fd);
    closeSync(given.stderr.fd);
    return {
      stdoutPath: given.stdout.path,
      stderrPath: given.stderr.path,
      exitCode: result.errors?.length ? 1 : 0,
      cancelled: false,
      durationMs: 2,
      redactions: [],
      errors: [],
      ...result,
    };
  };
}

const healthy = scripted(() => ({}));
const missing = scripted(() => ({ answer: "NONE" }));
const failing = (failure: "process" | "timeout") =>
  scripted(() => ({ failure, errors: [new Error(`provider ${failure}`)] }));

function snapshot(root: string): Record<string, string> {
  const tree: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else
        tree[relative(root, path).replaceAll("\\", "/")] =
          readFileSync(path).toString("base64");
    }
  };
  walk(root);
  return tree;
}

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
  out: string;
  file: string;
  tree: Record<string, string>;
  lines: Record<string, unknown>[];
  raw: string[];
}

interface Drive {
  transport?: Transport;
  lookup?: (name: string) => string;
  argv?: string[];
  progress?: boolean;
  tty?: boolean;
  /** The routing repository; the twenty-query one by default. */
  repo?: string;
  /** Cancels the run once this many provider calls have finished. */
  stopAfter?: number;
  signal?: AbortSignal;
  /** Replaces the stream's sink. */
  openProgress?: typeof openSink;
  /** Leaves out `--out`, so the verb reserves its own default directory. */
  defaultOut?: boolean;
  /** The output directory; a fresh one by default. */
  out?: string;
}

async function drive(options: Drive = {}): Promise<Ran> {
  const dir = tempDir();
  const out = options.out ?? join(dir, "out");
  const file = join(dir, "progress.jsonl");
  const stdio = fakeIo({
    cwd: dir,
    env: options.defaultOut ? { AGENTICS_EVALS_HOME: tempDir() } : {},
  });
  const controller = new AbortController();
  const signal = options.signal ?? controller.signal;
  const given = {
    ...stdio,
    signal,
    stderr: { ...stdio.stderr, isTTY: options.tty },
  };
  const inner = options.transport ?? healthy;
  let calls = 0;
  const transport: Transport = async (request) => {
    try {
      return await inner(request);
    } finally {
      if (++calls === options.stopAfter) controller.abort();
    }
  };
  const deps: TriggerDependencies = {
    lookup: options.lookup ?? ((name) => `/bin/${name}`),
    transport,
    ...(options.openProgress && { openProgress: options.openProgress }),
  };
  const code = await runTrigger(
    [
      "--repo",
      options.repo ?? fixture.repo,
      "--skill",
      fixture.skill,
      "--claude",
      "m",
      ...(options.defaultOut ? [] : ["--out", out]),
      "--timeout",
      "30s",
      ...(options.progress ? ["--progress", file] : []),
      ...(options.argv ?? []),
    ],
    given as typeof stdio,
    deps,
  );
  const raw = existsSync(file)
    ? readFileSync(file, "utf8").split("\n").filter(Boolean)
    : [];
  return {
    code,
    stdout: stdio.stdoutText,
    stderr: stdio.stderrText,
    out,
    file,
    tree: existsSync(out) ? snapshot(out) : {},
    lines: raw.map((line) => JSON.parse(line) as Record<string, unknown>),
    raw,
  };
}

const events = (ran: Ran, name: string) =>
  ran.lines.filter((line) => line.event === name);

test("fleet progress isolates repeated IDs and takes the first failure in bank order", async () => {
  const outputDir = tempDir();
  const providers = [{ name: "claude", model: "m" }];
  const roster = ["gate", "ops"].map((name) => ({ name, description: name }));
  const split = "development";
  const plan: FleetPlan = {
    config: {
      repoRoot: fixture.repo,
      skill: "",
      providers,
      outputDir,
      timeout: 30_000_000_000n,
      baseline: "",
      baselineSet: false,
      ref: "",
      outputDefaulted: false,
      scenarioConcurrency: 6,
    },
    providers,
    roster,
    split,
    missingBanks: [],
    banks: roster.map(({ name }) => ({
      skill: name,
      version: 1n,
      queries: [
        {
          id: "same",
          query: "route me",
          position: 7,
          shouldTrigger: true,
          split,
        },
      ],
    })),
  };
  const log: ProgressEvent[] = [];
  let releaseFirst!: () => void;
  const secondEnded = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const transport: Transport = async (given) => {
    const path = relative(outputDir, given.stdout.path).replaceAll("\\", "/");
    if (path === "claude/bank-1/query-7/attempt-1/stdout.txt") {
      await secondEnded;
      return scripted(() => ({
        resolvedModel: "gate-model",
        failure: "timeout",
        errors: [new Error("late")],
      }))(given);
    }
    if (path === "claude/bank-2/query-7/attempt-1/stdout.txt")
      return scripted(() => ({
        resolvedModel: "ops-model",
        failure: "process",
        errors: [new Error("failed")],
      }))(given);
    if (path === "claude/bank-2/query-7/attempt-2/stdout.txt") {
      closeSync(given.stdout.fd);
      closeSync(given.stderr.fd);
      throw new Error("spawn failed");
    }
    return missing(given);
  };
  const adapter = createTriggerProgress(outputDir, transport, (event) =>
    log.push(event),
  );
  const run = await runFleetAttempts(
    new AbortController().signal,
    plan,
    (signal, attempt) =>
      runAttempt(signal, attempt, request(attempt.provider), {
        transport: adapter.transportFor(attempt.evidenceDir),
      }),
    {
      start: adapter.progress.start,
      end(info, error) {
        adapter.progress.end(info, error);
        if (info.scenario === "ops/same" && info.attempt === 1) releaseFirst();
      },
    },
  );
  const starts = log.filter((e) => e.event === "lane.start");
  const ends = log.filter((e) => e.event === "lane.end");
  assert.deepEqual(
    starts.map((e) => [e.scenario, e.attempt]),
    [
      ["gate/same", 1],
      ["gate/same", 2],
      ["gate/same", 3],
      ["ops/same", 1],
      ["ops/same", 2],
      ["ops/same", 3],
    ],
  );
  assert.equal(ends.length, 6);
  assert.deepEqual(
    ends
      .filter((e) => e.attempt === 1)
      .map((e) => [e.scenario, e.resolvedModel, e.outcome, e.failureKind]),
    [
      ["ops/same", "ops-model", "process", "process"],
      ["gate/same", "gate-model", "timeout", "timeout"],
    ],
  );
  assert.equal(adapter.firstFailureKind(run.attempts), "timeout");
  const rejected = ends.find(
    (e) => e.scenario === "ops/same" && e.attempt === 2,
  );
  assert.ok(rejected);
  assert.equal(rejected.failureKind, "process");
  assert.equal("resolvedModel" in rejected, false);
  const misses = run.attempts.filter((a) => a.outcome === "miss");
  assert.equal(misses.length, 3);
  for (const miss of misses) {
    const end = ends.find(
      (e) =>
        e.scenario === `${miss.skill}/${miss.queryId}` &&
        e.attempt === miss.attempt,
    );
    assert.equal(end?.outcome, "ok");
    assert.equal(end?.failureKind, undefined);
  }
});

test("single-skill TTY status yields stderr to --progress -", async () => {
  const options = {
    tty: true,
    stopAfter: 1,
    argv: ["--scenario-concurrency", "1"],
  };
  const plain = await drive(options);
  assert.match(
    plain.stderr,
    /^\[d01 #1\] claude\/m: started\n\[d01 #1\] claude\/m: ok /,
  );
  const streamed = await drive({
    ...options,
    argv: [...options.argv, "--progress", "-"],
  });
  assert.doesNotMatch(streamed.stderr, /\[d01 #1\]/);
  assert.match(streamed.stderr, /"event":"lane\.end".*"scenario":"d01"/);
  assert.equal(streamed.code, plain.code);
  assert.equal(streamed.stdout, plain.stdout);
  assert.deepEqual(streamed.tree, plain.tree);
});

// oracle: TestTriggerCommand (sixty attempts through the verb with an in-process transport)
test("one provider streams run.start, a pair per attempt, and run.end", async () => {
  const ran = await drive({
    progress: true,
    argv: ["--scenario-concurrency", "1"],
  });
  assert.equal(ran.code, 0);
  for (const line of ran.raw) assert.deepEqual(validateProgressLine(line), []);
  const [start] = events(ran, "run.start");
  assert.deepEqual(start?.scenarios, [...routingQueryIds]);
  assert.equal(start?.scenarios.length, 20);
  assert.equal(start?.skill, "gate");
  assert.deepEqual(start?.configurations, ["trigger"]);
  assert.deepEqual(start?.lanes, [{ lane: "claude", model: "m" }]);
  assert.equal(events(ran, "lane.start").length, 60);
  assert.equal(events(ran, "lane.end").length, 60);
  const expected = routingQueryIds.flatMap((id) =>
    [1, 2, 3].map((attempt) => `${id}/${attempt}`),
  );
  assert.deepEqual(
    events(ran, "lane.start").map((l) => `${l.scenario}/${l.attempt}`),
    expected,
  );
  assert.deepEqual(
    events(ran, "lane.end").map((l) => `${l.scenario}/${l.attempt}`),
    expected,
  );
  for (const line of events(ran, "lane.end")) {
    assert.equal(line.outcome, "ok");
    assert.equal(line.configuration, "trigger");
    assert.equal(line.lane, "claude");
  }
  // The pairs interleave: every start is followed by its own end.
  assert.deepEqual(
    ran.lines.slice(1, 5).map((l) => `${l.event} ${l.scenario}/${l.attempt}`),
    [
      "lane.start d01/1",
      "lane.end d01/1",
      "lane.start d01/2",
      "lane.end d01/2",
    ],
  );
  const ends = events(ran, "run.end");
  assert.equal(ends.length, 1);
  assert.equal(ends[0]?.outcome, "ok");
  assert.equal(ends[0]?.exit, 0);
  assert.equal(ran.lines.at(-1)?.event, "run.end");
});

test("negative: a miss is a result, not a failure", async () => {
  const ran = await drive({ progress: true, transport: missing });
  assert.equal(ran.code, 0);
  for (const line of events(ran, "lane.end"))
    assert.equal(line.outcome, "ok", "miss reported as a failure");
  assert.equal(
    events(ran, "run.end")[0]?.outcome,
    "ok",
    "miss reported as a failure",
  );
  assert.equal(events(ran, "run.end")[0]?.exit, 0);
});

// oracle: TestTriggerFailedAttempts (failure, in-process transport)
test("a provider that exits 1 reports process on every lane and on the run", async () => {
  const ran = await drive({
    progress: true,
    transport: failing("process"),
    stopAfter: 2,
  });
  assert.equal(ran.code, 1);
  for (const line of events(ran, "lane.end")) {
    assert.equal(line.outcome, "process");
    assert.equal(line.failureKind, "process");
  }
  const [end] = events(ran, "run.end");
  assert.equal(end?.outcome, "process");
  assert.equal(end?.failureKind, "process");
  assert.equal(end?.exit, 1);
});

test("a provider deadline reports timeout on the lane and the run", async () => {
  const ran = await drive({
    progress: true,
    transport: failing("timeout"),
    stopAfter: 2,
  });
  assert.equal(ran.code, 1);
  for (const line of events(ran, "lane.end")) {
    assert.equal(line.outcome, "timeout");
    assert.equal(line.failureKind, "timeout");
  }
  const [end] = events(ran, "run.end");
  assert.equal(end?.outcome, "timeout");
  assert.equal(end?.exit, 1);
});

test("a cancelled attempt reports failureKind cancelled with outcome process", async () => {
  const ran = await drive({
    progress: true,
    stopAfter: 2,
    transport: scripted(() => ({
      cancelled: true,
      errors: [new Error("context canceled")],
    })),
  });
  assert.equal(ran.code, 1);
  const [first] = events(ran, "lane.end");
  assert.equal(first?.outcome, "process");
  assert.equal(first?.failureKind, "cancelled");
  assert.equal(events(ran, "run.end")[0]?.outcome, "process");
});

test("a transport that rejects reports process", async () => {
  const ran = await drive({
    progress: true,
    stopAfter: 2,
    transport: async () => {
      throw new Error("spawn failed");
    },
  });
  assert.equal(ran.code, 1);
  const [first] = events(ran, "lane.end");
  assert.equal(first?.outcome, "process");
  assert.equal(first?.failureKind, "process");
});

test("a transport that emits unreadable output reports transport", async () => {
  const ran = await drive({
    progress: true,
    stopAfter: 2,
    transport: async (given) => {
      writeSync(given.stdout.fd, "not an envelope");
      closeSync(given.stdout.fd);
      closeSync(given.stderr.fd);
      return {
        stdoutPath: given.stdout.path,
        stderrPath: given.stderr.path,
        exitCode: 0,
        cancelled: false,
        durationMs: 1,
        redactions: [],
        errors: [],
      };
    },
  });
  assert.equal(ran.code, 1);
  const [first] = events(ran, "lane.end");
  assert.equal(first?.outcome, "transport");
  assert.equal(first?.failureKind, "transport");
  assert.equal(events(ran, "run.end")[0]?.outcome, "transport");
});

test("resolvedModel appears only when the provider resolved one", async () => {
  const ran = await drive({
    progress: true,
    stopAfter: 2,
    argv: ["--scenario-concurrency", "1"],
    transport: scripted((call) =>
      call === 1 ? { resolvedModel: "claude-resolved" } : {},
    ),
  });
  const ends = events(ran, "lane.end");
  assert.equal(ends[0]?.resolvedModel, "claude-resolved");
  assert.equal("resolvedModel" in (ends[1] ?? {}), false);
});

test("concurrent trigger attempts isolate resolvedModel per attempt", async () => {
  const ran = await drive({
    progress: true,
    transport: async (given) => {
      const isFirst =
        given.stdout.path.includes("query-01") &&
        given.stdout.path.includes("attempt-1");
      if (isFirst) await new Promise((resolve) => setTimeout(resolve, 25));
      writeSync(given.stdout.fd, resultDocument("gate"));
      closeSync(given.stdout.fd);
      closeSync(given.stderr.fd);
      return {
        stdoutPath: given.stdout.path,
        stderrPath: given.stderr.path,
        exitCode: 0,
        cancelled: false,
        durationMs: 2,
        redactions: [],
        errors: [],
        ...(isFirst ? { resolvedModel: "claude-first-only" } : {}),
      };
    },
  });
  assert.equal(ran.code, 0);
  const ends = events(ran, "lane.end");
  assert.equal(ends.length, 60);
  const resolved = ends.filter((e) => "resolvedModel" in e);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0]?.scenario, "d01");
  assert.equal(resolved[0]?.attempt, 1);
  assert.equal(resolved[0]?.resolvedModel, "claude-first-only");
});

test("trigger run.end uses the first failure in report order when attempts finish out of order", async () => {
  const controller = new AbortController();
  let finishSecond!: () => void;
  const secondFinished = new Promise<void>(
    (resolve) => (finishSecond = resolve),
  );
  const ran = await drive({
    progress: true,
    signal: controller.signal,
    argv: ["--scenario-concurrency", "2"],
    transport: async (request) => {
      if (request.stdout.path.includes("attempt-1")) {
        await secondFinished;
        await new Promise<void>((resolve) => setImmediate(resolve));
        return failing("timeout")(request);
      }
      controller.abort();
      finishSecond();
      return failing("process")(request);
    },
  });
  assert.equal(ran.code, 1);
  assert.deepEqual(
    events(ran, "lane.end").map((event) => event.failureKind),
    ["process", "timeout"],
  );
  assert.equal(events(ran, "run.end")[0]?.failureKind, "timeout");
});

test("a lookup failure emits run.start then run.end with exit 3", async () => {
  const ran = await drive({
    progress: true,
    stopAfter: 2,
    lookup: () => {
      throw new Error("not found");
    },
  });
  assert.equal(ran.code, 3);
  assert.equal(
    ran.stderr,
    "evals trigger: find claude executable: not found\n",
  );
  assert.deepEqual(
    ran.lines.map((line) => line.event),
    ["run.start", "run.end"],
  );
  assert.equal(ran.lines[1]?.outcome, "process");
  assert.equal(ran.lines[1]?.exit, 3);
});

test("negative: refusals before the run write no stream", async () => {
  const flagged = await drive({ progress: true, argv: ["--ref", "x"] });
  assert.equal(flagged.code, 2);
  assert.equal(
    flagged.stderr,
    "evals trigger: --ref is unsupported by trigger\n",
  );
  assert.equal(existsSync(flagged.file), false, "a refusal created the sink");

  const bad = await drive({ progress: true, argv: ["--skill", "gate/x"] });
  assert.equal(bad.code, 2);
  assert.equal(existsSync(bad.file), false);

  const unknown = await drive({ progress: true, repo: noBank.repo });
  assert.equal(unknown.code, 3);
  assert.equal(
    existsSync(unknown.file),
    false,
    "a preflight refusal created the sink",
  );
  assert.deepEqual(unknown.tree, {});
});

test("negative: the cycle-flag parser rejects -progress unless the caller opts in", async () => {
  assert.throws(
    () => parseCycleFlags("evals trigger", ["--progress", "x"], {}, "."),
    { message: "flag provided but not defined: -progress" },
  );
});

test("the stream never changes an interrupted run", async () => {
  const cases = [
    ["all ok", healthy],
    ["a process failure", failing("process")],
  ] as const;
  for (const [name, transport] of cases) {
    const plain = await drive({
      transport,
      stopAfter: 3,
      argv: ["--scenario-concurrency", "1"],
    });
    const streamed = await drive({
      transport,
      progress: true,
      stopAfter: 3,
      argv: ["--scenario-concurrency", "1"],
    });
    assert.equal(plain.code, 1, name);
    assert.equal(streamed.code, 1, name);
    assert.equal(streamed.stdout, plain.stdout, name);
    assert.equal(streamed.stderr, plain.stderr, name);
    assert.deepEqual(streamed.tree, plain.tree, name);
    assert.ok(Object.keys(plain.tree).includes("trigger-results.json"), name);
    assert.equal(existsSync(plain.file), false, name);
    assert.equal(events(streamed, "lane.end").length, 3, name);
  }
});

test("execute keeps the completed miss report identical across progress hooks", async () => {
  const run = async (hooks?: AttemptProgress): Promise<string> => {
    const dir = tempDir();
    const out = join(dir, "out");
    const plan = await preflight({
      repoRoot: fixture.repo,
      skill: fixture.skill,
      providers: [{ name: "claude", model: "m" }],
      outputDir: out,
      timeout: 30_000_000_000n,
      baseline: "",
      baselineSet: false,
      ref: "",
      outputDefaulted: false,
    });
    const query = plan.queries.queries.find((query) => query.shouldTrigger);
    assert.ok(query);
    const { error, report } = await execute(
      new AbortController().signal,
      { ...plan, queries: { ...plan.queries, queries: [query] } },
      async (_signal, request) => ({
        selection: "NONE",
        stdoutPath: join(request.evidenceDir, "stdout.txt"),
        stderrPath: join(request.evidenceDir, "stderr.txt"),
      }),
      hooks,
    );
    assert.equal(error, null);
    assert.equal(report.complete, true);
    assert.deepEqual(
      report.attempts.map((attempt) => attempt.outcome),
      ["miss", "miss", "miss"],
    );
    return readFileSync(join(out, "trigger-results.json"), "utf8");
  };
  const plain = await run();
  const starts: number[] = [];
  const ends: { attempt: number; error: unknown }[] = [];
  const streamed = await run({
    start({ attempt }) {
      starts.push(attempt);
    },
    end({ attempt }, error) {
      ends.push({ attempt, error });
    },
  });
  assert.equal(streamed, plain);
  assert.deepEqual(starts, [1, 2, 3]);
  assert.deepEqual(
    ends,
    starts.map((attempt) => ({ attempt, error: null })),
  );
  const throwing = await run({
    start() {
      throw new Error("start hook");
    },
    end() {
      throw new Error("end hook");
    },
  });
  assert.equal(throwing, plain);
});

test("a pre-aborted run ends with exit 1 and a cancelled kind", async () => {
  const controller = new AbortController();
  controller.abort();
  const ran = await drive({ progress: true, signal: controller.signal });
  assert.equal(ran.code, 1);
  assert.equal(events(ran, "lane.start").length, 0);
  const [end] = events(ran, "run.end");
  assert.equal(end?.outcome, "process");
  assert.equal(end?.failureKind, "cancelled");
  assert.equal(end?.exit, 1);
});

/** A sink that records what reached it, in order, and optionally throws. */
function recordingSink(throwing = false) {
  const log: string[] = [];
  const events: Record<string, unknown>[] = [];
  const open: typeof openSink = () => ({
    emit(event) {
      log.push(event.event);
      events.push(event as unknown as Record<string, unknown>);
      if (throwing) throw new Error("emit broke");
    },
    close() {
      log.push("close");
      if (throwing) throw new Error("close broke");
    },
  });
  return { log, events, open };
}

const laneEvents = (sink: ReturnType<typeof recordingSink>, name: string) =>
  sink.events.filter((e) => e.event === name);

test("the sink is closed exactly once, after run.end", async () => {
  const sink = recordingSink();
  const ran = await drive({
    progress: true,
    openProgress: sink.open,
    transport: scripted(() => ({ answer: "NONE" })),
    stopAfter: 1,
  });
  assert.equal(ran.code, 1);
  assert.equal(sink.log.filter((event) => event === "close").length, 1);
  assert.deepEqual(sink.log.slice(-2), ["run.end", "close"]);
});

test("a sink whose emit and close throw leaves the exit code, outputs and release unchanged", async () => {
  const lookup = () => {
    throw new Error("not found");
  };
  const cases: [string, Drive][] = [
    [
      "a run cut short",
      {
        transport: healthy,
        stopAfter: 3,
        argv: ["--scenario-concurrency", "1"],
      },
    ],
    ["a lookup refusal", { lookup, defaultOut: true }],
  ];
  for (const [name, options] of cases) {
    const plain = await drive(options);
    const broken = recordingSink(true);
    const ran = await drive({
      ...options,
      progress: true,
      openProgress: broken.open,
    });
    const strip = (text: string) => text.replace(/out: .*\n/, "");
    assert.equal(ran.code, plain.code, name);
    assert.equal(strip(ran.stdout), strip(plain.stdout), name);
    assert.equal(ran.stderr, plain.stderr, name);
    assert.deepEqual(ran.tree, plain.tree, name);
    assert.equal(broken.log.at(-1), "close", name);
    if (options.defaultOut) {
      // The release removes the reserved directory while it is still empty.
      const reserved = /out: (.*)\n/.exec(ran.stdout)?.[1];
      assert.ok(reserved, name);
      assert.equal(existsSync(reserved), false, "the release was skipped");
    }
  }
});

test("an exit 1 with no attempt failure that is not a cancellation ends as io", async () => {
  const sink = recordingSink();
  const out = join(tempDir(), "out");
  const ran = await drive({
    progress: true,
    openProgress: sink.open,
    out,
    // A results file that appears after preflight makes the run refuse to
    // reserve its output, which no attempt reports.
    lookup: (name) => {
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "trigger-results.json"), "{}");
      return `/bin/${name}`;
    },
  });
  assert.equal(ran.code, 1);
  const [end] = laneEvents(sink, "run.end");
  assert.equal(end?.outcome, "process");
  assert.equal(end?.failureKind, "io");
  assert.equal(end?.exit, 1);
});

test("an attempt that fails before the provider runs does not inherit the previous result", async () => {
  const sink = recordingSink();
  let call = 0;
  const ran = await drive({
    progress: true,
    openProgress: sink.open,
    stopAfter: 2,
    argv: ["--scenario-concurrency", "1"],
    transport: async (given) => {
      if (++call === 2) throw new Error("spawn failed");
      return scripted(() => ({ resolvedModel: "claude-resolved" }))(given);
    },
  });
  assert.equal(ran.code, 1);
  const [first, second] = laneEvents(sink, "lane.end");
  assert.equal(first?.resolvedModel, "claude-resolved");
  assert.equal(second?.outcome, "process");
  assert.equal(
    "resolvedModel" in (second ?? {}),
    false,
    "a stale model leaked",
  );
});

test("an empty resolvedModel is left out of the lane end", async () => {
  const sink = recordingSink();
  await drive({
    progress: true,
    openProgress: sink.open,
    stopAfter: 1,
    transport: scripted(() => ({ resolvedModel: "" })),
  });
  const [first] = laneEvents(sink, "lane.end");
  assert.equal(first?.outcome, "ok");
  assert.equal("resolvedModel" in (first ?? {}), false);
});

test("negative: a stream file at the path of --out is not created and the run is unchanged", async () => {
  const plain = await drive({
    stopAfter: 3,
    argv: ["--scenario-concurrency", "1"],
  });
  const out = join(tempDir(), "out");
  const streamed = await drive({
    stopAfter: 3,
    out,
    argv: ["--scenario-concurrency", "1", "--progress", out],
  });
  assert.ok(Object.keys(plain.tree).includes("trigger-results.json"));
  assert.deepEqual(streamed.tree, plain.tree);
  assert.equal(streamed.code, plain.code);
  assert.equal(streamed.stdout, plain.stdout);
  assert.equal(
    streamed.stderr,
    "evals trigger: progress: file is one of the run's directories, inside one, or above one\n" +
      plain.stderr,
  );
});
