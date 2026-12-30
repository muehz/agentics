import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { join, relative } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import { normalizeDelivery } from "../../compare/progress/delivery.ts";
import { createSandbox, type Sandbox } from "../../compare/fixture.ts";
import {
  fixtureDate,
  providerFixture,
} from "../../compare/provider/fixture.ts";
import { normalizeText } from "../../compare/normalize.ts";
import { separateGradingEnv } from "../../compare/provider/responders.ts";
import {
  shimServices,
  stageDirectoryMask,
} from "../../compare/provider/shim-services.ts";
import { readShimRecords } from "../../compare/shims/records.ts";
import { ownerUnavailable } from "../../compare/testing/owner.ts";
import { canonicalTmpdir } from "../../compare/testing/tmp.ts";
import type { PreflightPlan } from "../../cycle/preflight.ts";
import {
  defaultScenarios,
  type Attempt,
  type Config,
  type Failure,
  type Outcome,
} from "../../cycle/config.ts";
import type { run as runEngine } from "../../cycle/run.ts";
import { laneEnd, laneStart } from "../../progress/events.ts";
import { openProgress } from "../../progress/sink.ts";
import { validateProgressLine } from "../../progress/validate.ts";
import {
  Failure as RunFailure,
  type launch as runLaunch,
} from "../../run/run.ts";
import { fakeIo } from "../testing/fake-io.ts";
import { runDispatch, type DispatchVerbDependencies } from "./dispatch.ts";
import { attemptCalls, bankChunks, shimCalls } from "./testing/cycle.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const windows = process.platform === "win32";
/** Credential stand-ins are assembled at run time; none is a usable value. */
const tokenName = ["COPILOT", "GITHUB", "TOKEN"].join("_");
const fixtureToken = ["synthetic", "placeholder", "copilot"].join("-");
const launches =
  ownerUnavailable ||
  (windows && process.env.AGENTICS_EVALS_SLOW !== "1"
    ? "slow on win32"
    : false);

const temps: string[] = [];
const sandboxes: Sandbox[] = [];
after(() => {
  for (const sandbox of sandboxes) sandbox.dispose();
  for (const dir of temps)
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
});

function tempDir(): string {
  const dir = mkdtempSync(
    join(canonicalTmpdir(), "agentics-dispatch-progress-"),
  );
  temps.push(dir);
  return dir;
}

let shared: Sandbox | undefined;
/** A committed checkout of two skills, built once; runs only write under their own --out. */
function checkout(): Sandbox {
  if (shared) return shared;
  const box = createSandbox();
  sandboxes.push(box);
  shared = box;
  for (const name of ["alpha", "beta"])
    box.write(
      `skills/${name}/SKILL.md`,
      `---
name: ${name}
description: ${name}.
---
`,
    );
  box.initGit();
  box.commitAll("fixture", fixtureDate);
  return box;
}

/** An environment whose PATH reaches no executable, so no process starts. */
function noPathEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { PATH: tempDir(), ...extra };
}

const plan = (config: Config): PreflightPlan => ({
  config,
  runners: config.providers.map((p) => ({
    name: p.name,
    model: p.model,
    executable: `/bin/${p.name}`,
  })) as PreflightPlan["runners"],
});

/**
 * Stands in for the cycle engine: preflight, then one launch per scenario of
 * the with_skill configuration, as the real engine does.
 */
const engine: typeof runEngine = async (signal, config, deps) => {
  try {
    await deps.preflight!(config);
  } catch {
    return {
      classification: {} as Outcome["classification"],
      status: "preflight-rejected",
      err: null,
      diagnostics: null,
      report: null,
      failures: null,
      record: null,
      comparison: "",
    } as Outcome;
  }
  const failures: Failure[] = [];
  for (const scenario of defaultScenarios) {
    const resultsDir = join(config.outputDir, scenario, "with_skill");
    mkdirSync(resultsDir, { recursive: true });
    const attempts: Attempt[] = await deps.launch!(signal, {
      config,
      configuration: "with_skill",
      scenario,
      packet: join(config.outputDir, "packets", scenario),
      resultsDir,
      prompt: new Uint8Array(),
      inventory: null,
      captures: new Map(),
    });
    for (const a of attempts)
      if (a.err)
        failures.push({
          scenario,
          configuration: "with_skill",
          provider: a.provider,
          kind: a.kind,
          err: a.err,
        });
  }
  return {
    classification: {} as Outcome["classification"],
    status: failures.length > 0 ? "incomplete" : "complete",
    err: null,
    diagnostics: null,
    report: null,
    failures: failures.length > 0 ? failures : null,
    record: null,
    comparison: "",
  } as Outcome;
};

