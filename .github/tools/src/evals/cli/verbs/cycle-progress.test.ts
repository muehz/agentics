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
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  defaultScenarios,
  type Attempt,
  type Config,
  type Failure,
  type Outcome,
  type Status,
} from "../../cycle/config.ts";
import {
  createSandbox,
  tinyCheckout,
  type Sandbox,
} from "../../compare/fixture.ts";
import { providerFixture } from "../../compare/provider/fixture.ts";
import type { run as runEngine } from "../../cycle/run.ts";
import type { PreflightPlan } from "../../cycle/preflight.ts";
import { laneEnd, laneStart } from "../../progress/events.ts";
import { openProgress } from "../../progress/sink.ts";
import { validateProgressLine } from "../../progress/validate.ts";
import { decodeCycleRecord } from "../../runs/schema.ts";
import { type Selection, type Transport } from "../../run/run.ts";
import { launchWithPlainStaging as runLaunch } from "../../testing/plain-stage.ts";
import { ArgumentError, parseCycleFlags } from "../cycle-flags.ts";
import { cycleDependencies, cycleDirectories } from "../cycle-run.ts";
import { fakeIo } from "../testing/fake-io.ts";
import { readEveryPage, writeReaderPacket } from "./testing/cycle.ts";
import { runCycleVerb, type CycleVerbDependencies } from "./cycle.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const temps: string[] = [];
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agentics-cycle-progress-"));
  temps.push(dir);
  return dir;
}

const plan = (config: Config): PreflightPlan => ({
  config,
  runners: config.providers.map((p) => ({
    name: p.name,
    model: p.model,
    executable: `/bin/${p.name}`,
  })) as PreflightPlan["runners"],
});

/** A launch that reports each lane as the real one does, without a provider. */
const standIn: CycleVerbDependencies["cycle"] = {
  preflight: plan,
  launch: async (
    _signal,
    selections,
    _packet,
    _prompt,
    _timeout,
    _deps,
    lanes,
  ) => {
    for (const selection of selections) {
      closeSync(selection.stdout!.fd);
      closeSync(selection.stderr!.fd);
      // The reader files openOutputs reserved; no reader runs here.
      closeSync(selection.readerLog!.fd);
      closeSync(selection.mcpConfig!.fd);
      if (lanes === undefined) continue;
      const identity = {
        scenario: lanes.scenario,
        configuration: selection.configuration,
        lane: selection.name as "claude",
        model: selection.model,
      };
      lanes.emit(laneStart(identity));
      lanes.emit(laneEnd({ ...identity, outcome: "ok", durationMs: 1 }));
    }
    return selections.map((s) => ({
      name: s.name,
      err: null,
      warnings: null,
      durationMs: 0,
    })) as unknown as Awaited<ReturnType<typeof runLaunch>>;
  },
};

/** A transport whose provider exits cleanly with output that is no envelope. */
const failingTransport: Transport = async (req) => {
  assert.ok(
    req.reader && req.reader.role !== "grader",
    "malformed subject response reached the grader",
  );
  // The lane's reader read its whole required set.
  writeSync(req.stdout.fd, readEveryPage(req));
  writeSync(req.stdout.fd, Buffer.from("not an envelope"));
  closeSync(req.stdout.fd);
  closeSync(req.stderr.fd);
  return {
    stdoutPath: req.stdout.path,
    stderrPath: req.stderr.path,
    exitCode: 0,
    cancelled: false,
    durationMs: 3,
    redactions: [],
    errors: [],
  };
};

