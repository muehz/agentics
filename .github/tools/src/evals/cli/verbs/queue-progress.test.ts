import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import {
  cycleRecordText,
  type CycleRecordInput,
} from "../../compare/results-fixtures/runs.ts";
import {
  Status as CycleStatus,
  type Failure,
  type Outcome,
} from "../../cycle/config.ts";
import { validateProgressLine } from "../../progress/validate.ts";
import { run as runEntries } from "../../queue/run.ts";
import { Status, type Dependencies } from "../../queue/types.ts";
import { AssetKind } from "../../results/kind.ts";
import { marshalNormalizedScorecard } from "../../results/scorecard.ts";
import { testScorecard, uniformScores } from "../../results/testing.ts";
import { loadAggregateLeaf } from "../../runs/aggregate.ts";
import { loadAggregateRun } from "../../runs/configuration-reader.ts";
import type { EvalRunEnvironment, EvalRunHooks } from "../../runs/evalrun.ts";
import { FailureKind } from "../../runs/failure.ts";
import { decodeCycleRecord } from "../../runs/schema.ts";
import { memoryRoot, type Tree } from "../../storage/testing.ts";
import { marker } from "../../repo/root.ts";
import { fakeIo } from "../testing/fake-io.ts";
import { laneStart } from "../../progress/events.ts";
import type { ProgressSink } from "../../progress/sink.ts";
import type { EndEvent } from "../../queue/types.ts";
import {
  queueProgressEvents,
  runQueue,
  type QueueVerbDependencies,
} from "./queue.ts";

const directories: string[] = [];
after(() => {
  for (const directory of directories)
    rmSync(directory, { recursive: true, force: true });
});

function temp(): string {
  const directory = mkdtempSync(join(tmpdir(), "queue-progress-"));
  directories.push(directory);
  return directory;
}

// A private checkout holding the marker, the skill the lines name, and the
// queue file.
function checkout(lines: string): { repo: string; file: string } {
  const repo = temp();
  mkdirSync(join(repo, ".claude-plugin"));
  writeFileSync(join(repo, marker), "{}");
  mkdirSync(join(repo, "skills", "x"), { recursive: true });
  writeFileSync(join(repo, "skills", "x", "SKILL.md"), "x\n");
  const file = join(repo, "queue.txt");
  writeFileSync(file, lines);
  return { repo, file };
}

const hooks: EvalRunHooks = {
  assetIdentity(asset) {
    const match = /^skills\/([^/]+)\/SKILL\.md$/.exec(asset);
    if (match === null) throw new Error(`unsupported asset "${asset}"`);
    return { kind: "skill", name: match[1]! };
  },
  validateName: () => {},
  inspectPacket: () => ({
    skill: "",
    bank: "",
    rubric: "",
    harness: "",
    shared: "",
    scenario: "",
    fixture: "",
    paths: null,
  }),
  validatePacket: () => {},
  kindForAsset: () => AssetKind.Skill,
  validAsset: () => true,
  extractOutput: (_provider, raw) => ({ final: raw, warnings: [] }),
};

const recordInput: CycleRecordInput = {
  providers: [{ name: "claude", requestedModel: "claude-model" }],
  scenarios: ["happy"],
};
const recordOf = () =>
  decodeCycleRecord(Buffer.from(cycleRecordText(recordInput)));

const completeTree = (): Tree => ({
  "cycle.json": Buffer.from(cycleRecordText(recordInput)),
  "happy/claude.scorecard.json": marshalNormalizedScorecard(
    testScorecard({
      configuration: "with_skill",
      provider: "claude",
      scenario: "happy",
      requestedModel: "claude-model",
      scores: uniformScores(5),
    }),
  ),
});
const cardlessTree = (): Tree => ({
  "cycle.json": Buffer.from(cycleRecordText(recordInput)),
});

// Serves each attempt directory's retained run from memory.
function serve(trees: Map<string, Tree>): EvalRunEnvironment {
  const tree = (dir: string) => trees.get(dir) ?? {};
  return {
    async openRoot(dir) {
      return memoryRoot(tree(dir));
    },
    loadLeaf: (reader, results, scenarios, providers, asset, c, models) =>
      loadAggregateLeaf(
        reader,
        results,
        scenarios,
        providers,
        asset,
        c,
        models,
        memoryRoot(tree(results)),
        ".",
      ),
    loadRun: (reader, results, scenarios, providers, es, ep) =>
      loadAggregateRun(reader, results, scenarios, providers, es, ep, {
        checkRoot: () => {},
        openRoot: async () => memoryRoot(tree(results)),
        validateManifest: async () => {},
      }),
  };
}

/** What one scripted attempt does. */
type Step = "complete" | "transport" | "scorecard";

const failure = (kind: FailureKind | ""): Failure => ({
  scenario: "happy",
  configuration: "with_skill",
  provider: "claude",
  kind,
  err: new Error(`${kind} broke`),
});