/** What each stand-in launch received. */
interface Seen {
  scenario: string;
  emit: unknown;
}

/** A launch that reports one failed copilot lane per call and starts nothing. */
function standIn(seen: Seen[] = []): DispatchVerbDependencies["cycle"] {
  const launch: typeof runLaunch = async (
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
    }
    if (lanes === undefined) throw new Error("no lane context");
    seen.push({ scenario: lanes.scenario, emit: lanes.emit });
    for (const selection of selections) {
      const identity = {
        scenario: lanes.scenario,
        configuration: selection.configuration,
        lane: "copilot" as const,
        model: selection.model,
      };
      lanes.emit(laneStart(identity));
      lanes.emit(
        laneEnd({
          ...identity,
          outcome: "process",
          failureKind: "process",
          durationMs: 1,
        }),
      );
    }
    return selections.map((s) => ({
      name: s.name,
      err: new RunFailure("process", new Error("stand-in failure")),
      warnings: null,
      durationMs: 0,
    })) as unknown as Awaited<ReturnType<typeof runLaunch>>;
  };
  return { preflight: plan, launch };
}

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
  out: string;
  file: string;
  raw: string[];
  lines: Record<string, unknown>[];
}

async function drive(
  repo: string,
  options: {
    progress?: string | true;
    env?: NodeJS.ProcessEnv;
    deps?: DispatchVerbDependencies;
    skills?: string;
  } = {},
): Promise<Ran> {
  const dir = tempDir();
  const out = join(dir, "out");
  const file =
    options.progress === undefined || options.progress === true
      ? join(tempDir(), "progress.jsonl")
      : options.progress;
  const got = fakeIo({ cwd: dir, env: options.env ?? noPathEnv() });
  const code = await runDispatch(
    [
      "run",
      "--repo",
      repo,
      "--model",
      "m",
      "--skills",
      options.skills ?? "alpha",
      "--out",
      out,
      ...(options.progress === undefined ? [] : ["--progress", file]),
    ],
    got,
    options.deps ?? {},
  );
  const raw = existsSync(file)
    ? readFileSync(file, "utf8").split("\n").filter(Boolean)
    : [];
  return {
    code,
    stdout: got.stdoutText,
    stderr: got.stderrText,
    out,
    file,
    raw,
    lines: raw.map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

const events = (ran: Ran, name: string) =>
  ran.lines.filter((line) => line.event === name);

/** The evidence line with the run's own directory made comparable. */
const evidence = (ran: Ran) => ran.stdout.replaceAll(ran.out, "OUT");
const readOut = (ran: Ran, name: string) =>
  readFileSync(join(ran.out, name), "utf8").replaceAll(ran.out, "OUT");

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
  normalizeDelivery(files);
  return files;
}

test("two skills stream run.start, every lane of each, and run.end", async () => {
  const box = checkout();
  const seen: Seen[] = [];
  const ran = await drive(box.root, {
    progress: true,
    skills: "alpha,beta",
    env: noPathEnv({ [tokenName]: fixtureToken }),
    deps: { cycle: standIn(seen), runCycle: engine },
  });
  assert.equal(ran.code, 1, ran.stderr);
  assert.equal(ran.lines[0]!.event, "run.start");
  assert.equal(ran.lines[0]!.run, "dispatch");
  assert.equal("skill" in ran.lines[0]!, false);
  assert.deepEqual(ran.lines[0]!.scenarios, [...defaultScenarios]);
  assert.deepEqual(ran.lines[0]!.configurations, ["with_skill"]);
  assert.deepEqual(ran.lines[0]!.lanes, [{ lane: "copilot", model: "m" }]);
  assert.equal(events(ran, "lane.start").length, 8);
  assert.equal(events(ran, "lane.end").length, 8);
  assert.equal(seen.length, 8);
  const last = ran.lines.at(-1)!;
  assert.equal(last.event, "run.end");
  assert.equal(last.outcome, "process");
  assert.equal(last.failureKind, "process");
  assert.equal(last.exit, 1);
  assert.equal(events(ran, "run.end").length, 1);
  for (const line of ran.raw)
    assert.deepEqual(validateProgressLine(line), [], line);
  assert.ok(ran.lines.every((line) => line.run === "dispatch"));
});

test("every launch receives the emit that writes to the progress file", async () => {
  const box = checkout();
  const seen: Seen[] = [];
  const ran = await drive(box.root, {
    progress: true,
    env: noPathEnv({ [tokenName]: fixtureToken }),
    deps: { cycle: standIn(seen), runCycle: engine },
  });
  assert.deepEqual(
    seen.map((s) => s.scenario),
    [...defaultScenarios],
  );
  for (const s of seen) assert.equal(typeof s.emit, "function");
  assert.equal(events(ran, "lane.start").length, 4);
});

test("negative: a missing token ends the stream as process with exit 3", async () => {
  const box = checkout();
  const ran = await drive(box.root, { progress: true });
  assert.equal(ran.code, 3);
  assert.deepEqual(
    ran.lines.map((line) => line.event),
    ["run.start", "run.end"],
    "run.start without run.end",
  );
  assert.equal(ran.lines[1]!.outcome, "process");
  assert.equal(ran.lines[1]!.exit, 3);
  const plain = await drive(box.root);
  assert.equal(plain.code, 3);
  assert.equal(ran.stderr, plain.stderr);
  assert.equal(evidence(ran), evidence(plain));
  assert.equal(readOut(ran, "run.json"), readOut(plain, "run.json"));
  assert.equal(readOut(ran, "summary.md"), readOut(plain, "summary.md"));
});

test("a cycle preflight refusal on every skill ends as process with exit 1 and no lane events", async () => {
  const box = checkout();
  const ran = await drive(box.root, {
    progress: true,
    env: noPathEnv({ [tokenName]: fixtureToken }),
    deps: {
      cycle: {
        preflight: () => {
          throw new Error("no executable");
        },
      },
      runCycle: engine,
    },
  });
  assert.equal(ran.code, 1, ran.stderr);
  assert.deepEqual(
    ran.lines.map((line) => [line.event, line.outcome, line.exit]),
    [
      ["run.start", undefined, undefined],
      ["run.end", "process", 1],
    ],
  );
});

test("negative: dispatch select rejects --progress as before", async () => {
  const box = checkout();
  const dir = tempDir();
  const file = join(dir, "f");
  const got = fakeIo({ cwd: dir, env: {} });
  const code = await runDispatch(
    ["select", "--repo", box.root, "--model", "m", "--progress", file],
    got,
    {},
  );
  assert.equal(code, 2);
  assert.equal(
    got.stderrText,
    "evals dispatch: flag provided but not defined: -progress\n",
  );
  assert.equal(got.stdoutText, "");
  assert.equal(existsSync(file), false);
});

test("negative: an argument error opens no stream and says what it said before", async () => {
  const box = checkout();
  const dir = tempDir();
  const file = join(dir, "f");
  const withFlag = fakeIo({ cwd: dir, env: {} });
  const plain = fakeIo({ cwd: dir, env: {} });
  const code = await runDispatch(
    ["run", "--repo", box.root, "--progress", file],
    withFlag,
    {},
  );
  assert.equal(await runDispatch(["run", "--repo", box.root], plain, {}), 2);
  assert.equal(code, 2);
  assert.equal(
    withFlag.stderrText,
    "evals dispatch: --repo is required; run also requires --out; positional arguments are not accepted\n",
  );
  assert.equal(withFlag.stderrText, plain.stderrText);
  assert.equal(existsSync(file), false);
});

test("the hidden flag is absent from the usage text", async () => {
  const dir = tempDir();
  const flagged = fakeIo({ cwd: dir, env: {} });
  const plain = fakeIo({ cwd: dir, env: {} });
  assert.equal(await runDispatch(["run", "-h"], flagged, {}), 0);
  assert.equal(await runDispatch(["-h"], plain, {}), 0);
  assert.equal(flagged.stdoutText, plain.stdoutText);
  assert.ok(!flagged.stdoutText.includes("progress"), flagged.stdoutText);
});

test("a sink in a missing directory leaves the run unchanged and reports once", async () => {
  const box = checkout();
  const bad = join(tempDir(), "missing", "progress.jsonl");
  const streamed = await drive(box.root, { progress: bad });
  const plain = await drive(box.root);
  assert.equal(streamed.code, 3);
  assert.equal(plain.code, 3);
  assert.equal(plain.stderr, "");
  const lines = streamed.stderr.split("\n").filter(Boolean);
  assert.equal(lines.length, 1, streamed.stderr);
  assert.ok(lines[0]!.startsWith("evals dispatch: progress: "), lines[0]!);
  assert.equal(evidence(streamed), evidence(plain));
  assert.equal(readOut(streamed, "run.json"), readOut(plain, "run.json"));
  assert.equal(readOut(streamed, "summary.md"), readOut(plain, "summary.md"));
});

test("a rejected cycle ends the stream as process with exit 1 and rethrows", async () => {
  const box = checkout();
  const boom = new Error("launch exploded");
  const dir = tempDir();
  const file = join(tempDir(), "progress.jsonl");
  await assert.rejects(
    runDispatch(
      [
        "run",
        "--repo",
        box.root,
        "--model",
        "m",
        "--skills",
        "alpha",
        "--out",
        join(dir, "out"),
        "--progress",
        file,
      ],
      fakeIo({ cwd: dir, env: noPathEnv({ [tokenName]: fixtureToken }) }),
      {
        cycle: {
          preflight: plan,
          launch: () => {
            throw boom;
          },
        },
        runCycle: engine,
      },
    ),
    boom,
  );
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.deepEqual(
    lines.map((line) => line.event),
    ["run.start", "run.end"],
  );
  assert.equal(lines[1]!.outcome, "process");
  assert.equal(lines[1]!.exit, 1);
});

test("negative: a rejection after run.start ends the stream as process with exit 1 and rethrows", async () => {
  const box = checkout();
  const boom = new Error("stdout is gone");
  const dir = tempDir();
  const file = join(tempDir(), "progress.jsonl");
  const io = fakeIo({ cwd: dir, env: noPathEnv() });
  const broken = {
    ...io,
    stdout: {
      write: (chunk: string | Uint8Array) => {
        if (Buffer.from(chunk).toString().startsWith("dispatch evidence: "))
          throw boom;
        return io.stdout.write(chunk);
      },
    },
  };
  await assert.rejects(
    runDispatch(
      [
        "run",
        "--repo",
        box.root,
        "--model",
        "m",
        "--skills",
        "alpha",
        "--out",
        join(dir, "out"),
        "--progress",
        file,
      ],
      broken,
      {},
    ),
    (error: unknown) => error === boom,
  );
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.deepEqual(
    lines.map((line) => line.event),
    ["run.start", "run.end"],
  );
  assert.equal(lines[1]!.outcome, "process");
  assert.equal(lines[1]!.exit, 1);
  assert.equal(lines[1]!.failureKind, "unknown");
});

test(
  "a real shim run streams lanes and changes no file of the no-flag run",
  { skip: launches, timeout: 7_200_000 },
  async () => {
    const root = createSandbox();
    sandboxes.push(root);
    providerFixture({ sandbox: root, repoRoot });
    const service = await shimServices({
      lanes: ["copilot"],
      env: {
        ...separateGradingEnv,
        [tokenName]: fixtureToken,
        // The fixture record pins Copilot 1.0.0 and the version probe asks the
        // shim; without this line the shim fails the probe and dispatch
        // blocks the skill at preflight, before any lane starts.
        AGENTICS_EVAL_SHIM_COPILOT_VERSION: "GitHub Copilot CLI 1.0.0",
      },
    })({ sandbox: root, repoRoot });
    const previous = process.cwd();
    try {
      // The probe launches in the process directory and the shim hashes every
      // file below it, so the probe runs from an empty one.
      process.chdir(tempDir());
      const env = { ...service.env };
      const skills = ["handoff"];
      const plain = await drive(root.root, { skills: skills.join(","), env });
      const streamed = await drive(root.root, {
        skills: skills.join(","),
        env,
        progress: true,
      });
      assert.equal(plain.code, 0, plain.stderr + plain.stdout);
      assert.equal(streamed.code, plain.code);
      assert.equal(streamed.stderr, plain.stderr);
      assert.equal(evidence(streamed), evidence(plain));
      // Timestamps, durations and the random stage directory differ between
      // any two runs; the comparison harness masks the same values.
      const mask = (run: Ran) =>
        new Map(
          [...tree(run.out)].map(([name, text]) => [
            name,
            normalizeText(text, {
              root: run.out,
              extra: [stageDirectoryMask],
            }),
          ]),
        );
      const files = mask(plain);
      assert.deepEqual(mask(streamed), files);
      // Dispatch runs only the with_skill configuration, on the one lane the
      // shims provide, so each skill launches once per default scenario.
      const lanes = skills.length * defaultScenarios.length;
      const chunks = bankChunks(root.root);
      // A chunked heading leaves one card per chunk beside its own.
      const chunkCards = defaultScenarios
        .map((scenario) => chunks("skills/handoff/SKILL.md", scenario))
        .filter((count) => count > 1)
        .reduce((sum, count) => sum + count, 0);
      const cards = [...files.keys()].filter((name) =>
        name.endsWith("copilot.scorecard.json"),
      );
      const categoryCards = cards.filter(
        (name) => !/(?:^|[\\/])chunks[\\/]/.test(name),
      );
      assert.equal(categoryCards.length, lanes, categoryCards.join("\n"));
      assert.equal(cards.length, lanes + chunkCards, cards.join("\n"));
      const calls = shimCalls(
        readShimRecords(service.env!.AGENTICS_EVAL_SHIM_DIR!).map(
          ({ value }) => value,
        ),
      ).sort((a, b) => a.callIndex - b.callIndex);
      // Both runs launch the same calls: the version probe, one grade per lane
      // or chunk, one subject call per turn of each case, and one version call
      // for the cycle's record, because the shims' streams name no version.
      const perRun = calls.length / 2;
      assert.ok(
        Number.isInteger(perRun) && perRun >= 2 + 2 * lanes,
        String(perRun),
      );
      for (const offset of [0, perRun]) {
        const [version, ...stages] = calls.slice(offset, offset + perRun);
        assert.equal(version?.lane, "copilot");
        assert.deepEqual(version.argv, ["--version"]);
        assert.deepEqual(
          attemptCalls(stages, true, {
            expectedChunks: chunks,
            finishedCycles: 1,
          })
            .map(({ subject, grader }) => {
              for (const call of [subject, grader!]) {
                assert.equal(call.lane, "copilot");
                assert.equal(call.asset, "skills/handoff/SKILL.md");
                assert.equal(call.configuration, "with_skill");
                assert.equal(call.argv[call.argv.indexOf("--model") + 1], "m");
              }
              return subject.scenario;
            })
            .sort(),
          [...defaultScenarios].sort(),
        );
      }
      for (const card of cards) {
        const retained = JSON.parse(
          readFileSync(join(streamed.out, card), "utf8"),
        );
        assert.equal(retained.grading.method, "separate-provider-v1");
      }
      const starts = events(streamed, "lane.start");
      const ends = events(streamed, "lane.end");
      assert.equal(starts.length, lanes);
      assert.equal(ends.length, lanes);
      assert.deepEqual(
        starts.map((line) => line.scenario).sort(),
        [...defaultScenarios].sort(),
      );
      for (const line of [...starts, ...ends]) {
        assert.equal(line.lane, "copilot");
        assert.equal(line.configuration, "with_skill");
      }
      assert.ok(
        ends.every((line) => line.outcome === "ok"),
        streamed.raw.join("\n"),
      );
      assert.equal(streamed.lines.at(-1)!.event, "run.end");
      assert.equal(streamed.lines.at(-1)!.exit, 0);
      for (const line of streamed.raw)
        assert.deepEqual(validateProgressLine(line), [], line);
    } finally {
      process.chdir(previous);
      await service.finish();
    }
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

test("the sink is closed once, after run.end", async () => {
  const box = checkout();
  const watch = watchSink();
  const ran = await drive(box.root, {
    progress: true,
    env: noPathEnv({ [tokenName]: fixtureToken }),
    deps: {
      cycle: standIn(),
      runCycle: engine,
      openProgress: watch.open,
    },
  });
  assert.equal(ran.code, 1, ran.stderr);
  assert.equal(watch.log.at(-1), "close");
  assert.equal(watch.log.filter((entry) => entry === "close").length, 1);
  assert.equal(watch.log.at(-2), "emit run.end");
  assert.equal(watch.log.filter((entry) => entry === "emit run.end").length, 1);
});

test("negative: without the flag no launch receives a progress context", async () => {
  const box = checkout();
  const contexts: unknown[] = [];
  const launch: typeof runLaunch = async (
    _signal,
    selections,
    _packet,
    _prompt,
    _timeout,
    _deps,
    lanes,
  ) => {
    contexts.push(lanes);
    for (const selection of selections) {
      closeSync(selection.stdout!.fd);
      closeSync(selection.stderr!.fd);
      // The reader files openOutputs reserved; no reader runs here.
      closeSync(selection.readerLog!.fd);
      closeSync(selection.mcpConfig!.fd);
    }
    return selections.map((s) => ({
      name: s.name,
      err: new RunFailure("process", new Error("stand-in failure")),
      warnings: null,
      durationMs: 0,
    })) as unknown as Awaited<ReturnType<typeof runLaunch>>;
  };
  const ran = await drive(box.root, {
    env: noPathEnv({ [tokenName]: fixtureToken }),
    deps: { cycle: { preflight: plan, launch }, runCycle: engine },
  });
  assert.equal(ran.code, 1, ran.stderr);
  assert.equal(contexts.length, defaultScenarios.length);
  assert.deepEqual(
    contexts,
    defaultScenarios.map(() => undefined),
  );
  assert.deepEqual(ran.raw, []);
});

test("negative: a skill refused with argument-rejected ends as process", async () => {
  const box = checkout();
  const refused: typeof runEngine = async () =>
    ({
      classification: {} as Outcome["classification"],
      status: "argument-rejected",
      err: null,
      diagnostics: null,
      report: null,
      failures: null,
      record: null,
      comparison: "",
    }) as Outcome;
  const ran = await drive(box.root, {
    progress: true,
    env: noPathEnv({ [tokenName]: fixtureToken }),
    deps: { cycle: { preflight: plan }, runCycle: refused },
  });
  assert.equal(ran.code, 1, ran.stderr);
  assert.deepEqual(
    ran.lines.map((line) => [line.event, line.outcome, line.exit]),
    [
      ["run.start", undefined, undefined],
      ["run.end", "process", 1],
    ],
  );
});

test("negative: a stream file at the path of --out is not created and the run is unchanged", async () => {
  const box = checkout();
  const once = async (streamed: boolean) => {
    const dir = tempDir();
    const out = join(dir, "out");
    const got = fakeIo({ cwd: dir, env: noPathEnv() });
    const code = await runDispatch(
      [
        "run",
        "--repo",
        box.root,
        "--model",
        "m",
        "--skills",
        "alpha",
        "--out",
        out,
        ...(streamed ? ["--progress", out] : []),
      ],
      got,
      {},
    );
    const files = new Map(
      [...tree(out)].map(([name, text]) => [name, text.replaceAll(out, "OUT")]),
    );
    return {
      code,
      stdout: got.stdoutText.replaceAll(out, "OUT"),
      stderr: got.stderrText.replaceAll(out, "OUT"),
      files,
    };
  };
  const plain = await once(false);
  const streamed = await once(true);
  assert.equal(plain.code, 3);
  assert.ok(plain.files.has("run.json"));
  assert.equal(streamed.code, plain.code);
  assert.equal(streamed.stdout, plain.stdout);
  assert.equal(
    streamed.stderr,
    "evals dispatch: progress: file is one of the run's directories, inside one, or above one\n" +
      plain.stderr,
  );
  assert.deepEqual(streamed.files, plain.files);
});

test("negative: a stream file among a selected skill's digested references is not created", async () => {
  const box = checkout();
  const references = join(box.root, "skills", "alpha", "references");
  mkdirSync(references);
  try {
    // Dispatch uses the native checkout path, which expands Windows short names.
    const target = join(realpathSync.native(references), "p.jsonl");
    const plain = await drive(box.root);
    const streamed = await drive(box.root, { progress: target });
    assert.equal(existsSync(target), false);
    assert.equal(streamed.code, plain.code);
    assert.equal(evidence(streamed), evidence(plain));
    assert.equal(
      streamed.stderr,
      "evals dispatch: progress: file is one of the run's directories, inside one, or above one\n" +
        plain.stderr,
    );
  } finally {
    rmSync(references, { recursive: true, force: true });
  }
});

test("a rejection after a failed cycle keeps the first failure kind", async () => {
  const box = checkout();
  const boom = new Error("verb output is gone");
  const dir = tempDir();
  const file = join(tempDir(), "progress.jsonl");
  const io = fakeIo({
    cwd: dir,
    env: noPathEnv({ [tokenName]: fixtureToken }),
  });
  const written: string[] = [];
  // The line dispatch writes once execute returns, on whichever stream.
  const throwing = (writer: typeof io.stdout, prefix: string) => ({
    write: (chunk: string | Uint8Array) => {
      const text = Buffer.from(chunk).toString();
      if (text.startsWith(prefix)) {
        written.push(text);
        throw boom;
      }
      return writer.write(chunk);
    },
  });
  const broken = {
    ...io,
    stdout: throwing(io.stdout, "dispatch evidence: "),
    stderr: throwing(io.stderr, "evals dispatch: "),
  };
  const transported: typeof runEngine = async (...args) => {
    const outcome = await engine(...args);
    return {
      ...outcome,
      status: "incomplete",
      failures: [
        {
          scenario: defaultScenarios[0]!,
          configuration: "with_skill",
          provider: "copilot",
          kind: "transport",
          err: new Error("transport down"),
        },
      ],
    } as Outcome;
  };
  await assert.rejects(
    runDispatch(
      [
        "run",
        "--repo",
        box.root,
        "--model",
        "m",
        "--skills",
        "alpha",
        "--out",
        join(dir, "out"),
        "--progress",
        file,
      ],
      broken,
      { cycle: standIn(), runCycle: transported },
    ),
    (error: unknown) => error === boom,
  );
  assert.equal(written.length, 1, written.join(""));
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const end = lines.at(-1)!;
  assert.equal(end.event, "run.end");
  assert.equal(end.outcome, "process");
  assert.equal(end.exit, 1);
  assert.equal(end.failureKind, "transport");
});

/** An `openProgress` whose sink logs each call, then throws on it. */
function throwingSink(): { open: typeof openProgress; log: string[] } {
  const log: string[] = [];
  const open: typeof openProgress = () => ({
    emit(event) {
      log.push(`emit ${event.event}`);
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
  const box = checkout();
  const env = noPathEnv({ [tokenName]: fixtureToken });
  // Without the flag the launch gets no lane context; the stand-in needs one.
  const streamed = standIn()!.launch!;
  const plain = await drive(box.root, {
    env,
    deps: {
      cycle: {
        preflight: plan,
        launch: (signal, selections, packet, prompt, timeout, deps, lanes) =>
          streamed(
            signal,
            selections,
            packet,
            prompt,
            timeout,
            deps,
            lanes ?? { scenario: "", configuration: "", emit: () => {} },
          ),
      },
      runCycle: engine,
    },
  });
  const broken = throwingSink();
  const ran = await drive(box.root, {
    progress: true,
    env,
    deps: { cycle: standIn(), runCycle: engine, openProgress: broken.open },
  });
  assert.equal(ran.code, plain.code);
  assert.equal(evidence(ran), evidence(plain));
  assert.equal(ran.stderr, plain.stderr);
  assert.equal(broken.log[0], "emit run.start");
  assert.equal(broken.log.filter((e) => e === "emit lane.start").length, 4);
  assert.equal(broken.log.filter((e) => e === "emit lane.end").length, 4);
  assert.deepEqual(broken.log.slice(-2), ["emit run.end", "close"]);
  assert.equal(broken.log.length, 11);
});