function progressPacket(packet: string, scenario: string): Uint8Array {
  const prompt = Buffer.concat([
    writeReaderPacket(packet),
    Buffer.from(
      `The asset must be exactly "skills/demo/SKILL.md".\nScenario heading: ${scenario}\n`,
    ),
  ]);
  const bank = `# Demo\n\n## ${scenario}\n\nTask.\n`;
  mkdirSync(join(packet, "_eval"), { recursive: true });
  writeFileSync(join(packet, "_eval/bank.md"), bank);
  writeFileSync(
    join(packet, "_eval/subject-input.md"),
    `%% scenario ${scenario}\n%% case\nTask.\n`,
  );
  writeFileSync(join(packet, ".github/evals/skills/demo.md"), bank);
  writeFileSync(join(packet, "_eval/rubric.md"), "# Rubric\n");
  writeFileSync(join(packet, "prompt.md"), prompt);
  return prompt;
}
/** The real lane reporter over the failing transport. */
const transportFailing: CycleVerbDependencies["cycle"] = {
  preflight: plan,
  launch: (signal, selections, packet, prompt, timeout, _deps, lanes) =>
    runLaunch(
      signal,
      selections,
      packet,
      prompt,
      timeout,
      { transport: failingTransport },
      lanes,
    ),
};

interface EngineOptions {
  status?: Status;
  /** Throws instead of returning. */
  reject?: Error;
  /** Skips the launches, as a preflight refusal does. */
  skipLaunch?: boolean;
}

/** Stands in for the cycle engine: preflight, then one launch per scenario and configuration. */
function engine(options: EngineOptions = {}): typeof runEngine {
  return async (signal, config, deps) => {
    if (options.reject) throw options.reject;
    const failures: Failure[] = [];
    if (!options.skipLaunch) {
      await deps.preflight!(config);
      const configurations = config.baselineSet
        ? [
            "with_skill",
            config.baseline === "none" ? "without_skill" : "old_skill",
          ]
        : ["with_skill"];
      for (const configuration of configurations)
        for (const scenario of defaultScenarios) {
          const resultsDir = join(config.outputDir, scenario, configuration);
          mkdirSync(resultsDir, { recursive: true });
          // Every cycle lane is a reader lane, so the prompt names its files.
          const packet = join(config.outputDir, "packets", scenario);
          const attempts: Attempt[] = await deps.launch!(signal, {
            config,
            configuration,
            scenario,
            packet,
            resultsDir,
            prompt: progressPacket(packet, scenario),
            inventory: null,
            captures: new Map(),
          });
          for (const a of attempts)
            if (a.err)
              failures.push({
                scenario,
                configuration,
                provider: a.provider,
                kind: a.kind,
                err: a.err,
              });
        }
    }
    const status =
      options.status ?? (failures.length > 0 ? "incomplete" : "complete");
    return {
      classification: {} as Outcome["classification"],
      status,
      err: null,
      diagnostics: null,
      report: null,
      failures: failures.length > 0 ? failures : null,
      record: null,
      comparison: "",
    } as Outcome;
  };
}

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
  out: string;
  lines: Record<string, unknown>[];
  raw: string[];
}