/**
 * The real queue over a scripted cycle: the verb's own observer and every
 * queue file are real, only the cycle and the retained-run reads are stood in.
 */
function scripted(
  script: (attempt: number) => Step,
  override?: Partial<QueueVerbDependencies>,
  trees = new Map<string, Tree>(),
): QueueVerbDependencies {
  return {
    run: (signal, entries, options, deps) => {
      const stood: Dependencies = {
        ...deps,
        reader: hooks,
        environment: serve(trees),
        async run(_signal, config, stdout, stderr) {
          // Go's queue wraps past the largest int64 to a negative attempt.
          const attempt = Number(/attempt-(-?\d+)$/.exec(config.outputDir)![1]);
          const step = script(attempt);
          stdout.write("cycle stdout\n");
          stderr.write("cycle stderr\n");
          if (step === "complete") {
            trees.set(config.outputDir, completeTree());
            return outcome(CycleStatus.Complete, []);
          }
          trees.set(config.outputDir, cardlessTree());
          return outcome(CycleStatus.Incomplete, [
            failure(
              step === "transport"
                ? FailureKind.Transport
                : FailureKind.Scorecard,
            ),
          ]);
        },
      };
      return runEntries(signal, entries, options, stood);
    },
    probe: async () => ({ answer: "ok", tail: "", error: null }),
    ...override,
  };
}

const outcome = (status: CycleStatus, failures: Failure[]): Outcome => ({
  classification: { Status: "", Reason: "", RetestRecommended: false },
  status,
  err: null,
  diagnostics: null,
  report: null,
  failures: failures.length > 0 ? failures : null,
  record: recordOf(),
  comparison: "",
});

const twoLines =
  "--skill x --claude claude-model\n--skill x --claude claude-model\n";

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
  lines: Record<string, unknown>[];
  raw: string[];
  out: string;
  progress: string;
}

async function drive(
  repo: string,
  file: string,
  name: string,
  deps: QueueVerbDependencies,
  options: { progress?: boolean; retries?: number } = {},
): Promise<Ran> {
  const out = join(repo, name);
  const progress = join(repo, `${name}-progress.jsonl`);
  const streams = fakeIo({ cwd: repo, env: {} });
  const code = await runQueue(
    [
      "--repo",
      repo,
      "--file",
      file,
      "--out",
      out,
      "--jobs",
      "1",
      "--retries",
      String(options.retries ?? 1),
      ...(options.progress === false ? [] : ["--progress", progress]),
    ],
    streams,
    deps,
  );
  const raw = existsSync(progress)
    ? readFileSync(progress, "utf8")
        .split("\n")
        .filter((l) => l !== "")
    : [];
  return {
    code,
    stdout: streams.stdoutText,
    stderr: streams.stderrText,
    lines: raw.map((l) => JSON.parse(l) as Record<string, unknown>),
    raw,
    out,
    progress,
  };
}

const shape = (ran: Ran) =>
  ran.lines.map((l) => {
    const { v: _v, ts: _ts, run: _run, ...rest } = l;
    return rest;
  });

function assertValid(ran: Ran): void {
  for (const line of ran.raw) {
    assert.deepEqual(validateProgressLine(line), [], line);
  }
  for (const line of ran.lines) assert.equal(line.run, "queue");
}

