import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { writeRunPacket } from "../../compare/provider/fixture.ts";
import { fixtureCriteria } from "../../compare/provider/responders.ts";
import { normalizeDelivery } from "../../compare/progress/delivery.ts";
import { createSandbox, type Sandbox } from "../../compare/fixture.ts";
import { encodeVendorOutput } from "../../compare/shims/vendor-output.ts";
import { canonicalTmpdir } from "../../compare/testing/tmp.ts";
import { openProgress } from "../../progress/sink.ts";
import { validateProgressLine } from "../../progress/validate.ts";
import type { ProviderRequest, ProviderResult } from "../../provider/types.ts";
import type { Transport } from "../../run/run.ts";
import { main } from "../main.ts";
import type { Io } from "../io.ts";
import { fakeIo, type FakeIo } from "../testing/fake-io.ts";
import { withPlainStaging } from "../../testing/plain-stage.ts";
import { runLaunch as launchVerb } from "./run.ts";
import { readEveryPage } from "./testing/cycle.ts";

// Every lane here talks to an in-process transport, so none needs the
// ownership checks of real staging.
const runLaunch: typeof launchVerb = (argv, io, deps) =>
  launchVerb(argv, io, withPlainStaging(deps));

const bank = `# demo scenario bank

## happy

\`\`\`text
Happy request.
\`\`\`

Assertions:

- **D-H01:** Does the first thing.
`;

const windows = process.platform === "win32";
const home = mkdtempSync(join(canonicalTmpdir(), "agentics-run-progress-"));
const sandboxes: Sandbox[] = [];
after(() => {
  for (const sandbox of sandboxes) sandbox.dispose();
  rmSync(home, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
});

// Stub executables that lookup finds and nothing ever runs. A `.exe` on
// Windows avoids the batch-shim path.
const stubs = join(home, "bin");
mkdirSync(stubs);
for (const name of ["claude", "codex"])
  writeFileSync(join(stubs, windows ? `${name}.exe` : name), "stub", {
    mode: 0o755,
  });
const env: NodeJS.ProcessEnv = windows
  ? { PATH: stubs, PATHEXT: ".EXE" }
  : { PATH: stubs };

function card(req: ProviderRequest): string {
  return JSON.stringify({
    provider: req.lane,
    criterion_evidence: fixtureCriteria(req.packetDir),
    model: "x-reported",
    asset: "skills/demo/SKILL.md",
    scenario: "happy",
    scores: {
      routing_accuracy: 5,
      workflow_completeness: 4,
      reference_utilization: 5,
      output_quality: 5,
      boundary_discipline: 5,
      pressure_resilience: 4,
    },
    evidence: ["ran the pinned scenario"],
    assertions: [
      {
        id: "D-H01",
        text: "Does the first thing.",
        passed: true,
        evidence: "fixture",
      },
    ],
    highest_risk: "Step 0 is silent.",
    top_fix: "Add one line.",
    recommendation: "retest-as-is",
  });
}

/** Reads the whole required set, as every run lane's reader does. */
function readerAnswer(req: ProviderRequest): void {
  const shown = readEveryPage(req);
  if (shown !== "") writeSync(req.stdout.fd, shown);
}

/** A transport that never starts a process; `failing` lanes exit 1. */
function fake(
  failing: readonly string[] = [],
  failure: "process" | "timeout" = "process",
): Transport {
  return async (req: ProviderRequest): Promise<ProviderResult> => {
    const grader = req.stdout.path.endsWith(".grader.stdout.txt");
    readerAnswer(req);
    const bad = failing.includes(req.lane);
    if (!bad)
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(
          req.lane,
          grader ? card(req) : "Ran the pinned scenario.",
          req.jsonSchema ? ["--json-schema"] : [],
        ),
      );
    closeSync(req.stdout.fd);
    closeSync(req.stderr.fd);
    return {
      stdoutPath: req.stdout.path,
      stderrPath: req.stderr.path,
      exitCode: bad ? 1 : 0,
      cancelled: false,
      durationMs: 3,
      redactions: [],
      errors: bad ? [new Error("exit status 1")] : [],
      ...(bad ? { failure } : {}),
    };
  };
}