async function drive(
  extra: string[],
  deps: CycleVerbDependencies,
  progress = false,
): Promise<Ran> {
  const dir = tempDir();
  const out = join(dir, "out");
  const file = join(dir, "progress.jsonl");
  const got = fakeIo({ cwd: dir, env: {} });
  const argv = [
    "--skill",
    "handoff",
    "--repo",
    repoRoot,
    "--out",
    out,
    ...extra,
    ...(progress ? ["--progress", file] : []),
  ];
  const code = await runCycleVerb(argv, got, deps);
  const raw = existsSync(file)
    ? readFileSync(file, "utf8").split("\n").filter(Boolean)
    : [];
  return {
    code,
    stdout: got.stdoutText,
    stderr: got.stderrText,
    out,
    raw,
    lines: raw.map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

const events = (ran: Ran, name: string) =>
  ran.lines.filter((l) => l.event === name);

test("a current-only cycle streams run.start, every lane, and run.end", async () => {
  const ran = await drive(
    ["--claude", "m1", "--codex", "m2"],
    { cycle: standIn, runCycle: engine() },
    true,
  );
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.lines[0]!.event, "run.start");
  assert.equal(ran.lines[0]!.skill, "handoff");
  assert.deepEqual(ran.lines[0]!.scenarios, [...defaultScenarios]);
  assert.deepEqual(ran.lines[0]!.configurations, ["with_skill"]);
  assert.deepEqual(ran.lines[0]!.lanes, [
    { lane: "claude", model: "m1" },
    { lane: "codex", model: "m2" },
  ]);
  assert.equal(events(ran, "lane.start").length, 8);
  assert.equal(events(ran, "lane.end").length, 8);
  assert.deepEqual(
    new Set(events(ran, "lane.start").map((l) => l.scenario)),
    new Set(defaultScenarios),
  );
  const last = ran.lines.at(-1)!;
  assert.equal(last.event, "run.end");
  assert.equal(last.outcome, "ok");
  assert.equal(last.exit, 0);
  assert.equal(events(ran, "run.end").length, 1);
  for (const line of ran.raw)
    assert.deepEqual(validateProgressLine(line), [], line);
});

test("--baseline none adds the control configuration to the stream", async () => {
  const ran = await drive(
    ["--claude", "m1", "--codex", "m2", "--baseline", "none"],
    { cycle: standIn, runCycle: engine() },
    true,
  );
  assert.deepEqual(ran.lines[0]!.configurations, [
    "with_skill",
    "without_skill",
  ]);
  assert.equal(events(ran, "lane.start").length, 16);
  assert.deepEqual(
    new Set(events(ran, "lane.end").map((l) => l.configuration)),
    new Set(["with_skill", "without_skill"]),
  );
});

test("a snapshot baseline names the old configuration", async () => {
  const snapshot = tempDir();
  const ran = await drive(
    ["--claude", "m1", "--baseline", snapshot],
    { cycle: standIn, runCycle: engine() },
    true,
  );
  assert.deepEqual(ran.lines[0]!.configurations, ["with_skill", "old_skill"]);
});

test("a transport failure ends its lane and the run as transport", async () => {
  const ran = await drive(
    ["--claude", "m1"],
    { cycle: transportFailing, runCycle: engine() },
    true,
  );
  assert.equal(ran.code, 1);
  const ends = events(ran, "lane.end");
  assert.equal(ends.length, 4);
  for (const scenario of defaultScenarios) {
    const dir = join(ran.out, scenario, "with_skill");
    const failure = JSON.parse(
      readFileSync(join(dir, "claude.failure.json"), "utf8"),
    );
    assert.match(failure.diagnostic, /^subject evidence: /);
    assert.equal(existsSync(join(dir, "claude.grader.stdout.txt")), false);
    assert.equal(existsSync(join(dir, "claude.scorecard.json")), false);
  }
  assert.deepEqual(
    ends.map((l) => [l.outcome, l.failureKind]),
    Array(4).fill(["transport", "transport"]),
  );
  const last = ran.lines.at(-1)!;
  assert.equal(last.event, "run.end");
  assert.equal(last.outcome, "transport");
  assert.equal(last.failureKind, "transport");
  assert.equal(last.exit, 1);
});

test("negative: a preflight refusal still ends the stream", async () => {
  const ran = await drive(
    ["--claude", "m1"],
    {
      cycle: standIn,
      runCycle: engine({ status: "preflight-rejected", skipLaunch: true }),
    },
    true,
  );
  assert.equal(ran.code, 3);
  assert.deepEqual(
    ran.lines.map((l) => l.event),
    ["run.start", "run.end"],
    "run.start without run.end",
  );
  assert.equal(ran.lines[1]!.outcome, "process");
  assert.equal(ran.lines[1]!.exit, 3);
});

test("an engine argument refusal after run.start ends as process with exit 2", async () => {
  const ran = await drive(
    ["--claude", "m1"],
    {
      cycle: standIn,
      runCycle: engine({ status: "argument-rejected", skipLaunch: true }),
    },
    true,
  );
  assert.equal(ran.code, 2);
  assert.deepEqual(
    ran.lines.map((l) => [l.event, l.outcome, l.exit]),
    [
      ["run.start", undefined, undefined],
      ["run.end", "process", 2],
    ],
  );
});

test("a rejected cycle ends the stream as process with exit 1 and rethrows", async () => {
  const dir = tempDir();
  const file = join(dir, "progress.jsonl");
  const boom = new Error("engine exploded");
  await assert.rejects(
    runCycleVerb(
      [
        "--skill",
        "handoff",
        "--repo",
        repoRoot,
        "--out",
        join(dir, "out"),
        "--claude",
        "m1",
        "--progress",
        file,
      ],
      fakeIo({ cwd: dir, env: {} }),
      { cycle: standIn, runCycle: engine({ reject: boom }) },
    ),
    boom,
  );
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.deepEqual(
    lines.map((l) => l.event),
    ["run.start", "run.end"],
  );
  assert.equal(lines[1]!.outcome, "process");
  assert.equal(lines[1]!.exit, 1);
});

test("an incomplete cycle with an engine error and no lane failures ends as process", async () => {
  const incomplete = engine({ status: "incomplete", skipLaunch: true });
  const ran = await drive(
    ["--claude", "m1"],
    {
      cycle: standIn,
      runCycle: async (...args) => ({
        ...(await incomplete(...args)),
        err: new Error("prepare happy results"),
      }),
    },
    true,
  );
  assert.equal(ran.code, 1);
  const [end] = events(ran, "run.end");
  assert.equal(end?.outcome, "process");
  assert.equal(end?.failureKind, "process");
});

test("negative: an argument error opens no stream and says what it said before", async () => {
  const dir = tempDir();
  const file = join(dir, "progress.jsonl");
  const deps = { cycle: standIn, runCycle: engine() };
  const withFlag = fakeIo({ cwd: dir, env: {} });
  const code = await runCycleVerb(
    ["--claude", "m1", "--repo", repoRoot, "--progress", file],
    withFlag,
    deps,
  );
  const without = fakeIo({ cwd: dir, env: {} });
  const plain = await runCycleVerb(
    ["--claude", "m1", "--repo", repoRoot],
    without,
    deps,
  );
  assert.equal(code, 2);
  assert.equal(plain, 2);
  assert.equal(withFlag.stderrText, "evals cycle: --skill is required\n");
  assert.equal(withFlag.stderrText, without.stderrText);
  assert.equal(existsSync(file), false);
});

function tree(root: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        files.set(`${relative(root, path)}/`, "");
        walk(path);
      } else files.set(relative(root, path), readFileSync(path, "utf8"));
    }
  };
  walk(root);
  return files;
}