describe("queue --progress", () => {
  test("two entries stream run, entry, and end events", async () => {
    const { repo, file } = checkout(twoLines);
    const ran = await drive(
      repo,
      file,
      "out",
      scripted(() => "complete"),
    );
    assert.equal(ran.code, 0);
    assertValid(ran);
    const names = ran.lines.map((l) => l.event);
    assert.deepEqual(names, [
      "run.start",
      "queue.entry.start",
      "queue.entry.end",
      "queue.entry.start",
      "queue.entry.end",
      "run.end",
    ]);
    const start = ran.lines[0]!;
    assert.equal("skill" in start, false);
    assert.deepEqual(start.configurations, ["with_skill"]);
    assert.deepEqual(start.lanes, [{ lane: "claude", model: "claude-model" }]);
    assert.equal(ran.lines[2]!.outcome, "ok");
    assert.equal(ran.lines[1]!.attempt, 1);
    const end = ran.lines[5]!;
    assert.equal(end.outcome, "ok");
    assert.equal(end.exit, 0);
  });

  // oracle: TestQueueRetriesTransportFailureAndKeepsBothAttempts
  test("a transport failure ends the attempt, retries, and recovers", async () => {
    const { repo, file } = checkout("--skill x --claude claude-model\n");
    const ran = await drive(
      repo,
      file,
      "out",
      scripted((attempt) => (attempt === 1 ? "transport" : "complete")),
    );
    assert.equal(ran.code, 0);
    assertValid(ran);
    const events = shape(ran);
    const id = events[1]!.entry;
    assert.deepEqual(events.slice(1, -1), [
      { event: "queue.entry.start", entry: id, attempt: 1 },
      {
        event: "queue.entry.end",
        entry: id,
        attempt: 1,
        outcome: "transport",
        failureKind: "transport",
      },
      { event: "retry", entry: id, attempt: 1, reason: "transport" },
      { event: "queue.entry.start", entry: id, attempt: 2 },
      { event: "queue.entry.end", entry: id, attempt: 2, outcome: "ok" },
    ]);
    assert.deepEqual(ran.lines.at(-1)!.outcome, "ok");
    assert.equal(ran.lines.at(-1)!.exit, 0);
  });

  /**
   * Leaves one incomplete attempt so the entry directory exists, then seeds a
   * stream file of attempt `latest` so the next run resumes after it.
   */
  async function resumedAfter(
    latest: string,
    script: (call: number) => Step,
  ): Promise<Ran> {
    const { repo, file } = checkout("--skill x --claude claude-model\n");
    const first = await drive(
      repo,
      file,
      "out",
      scripted(() => "scorecard"),
      { progress: false, retries: 0 },
    );
    const [id] = readdirSync(first.out).filter((n) => !n.startsWith("queue"));
    writeFileSync(join(first.out, id!, `attempt-${latest}.stdout`), "");
    let calls = 0;
    return drive(
      repo,
      file,
      "out",
      scripted(() => script(++calls)),
    );
  }

  test("negative: an attempt beyond 2^53 reaches the entry and retry lines exactly", async () => {
    const ran = await resumedAfter("9007199254740992", (call) =>
      call === 1 ? "transport" : "complete",
    );
    assert.equal(ran.code, 0);
    assertValid(ran);
    const entry = (ran.lines[1] as { entry: string }).entry;
    const body = (rest: string) =>
      new RegExp(`"run":"queue","entry":"${entry}",${rest}$`);
    const raw = ran.raw.slice(1, -1);
    assert.equal(raw.length, 5, raw.join("\n"));
    assert.match(raw[0]!, body(`"attempt":9007199254740993\\}`));
    assert.match(
      raw[1]!,
      body(
        `"attempt":9007199254740993,"outcome":"transport","failureKind":"transport"\\}`,
      ),
    );
    assert.match(
      raw[2]!,
      body(`"attempt":9007199254740993,"reason":"transport"\\}`),
    );
    assert.match(raw[3]!, body(`"attempt":9007199254740994\\}`));
    assert.match(raw[4]!, body(`"attempt":9007199254740994,"outcome":"ok"\\}`));
  });

  test("negative: the attempt after the largest int64 is streamed as Go's queue numbers it", async () => {
    const ran = await resumedAfter("9223372036854775807", () => "complete");
    assert.equal(ran.code, 0, ran.stdout + ran.stderr + ran.raw.join("\n"));
    const raw = ran.raw.slice(1, -1);
    assert.equal(raw.length, 2, raw.join("\n"));
    assert.match(raw[0]!, /"attempt":-9223372036854775808\}$/);
    assert.match(raw[1]!, /"attempt":-9223372036854775808,"outcome":"ok"\}$/);
    // The stream writes the attempt as given; the event table's positive
    // attempt rule flags it.
    assert.deepEqual(validateProgressLine(raw[0]!), [
      "queue.entry.start attempt must be integer",
    ]);
  });

  // oracle: TestQueueDoesNotRetryScorecardFailure
  test("negative: a scorecard failure emits no retry event", async () => {
    const { repo, file } = checkout("--skill x --claude claude-model\n");
    const ran = await drive(
      repo,
      file,
      "out",
      scripted(() => "scorecard"),
      { retries: 1 },
    );
    assert.equal(ran.code, 1);
    assertValid(ran);
    const ends = ran.lines.filter((l) => l.event === "queue.entry.end");
    assert.equal(ends.length, 1);
    assert.equal(ends[0]!.outcome, "grader");
    assert.equal(ends[0]!.failureKind, "scorecard");
    const retries = ran.lines.filter((l) => l.event === "retry");
    assert.equal(retries.length, 0, "retry event for a non-retried failure");
    assert.equal(ran.lines.at(-1)!.outcome, "grader");
    assert.equal(ran.lines.at(-1)!.exit, 1);
  });

  // oracle: TestQueueResumeSkipsCompleteEntry
  test("a complete root emits no entry events", async () => {
    const { repo, file } = checkout(twoLines);
    const shared = new Map<string, Tree>();
    const first = await drive(
      repo,
      file,
      "out",
      scripted(() => "complete", undefined, shared),
      {
        progress: false,
      },
    );
    assert.equal(first.code, 0);
    const again = await drive(
      repo,
      file,
      "out",
      scripted(
        () => {
          throw new Error("the cycle must not run");
        },
        undefined,
        shared,
      ),
    );
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /^skip /);
    assert.deepEqual(
      shape(again).map((l) => l.event),
      ["run.start", "run.end"],
    );
    assert.equal(again.lines.at(-1)!.outcome, "ok");
  });

  test("a held queue lock is a process failure with exit 3", async () => {
    const { repo, file } = checkout(twoLines);
    const out = join(repo, "out");
    mkdirSync(out);
    writeFileSync(join(out, "queue.lock"), "held");
    const ran = await drive(
      repo,
      file,
      "out",
      scripted(() => "complete"),
    );
    assert.equal(ran.code, 3);
    assertValid(ran);
    const names = ran.lines.map((l) => l.event);
    assert.deepEqual(names, ["run.start", "run.end"]);
    assert.equal(ran.lines[1]!.outcome, "process");
    assert.equal(ran.lines[1]!.exit, 3);
  });

  for (const [name, status, exit] of [
    ["invalid entries", Status.InvalidEntries, 2],
    ["a rejected probe", Status.ProbeRejected, 3],
  ] as const)
    test(`${name} ends the run as a process failure`, async () => {
      const { repo, file } = checkout(twoLines);
      const ran = await drive(repo, file, "out", {
        run: async () => ({ status, error: new Error("refused") }),
        probe: async () => ({ answer: "ok", tail: "", error: null }),
      });
      assert.equal(ran.code, exit);
      assertValid(ran);
      assert.deepEqual(
        ran.lines.map((l) => l.event),
        ["run.start", "run.end"],
      );
      assert.equal(ran.lines[1]!.outcome, "process");
      assert.equal(ran.lines[1]!.exit, exit);
    });

  test("negative: an invalid queue line exits 2 and opens no stream", async () => {
    const { repo, file } = checkout("--skill x --claude claude-model --nope\n");
    const ran = await drive(
      repo,
      file,
      "out",
      scripted(() => "complete"),
    );
    assert.equal(ran.code, 2);
    assert.equal(
      ran.stderr,
      "evals queue: line 1: flag provided but not defined: -nope\n",
    );
    assert.equal(existsSync(ran.progress), false);
  });

  test("negative: a queue line cannot carry --progress", async () => {
    const { repo, file } = checkout(
      "--skill x --claude claude-model --progress f\n",
    );
    const ran = await drive(
      repo,
      file,
      "out",
      scripted(() => "complete"),
    );
    assert.equal(ran.code, 2);
    assert.equal(
      ran.stderr,
      "evals queue: line 1: flag provided but not defined: -progress\n",
    );
    assert.equal(existsSync(ran.progress), false);
    assert.equal(existsSync(join(repo, "f")), false);
  });

  test("a rejecting runner rethrows and ends the run as process", async () => {
    const { repo, file } = checkout(twoLines);
    const boom = new Error("runner exploded");
    const out = join(repo, "out");
    const progress = join(repo, "p.jsonl");
    await assert.rejects(
      runQueue(
        [
          "--repo",
          repo,
          "--file",
          file,
          "--out",
          out,
          "--jobs",
          "1",
          "--progress",
          progress,
        ],
        fakeIo({ cwd: repo, env: {} }),
        {
          run: async () => {
            throw boom;
          },
          probe: async () => ({ answer: "ok", tail: "", error: null }),
        },
      ),
      (error) => error === boom,
    );
    const lines = readFileSync(progress, "utf8")
      .split("\n")
      .filter((l) => l !== "")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    assert.deepEqual(
      lines.map((l) => l.event),
      ["run.start", "run.end"],
    );
    assert.equal(lines[1]!.outcome, "process");
    assert.equal(lines[1]!.exit, 1);
  });
});