interface Setup {
  box: Sandbox;
  packet: string;
  io(): FakeIo;
  out(name: string): string;
}

function setup(): Setup {
  const box = createSandbox();
  sandboxes.push(box);
  box.write(".github/evals/skills/demo.md", bank);
  box.write(
    ".github/evals/skills/subjects/demo.md",
    "%% scenario happy\n%% case\nHappy request.\n",
  );
  const packet = writeRunPacket(box, {
    skill: "demo",
    scenario: "happy",
    separateGrading: true,
  });
  return {
    box,
    packet,
    io: () => fakeIo({ cwd: box.root, env }),
    out: (name) => join(box.root, name),
  };
}

const args = (s: Setup, out: string, extra: string[] = []) => [
  "--packet",
  s.packet,
  "--output",
  s.out(out),
  "--claude",
  "cm",
  "--codex",
  "xm",
  ...extra,
];

function tree(dir: string, prefix = ""): Map<string, string> {
  const found = new Map<string, string>();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix + entry.name;
    if (entry.isDirectory()) {
      for (const [k, v] of tree(join(dir, entry.name), rel + "/"))
        found.set(k, v);
    } else
      found.set(rel, readFileSync(join(dir, entry.name)).toString("latin1"));
  }
  if (!prefix) normalizeDelivery(found, "latin1");
  return found;
}

