import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { createSandbox, type Sandbox } from "../../compare/fixture.ts";
import {
  writeObserveFixture,
  type ObserveFixture,
} from "../../compare/observe/fixture.ts";
import respond from "../../compare/observe/responder.ts";
import { encodeVendorOutput } from "../../compare/shims/vendor-output.ts";
import { openProgress } from "../../progress/sink.ts";
import { validateProgressLine } from "../../progress/validate.ts";
import type { ProviderRequest, ProviderResult } from "../../provider/types.ts";
import type { Transport } from "../../run/run.ts";
import { fakeIo, type FakeIo } from "../testing/fake-io.ts";
import { runObserve } from "./observe.ts";

// Every storage operation on Windows starts a helper process.
const limit = { timeout: 300_000 };
const progressPrefix = "evals observe: progress: ";

const cleanups: (() => void)[] = [];
after(() => {
  for (const cleanup of cleanups) cleanup();
});

function fixtureBox(): { box: Sandbox; fixture: ObserveFixture } {
  const box = createSandbox();
  cleanups.push(() => box.dispose());
  box.write(".claude-plugin/plugin.json", "{}\n");
  return { box, fixture: writeObserveFixture(box.root) };
}

/** `/`-separated paths of every file under `dir`. */
function listing(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? listing(join(dir, entry.name), `${prefix}${entry.name}/`)
        : [`${prefix}${entry.name}`],
    )
    .sort();
}

interface Adapter {
  transport: Transport;
  /** The number of provider calls answered so far. */
  calls: () => number;
}

/**
 * A transport that answers through the observe responder, as the shim would,
 * without starting a process. A responder exit becomes a process failure.
 */
function adapter(
  mode: string,
  override?: (call: number) => Partial<ProviderResult> | undefined,
): Adapter {
  const responderDir = mkdtempSync(
    join(tmpdir(), "agentics-observe-progress-"),
  );
  cleanups.push(() => rmSync(responderDir, { recursive: true, force: true }));
  let calls = 0;
  const transport: Transport = async (request: ProviderRequest) => {
    const index = calls++;
    const answer = respond({
      lane: request.lane,
      argv: [],
      cwd: request.packetDir,
      cwdFiles: listing(request.packetDir),
      stdin: readFileSync(request.promptFile, "utf8"),
      env: {
        AGENTICS_EVAL_SHIM_MODE: mode,
        AGENTICS_EVAL_RESPONDER_DIR: responderDir,
      },
      pid: process.pid,
      callIndex: index,
    });
    try {
      if (answer.text !== undefined)
        writeSync(
          request.stdout.fd,
          encodeVendorOutput(request.lane, answer.text, []),
        );
      if (answer.stderr !== undefined)
        writeSync(request.stderr.fd, answer.stderr);
    } finally {
      // Windows will not rename a file that is still open.
      closeSync(request.stdout.fd);
      closeSync(request.stderr.fd);
    }
    const failed = answer.exit !== undefined && answer.exit !== 0;
    const result: ProviderResult = {
      stdoutPath: request.stdout.path,
      stderrPath: request.stderr.path,
      exitCode: answer.exit ?? 0,
      ...(failed ? { failure: "process" as const } : {}),
      cancelled: false,
      durationMs: 1,
      redactions: [],
      errors: failed
        ? [
            new Error(
              `exit code ${answer.exit} (stderr: ${request.stderr.path}): provider failed`,
            ),
          ]
        : [],
    };
    return { ...result, ...override?.(index) };
  };
  return { transport, calls: () => calls };
}

function io(cwd: string): FakeIo {
  return fakeIo({ cwd, env: {} });
}

/** A clock that advances 5 ms on every reading. */
function clock(): () => number {
  let time = -5;
  return () => (time += 5);
}

function argv(
  box: Sandbox,
  fixture: ObserveFixture,
  output: string,
  ...rest: string[]
): string[] {
  return [
    "--packet",
    fixture.packet,
    "--case",
    fixture.caseV1,
    "--output",
    join(box.root, output),
    "--codex",
    "m",
    ...rest,
  ];
}