const maskTime = (text: string) => text.replace(/"time":"[^"]*"/g, '"time":""');

function evidence(out: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(join(dir, entry.name), rel);
      else if (entry.name !== "queue.lock")
        found[rel] = maskTime(readFileSync(join(dir, entry.name), "utf8"));
    }
  };
  walk(out, "");
  return found;
}

describe("queue --progress changes nothing else", () => {
  const retrying = (attempt: number): Step =>
    attempt === 1 ? "transport" : "complete";

  test("the queue evidence, output, and exit equal the run without the flag", async () => {
    const { repo, file } = checkout(twoLines);
    const plain = await drive(repo, file, "plain", scripted(retrying), {
      progress: false,
    });
    const streamed = await drive(repo, file, "streamed", scripted(retrying));
    assert.equal(streamed.code, plain.code);
    assert.equal(streamed.stdout, plain.stdout);
    assert.equal(streamed.stderr, plain.stderr);
    assert.equal(existsSync(plain.progress), false);
    assert.deepEqual(evidence(streamed.out), evidence(plain.out));
    assert.ok("queue.jsonl" in evidence(plain.out));
  });

  test("negative: a throwing progress handler changes no queue evidence", async () => {
    const { repo, file } = checkout(twoLines);
    const plain = await drive(repo, file, "plain", scripted(retrying), {
      progress: false,
    });
    const throwing: QueueVerbDependencies["openProgress"] = () => ({
      emit() {
        throw new Error("sink exploded");
      },
      close() {},
    });
    const noisy = await drive(
      repo,
      file,
      "noisy",
      scripted(retrying, { openProgress: throwing }),
    );
    assert.equal(
      maskTime(readFileSync(join(noisy.out, "queue.jsonl"), "utf8")),
      maskTime(readFileSync(join(plain.out, "queue.jsonl"), "utf8")),
      "queue.jsonl changed under a throwing progress sink",
    );
    assert.equal(noisy.stdout, plain.stdout);
    assert.equal(noisy.stderr, plain.stderr);
    assert.equal(noisy.code, plain.code);
  });

  test("negative: a throwing sink close changes no queue evidence", async () => {
    const { repo, file } = checkout(twoLines);
    const plain = await drive(repo, file, "plain", scripted(retrying), {
      progress: false,
    });
    let closes = 0;
    const throwing: QueueVerbDependencies["openProgress"] = () => ({
      emit() {},
      close() {
        closes += 1;
        throw new Error("close exploded");
      },
    });
    const noisy = await drive(
      repo,
      file,
      "noisy",
      scripted(retrying, { openProgress: throwing }),
    );
    assert.equal(closes, 1);
    assert.equal(
      maskTime(readFileSync(join(noisy.out, "queue.jsonl"), "utf8")),
      maskTime(readFileSync(join(plain.out, "queue.jsonl"), "utf8")),
      "queue.jsonl changed under a sink whose close throws",
    );
    assert.equal(noisy.stdout, plain.stdout);
    assert.equal(noisy.stderr, plain.stderr);
    assert.equal(noisy.code, plain.code);
  });

  test("the lane context reaches cycle dependencies only with the flag", async () => {
    const { repo, file } = checkout("--skill x --claude claude-model\n");
    const seen: unknown[] = [];
    const deps = (): QueueVerbDependencies =>
      scripted(() => "complete", {
        cycle: {
          dependencies: ((options: { progress?: unknown }) => {
            seen.push(options.progress);
            return {} as ReturnType<
              NonNullable<QueueVerbDependencies["cycle"]>["dependencies"]
            >;
          }) as NonNullable<QueueVerbDependencies["cycle"]>["dependencies"],
          present: (async () =>
            outcome(CycleStatus.Complete, [])) as NonNullable<
            QueueVerbDependencies["cycle"]
          >["present"],
        },
        run: async (signal, entries, options, base) => {
          const sink = { write: () => true };
          const entry = entries[0]!;
          await base.run(signal, entry.config, sink as never, sink as never);
          return { status: Status.Complete, error: null };
        },
      });
    const plain = await drive(repo, file, "plain", deps(), { progress: false });
    assert.equal(plain.code, 0);
    assert.deepEqual(seen, [undefined]);
    const streamed = await drive(repo, file, "streamed", deps());
    assert.equal(streamed.code, 0);
    assert.equal(typeof seen[1], "function");
  });
});