test("the flag changes no stdout, stderr, exit code, or result file", async () => {
  const deps = { cycle: standIn, runCycle: engine() };
  const plain = await drive(["--claude", "m1", "--codex", "m2"], deps);
  const streamed = await drive(["--claude", "m1", "--codex", "m2"], deps, true);
  assert.equal(streamed.code, plain.code);
  assert.equal(streamed.stdout, plain.stdout);
  assert.equal(streamed.stderr, plain.stderr);
  assert.deepEqual(tree(streamed.out), tree(plain.out));
  assert.equal(plain.raw.length, 0);
  assert.ok(streamed.raw.length > 0);
});

test("cycleDependencies supplies the same grading selection and adds a lane context only with progress", async () => {
  const dir = tempDir();
  const seen: unknown[][] = [];
  const spy = ((...args: unknown[]) => {
    seen.push(args);
    for (const s of args[1] as Selection[]) {
      closeSync(s.stdout!.fd);
      closeSync(s.stderr!.fd);
      // The reader files openOutputs reserved; no reader runs here.
      closeSync(s.readerLog!.fd);
      closeSync(s.mcpConfig!.fd);
    }
    return Promise.resolve([]);
  }) as unknown as NonNullable<CycleVerbDependencies["cycle"]>["launch"];
  const config = {
    providers: [{ name: "claude", model: "m" }],
    timeout: 5n,
  } as Config;
  const request = (scenario: string) => {
    const resultsDir = join(dir, scenario);
    mkdirSync(resultsDir, { recursive: true });
    return {
      config,
      configuration: "with_skill",
      scenario,
      packet: join(dir, "p"),
      resultsDir,
      prompt: new Uint8Array(),
      inventory: null,
      captures: new Map(),
    };
  };
  const emitted: unknown[] = [];
  const emit = (event: unknown) => void emitted.push(event);
  for (const progress of [undefined, emit as never]) {
    const deps = cycleDependencies({
      cleanupTimeout: 0n,
      env: {},
      preflight: plan,
      launch: spy,
      ...(progress === undefined ? {} : { progress }),
    });
    await deps.preflight!(config);
    await deps.launch!(
      new AbortController().signal,
      request(progress ? "edge" : "happy"),
    );
  }
  assert.equal(seen[0]!.length, 7);
  assert.equal(seen[1]!.length, 7);
  assert.equal(seen[0]![6], undefined);
  assert.equal(seen[0]![5], undefined);
  assert.equal(seen[1]![5], undefined);
  for (const call of seen) {
    const [selection] = call[1] as Selection[];
    assert.equal(typeof selection?.publishGradedCard, "function");
    assert.deepEqual(selection?.expectedArtifactDeclarations, []);
  }
  const lanes = seen[1]![6] as { scenario: string; emit: unknown };
  assert.equal(lanes.scenario, "edge");
  assert.equal(lanes.emit, emit);
});