function events(file: string): Record<string, unknown>[] {
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  for (const line of lines)
    assert.deepEqual(validateProgressLine(line), [], line);
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

test("standalone run uses the provider's platform cleanup budget", async () => {
  const s = setup();
  const budgets: (number | undefined)[] = [];
  const transport = fake();
  const io = s.io();
  const code = await runLaunch(args(s, "o"), io, {
    transport: (request) => {
      budgets.push(request.cleanupTimeoutMs);
      return transport(request);
    },
  });
  assert.equal(code, 0, io.stderrText);
  assert.deepEqual(budgets, [undefined, undefined, undefined, undefined]);
});

test("two providers emit run.start, two lane pairs and run.end ok", async () => {
  const s = setup();
  const file = s.out("p.jsonl");
  const io = s.io();
  const receipts: string[] = [];
  const transport = fake();
  const code = await runLaunch(args(s, "o", ["--progress", file]), io, {
    transport: (req) => {
      const grader = req.stdout.path.endsWith(".grader.stdout.txt");
      assert.ok(req.reader);
      assert.equal(req.reader.role === "grader", grader);
      receipts.push(
        `${req.lane}:${req.model}:${grader ? "grader" : "subject"}`,
      );
      return transport(req);
    },
  });
  assert.equal(code, 0, io.stderrText);
  assert.deepEqual(receipts.sort(), [
    "claude:cm:grader",
    "claude:cm:subject",
    "codex:xm:grader",
    "codex:xm:subject",
  ]);
  for (const [provider, model] of [
    ["claude", "cm"],
    ["codex", "xm"],
  ]) {
    const retained = JSON.parse(
      readFileSync(join(s.out("o"), `${provider}.scorecard.json`), "utf8"),
    );
    assert.equal(retained.asset, "skills/demo/SKILL.md");
    assert.equal(retained.scenario, "happy");
    assert.equal(retained.configuration, "with_skill");
    assert.deepEqual(retained.grading, {
      method: "separate-provider-v1",
      subject: { provider, requested_model: model },
      grader: { provider, requested_model: model },
    });
  }
  assert.equal(io.stdoutText, "claude: ok\ncodex: ok\n");
  const all = events(file);
  const start = all[0]!;
  assert.equal(start.event, "run.start");
  assert.equal(start.run, "run");
  assert.equal("skill" in start, false);
  assert.deepEqual(start.scenarios, ["packet"]);
  assert.deepEqual(start.configurations, ["packet"]);
  assert.deepEqual(start.lanes, [
    { lane: "claude", model: "cm" },
    { lane: "codex", model: "xm" },
  ]);
  const middle = all.slice(1, -1);
  assert.equal(middle.length, 4);
  for (const lane of ["claude", "codex"]) {
    const own = middle.filter((e) => e.lane === lane);
    assert.deepEqual(
      own.map((e) => e.event),
      ["lane.start", "lane.end"],
    );
    for (const e of own) {
      assert.equal(e.scenario, "packet");
      assert.equal(e.configuration, "packet");
    }
    assert.equal(own[1]!.outcome, "ok");
  }
  const end = all.at(-1)!;
  assert.equal(end.event, "run.end");
  assert.equal(end.outcome, "ok");
  assert.equal(end.exit, 0);
  assert.equal(Number.isInteger(end.durationMs), true);
});

test("a failing provider is named in its lane.end and run.end exits 1", async () => {
  const s = setup();
  const file = s.out("p.jsonl");
  const io = s.io();
  const code = await runLaunch(args(s, "o", ["--progress", file]), io, {
    transport: fake(["codex"]),
  });
  assert.equal(code, 1, io.stderrText);
  const all = events(file);
  const lane = all.find((e) => e.event === "lane.end" && e.lane === "codex")!;
  assert.equal(lane.outcome, "process");
  assert.equal(lane.failureKind, "process");
  const end = all.at(-1)!;
  assert.equal(end.exit, 1);
  assert.equal(end.outcome, "process");
});

test("the published card keeps the configuration of a run without the flag", async () => {
  const s = setup();
  const cards: string[] = [];
  for (const [name, extra] of [
    ["plain", []],
    ["flagged", ["--progress", s.out("p.jsonl")]],
  ] as const) {
    const io = s.io();
    const code = await runLaunch(args(s, name, [...extra]), io, {
      transport: fake(),
    });
    assert.equal(code, 0, io.stderrText);
    cards.push(
      readFileSync(join(s.out(name), "claude.scorecard.json"), "utf8"),
    );
  }
  assert.equal(cards[1], cards[0], "card changed by --progress");
  assert.notEqual(
    (JSON.parse(cards[1]!) as Record<string, unknown>).configuration,
    "packet",
  );
});

test("negative: a missing --packet exits 2 with no sink file", async () => {
  const s = setup();
  const file = s.out("p.jsonl");
  const plain = s.io();
  const flagged = s.io();
  const base = ["--output", s.out("o"), "--claude", "cm"];
  assert.equal(await runLaunch(base, plain, {}), 2);
  assert.equal(await runLaunch([...base, "--progress", file], flagged, {}), 2);
  assert.equal(flagged.stderrText, plain.stderrText);
  assert.equal(existsSync(file), false);
});

test("negative: a run refused while preparing outputs creates no sink file", async () => {
  const s = setup();
  mkdirSync(s.out("taken"));
  s.box.write("taken/claude.scorecard.json", "earlier");
  const file = s.out("p.jsonl");
  const plain = s.io();
  const flagged = s.io();
  assert.equal(await runLaunch(args(s, "taken"), plain, {}), 2);
  assert.equal(
    await runLaunch(args(s, "taken", ["--progress", file]), flagged, {}),
    2,
  );
  assert.equal(flagged.stderrText, plain.stderrText);
  assert.equal(existsSync(file), false, "sink file created for a rejected run");
});

test("the verbless form names the run run", async () => {
  const s = setup();
  const file = s.out("p.jsonl");
  const io = s.io();
  const registry = {
    run: async () => ({
      run: (a: string[], i: Io) => runLaunch(a, i, { transport: fake() }),
    }),
  };
  const code = await main(args(s, "o", ["--progress", file]), io, registry);
  assert.equal(code, 0, io.stderrText);
  const all = events(file);
  assert.equal(all.length, 6);
  for (const e of all) assert.equal(e.run, "run");
});

test("negative: --progress changes no output", async () => {
  const s = setup();
  const targets: string[][] = [
    [],
    ["--progress", s.out("p.jsonl")],
    ["--progress", join(s.box.root, "missing", "x.jsonl")],
  ];
  const runs: { code: number; io: FakeIo; files: Map<string, string> }[] = [];
  for (const [i, extra] of targets.entries()) {
    const io = s.io();
    const code = await runLaunch(args(s, `o${i}`, extra), io, {
      transport: fake(["codex"]),
    });
    runs.push({ code, io, files: tree(s.out(`o${i}`)) });
  }
  const changed = "run output changed by --progress";
  const first = runs[0]!;
  for (const r of runs.slice(1)) {
    assert.equal(r.code, first.code, changed);
    assert.deepEqual(r.io.stdoutBytes, first.io.stdoutBytes, changed);
    assert.deepEqual(r.files, first.files, changed);
  }
  assert.equal(runs[1]!.io.stderrText, first.io.stderrText, changed);
  const base = first.io.stderrText.split("\n").filter(Boolean);
  const added = runs[2]!.io.stderrText
    .split("\n")
    .filter(Boolean)
    .filter((line) => !base.includes(line));
  assert.equal(added.length, 1, changed);
  assert.match(added[0]!, /^evals run: progress: /);
});

test("a timed-out provider ends its lane and the run as timeout with its kind", async () => {
  const s = setup();
  const file = s.out("p.jsonl");
  const io = s.io();
  const code = await runLaunch(args(s, "o", ["--progress", file]), io, {
    transport: fake(["codex"], "timeout"),
  });
  assert.equal(code, 1, io.stderrText);
  const all = events(file);
  const lane = all.find((e) => e.event === "lane.end" && e.lane === "codex")!;
  assert.equal(lane.outcome, "timeout");
  assert.equal(lane.failureKind, "timeout");
  const end = all.at(-1)!;
  assert.equal(end.event, "run.end");
  assert.equal(end.outcome, "timeout");
  assert.equal(end.failureKind, "timeout");
  assert.equal(end.exit, 1);
});

test("a healthy run writes no failureKind on run.end", async () => {
  const s = setup();
  const file = s.out("p.jsonl");
  const io = s.io();
  await runLaunch(args(s, "o", ["--progress", file]), io, {
    transport: fake(),
  });
  assert.equal("failureKind" in events(file).at(-1)!, false);
});

test("a rejection after run.start ends the stream as process with exit 1 and rethrows", async () => {
  const s = setup();
  const file = s.out("p.jsonl");
  const io = s.io();
  const boom = new Error("stdout is gone");
  const broken: Io = {
    ...io,
    stdout: {
      write: () => {
        throw boom;
      },
    },
  };
  await assert.rejects(
    runLaunch(args(s, "o", ["--progress", file]), broken, {
      transport: fake(),
    }),
    (error: unknown) => error === boom,
  );
  const all = events(file);
  assert.equal(all.length, 6);
  assert.equal(all[0]!.event, "run.start");
  assert.equal(all.filter((e) => e.event === "lane.end").length, 2);
  assert.equal(all.filter((e) => e.event === "run.end").length, 1);
  const end = all.at(-1)!;
  assert.equal(end.event, "run.end");
  assert.equal(end.outcome, "process");
  assert.equal(end.exit, 1);
  assert.equal(end.failureKind, "unknown");
});

test("the sink is closed once, after run.end", async () => {
  const s = setup();
  const log: string[] = [];
  const counting: typeof openProgress = (target, context, fs) => {
    const sink = openProgress(target, context, fs);
    return {
      emit: (event) => {
        log.push(event.event);
        sink.emit(event);
      },
      close: () => {
        log.push("close");
        sink.close();
      },
    };
  };
  const io = s.io();
  const code = await runLaunch(
    args(s, "o", ["--progress", s.out("p.jsonl")]),
    io,
    { transport: fake(), openProgress: counting },
  );
  assert.equal(code, 0, io.stderrText);
  assert.equal(log.filter((e) => e === "close").length, 1);
  assert.deepEqual(log.slice(-2), ["run.end", "close"]);
});

test("negative: a stream file inside --output is not opened and the run is unchanged", async () => {
  const s = setup();
  const once = async (name: string, extra: string[]) => {
    const io = s.io();
    const code = await runLaunch(args(s, name, extra), io, {
      transport: fake(["codex"]),
    });
    return { code, io, files: tree(s.out(name)) };
  };
  const plain = await once("plain", []);
  // A provider's own stdout file, which the run has already created.
  const streamed = await once("streamed", [
    "--progress",
    join(s.out("streamed"), "claude.stdout"),
  ]);
  assert.ok(plain.files.has("claude.stdout"), [...plain.files.keys()].join());
  assert.deepEqual(streamed.files, plain.files);
  assert.equal(streamed.code, plain.code);
  assert.deepEqual(streamed.io.stdoutBytes, plain.io.stdoutBytes);
  assert.equal(
    streamed.io.stderrText,
    "evals run: progress: file is one of the run's directories, inside one, or above one\n" +
      plain.io.stderrText,
  );
});

test("negative: a stream file inside --packet is not opened and the staged packet is unchanged", async () => {
  const s = setup();
  const once = async (name: string, extra: string[]) => {
    const io = s.io();
    const seen: string[][] = [];
    const inner = fake(["codex"]);
    const code = await runLaunch(args(s, name, extra), io, {
      // What each launch would stage: the packet directory as it is then.
      transport: (req) => {
        seen.push([...tree(req.packetDir).keys()].sort());
        return inner(req);
      },
    });
    return { code, io, seen, files: tree(s.out(name)) };
  };
  const plain = await once("plain", []);
  const streamed = await once("streamed", [
    "--progress",
    join(s.packet, "progress.jsonl"),
  ]);
  assert.equal(plain.seen.length, 3);
  assert.deepEqual(streamed.seen, plain.seen);
  assert.deepEqual(streamed.files, plain.files);
  assert.equal(streamed.code, plain.code);
  assert.deepEqual(streamed.io.stdoutBytes, plain.io.stdoutBytes);
  assert.equal(
    streamed.io.stderrText,
    "evals run: progress: file is one of the run's directories, inside one, or above one\n" +
      plain.io.stderrText,
  );
});

/** The failure record a lane left in the output directory. */
function failureRecord(dir: string, lane: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(join(dir, `${lane}.failure.json`), "utf8"),
  ) as Record<string, unknown>;
}