const endEvent = (overrides: Partial<EndEvent>): EndEvent => ({
  time: "2026-01-01T00:00:00Z",
  event: "end",
  entry: "e1",
  attempt: 1n,
  asset: "skills/x/SKILL.md",
  commit: null,
  digest: null,
  classification: null,
  comparison: null,
  failures: [],
  exit: 1,
  retry: false,
  ...overrides,
});

const failureRecord = (kind: string) => ({
  scenario: "happy",
  configuration: "with_skill",
  provider: "claude",
  kind,
  message: "",
});

describe("queueProgressEvents", () => {
  test("the retry reason is the first retryable failure, not the first failure", () => {
    const events = queueProgressEvents(
      endEvent({
        failures: [failureRecord("scorecard"), failureRecord("transport")],
        retry: true,
      }),
    );
    assert.deepEqual(events.at(-1), {
      event: "retry",
      entry: "e1",
      attempt: 1n,
      reason: "transport",
    });
  });

  test("a retried truncated failure gives the retry reason grader", () => {
    const events = queueProgressEvents(
      endEvent({ failures: [failureRecord("truncated")], retry: true }),
    );
    assert.deepEqual(events.at(-1), {
      event: "retry",
      entry: "e1",
      attempt: 1n,
      reason: "grader",
    });
  });

  test("an end with no failure and a process exit is a process outcome", () => {
    const [end] = queueProgressEvents(endEvent({ failures: [], exit: 3 }));
    assert.deepEqual(end, {
      event: "queue.entry.end",
      entry: "e1",
      attempt: 1n,
      outcome: "process",
      failureKind: "unknown",
    });
  });
});

// A sink that records the order of its emits and closes.
function recording(): { sink: ProgressSink; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    sink: {
      emit: (event) => calls.push(event.event),
      close: () => calls.push("close"),
    },
  };
}

const complete = async () => ({ status: Status.Complete, error: null });
const probed = async () => ({ answer: "ok", tail: "", error: null });