test("negative: a queue line still rejects --progress", () => {
  const argv = ["--progress", "f", "--skill", "handoff", "--claude", "m"];
  assert.throws(
    () => parseCycleFlags("evals queue", argv, {}, repoRoot),
    (error: unknown) =>
      error instanceof ArgumentError &&
      error.message === "flag provided but not defined: -progress",
  );
});

test("the hidden flag is absent from the usage text", async () => {
  const got = fakeIo({ cwd: repoRoot, env: {} });
  assert.equal(await runCycleVerb(["-h"], got), 0);
  assert.ok(got.stdoutText.startsWith("Usage of evals cycle:\n"));
  assert.ok(!got.stdoutText.includes("progress"), got.stdoutText);
});

test("negative: a failed output reservation ends the stream as process with exit 3", async () => {
  const dir = tempDir();
  const file = join(dir, "progress.jsonl");
  writeFileSync(join(dir, "plain"), "x");
  const got = fakeIo({
    cwd: dir,
    env: { AGENTICS_EVALS_HOME: join(dir, "plain", "home") },
  });
  const code = await runCycleVerb(
    [
      "--skill",
      "handoff",
      "--repo",
      repoRoot,
      "--claude",
      "m1",
      "--progress",
      file,
    ],
    got,
    { cycle: standIn, runCycle: engine() },
  );
  assert.equal(code, 3, got.stderrText);
  assert.ok(got.stderrText.startsWith("evals cycle: "), got.stderrText);
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.deepEqual(
    lines.map((l) => [l.event, l.outcome, l.exit]),
    [
      ["run.start", undefined, undefined],
      ["run.end", "process", 3],
    ],
  );
});

test("the sink is closed once, after run.end", async () => {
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
  const ran = await drive(
    ["--claude", "m1"],
    { cycle: standIn, runCycle: engine(), openProgress: counting },
    true,
  );
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(log.filter((e) => e === "close").length, 1);
  assert.deepEqual(log.slice(-2), ["run.end", "close"]);
});