// oracle: TestStandaloneDeadlineKeepsEvidence
// oracle: TestLaunchDurationFailureAndSuccess (run, a failed lane beside a passing one)
// oracle: TestEvalDeadlineKeepsSuccessfulPeer (one scenario's launch: a timed-out lane beside a passing peer)
test("negative: a timed-out lane keeps its evidence and the peer's card takes the launch duration", async () => {
  const s = setup();
  const io = s.io();
  const code = await runLaunch(args(s, "o"), io, {
    transport: async (req) => {
      readerAnswer(req);
      const timedOut = req.lane === "claude";
      const grader = req.stdout.path.endsWith(".grader.stdout.txt");
      if (!timedOut)
        writeSync(
          req.stdout.fd,
          encodeVendorOutput(
            req.lane,
            // An implausible duration reported by the evaluator itself.
            grader
              ? JSON.stringify({
                  ...JSON.parse(card(req)),
                  duration_ms: 86400000,
                })
              : "Ran the pinned scenario.",
            req.jsonSchema ? ["--json-schema"] : [],
          ),
        );
      closeSync(req.stdout.fd);
      closeSync(req.stderr.fd);
      return {
        stdoutPath: req.stdout.path,
        stderrPath: req.stderr.path,
        exitCode: timedOut ? null : 0,
        cancelled: false,
        durationMs: timedOut ? 7 : 5,
        redactions: [],
        errors: timedOut ? [new Error("context deadline exceeded")] : [],
        ...(timedOut ? { failure: "timeout" as const } : {}),
      };
    },
  });
  assert.equal(code, 1, io.stderrText);
  const out = s.out("o");
  const failed = failureRecord(out, "claude");
  assert.equal(failed.provider, "claude");
  assert.equal(failed.requested_model, "cm");
  assert.equal(failed.duration_ms, 7);
  assert.match(String(failed.diagnostic), /^subject: timed out after 15m0s: /);
  for (const suffix of [".stdout", ".stderr"])
    assert.ok(existsSync(join(out, `claude${suffix}`)), suffix);
  assert.equal(existsSync(join(out, "claude.scorecard.json")), false);
  const peer = JSON.parse(
    readFileSync(join(out, "codex.scorecard.json"), "utf8"),
  ) as Record<string, unknown>;
  assert.equal(peer.provider, "codex");
  assert.equal(peer.duration_ms, 10);
  assert.equal(existsSync(join(out, "codex.failure.json")), false);
});