async function driveWith(
  lines: string,
  deps: QueueVerbDependencies,
): Promise<{ code: number | undefined; error: unknown; stderr: string }> {
  const { repo, file } = checkout(lines);
  const streams = fakeIo({ cwd: repo, env: {} });
  try {
    const code = await runQueue(
      [
        "--repo",
        repo,
        "--file",
        file,
        "--out",
        join(repo, "out"),
        "--jobs",
        "1",
        "--progress",
        join(repo, "p.jsonl"),
      ],
      streams,
      deps,
    );
    return { code, error: undefined, stderr: streams.stderrText };
  } catch (error) {
    return { code: undefined, error, stderr: streams.stderrText };
  }
}

describe("queue --progress run.start and run.end", () => {
  test("run.start lists the scenarios, controls, and distinct lanes in order", async () => {
    const events: unknown[] = [];
    const ran = await driveWith(
      [
        "--skill x --claude model-a --baseline none",
        "--skill x --claude model-b --baseline snapshots/old",
        "--skill x --claude model-a --baseline none",
        "",
      ].join("\n"),
      {
        run: complete,
        probe: probed,
        openProgress: () => ({ emit: (e) => events.push(e), close() {} }),
      },
    );
    assert.equal(ran.code, 0, ran.stderr);
    const start = events[0] as Record<string, unknown>;
    assert.deepEqual(start.scenarios, [
      "happy",
      "edge",
      "routing_boundary",
      "adversarial",
    ]);
    assert.deepEqual(start.configurations, [
      "with_skill",
      "without_skill",
      "old_skill",
    ]);
    assert.deepEqual(start.lanes, [
      { lane: "claude", model: "model-a" },
      { lane: "claude", model: "model-b" },
    ]);
  });

  test("run.end carries the first failure kind of the final attempt", async () => {
    const { repo, file } = checkout("--skill x --claude claude-model\n");
    const ran = await drive(
      repo,
      file,
      "out",
      scripted(() => "scorecard"),
    );
    assert.equal(ran.lines.at(-1)!.failureKind, "scorecard");
  });

  test("negative: a rejection after an entry ended carries no failure kind", async () => {
    const boom = new Error("runner exploded");
    const recorded: Record<string, unknown>[] = [];
    const ran = await driveWith("--skill x --claude claude-model\n", {
      run: async (_signal, entries, _options, deps) => {
        deps.observe?.(
          endEvent({
            entry: entries[0]!.id,
            failures: [failureRecord("transport")],
          }),
        );
        throw boom;
      },
      probe: probed,
      openProgress: () => ({
        emit: (e) => recorded.push(e as unknown as Record<string, unknown>),
        close() {},
      }),
    });
    assert.equal(ran.error, boom);
    const end = recorded.at(-1)!;
    assert.equal(end.event, "run.end");
    assert.equal(end.outcome, "process");
    assert.equal(end.failureKind, "unknown");
  });

  test("the sink closes exactly once, after run.end, on every path", async () => {
    const paths: [string, QueueVerbDependencies["run"]][] = [
      ["normal", complete],
      [
        "refused",
        async () => ({
          status: Status.InvalidEntries,
          error: new Error("refused"),
        }),
      ],
      [
        "rejecting",
        async () => {
          throw new Error("boom");
        },
      ],
    ];
    for (const [name, run] of paths) {
      const { sink, calls } = recording();
      await driveWith("--skill x --claude claude-model\n", {
        run,
        probe: probed,
        openProgress: () => sink,
      });
      assert.deepEqual(calls, ["run.start", "run.end", "close"], name);
    }
  });

  test("lane events of an entry fall between its start and end", async () => {
    const trees = new Map<string, Tree>();
    let emit: ((event: unknown) => void) | undefined;
    const { sink, calls } = recording();
    const lane = laneStart({
      scenario: "happy",
      configuration: "with_skill",
      lane: "claude",
      model: "claude-model",
    });
    type Cycle = NonNullable<QueueVerbDependencies["cycle"]>;
    const ran = await driveWith("--skill x --claude claude-model\n", {
      run: (signal, entries, options, deps) =>
        runEntries(signal, entries, options, {
          ...deps,
          reader: hooks,
          environment: serve(trees),
        }),
      probe: probed,
      openProgress: () => sink,
      cycle: {
        dependencies: ((options: { progress?: (event: unknown) => void }) => {
          emit = options.progress;
          return {} as ReturnType<Cycle["dependencies"]>;
        }) as Cycle["dependencies"],
        present: (async (_signal: unknown, config: { outputDir: string }) => {
          emit!(lane);
          trees.set(config.outputDir, completeTree());
          return outcome(CycleStatus.Complete, []);
        }) as Cycle["present"],
      },
    });
    assert.equal(ran.code, 0);
    assert.deepEqual(calls, [
      "run.start",
      "queue.entry.start",
      "lane.start",
      "queue.entry.end",
      "run.end",
      "close",
    ]);
  });
});