function events(path: string): Record<string, unknown>[] {
  const text = readFileSync(path, "utf8");
  const lines = text.split("\n").filter((line) => line !== "");
  for (const line of lines)
    assert.deepEqual(validateProgressLine(line), [], line);
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Drops the clock and run name, which vary, so event bodies can be compared. */
function bodies(path: string): Record<string, unknown>[] {
  return events(path).map(({ v, ts, run, ...rest }) => {
    assert.equal(v, 1);
    assert.match(String(ts), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    assert.equal(run, "observe");
    return rest;
  });
}

const lookup = () => "unused-executable";

interface Run {
  code: number;
  stdout: Buffer;
  stderr: Buffer;
}

async function observe(
  box: Sandbox,
  args: string[],
  transport: Transport,
): Promise<Run> {
  const got = io(box.root);
  const code = await runObserve(args, got, {
    lookup,
    transport,
    now: clock(),
  });
  return { code, stdout: got.stdoutBytes, stderr: got.stderrBytes };
}

function laneEvents(path: string): string[] {
  return events(path)
    .map((e) => String(e.event))
    .filter((name) => name.startsWith("lane."));
}

// oracle: TestObserveActualProcessSequence (in-process transport)
test(
  "a watched run emits run.start, one lane pair, and run.end",
  limit,
  async () => {
    const { box, fixture } = fixtureBox();
    const progress = join(box.root, "p.jsonl");
    const got = io(box.root);
    const code = await runObserve(
      argv(box, fixture, "o", "--progress", progress),
      got,
      { lookup, transport: adapter("ok").transport, now: clock() },
    );
    assert.equal(code, 0, got.stderrText);
    assert.equal(
      got.stdoutText,
      "codex: observed evidence complete (quality requires review)\n",
    );
    assert.deepEqual(bodies(progress), [
      {
        event: "run.start",
        skill: "x",
        scenarios: ["happy"],
        configurations: ["with_skill"],
        lanes: [{ lane: "codex", model: "m" }],
      },
      {
        event: "lane.start",
        scenario: "happy",
        configuration: "with_skill",
        lane: "codex",
        model: "m",
      },
      {
        event: "lane.end",
        scenario: "happy",
        configuration: "with_skill",
        lane: "codex",
        model: "m",
        outcome: "ok",
        durationMs: 5,
      },
      { event: "run.end", outcome: "ok", durationMs: 15, exit: 0 },
    ]);
  },
);

// oracle: TestObserveRegradesOnceAfterCitationSlip (in-process transport)
test("negative: a regrade stays inside its lane", limit, async () => {
  const { box, fixture } = fixtureBox();
  const progress = join(box.root, "p.jsonl");
  const provider = adapter("bad-quote-once");
  const got = await observe(
    box,
    argv(box, fixture, "o", "--progress", progress),
    provider.transport,
  );
  assert.equal(got.code, 0, got.stderr.toString());
  // Two subject turns, the refused grade, and the second grade.
  assert.equal(provider.calls(), 4);
  const lanes = laneEvents(progress);
  const pairs = lanes.filter((name) => name === "lane.start").length;
  assert.equal(pairs, 1, `expected 1 lane pair, got ${pairs}`);
  assert.deepEqual(lanes, ["lane.start", "lane.end"]);
  const end = events(progress).find((e) => e.event === "lane.end");
  assert.equal(end?.outcome, "ok");
});

test(
  "a failing provider ends its lane with the failure class and exit 1",
  limit,
  async () => {
    const { box, fixture } = fixtureBox();
    const progress = join(box.root, "p.jsonl");
    const got = await observe(
      box,
      argv(box, fixture, "o", "--progress", progress),
      adapter("subject-exit").transport,
    );
    assert.equal(got.code, 1);
    const all = bodies(progress);
    assert.deepEqual(all[2], {
      event: "lane.end",
      scenario: "happy",
      configuration: "with_skill",
      lane: "codex",
      model: "m",
      outcome: "process",
      durationMs: 5,
      failureKind: "process",
    });
    assert.deepEqual(all[3], {
      event: "run.end",
      outcome: "process",
      durationMs: 15,
      failureKind: "process",
      exit: 1,
    });
  },
);

test("a refused grader card reads as a scorecard failure", limit, async () => {
  const { box, fixture } = fixtureBox();
  const progress = join(box.root, "p.jsonl");
  const got = await observe(
    box,
    argv(box, fixture, "o", "--progress", progress),
    adapter("bad-card").transport,
  );
  assert.equal(got.code, 1);
  const end = events(progress).find((e) => e.event === "lane.end");
  assert.equal(end?.outcome, "grader");
  assert.equal(end?.failureKind, "scorecard");
});

test("a failure the provider reports keeps its own class", limit, async () => {
  const { box, fixture } = fixtureBox();
  const progress = join(box.root, "p.jsonl");
  const got = await observe(
    box,
    argv(box, fixture, "o", "--progress", progress),
    adapter("ok", (call) =>
      call === 0
        ? {
            failure: "timeout",
            resolvedModel: "resolved-m",
            errors: [new Error("context deadline exceeded")],
          }
        : undefined,
    ).transport,
  );
  assert.equal(got.code, 1);
  const end = events(progress).find((e) => e.event === "lane.end");
  assert.equal(end?.outcome, "timeout");
  assert.equal(end?.failureKind, "timeout");
  assert.equal(end?.resolvedModel, "resolved-m");
});

test(
  "a lane that ends with the signal aborted is cancelled",
  limit,
  async () => {
    const { box, fixture } = fixtureBox();
    const progress = join(box.root, "p.jsonl");
    const controller = new AbortController();
    const got = io(box.root);
    (got as { signal: AbortSignal }).signal = controller.signal;
    const inner = adapter("ok", () => {
      controller.abort();
      return {
        cancelled: true,
        errors: [new Error("context canceled")],
      };
    }).transport;
    const code = await runObserve(
      argv(box, fixture, "o", "--progress", progress),
      got,
      { lookup, transport: inner, now: clock() },
    );
    assert.equal(code, 1);
    const end = events(progress).find((e) => e.event === "lane.end");
    assert.equal(end?.outcome, "process");
    assert.equal(end?.failureKind, "cancelled");
  },
);

test(
  "negative: a missing --case exits 2 and creates no progress file",
  limit,
  async () => {
    const { box, fixture } = fixtureBox();
    const progress = join(box.root, "p.jsonl");
    const provider = adapter("ok");
    const all = argv(box, fixture, "o", "--progress", progress);
    const got = await observe(
      box,
      [...all.slice(0, 2), ...all.slice(4)],
      provider.transport,
    );
    assert.equal(got.code, 2);
    assert.equal(
      got.stderr.toString(),
      "evals observe: require --packet, --case, --output, valid configuration and positive timeout\n",
    );
    assert.ok(!existsSync(progress));
    assert.equal(provider.calls(), 0);
  },
);

test(
  "negative: a setup refusal after parsing creates no progress file",
  limit,
  async () => {
    const { box, fixture } = fixtureBox();
    const progress = join(box.root, "p.jsonl");
    const all = argv(box, fixture, "o", "--progress", progress);
    all[3] = join(box.root, "missing-case.json");
    const got = await observe(box, all, adapter("ok").transport);
    assert.equal(got.code, 2);
    assert.ok(!existsSync(progress));
    assert.ok(!existsSync(join(box.root, "o")));
  },
);

/** Every retained file under `dir` with its bytes. */
function snapshot(dir: string): Map<string, string> {
  return new Map(
    listing(dir).map((name) => [
      name,
      readFileSync(join(dir, ...name.split("/"))).toString("base64"),
    ]),
  );
}

for (const mode of ["ok", "subject-exit"]) {
  test(
    `the run with --progress equals the run without it (${mode})`,
    limit,
    async () => {
      const { box, fixture } = fixtureBox();
      const plain = await observe(
        box,
        argv(box, fixture, "o"),
        adapter(mode).transport,
      );
      renameSync(join(box.root, "o"), join(box.root, "o.noflag"));
      const progress = join(box.root, "p.jsonl");
      const watched = await observe(
        box,
        argv(box, fixture, "o", "--progress", progress),
        adapter(mode).transport,
      );
      assert.equal(watched.code, plain.code);
      assert.equal(watched.stdout.toString(), plain.stdout.toString());
      assert.equal(watched.stderr.toString(), plain.stderr.toString());
      assert.deepEqual(
        snapshot(join(box.root, "o")),
        snapshot(join(box.root, "o.noflag")),
      );
      assert.ok(statSync(progress).size > 0);
      if (mode === "subject-exit")
        assert.ok(
          watched.stderr.toString().includes(join(box.root, "o")),
          "the failure text names the output path",
        );
    },
  );
}

test(
  "negative: a progress target that cannot be opened adds one stderr line only",
  limit,
  async () => {
    const { box, fixture } = fixtureBox();
    const plain = await observe(
      box,
      argv(box, fixture, "o"),
      adapter("ok").transport,
    );
    renameSync(join(box.root, "o"), join(box.root, "o.noflag"));
    const directory = join(box.root, "progress-dir");
    mkdirSync(directory);
    const watched = await observe(
      box,
      argv(box, fixture, "o", "--progress", directory),
      adapter("ok").transport,
    );
    assert.equal(watched.code, plain.code);
    assert.equal(watched.stdout.toString(), plain.stdout.toString());
    const lines = watched.stderr.toString().split("\n");
    const reports = lines.filter((line) => line.startsWith(progressPrefix));
    assert.equal(reports.length, 1, watched.stderr.toString());
    assert.equal(
      lines.filter((line) => !line.startsWith(progressPrefix)).join("\n"),
      plain.stderr.toString(),
    );
    assert.deepEqual(
      snapshot(join(box.root, "o")),
      snapshot(join(box.root, "o.noflag")),
    );
  },
);

/** An `openProgress` that records every call the verb makes on its sink. */
function watchSink(): { open: typeof openProgress; log: string[] } {
  const log: string[] = [];
  const open: typeof openProgress = (target, context, fsOps) => {
    const real = openProgress(target, context, fsOps);
    return {
      emit(event) {
        log.push(`emit ${event.event}`);
        real.emit(event);
      },
      close() {
        log.push("close");
        real.close();
      },
    };
  };
  return { open, log };
}

test("the sink is closed once, after run.end", limit, async () => {
  const { box, fixture } = fixtureBox();
  const progress = join(box.root, "p.jsonl");
  const watch = watchSink();
  const got = io(box.root);
  const code = await runObserve(
    argv(box, fixture, "o", "--progress", progress),
    got,
    {
      lookup,
      transport: adapter("ok").transport,
      now: clock(),
      openProgress: watch.open,
    },
  );
  assert.equal(code, 0, got.stderrText);
  assert.deepEqual(watch.log, [
    "emit run.start",
    "emit lane.start",
    "emit lane.end",
    "emit run.end",
    "close",
  ]);
});

test(
  "negative: a rejection inside the loop ends the stream as process with exit 2",
  limit,
  async () => {
    const { box, fixture } = fixtureBox();
    const progress = join(box.root, "p.jsonl");
    const watch = watchSink();
    const got = io(box.root);
    const real = clock();
    let readings = 0;
    // The third reading is the lane's own start; the loop fails there.
    const now = () => {
      if (readings++ === 1) throw new Error("clock failed");
      return real();
    };
    const code = await runObserve(
      argv(box, fixture, "o", "--progress", progress),
      got,
      {
        lookup,
        transport: adapter("ok").transport,
        now,
        openProgress: watch.open,
      },
    );
    assert.equal(code, 2);
    assert.equal(got.stderrText, "evals observe: clock failed\n");
    const all = bodies(progress);
    assert.equal(all.length, 2);
    assert.deepEqual(Object.keys(all[1]!), [
      "event",
      "outcome",
      "durationMs",
      "failureKind",
      "exit",
    ]);
    assert.equal(all[1]!.event, "run.end");
    assert.equal(all[1]!.outcome, "process");
    assert.equal(all[1]!.failureKind, "process");
    assert.equal(all[1]!.exit, 2);
    assert.deepEqual(watch.log, ["emit run.start", "emit run.end", "close"]);
  },
);

/** The one `lane.end` of a run whose second call is overridden. */
async function failedLane(
  override: (call: number) => Partial<ProviderResult> | undefined,
  signal?: AbortSignal,
): Promise<Record<string, unknown> | undefined> {
  const { box, fixture } = fixtureBox();
  const progress = join(box.root, "p.jsonl");
  const got = io(box.root);
  if (signal !== undefined) (got as { signal: AbortSignal }).signal = signal;
  const code = await runObserve(
    argv(box, fixture, "o", "--progress", progress),
    got,
    { lookup, transport: adapter("ok", override).transport, now: clock() },
  );
  assert.equal(code, 1, got.stderrText);
  return events(progress).find((e) => e.event === "lane.end");
}

test(
  "negative: an aborted signal alone makes the lane cancelled",
  limit,
  async () => {
    const controller = new AbortController();
    const end = await failedLane(() => {
      controller.abort();
      return {
        failure: "process",
        cancelled: false,
        errors: [new Error("provider failed")],
      };
    }, controller.signal);
    assert.equal(end?.failureKind, "cancelled");
  },
);

test(
  "negative: a cancelled result alone makes the lane cancelled",
  limit,
  async () => {
    const end = await failedLane(() => ({
      failure: "process",
      cancelled: true,
      errors: [new Error("provider failed")],
    }));
    assert.equal(end?.failureKind, "cancelled");
  },
);

test(
  "negative: a failure after exactly the subject turns is a process failure",
  limit,
  async () => {
    // The case has two subject turns; the second one fails with no class.
    const end = await failedLane((call) =>
      call === 1 ? { errors: [new Error("provider failed")] } : undefined,
    );
    assert.equal(end?.outcome, "process");
    assert.equal(end?.failureKind, "process");
  },
);

test(
  "negative: a transport that rejects does not borrow an earlier stage's model",
  limit,
  async () => {
    const { box, fixture } = fixtureBox();
    const progress = join(box.root, "p.jsonl");
    const inner = adapter("ok", () => ({
      resolvedModel: "resolved-m",
    })).transport;
    let calls = 0;
    const transport: Transport = async (request) => {
      // The third call is the grader.
      if (calls++ === 2) {
        closeSync(request.stdout.fd);
        closeSync(request.stderr.fd);
        throw new Error("transport down");
      }
      return inner(request);
    };
    const got = await observe(
      box,
      argv(box, fixture, "o", "--progress", progress),
      transport,
    );
    assert.equal(got.code, 1);
    assert.equal(calls, 3);
    const end = events(progress).find((e) => e.event === "lane.end");
    assert.equal(end?.outcome, "grader");
    assert.equal("resolvedModel" in end!, false);
  },
);

test(
  "negative: a stream file inside --output is not opened and the evidence is unchanged",
  limit,
  async () => {
    const { box, fixture } = fixtureBox();
    const plain = await observe(
      box,
      argv(box, fixture, "o"),
      adapter("ok").transport,
    );
    renameSync(join(box.root, "o"), join(box.root, "o.noflag"));
    // An evidence file the verb has already written when the stream opens.
    const inside = join(box.root, "o", "observation.case.json");
    const watched = await observe(
      box,
      argv(box, fixture, "o", "--progress", inside),
      adapter("ok").transport,
    );
    assert.deepEqual(
      snapshot(join(box.root, "o")),
      snapshot(join(box.root, "o.noflag")),
    );
    assert.equal(watched.code, plain.code);
    assert.equal(watched.stdout.toString(), plain.stdout.toString());
    assert.equal(
      watched.stderr.toString(),
      "evals observe: progress: file is one of the run's directories, inside one, or above one\n" +
        plain.stderr.toString(),
    );
  },
);

test(
  "negative: a stream file inside --packet is not opened and the packet is unchanged",
  limit,
  async () => {
    const { box, fixture } = fixtureBox();
    // Each launch stages a copy of the inputs read before the stream opens,
    // so the packet a launch sees cannot change; the packet itself must not.
    const watching = () => {
      const seen: string[][] = [];
      const inner = adapter("ok").transport;
      const transport: Transport = (request) => {
        seen.push(listing(request.packetDir));
        return inner(request);
      };
      return { seen, transport };
    };
    const first = watching();
    const plain = await observe(box, argv(box, fixture, "o"), first.transport);
    renameSync(join(box.root, "o"), join(box.root, "o.noflag"));
    const second = watching();
    const watched = await observe(
      box,
      argv(box, fixture, "o", "--progress", join(fixture.packet, "p.jsonl")),
      second.transport,
    );
    assert.ok(first.seen.length > 0);
    assert.deepEqual(second.seen, first.seen);
    assert.equal(existsSync(join(fixture.packet, "p.jsonl")), false);
    assert.deepEqual(
      snapshot(join(box.root, "o")),
      snapshot(join(box.root, "o.noflag")),
    );
    assert.equal(watched.code, plain.code);
    assert.equal(watched.stdout.toString(), plain.stdout.toString());
    assert.equal(
      watched.stderr.toString(),
      "evals observe: progress: file is one of the run's directories, inside one, or above one\n" +
        plain.stderr.toString(),
    );
  },
);

interface Script {
  /** The bytes call `call` writes to stdout in place of the responder's answer. */
  stdout?: (call: number, text: string) => Buffer | undefined;
  /** Writes into the staged tree of call `call` before its capture runs. */
  stage?: (call: number, dir: string) => void;
}

/**
 * The `ok` responder behind a transport that can replace a call's stdout and
 * write into its staged tree, and that runs the capture the stage installed
 * once the call is done, as the provider run does after the provider exits.
 */
function scripted(script: Script): Adapter {
  const responderDir = mkdtempSync(
    join(tmpdir(), "agentics-observe-progress-"),
  );
  cleanups.push(() => rmSync(responderDir, { recursive: true, force: true }));
  let calls = 0;
  const transport: Transport = async (request: ProviderRequest) => {
    const index = calls++;
    const answer = respond({
      lane: request.lane,
      argv: [],
      cwd: request.packetDir,
      cwdFiles: listing(request.packetDir),
      stdin: readFileSync(request.promptFile, "utf8"),
      env: {
        AGENTICS_EVAL_SHIM_MODE: "ok",
        AGENTICS_EVAL_RESPONDER_DIR: responderDir,
      },
      pid: process.pid,
      callIndex: index,
    });
    const text = answer.text!;
    try {
      writeSync(
        request.stdout.fd,
        script.stdout?.(index, text) ??
          encodeVendorOutput(request.lane, text, []),
      );
    } finally {
      closeSync(request.stdout.fd);
      closeSync(request.stderr.fd);
    }
    script.stage?.(index, request.packetDir);
    const errors: Error[] = [];
    try {
      await request.postExecution?.(request.packetDir);
    } catch (error) {
      errors.push(error as Error);
    }
    return {
      stdoutPath: request.stdout.path,
      stderrPath: request.stderr.path,
      exitCode: 0,
      cancelled: false,
      durationMs: 1,
      redactions: [],
      errors,
    };
  };
  return { transport, calls: () => calls };
}

/** Writes `data` at the slash-separated `rel` under `dir`. */
function put(dir: string, rel: string, data: string | Buffer): void {
  const path = join(dir, ...rel.split("/"));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

type Card = {
  configuration: string;
  assertions: { passed: boolean; evidence: { quote: string } }[];
  claims: unknown[];
};

function readCard(output: string): Card {
  return JSON.parse(
    readFileSync(join(output, "codex.scorecard.json"), "utf8"),
  ) as Card;
}

// oracle: TestObservationCardRejectsToolTextAsAssistantQuote
// oracle: TestObserveRefusesCardAfterSecondGraderSlip
// oracle: TestObserveFailuresNeverPublishCard (citation)
test(
  "negative: a quote of a recorded command is absent from the answer, and a second refusal publishes no card",
  limit,
  async () => {
    // Turn 1 records a command and its output beside the assistant answer.
    const command =
      '{"type":"item.completed","item":{"id":"cmd-1","type":"command_execution","command":"Get-Content synthetic.txt","aggregated_output":"TOOL_ONLY_RESULT","exit_code":0,"status":"completed"}}\n';
    for (const [where, edit] of [
      [
        'observation assertion "A1"',
        (card: Card) => {
          card.assertions[0]!.evidence.quote = "Get-Content synthetic.txt";
        },
      ],
      [
        "observation claim 1",
        (card: Card) => {
          card.claims = [
            {
              text: "An action",
              verified: true,
              evidence: {
                turn: 1,
                quote: "TOOL_ONLY_RESULT",
                reason: "Assistant report with separately recorded action",
                actions: [{ turn: 1, event: 1 }],
              },
            },
          ];
        },
      ],
    ] as const) {
      const { box, fixture } = fixtureBox();
      const provider = scripted({
        stdout: (call, text) => {
          if (call === 0)
            return Buffer.concat([
              Buffer.from(command),
              encodeVendorOutput("codex", text, []),
            ]);
          if (call < 2) return undefined;
          const card = JSON.parse(text) as Card;
          edit(card);
          return encodeVendorOutput("codex", JSON.stringify(card), []);
        },
      });
      const got = await observe(
        box,
        argv(box, fixture, "o"),
        provider.transport,
      );
      const refusal = `${where}: observation citation quote absent from assistant output`;
      assert.equal(got.code, 1, got.stderr.toString());
      assert.equal(provider.calls(), 4, where);
      assert.equal(
        got.stderr.toString(),
        `evals observe: warning: codex: grader card refused, re-grading once on the same transcript: ${refusal}\n` +
          `codex: ${refusal}\n`,
      );
      assert.equal(got.stdout.toString(), "");
      const output = join(box.root, "o");
      assert.equal(existsSync(join(output, "codex.scorecard.json")), false);
      assert.equal(
        readFileSync(join(output, "codex.observation-failure.txt"), "utf8"),
        refusal + "\n",
      );
    }
  },
);

// oracle: TestObserveControlConfigurations
test(
  "each control configuration is observed and recorded on its card",
  limit,
  async () => {
    for (const configuration of ["old_skill", "without_skill"]) {
      const { box, fixture } = fixtureBox();
      const got = await observe(
        box,
        argv(box, fixture, "o", "--configuration", configuration),
        adapter("ok").transport,
      );
      assert.equal(got.code, 0, got.stderr.toString());
      assert.equal(readCard(join(box.root, "o")).configuration, configuration);
    }
  },
);

// oracle: TestObserveRecordsRedactionCounts
// oracle: TestObservationTurnOmitsEmptyRedactions
test(
  "the transcript records each turn's redaction counts and leaves out an empty list",
  limit,
  async () => {
    const { box, fixture } = fixtureBox();
    const counts = [{ name: "OPENAI_API_KEY", count: 2 }];
    const got = await observe(
      box,
      argv(box, fixture, "o"),
      adapter("ok", (call) => (call === 0 ? { redactions: counts } : undefined))
        .transport,
    );
    // The card is accepted against the transcript that carries the counts.
    assert.equal(got.code, 0, got.stderr.toString());
    const transcript = JSON.parse(
      readFileSync(join(box.root, "o", "codex.transcript.json"), "utf8"),
    ) as { turns: Record<string, unknown>[] };
    assert.deepEqual(transcript.turns[0]!.redactions, counts);
    assert.equal("redactions" in transcript.turns[1]!, false);
  },
);

/** The fixture's version-2 case with a second declared output on turn 1. */
function twoOutputs(box: Sandbox, fixture: ObserveFixture): string {
  box.write("packet/fixtures/second.txt", "COMPLETE SECOND FILE");
  const c = JSON.parse(readFileSync(fixture.caseV2, "utf8")) as {
    files: string[];
    artifacts: unknown[];
  };
  c.files.push("fixtures/second.txt");
  c.artifacts.push({
    turn: 1,
    source: "fixtures/second.txt",
    path: "outputs/second.txt",
    assertion_id: "A1",
  });
  const path = join(box.root, "case-two.json");
  writeFileSync(path, JSON.stringify(c));
  return path;
}

/** The fixture arguments with `caseFile` as the case. */
function caseArgv(
  box: Sandbox,
  fixture: ObserveFixture,
  caseFile: string,
): string[] {
  const all = argv(box, fixture, "o");
  all[3] = caseFile;
  return all;
}

// oracle: TestObservePreservesActualArtifact
// oracle: TestObserveArtifactMultipleFilesAndAlias (multi)
test(
  "a version-2 run retains each declared output byte for byte and passes its assertion",
  limit,
  async () => {
    const { box, fixture } = fixtureBox();
    const provider = scripted({
      stage: (call, dir) => {
        if (call !== 0) return;
        put(
          dir,
          "outputs/baseline.txt",
          readFileSync(join(dir, "fixtures", "original.txt")),
        );
        put(dir, "outputs/second.txt", "COMPLETE SECOND FILE");
      },
    });
    const got = await observe(
      box,
      caseArgv(box, fixture, twoOutputs(box, fixture)),
      provider.transport,
    );
    assert.equal(got.code, 0, got.stderr.toString());
    const output = join(box.root, "o");
    assert.equal(
      readFileSync(join(output, "codex.turn-001.artifact-001.bin"), "utf8"),
      "EXACT baseline\r\nα\n",
    );
    assert.equal(
      readFileSync(join(output, "codex.turn-001.artifact-002.bin"), "utf8"),
      "COMPLETE SECOND FILE",
    );
    assert.equal(readCard(output).assertions[0]!.passed, true);
    assert.ok(
      readFileSync(join(output, "codex.prompt.txt"), "utf8").includes(
        "outputs/baseline.txt",
      ),
      "the grader lacks the capture metadata",
    );
  },
);

// oracle: TestObserveArtifactFailuresAndTampering (wrong, missing, mutated input, directory)
test(
  "negative: a wrong or missing output fails its assertion, and a changed input or unreadable output stops the run",
  limit,
  async () => {
    for (const [mode, write, refusal] of [
      [
        "wrong",
        (dir: string) => put(dir, "outputs/baseline.txt", "WRONG"),
        undefined,
      ],
      ["missing", () => {}, undefined],
      [
        "mutated input",
        (dir: string) => {
          put(dir, "outputs/baseline.txt", "EXACT baseline\r\nα\n");
          put(dir, "fixtures/original.txt", "CHANGED");
        },
        "observation artifact staged input changed: fixtures/original.txt",
      ],
      [
        "directory",
        (dir: string) => {
          mkdirSync(join(dir, "outputs", "baseline.txt"), { recursive: true });
        },
        "observation artifact capture outputs/baseline.txt: ",
      ],
    ] as const) {
      const { box, fixture } = fixtureBox();
      const provider = scripted({
        stage: (call, dir) => {
          if (call === 0) write(dir);
        },
      });
      const got = await observe(
        box,
        caseArgv(box, fixture, fixture.caseV2),
        provider.transport,
      );
      const output = join(box.root, "o");
      if (refusal === undefined) {
        assert.equal(got.code, 0, `${mode}: ${got.stderr.toString()}`);
        assert.equal(readCard(output).assertions[0]!.passed, false, mode);
        continue;
      }
      assert.equal(got.code, 1, mode);
      assert.ok(
        got.stderr.toString().startsWith(`codex: subject turn 1: ${refusal}`),
        `${mode}: ${got.stderr.toString()}`,
      );
      // The run stops before the grader.
      assert.equal(existsSync(join(output, "codex.prompt.txt")), false, mode);
      assert.equal(
        existsSync(join(output, "codex.scorecard.json")),
        false,
        mode,
      );
    }
  },
);

/** A 5 ms clock whose reading at `index` throws `clock failed`. */
function failingClock(index: number): () => number {
  const real = clock();
  let readings = 0;
  return () => {
    if (readings++ === index) throw new Error("clock failed");
    return real();
  };
}

test(
  "a clock that fails at the run's first reading leaves the sink unclosed and exits 2",
  limit,
  async () => {
    const { box, fixture } = fixtureBox();
    const progress = join(box.root, "p.jsonl");
    const watch = watchSink();
    const got = io(box.root);
    const code = await runObserve(
      argv(box, fixture, "o", "--progress", progress),
      got,
      {
        lookup,
        transport: adapter("ok").transport,
        now: failingClock(0),
        openProgress: watch.open,
      },
    );
    assert.equal(code, 2);
    assert.equal(got.stderrText, "evals observe: clock failed\n");
    assert.deepEqual(watch.log, []);
  },
);

test(
  "a clock that fails at the run's last reading emits no run.end and exits 2",
  limit,
  async () => {
    const { box, fixture } = fixtureBox();
    const progress = join(box.root, "p.jsonl");
    const watch = watchSink();
    const got = io(box.root);
    // Readings: run start, lane start, lane end, run end; one runner.
    const code = await runObserve(
      argv(box, fixture, "o", "--progress", progress),
      got,
      {
        lookup,
        transport: adapter("ok").transport,
        now: failingClock(3),
        openProgress: watch.open,
      },
    );
    assert.equal(code, 2);
    assert.equal(got.stderrText, "evals observe: clock failed\n");
    assert.deepEqual(watch.log, [
      "emit run.start",
      "emit lane.start",
      "emit lane.end",
    ]);
  },
);

/** An `openProgress` whose sink records each call, then throws. */
function brokenSink(): { open: typeof openProgress; log: string[] } {
  const log: string[] = [];
  const open: typeof openProgress = () => ({
    emit(event) {
      log.push(`emit ${event.event}`);
      throw new Error("emit failed");
    },
    close() {
      log.push("close");
      throw new Error("close failed");
    },
  });
  return { open, log };
}

test(
  "a sink whose emit and close throw changes no exit code or output",
  limit,
  async () => {
    for (const [mode, exit] of [
      ["ok", 0],
      ["subject-exit", 1],
    ] as const) {
      const { box, fixture } = fixtureBox();
      const plainIo = io(box.root);
      const plainCode = await runObserve(
        argv(box, fixture, "o.noflag"),
        plainIo,
        { lookup, transport: adapter(mode).transport, now: clock() },
      );
      const broken = brokenSink();
      const got = io(box.root);
      const code = await runObserve(
        argv(box, fixture, "o", "--progress", join(box.root, "p.jsonl")),
        got,
        {
          lookup,
          transport: adapter(mode).transport,
          now: clock(),
          openProgress: broken.open,
        },
      );
      assert.equal(plainCode, exit, mode);
      assert.equal(code, plainCode, mode);
      assert.equal(got.stdoutText, plainIo.stdoutText, mode);
      // A failing lane's text names its own output path.
      assert.equal(
        got.stderrText,
        plainIo.stderrText.replaceAll(
          join(box.root, "o.noflag"),
          join(box.root, "o"),
        ),
        mode,
      );
      assert.deepEqual(
        broken.log,
        [
          "emit run.start",
          "emit lane.start",
          "emit lane.end",
          "emit run.end",
          "close",
        ],
        mode,
      );
    }
  },
);