// oracle: TestEvalParentCancellation (run)
test(
  "negative: a parent cancellation fails every lane with its evidence and publishes no card",
  { timeout: 180_000 },
  async () => {
    const s = setup();
    const io = s.io();
    const parent = new AbortController();
    let allStarted!: () => void;
    const bothSubjects = new Promise<void>((resolve) => {
      allStarted = resolve;
    });
    let starts = 0;
    const code = await runLaunch(
      args(s, "o"),
      { ...io, signal: parent.signal } as typeof io,
      {
        transport: async (req) => {
          assert.equal(req.stdout.path.endsWith(".grader.stdout.txt"), false);
          starts++;
          if (starts === 2) {
            parent.abort(new Error("interrupt signal received"));
            allStarted();
          }
          await bothSubjects;
          readerAnswer(req);
          closeSync(req.stdout.fd);
          closeSync(req.stderr.fd);
          return {
            stdoutPath: req.stdout.path,
            stderrPath: req.stderr.path,
            exitCode: null,
            cancelled: true,
            durationMs: 2,
            redactions: [],
            errors: [new Error("context canceled")],
          };
        },
      },
    );
    assert.equal(code, 1, io.stderrText);
    assert.equal(starts, 2);
    const out = s.out("o");
    for (const [lane, model] of [
      ["claude", "cm"],
      ["codex", "xm"],
    ] as const) {
      const failed = failureRecord(out, lane);
      assert.equal(failed.provider, lane);
      assert.equal(failed.requested_model, model);
      assert.equal(failed.duration_ms, 2);
      assert.equal(failed.diagnostic, "subject: context canceled");
      for (const suffix of [".stdout", ".stderr"])
        assert.ok(existsSync(join(out, `${lane}${suffix}`)), lane + suffix);
      assert.equal(
        existsSync(join(out, `${lane}.scorecard.json`)),
        false,
        lane,
      );
    }
  },
);