test("negative: a stream file inside the queue root is not opened and the evidence is unchanged", async () => {
  const { repo, file } = checkout(twoLines);
  const retrying = (attempt: number): Step =>
    attempt === 1 ? "transport" : "complete";
  const once = async (name: string, streamed: boolean) => {
    const out = join(repo, name);
    // An existing root, as a resumed queue has.
    mkdirSync(out);
    const streams = fakeIo({ cwd: repo, env: {} });
    const code = await runQueue(
      [
        "--repo",
        repo,
        "--file",
        file,
        "--out",
        out,
        "--jobs",
        "1",
        "--retries",
        "1",
        // The queue's own log is the file a stream there would corrupt.
        ...(streamed ? ["--progress", join(out, "queue.jsonl")] : []),
      ],
      streams,
      scripted(retrying),
    );
    return {
      code,
      stdout: streams.stdoutText,
      stderr: streams.stderrText,
      out,
    };
  };
  const plain = await once("plain", false);
  const streamed = await once("streamed", true);
  assert.ok("queue.jsonl" in evidence(plain.out));
  assert.deepEqual(evidence(streamed.out), evidence(plain.out));
  assert.equal(streamed.code, plain.code);
  assert.equal(streamed.stdout, plain.stdout);
  assert.equal(
    streamed.stderr,
    "evals queue: progress: file is one of the run's directories, inside one, or above one\n" +
      plain.stderr,
  );
});

test("negative: a stream file among an entry skill's digested references is not created", async () => {
  const { repo, file } = checkout(twoLines);
  const references = join(repo, "skills", "x", "references");
  mkdirSync(references);
  const once = async (name: string, streamed: boolean) => {
    const streams = fakeIo({ cwd: repo, env: {} });
    const code = await runQueue(
      [
        "--repo",
        repo,
        "--file",
        file,
        "--out",
        join(repo, name),
        "--jobs",
        "1",
        "--retries",
        "0",
        ...(streamed ? ["--progress", join(references, "p.jsonl")] : []),
      ],
      streams,
      scripted(() => "complete"),
    );
    return { code, stdout: streams.stdoutText, stderr: streams.stderrText };
  };
  const plain = await once("plain", false);
  const streamed = await once("streamed", true);
  assert.deepEqual(readdirSync(references), []);
  assert.equal(streamed.code, plain.code);
  assert.equal(streamed.stdout, plain.stdout);
  assert.equal(
    streamed.stderr,
    "evals queue: progress: file is one of the run's directories, inside one, or above one\n" +
      plain.stderr,
  );
});

interface Plain {
  code: number;
  stdout: string;
  stderr: string;
  out: string;
  cycles: number;
  probes: string[];
  log: Record<string, unknown>[];
}

/**
 * Runs the verb without a stream over the real queue, a cycle that completes
 * and the given probe answer. `onStdout` sees the output written so far after
 * every write, so a test can abort at a chosen line.
 */