test("without the flag the launch gets no lane context", async () => {
  const seen: unknown[] = [];
  const spy: CycleVerbDependencies["cycle"] = {
    preflight: plan,
    launch: (signal, selections, packet, prompt, timeout, deps, lanes) => {
      seen.push(lanes);
      return standIn!.launch!(
        signal,
        selections,
        packet,
        prompt,
        timeout,
        deps,
        lanes,
      );
    },
  };
  const ran = await drive(["--claude", "m1"], {
    cycle: spy,
    runCycle: engine(),
  });
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(seen.length, 4);
  assert.deepEqual(seen, [undefined, undefined, undefined, undefined]);
});

let handoffBox: Sandbox | undefined;
/** A committed checkout whose `handoff` skill passes preflight up to the provider lookup. */
function handoffRepo(): string {
  if (!handoffBox) {
    const box = createSandbox();
    after(() => box.dispose());
    providerFixture({ sandbox: box, repoRoot });
    handoffBox = box;
  }
  return handoffBox.root;
}

test("negative: a stream file inside an existing empty --out changes nothing but one report line", async () => {
  const dir = tempDir();
  const out = join(dir, "out");
  mkdirSync(out);
  // No provider on PATH: the real preflight refuses at the executable lookup,
  // which it reaches only when --out is still empty.
  const env = { PATH: join(dir, "bin"), Path: join(dir, "bin") };
  const argv = [
    "--skill",
    "handoff",
    "--repo",
    handoffRepo(),
    "--claude",
    "m1",
  ];
  const plain = fakeIo({ cwd: dir, env });
  const plainCode = await runCycleVerb([...argv, "--out", out], plain);
  const plainListing = readdirSync(out);
  const streamed = fakeIo({ cwd: dir, env });
  const streamedCode = await runCycleVerb(
    [...argv, "--out", out, "--progress", join(out, "progress.jsonl")],
    streamed,
  );
  assert.equal(plainCode, 3, plain.stderrText);
  assert.ok(
    plain.stderrText.startsWith("evals cycle: find claude executable: "),
    plain.stderrText,
  );
  assert.equal(streamedCode, plainCode);
  assert.equal(streamed.stdoutText, plain.stdoutText);
  assert.equal(
    streamed.stderrText,
    "evals cycle: progress: file is one of the run's directories, inside one, or above one\n" +
      plain.stderrText,
  );
  assert.deepEqual(readdirSync(out), plainListing);
  assert.deepEqual(plainListing, []);
});

test("negative: a stream file named like an absent --out is not created", async () => {
  const dir = tempDir();
  const out = join(dir, "out");
  const env = { PATH: join(dir, "bin"), Path: join(dir, "bin") };
  const argv = [
    "--skill",
    "handoff",
    "--repo",
    handoffRepo(),
    "--claude",
    "m1",
  ];
  const plain = fakeIo({ cwd: dir, env });
  const plainCode = await runCycleVerb([...argv, "--out", out], plain);
  const streamed = fakeIo({ cwd: dir, env });
  const streamedCode = await runCycleVerb(
    [...argv, "--out", out, "--progress", out],
    streamed,
  );
  assert.equal(streamedCode, plainCode);
  assert.equal(streamed.stdoutText, plain.stdoutText);
  assert.equal(
    streamed.stderrText,
    "evals cycle: progress: file is one of the run's directories, inside one, or above one\n" +
      plain.stderrText,
  );
  assert.equal(existsSync(out), false);
});