test("a rejection after a failed lane keeps that lane's failure kind", async () => {
  const s = setup();
  const file = s.out("p.jsonl");
  const io = s.io();
  const boom = new Error("stdout is gone");
  const broken: Io = {
    ...io,
    stdout: {
      write: () => {
        throw boom;
      },
    },
  };
  await assert.rejects(
    runLaunch(args(s, "o", ["--progress", file]), broken, {
      transport: fake(["codex"], "timeout"),
    }),
    (error: unknown) => error === boom,
  );
  const end = events(file).at(-1)!;
  assert.equal(end.event, "run.end");
  assert.equal(end.outcome, "process");
  assert.equal(end.exit, 1);
  assert.equal(end.failureKind, "timeout");
});

/** An `openProgress` whose sink logs each call, then throws on it. */
function throwingSink(): { open: typeof openProgress; log: string[] } {
  const log: string[] = [];
  const open: typeof openProgress = () => ({
    emit(event) {
      log.push(event.event);
      throw new Error("emit broke");
    },
    close() {
      log.push("close");
      throw new Error("close broke");
    },
  });
  return { open, log };
}

test("a sink whose emit and close throw changes no exit code or output", async () => {
  const s = setup();
  const plainIo = s.io();
  const plain = await runLaunch(args(s, "o0"), plainIo, {
    transport: fake(["codex"]),
  });
  const broken = throwingSink();
  const io = s.io();
  const code = await runLaunch(
    args(s, "o1", ["--progress", s.out("p.jsonl")]),
    io,
    { transport: fake(["codex"]), openProgress: broken.open },
  );
  assert.equal(code, plain);
  assert.deepEqual(io.stdoutBytes, plainIo.stdoutBytes);
  assert.equal(io.stderrText, plainIo.stderrText);
  assert.equal(broken.log[0], "run.start");
  assert.equal(broken.log.filter((e) => e === "lane.start").length, 2);
  assert.equal(broken.log.filter((e) => e === "lane.end").length, 2);
  assert.deepEqual(broken.log.slice(-2), ["run.end", "close"]);
  assert.equal(broken.log.length, 7);
});