async function plainQueue(
  lines: string,
  options: {
    extra?: string[];
    answer?: (signal: AbortSignal) => {
      answer: string;
      tail: string;
      error: Error | null;
    };
    controller?: AbortController;
    onStdout?: (text: string) => void;
  } = {},
): Promise<Plain> {
  const { repo, file } = checkout(lines);
  const out = join(repo, "out");
  const controller = options.controller ?? new AbortController();
  const streams = Object.assign(fakeIo({ cwd: repo, env: {} }), {
    signal: controller.signal,
  });
  const write = streams.stdout.write;
  streams.stdout = {
    write(chunk) {
      const result = write(chunk);
      options.onStdout?.(streams.stdoutText);
      return result;
    },
  };
  let cycles = 0;
  const probes: string[] = [];
  const code = await runQueue(
    [
      "--repo",
      repo,
      "--file",
      file,
      "--out",
      out,
      "--jobs",
      "1",
      ...(options.extra ?? []),
    ],
    streams,
    scripted(
      () => {
        cycles++;
        return "complete";
      },
      {
        probe: async (signal, target) => {
          probes.push(`${target.name}/${target.model}`);
          return (
            options.answer?.(signal) ?? { answer: "ok", tail: "", error: null }
          );
        },
      },
    ),
  );
  const logFile = join(out, "queue.jsonl");
  const log = existsSync(logFile)
    ? readFileSync(logFile, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    : [];
  return {
    code,
    stdout: streams.stdoutText,
    stderr: streams.stderrText,
    out,
    cycles,
    probes,
    log,
  };
}

const eventsOf = (ran: Plain, kind: string) =>
  ran.log.filter((event) => event.event === kind);

describe("queue through the real queue runner", () => {
  // oracle: TestQueueRefusesMissingAssetBeforeAnyCycle
  test("negative: a missing skill refuses the queue before the root, the probe and any cycle", async () => {
    const ran = await plainQueue(
      "--skill x --claude c\n--skill missing --claude c\n",
      { extra: ["--probe"] },
    );
    assert.equal(ran.code, 2);
    assert.equal(ran.stdout, "");
    assert.equal(ran.stderr, "evals queue: line 2: skill missing not found\n");
    assert.equal(existsSync(ran.out), false, "queue root created");
    assert.deepEqual(ran.probes, []);
    assert.equal(ran.cycles, 0);
  });

  // oracle: TestQueueProbeFailureStartsNoCycle
  test("negative: a failed probe names every dead login and starts no cycle", async () => {
    const ran = await plainQueue("--skill x --claude c --codex d\n", {
      extra: ["--probe"],
      answer: () => ({ answer: "no", tail: "", error: null }),
    });
    assert.equal(ran.code, 3);
    for (const target of ["claude/c", "codex/d"])
      assert.ok(
        ran.stderr.includes(
          `evals queue: probe failed: ${target}: answered "no"; last output:\n`,
        ),
        ran.stderr,
      );
    assert.equal(ran.cycles, 0);
    assert.deepEqual(
      readdirSync(ran.out, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name),
      [],
      "an entry directory was created after a failed probe",
    );
    const probes = eventsOf(ran, "probe");
    assert.deepEqual(
      probes.map(({ time: _time, ...rest }) => rest),
      [
        { event: "probe", provider: "claude", model: "c", ok: false },
        { event: "probe", provider: "codex", model: "d", ok: false },
      ],
    );
    assert.equal(typeof probes[0]!.time, "string");
    assert.deepEqual(eventsOf(ran, "start"), []);
  });

  // oracle: TestQueueProbePassesOncePerProviderModel
  test("each provider and model is probed once before the cycles", async () => {
    const ran = await plainQueue(
      "--skill x --claude c --codex d\n--skill x --claude c\n",
      { extra: ["--probe"] },
    );
    assert.equal(ran.code, 0, ran.stderr);
    assert.deepEqual(ran.probes, ["claude/c", "codex/d"]);
    assert.ok(
      ran.stdout.startsWith("probe claude/c: ok\nprobe codex/d: ok\n"),
      ran.stdout,
    );
    assert.ok(
      ran.stdout.endsWith("queue: 2 complete, 0 incomplete, 0 skipped\n"),
      ran.stdout,
    );
    assert.deepEqual(
      eventsOf(ran, "probe").map((e) => [e.provider, e.model, e.ok]),
      [
        ["claude", "c", true],
        ["codex", "d", true],
      ],
    );
  });

  // oracle: TestQueueProbeInterruptBetweenProbes
  test("negative: an interrupt after the first probe reports no later probe and starts no cycle", async () => {
    const controller = new AbortController();
    const ran = await plainQueue(
      "--skill x --claude c\n--skill x --codex d\n",
      {
        extra: ["--probe"],
        controller,
        onStdout: (text) => {
          if (text.includes("probe claude/c: ok")) controller.abort();
        },
      },
    );
    assert.ok(ran.stdout.startsWith("probe claude/c: ok\n"), ran.stdout);
    assert.ok(!ran.stdout.includes("codex/d"), ran.stdout);
    assert.ok(!ran.stderr.includes("codex/d"), ran.stderr);
    assert.equal(eventsOf(ran, "probe").length, 1);
    assert.equal(ran.code, 1);
    assert.ok(
      ran.stderr.includes("evals queue: probe interrupted; no cycle started"),
      ran.stderr,
    );
    assert.ok(!ran.stderr.includes("probe failed"), ran.stderr);
    assert.ok(
      ran.stdout.endsWith("queue: 0 complete, 2 incomplete, 0 skipped\n"),
      ran.stdout,
    );
    assert.equal(ran.cycles, 0);
  });

  // oracle: TestQueueProbeInterruptDuringProbe
  test("negative: an interrupt during a probe is not reported as a dead login", async () => {
    const controller = new AbortController();
    const ran = await plainQueue("--skill x --claude c\n", {
      extra: ["--probe"],
      controller,
      answer: () => {
        controller.abort();
        return { answer: "", tail: "", error: new Error("context canceled") };
      },
    });
    assert.deepEqual(ran.probes, ["claude/c"]);
    assert.deepEqual(eventsOf(ran, "probe"), []);
    assert.equal(ran.code, 1);
    assert.ok(
      ran.stderr.includes("evals queue: probe interrupted; no cycle started"),
      ran.stderr,
    );
    assert.ok(!ran.stderr.includes("probe failed"), ran.stderr);
    assert.ok(!ran.stderr.includes("context canceled"), ran.stderr);
    assert.ok(!ran.stdout.includes(": failed"), ran.stdout);
    assert.ok(
      ran.stdout.endsWith("queue: 0 complete, 1 incomplete, 0 skipped\n"),
      ran.stdout,
    );
    assert.equal(ran.cycles, 0);
  });

  // oracle: TestQueueInterruptedBeforeStartLeavesEntriesIncomplete
  test("negative: a queue interrupted before its first start runs no cycle and counts the entry incomplete", async () => {
    const controller = new AbortController();
    controller.abort();
    const ran = await plainQueue("--skill x --claude c\n", { controller });
    assert.equal(ran.code, 1);
    assert.equal(ran.stdout, "queue: 0 complete, 1 incomplete, 0 skipped\n");
    assert.equal(ran.cycles, 0);
  });
});