test("negative: a stream file among the skill's digested references changes no recorded digest", async () => {
  const box = createSandbox();
  after(() => box.dispose());
  tinyCheckout(box, { repoRoot });
  const references = join(box.root, "skills", "alpha", "references");
  // Copies the two digested inputs, as a legacy packet does.
  const legacy = async (
    repo: string,
    skill: string,
    scenario: string,
    out: string,
  ): Promise<string[]> => {
    for (const rel of [
      "skills/alpha/SKILL.md",
      ".github/evals/skills/alpha.md",
    ]) {
      mkdirSync(join(out, rel, ".."), { recursive: true });
      writeFileSync(join(out, rel), readFileSync(join(repo, rel)));
    }
    writeFileSync(join(out, "prompt.md"), `prompt ${skill} ${scenario}`);
    return [];
  };
  const once = async (streamed: boolean) => {
    const out = join(tempDir(), "out");
    const got = fakeIo({ cwd: box.root, env: {} });
    const code = await runCycleVerb(
      [
        "--skill",
        "alpha",
        "--repo",
        box.root,
        "--claude",
        "m1",
        "--out",
        out,
        ...(streamed ? ["--progress", join(references, "progress.jsonl")] : []),
      ],
      got,
      {
        cycle: {
          preflight: plan,
          packetBuilders: { legacy },
          launch: standIn!.launch!,
        },
      },
    );
    const record = decodeCycleRecord(readFileSync(join(out, "cycle.json")));
    const normalizeStderr = (text: string) => {
      const normalized = text
        .replaceAll(out, "OUT")
        .replace(/^\[\d{2}:\d{2}:\d{2}Z\](.*), \d+\.\ds\)$/gm, "[TIME]$1, Xs)");
      const lines = normalized.split("\n");
      const completed = lines
        .filter((l) => l.startsWith("[TIME] completed "))
        .map((l) => l.replace(/\(\d+\/4,/, "(N/4,"))
        .sort();
      let idx = 0;
      return lines
        .map((l) => (l.startsWith("[TIME] completed ") ? completed[idx++]! : l))
        .join("\n");
    };
    return {
      code,
      stderr: normalizeStderr(got.stderrText),
      digest: record.digest,
      references: readdirSync(references).sort(),
    };
  };
  const plain = await once(false);
  const streamed = await once(true);
  assert.notEqual(plain.digest, null);
  assert.equal(streamed.digest, plain.digest);
  assert.deepEqual(streamed.references, plain.references);
  assert.equal(streamed.code, plain.code);
  assert.equal(
    streamed.stderr,
    "evals cycle: progress: file is one of the run's directories, inside one, or above one\n" +
      plain.stderr,
  );
});

test("negative: a snapshot baseline adds its own digest directories", () => {
  const base = {
    repoRoot: join("r"),
    skill: "alpha",
    providers: [],
    outputDir: join("o"),
    timeout: 1n,
    baseline: "",
    baselineSet: false,
    ref: "",
    outputDefaulted: false,
  } satisfies Config;
  const current = [join("o"), join("r", "skills", "alpha", "references")];
  assert.deepEqual(cycleDirectories(base), current);
  assert.deepEqual(
    cycleDirectories({ ...base, baselineSet: true, baseline: "none" }),
    current,
  );
  assert.deepEqual(
    cycleDirectories({ ...base, baselineSet: true, baseline: "" }),
    current,
  );
  assert.deepEqual(
    cycleDirectories({ ...base, baselineSet: true, baseline: join("s") }),
    [...current, join("s", "skills", "alpha", "references")],
  );
});

test("negative: cycleDirectories protects owned and shared linked scripts, templates, and snapshot guidance outside references", () => {
  const repo = mkdtempSync(join(tmpdir(), "agentics-cycle-prot-repo-"));
  const snap = mkdtempSync(join(tmpdir(), "agentics-cycle-prot-snap-"));
  try {
    mkdirSync(join(repo, "skills", "alpha", "templates"), { recursive: true });
    mkdirSync(join(repo, "skills", "beta", "references"), { recursive: true });
    mkdirSync(join(repo, "templates"), { recursive: true });
    writeFileSync(
      join(repo, "skills", "alpha", "SKILL.md"),
      "[tpl](templates/out.txt) [script](scripts/run.sh) [absent](templates/missing.jsonl) [ext](../../templates/ext.txt) [other](../beta/SKILL.md)\n",
    );
    writeFileSync(
      join(repo, "skills", "alpha", "templates", "out.txt"),
      "template\n",
    );
    writeFileSync(
      join(repo, "skills", "beta", "SKILL.md"),
      "[guide](references/guide.md)\n",
    );
    writeFileSync(
      join(repo, "skills", "beta", "references", "guide.md"),
      "shared guide\n",
    );
    writeFileSync(join(repo, "templates", "ext.txt"), "external\n");
    mkdirSync(join(snap, "skills", "alpha"), { recursive: true });
    writeFileSync(
      join(snap, "skills", "alpha", "SKILL.md"),
      "[old-tpl](templates/old.txt) [old-script](scripts/old.sh) [old-ext](../../templates/old.txt)\n",
    );
    const dirs = cycleDirectories({
      repoRoot: repo,
      skill: "alpha",
      providers: [],
      outputDir: join(repo, "out"),
      timeout: 1n,
      baseline: snap,
      baselineSet: true,
      ref: "",
      outputDefaulted: false,
    });
    assert.ok(
      dirs.includes(join(repo, "skills", "alpha", "templates", "out.txt")),
    );
    assert.ok(
      dirs.includes(join(repo, "skills", "alpha", "scripts", "run.sh")),
    );
    assert.ok(
      dirs.includes(
        join(repo, "skills", "alpha", "templates", "missing.jsonl"),
      ),
    );
    assert.ok(
      dirs.includes(join(snap, "skills", "alpha", "templates", "old.txt")),
    );
    assert.ok(
      dirs.includes(join(snap, "skills", "alpha", "scripts", "old.sh")),
    );
    assert.ok(dirs.includes(join(repo, "templates", "ext.txt")));
    assert.ok(dirs.includes(join(repo, "templates", "old.txt")));
    assert.ok(dirs.includes(join(repo, "skills", "beta", "SKILL.md")));
    assert.ok(
      dirs.includes(join(repo, "skills", "beta", "references", "guide.md")),
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(snap, { recursive: true, force: true });
  }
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
  const providers = ["--claude", "m1", "--codex", "m2"];
  const plain = await drive(providers, { cycle: standIn, runCycle: engine() });
  const broken = throwingSink();
  const ran = await drive(
    providers,
    { cycle: standIn, runCycle: engine(), openProgress: broken.open },
    true,
  );
  assert.equal(ran.code, plain.code);
  assert.equal(ran.stdout, plain.stdout);
  assert.equal(ran.stderr, plain.stderr);
  assert.equal(broken.log[0], "run.start");
  assert.equal(broken.log.filter((e) => e === "lane.start").length, 8);
  assert.equal(broken.log.filter((e) => e === "lane.end").length, 8);
  assert.deepEqual(broken.log.slice(-2), ["run.end", "close"]);
  assert.equal(broken.log.length, 19);
});

test("with --progress - an unsupplied read is a warning event and stderr stays JSONL", async () => {
  const dir = tempDir();
  const got = fakeIo({ cwd: dir, env: {} });
  const message = "docs/guide.md is read by a case but not supplied";
  const base = engine();
  const warned: typeof runEngine = async (signal, config, deps, env) => {
    deps.onMilestone?.({ kind: "unsupplied-reads", warnings: [message] });
    return base(signal, config, deps, env);
  };
  const code = await runCycleVerb(
    [
      "--skill",
      "handoff",
      "--repo",
      repoRoot,
      "--out",
      join(dir, "out"),
      "--claude",
      "m1",
      "--progress",
      "-",
    ],
    got,
    { cycle: standIn, runCycle: warned },
  );
  assert.equal(code, 0, got.stderrText);
  const raw = got.stderrText.split("\n").filter(Boolean);
  for (const line of raw)
    assert.deepEqual(validateProgressLine(line), [], line);
  const warnings = raw
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line.event === "warning");
  assert.deepEqual(
    warnings.map((line) => line.message),
    [message],
  );
});
