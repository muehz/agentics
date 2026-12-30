import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { baselineSkills } from "../../baseline/baseline.ts";
import { bankChunks, type ChunkCount } from "../../cli/verbs/testing/cycle.ts";
import { defaultGraderModel, defaultScenarios } from "../../cycle/config.ts";
import { validateProgressLine } from "../../progress/validate.ts";
import { baselineModel } from "../baseline/fixtures.ts";
import { compareObservations, type Observation } from "../diff.ts";
import { normalizeBytes } from "../normalize.ts";
import { writeRunPacket } from "../provider/fixture.ts";
import { separateGradingEnv } from "../provider/responders.ts";
import { runSide, type SideObservation } from "../run-scenario.ts";
import type { Scenario } from "../scenario.ts";
import { scenarios as baseline } from "../scenarios/baseline.ts";
import { scenarios as cycle } from "../scenarios/cycle.ts";
import { scenarios as dispatch } from "../scenarios/dispatch.ts";
import { scenarios as observe } from "../scenarios/observe.ts";
import { scenarios as queue } from "../scenarios/queue.ts";
import { scenarios as run } from "../scenarios/run.ts";
import { normalizeDelivery } from "./delivery.ts";
import { readShimRecords, type RawShimRecord } from "../shims/records.ts";
import { scenarios as trigger } from "../scenarios/trigger.ts";
import { resolveCli, runCli, type Cli } from "../spawn.ts";
import { ownerUnavailable } from "../testing/owner.ts";
import { snapshotSkip } from "../testing/snapshot.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const mainTs = fileURLToPath(new URL("../../cli/main.ts", import.meta.url));

/** The skip reason of a row that starts provider processes, or false. */
const launchSkip: string | false =
  ownerUnavailable ||
  (process.platform === "win32" && !process.env["AGENTICS_EVALS_SLOW"]
    ? "provider launches take about a minute each on Windows (AGENTICS_EVALS_SLOW=1)"
    : false);

const sandboxSkip: string | false = snapshotSkip || ownerUnavailable;

const all: Scenario[] = [
  ...run({ repoRoot }),
  ...cycle({ repoRoot }),
  ...dispatch({ repoRoot }),
  ...observe({ repoRoot }),
  ...trigger({ repoRoot }),
  ...queue({ repoRoot }),
  ...baseline({ repoRoot }),
];

const graded = new Map([
  [
    "run:ok-claude",
    { lane: "claude", model: "claude-haiku-5-5", skills: ["demo"] },
  ],
  [
    "cycle:current-claude",
    { lane: "claude", model: "claude-model-a", skills: ["handoff"] },
  ],
  [
    "dispatch:run-complete",
    { lane: "copilot", model: "gpt-test", skills: ["handoff"] },
  ],
  [
    "queue:retry-transport",
    { lane: "claude", model: "claude-model-a", skills: ["handoff"] },
  ],
  [
    "baseline:capture",
    { lane: "copilot", model: baselineModel, skills: baselineSkills },
  ],
]);

/** How each graded scenario's sandbox banks are chunked, counted before the run. */
const gradedChunks = new Map<string, ChunkCount>();

const queueRetry = "queue:retry-transport";
const standalone = "run:ok-claude";
/**
 * The cycles each graded scenario finishes. The shims' streams name no CLI
 * version, so every cycle asks its one provider for `--version` once, after
 * its last lane. A standalone run asks nothing.
 */
const finishedCycles = new Map([
  ["cycle:current-claude", 1],
  ["dispatch:run-complete", 1],
  [queueRetry, 2],
  ["baseline:capture", baselineSkills.length],
]);
const emptyArtifactManifest = createHash("sha256").update("[]\n").digest("hex");

/**
 * Scenarios whose installation of the provider shim is removed. The no-token
 * run returns before the Copilot probe, so it never starts the shim, and the
 * installation only runs the shim compiler through the launcher.
 */
const withoutShim = new Set(["dispatch:run-no-token"]);

function scenarioNamed(name: string): Scenario {
  const found = all.find((s) => s.name === name);
  if (found === undefined) throw new Error(`no scenario named ${name}`);
  return withNativeRoot(prepared(name, found));
}

/** Counts now, because the sandbox is gone when the run is checked. */
function countedChunks(name: string, root: string): ChunkCount {
  const chunks = bankChunks(root);
  const counts = new Map(
    expectedIdentities(name).map(({ asset, scenario }) => [
      JSON.stringify([asset, scenario]),
      chunks(asset, scenario),
    ]),
  );
  return (asset, scenario) => counts.get(JSON.stringify([asset, scenario]))!;
}

function prepared(name: string, found: Scenario): Scenario {
  if (withoutShim.has(name)) {
    const { services: _services, ...rest } = found;
    return rest;
  }
  if (!graded.has(name)) return found;
  return {
    ...found,
    setup: async (ctx) => {
      await found.setup(ctx);
      if (name === standalone)
        writeRunPacket(ctx.sandbox, {
          skill: "demo",
          scenario: "happy",
          separateGrading: true,
        });
      gradedChunks.set(name, countedChunks(name, ctx.sandbox.root));
    },
    args:
      name === queueRetry
        ? async (ctx) => [...(await found.args(ctx)), "--probe"]
        : found.args,
    // The queue's probe and a cycle's version call each work in one.
    ...(finishedCycles.has(name) && {
      masks: [
        ...(found.masks ?? []),
        {
          pattern: /agentics-evals-probe-[A-Za-z0-9]+/g,
          replacement: "agentics-evals-probe-<ID>",
        },
      ],
    }),
    services: async (ctx) => {
      const service = await found.services!(ctx);
      return {
        ...service,
        env: { ...service.env, ...separateGradingEnv },
        async finish() {
          // The service masks message and session IDs before exposing stdin.
          // Check the original bytes first, while its recordings still exist.
          const replay = new Set<string>();
          let result;
          try {
            for (const { value } of readShimRecords(
              service.env!.AGENTICS_EVAL_SHIM_DIR!,
            )) {
              if (
                value.role !== "shim" ||
                value.lane !== "claude" ||
                !value.stdin.startsWith('{"type":"user","uuid":')
              )
                continue;
              assert.equal(
                value.stdinSha256,
                createHash("sha256").update(value.stdin).digest("hex"),
                "Claude replay stdin digest",
              );
              replay.add(value.stdinSha256);
            }
          } finally {
            result = await service.finish();
          }
          // Keep the full masked envelope in the comparison. Only its verified
          // derived digest varies independently of the normalized bytes.
          let record = result.records.shims;
          assert.ok(typeof record === "string");
          for (const hash of replay)
            record = record.replaceAll(
              '"stdinSha256":"' + hash + '"',
              '"stdinSha256":"<REPLAY>"',
            );
          result.records.shims = record;
          return result;
        },
      };
    },
  };
}

/**
 * One verb under test. `launching` is the cheapest scenario that starts
 * providers and so shows lanes; `sink` is the scenario the missing-directory
 * and `-` cases use. Where a verb opens its stream only after a provider
 * would start (run and observe refuse a missing executable first), `sink` is
 * the launching scenario itself and those cases are gated with it.
 */
interface Verb {
  /** The words after `evals`, which the usage cases also use. */
  words: string;
  /** The `run` value of every event and the verb word of the report line. */
  run: string;
  launching: string;
  sink: string;
  /** The sink scenario starts providers. */
  sinkLaunches: boolean;
}

const verbs: readonly Verb[] = [
  {
    words: "run",
    run: "run",
    launching: "run:ok-claude",
    sink: "run:ok-claude",
    sinkLaunches: true,
  },
  {
    words: "cycle",
    run: "cycle",
    launching: "cycle:current-claude",
    // The engine rejects the arguments (exit 2) after preflight, once the stream opened.
    sink: "cycle:artifact-copilot-refused",
    sinkLaunches: false,
  },
  {
    words: "dispatch run",
    run: "dispatch",
    launching: "dispatch:run-complete",
    // Exit 3 before any cycle: run.start then run.end.
    sink: "dispatch:run-no-token",
    sinkLaunches: false,
  },
  {
    words: "observe",
    run: "observe",
    launching: "observe:claude-ok",
    sink: "observe:claude-ok",
    sinkLaunches: true,
  },
  {
    words: "trigger",
    run: "trigger",
    launching: "trigger:claude",
    // The codex executable is missing after the preflight, which opened the stream.
    sink: "trigger:default-out",
    sinkLaunches: false,
  },
  {
    words: "queue",
    run: "queue",
    launching: "queue:retry-transport",
    // The held lock refuses the run after run.start.
    sink: "queue:lock-held",
    sinkLaunches: false,
  },
  {
    words: "baseline",
    run: "baseline",
    launching: "baseline:capture",
    // The stored-baseline refusal comes after run.start.
    sink: "baseline:preflight-retired",
    sinkLaunches: false,
  },
];

// The observation of a run the harness could not complete says nothing.
function completed(side: SideObservation, what: string): SideObservation {
  assert.equal(side.error, undefined, `${what}: ${side.error}`);
  assert.equal(side.signal, null, `${what}: terminated by ${side.signal}`);
  return side;
}

function sideOf(scenario: Scenario, cli: Cli): Promise<SideObservation> {
  return runSide(scenario, cli, { repoRoot });
}

const plainCache = new Map<string, Promise<SideObservation>>();

/** The run without the flag, made once per scenario and CLI. */
function plain(name: string, cli: Cli): Promise<SideObservation> {
  const key = `${cli.args.join(" ")}|${name}`;
  let pending = plainCache.get(key);
  if (pending === undefined) {
    pending = sideOf(scenarioNamed(name), cli).then((side) =>
      completed(side, `${name} without the flag`),
    );
    plainCache.set(key, pending);
  }
  return pending;
}

function withFlag(base: Scenario, target: string): Scenario {
  return {
    ...base,
    args: async (ctx) => [...(await base.args(ctx)), "--progress", target],
  };
}

function normalizeShimLaunchOrder(observation: Observation): Observation {
  const record = observation.records?.get("shims");
  if (record === undefined) return observation;
  const { shims, ...other } = JSON.parse(record.toString()) as {
    shims: Record<string, unknown>[];
  };
  // Launch indices and process IDs describe when a shim started, not its request.
  const invocations = shims
    .map(
      ({
        callIndex: _callIndex,
        pid: _pid,
        ppid: _ppid,
        heartbeat: _heartbeat,
        ...request
      }) => JSON.stringify(request),
    )
    .sort();
  const records = new Map(observation.records);
  records.set(
    "shims",
    Buffer.from(JSON.stringify({ ...other, shims: invocations })),
  );
  return { ...observation, records };
}

const stagedMilestone =
  /^\[\d{2}:\d{2}:\d{2}Z\] (packets staged: .*, )\d+\.\ds\)$/;
const warningMilestone = /^\[\d{2}:\d{2}:\d{2}Z\] (warning: .*)$/;
const completedMilestone =
  /^\[\d{2}:\d{2}:\d{2}Z\] completed (\S+) \(\d+\/(\d+), (ok|failed), \d+\.\ds\)$/;

/**
 * Masks wall-clock timestamps, durations, and concurrent completion order on
 * observational `evals cycle` stderr milestone lines while keeping non-milestone
 * lines and the completed scenario/status set exact.
 */
function normalizeCycleMilestones(observation: Observation): Observation {
  const text = observation.stderr.toString("utf8");
  if (
    !text.includes("packets staged:") &&
    !text.includes("completed ") &&
    !text.includes("] warning: ")
  )
    return observation;
  const lines = text.split("\n");
  const out: string[] = [];
  let completedRun: string[] = [];
  const flushCompleted = () => {
    if (completedRun.length === 0) return;
    completedRun.sort();
    out.push(...completedRun);
    completedRun = [];
  };
  for (const line of lines) {
    const completed = completedMilestone.exec(line);
    if (completed !== null) {
      completedRun.push(
        `[TIME] completed ${completed[1]} (*/${completed[2]}, ${completed[3]}, Xs)`,
      );
      continue;
    }
    flushCompleted();
    const warned = warningMilestone.exec(line);
    if (warned !== null) {
      out.push(`[TIME] ${warned[1]}`);
      continue;
    }
    const staged = stagedMilestone.exec(line);
    if (staged !== null) {
      out.push(`[TIME] ${staged[1]}Xs)`);
      continue;
    }
    out.push(line);
  }
  flushCompleted();
  return { ...observation, stderr: Buffer.from(out.join("\n"), "utf8") };
}

/** A tree of files and records equal to the run without the flag. */
function assertSameRun(
  expected: Observation,
  actual: Observation,
  what: string,
): void {
  const normalize = (observation: Observation) =>
    normalizeCycleMilestones(normalizeShimLaunchOrder(observation));
  const differences = compareObservations(
    normalize(expected),
    normalize(actual),
    {
      alreadyNormalized: true,
    },
  );
  assert.deepEqual(differences, [], what);
}

interface Event {
  event: string;
  run: string;
  [key: string]: unknown;
}

const laneKey = (event: Event): string =>
  JSON.stringify([
    event["scenario"],
    event["configuration"],
    event["lane"],
    event["model"],
    event["attempt"],
  ]);

function expectedIdentities(name: string) {
  const { skills } = graded.get(name)!;
  return skills.flatMap((skill) =>
    (name === standalone ? ["happy"] : defaultScenarios).map((scenario) => ({
      asset: `skills/${skill}/SKILL.md`,
      scenario,
      configuration: "with_skill",
    })),
  );
}

function checkGradedSide(name: string, side: SideObservation): void {
  const expected = graded.get(name);
  if (!expected) return;
  assert.equal(
    side.exitCode,
    0,
    `${name} failed\n${side.stdout}${side.stderr}`,
  );
  const { lane, model } = expected;
  const graderModel = defaultGraderModel(lane, model) ?? model;
  const identities = expectedIdentities(name);
  const allCards = [...side.files]
    .filter(([file]) => file.endsWith(".scorecard.json"))
    .map(([file, entry]) => ({
      file,
      card: JSON.parse(entry.bytes.toString().replaceAll("<MS>", "0")),
    }));
  const cards = allCards
    .filter(({ file }) => !/(?:^|[\\/])chunks[\\/]/.test(file))
    .map(({ card }) => card);
  assert.deepEqual(
    cards
      .map(({ asset, scenario, configuration }) =>
        JSON.stringify({ asset, scenario, configuration }),
      )
      .sort(),
    (name === queueRetry ? [...identities.slice(1), ...identities] : identities)
      .map((identity) => JSON.stringify(identity))
      .sort(),
  );
  for (const { card } of allCards) {
    assert.equal(card.provider, lane);
    assert.equal(card.requested_model, model);
    if (graderModel !== model) assert.equal(card.grader_model, graderModel);
    assert.equal(card.grading.method, "separate-provider-v1");
    assert.equal(card.grading.subject.provider, lane);
    assert.equal(card.grading.subject.requested_model, model);
    assert.equal(card.grading.grader.provider, lane);
    assert.equal(card.grading.grader.requested_model, graderModel);
  }

  const artifact = side.records?.get("shims");
  assert.ok(artifact, name);
  const { shims } = JSON.parse(artifact.toString()) as {
    shims: Extract<RawShimRecord, { role: "shim" }>[];
  };
  const calls = shims.sort((a, b) => a.callIndex - b.callIndex);
  const asksVersion = ({ argv }: (typeof calls)[number]) =>
    argv.length === 1 && argv[0] === "--version";
  if (name === "dispatch:run-complete") {
    const version = calls.shift();
    assert.equal(version?.lane, "copilot");
    assert.deepEqual(version.argv, ["--version"]);
  }
  if (name === queueRetry) {
    const probe = calls.shift();
    assert.equal(probe?.lane, lane);
    assert.equal(probe.stdin, "Reply with the single word ok.");
    assert.equal(probe.argv[probe.argv.indexOf("--model") + 1], model);
  }
  const cycles = finishedCycles.get(name) ?? 0;
  const versions = calls.filter(asksVersion);
  assert.deepEqual(
    versions.map((call) => [call.lane, call.cwdFiles]),
    Array.from({ length: cycles }, () => [lane, []]),
    `${name}: version calls`,
  );
  if (cycles > 0) assert.equal(calls.at(-1), versions.at(-1), name);
  const stageCalls = calls.filter((call) => !versions.includes(call));
  const subjectTurnsFor = (asset: string, scenario: string): number => {
    // handoff's edge and adversarial headings each have 2 user turns;
    // chain-fixture skills (intent/spec/decompose/execute) have 2 turns in adversarial.
    if (asset === "skills/handoff/SKILL.md") {
      return scenario === "edge" || scenario === "adversarial" ? 2 : 1;
    }
    if (
      asset === "skills/intent/SKILL.md" ||
      asset === "skills/spec/SKILL.md" ||
      asset === "skills/decompose/SKILL.md" ||
      asset === "skills/execute/SKILL.md"
    ) {
      return scenario === "adversarial" ? 2 : 1;
    }
    return 1;
  };
  const stages = (skipFirstGrade: boolean) =>
    identities.flatMap((identity, i) => {
      const skip = skipFirstGrade && i === 0;
      const chunks = gradedChunks.get(name)!(identity.asset, identity.scenario);
      // Every chunk opens at least one session and is graded once; one of them
      // holds the case with the extra turns.
      const turns = Array.from(
        {
          length:
            chunks - 1 + subjectTurnsFor(identity.asset, identity.scenario),
        },
        () => "subject" as const,
      );
      const list = skip
        ? turns
        : [
            ...turns,
            ...Array.from({ length: chunks }, () => "grader" as const),
          ];
      return list.map((stage) => ({ ...identity, stage }));
    });
  const actual = stageCalls.map(
    ({
      lane: actualLane,
      argv,
      asset,
      scenario,
      configuration,
      stdin,
      cwdFiles,
    }) => {
      assert.equal(actualLane, lane);
      assert.ok(argv.includes("--model"));
      const subject = !stdin.startsWith(
        "You are an independent read-only grader. ",
      );
      assert.equal(
        argv[argv.indexOf("--model") + 1],
        subject ? model : graderModel,
      );
      if (!subject) {
        assert.match(stdin, /^You are an independent read-only grader\. /);
        const evalPaths = cwdFiles
          .map(({ path }) => path)
          .filter((p) => p.startsWith("_eval/"))
          .sort();
        assert.deepEqual(evalPaths, [
          "_eval/artifacts.json",
          "_eval/bank.md",
          "_eval/identity.json",
          "_eval/reader-receipts.json",
          "_eval/rubric.md",
          "_eval/subject-response.txt",
          "_eval/subject-turns.json",
        ]);
        for (const { path } of cwdFiles)
          if (!path.startsWith("_eval/"))
            assert.ok(path.startsWith("skills/"), path);
        assert.equal(
          cwdFiles.find(({ path }) => path === "_eval/artifacts.json")?.sha256,
          emptyArtifactManifest,
        );
      }
      return {
        asset,
        scenario,
        configuration,
        stage: subject ? "subject" : "grader",
      };
    },
  );
  // How many calls a scenario's subject takes follows from its cases and their
  // turns, and no subject call names its scenario, so grades are matched
  // exactly and subjects only counted.
  const required =
    name === queueRetry ? [stages(true), stages(false)] : [stages(false)];
  const graders = (list: readonly (typeof actual)[number][]) =>
    list
      .filter(({ stage }) => stage === "grader")
      .map((call) => JSON.stringify([call.asset, call.scenario]))
      .sort();
  const expectedStages = required.flat();
  assert.deepEqual(
    graders(actual),
    graders(expectedStages.map((call) => ({ ...call }))),
    name,
  );
  const subjects = (list: readonly { stage: string }[]) =>
    list.filter(({ stage }) => stage === "subject").length;
  assert.ok(subjects(actual) >= subjects(expectedStages), name);
}

function checkGradedProgress(name: string, lines: readonly string[]): void {
  const expected = graded.get(name);
  if (!expected) return;
  const events = lines.map((line) => JSON.parse(line) as Event);
  const required = expectedIdentities(name)
    .map(({ scenario, configuration }) =>
      JSON.stringify([
        name === standalone ? "packet" : scenario,
        name === standalone ? "packet" : configuration,
        expected.lane,
        expected.model,
        undefined,
      ]),
    )
    .sort();
  const isLane = ({ event }: Event) =>
    event === "lane.start" || event === "lane.end";
  const checkLanes = (lanes: Event[]) => {
    for (const label of ["lane.start", "lane.end"])
      assert.deepEqual(
        lanes
          .filter(({ event }) => event === label)
          .map(laneKey)
          .sort(),
        required,
        `${name}: ${label}`,
      );
    return lanes.filter(
      ({ event, outcome }) => event === "lane.end" && outcome !== "ok",
    );
  };
  if (name === queueRetry) {
    const entries = events.filter(({ event }) =>
      ["queue.entry.start", "queue.entry.end", "retry"].includes(event),
    );
    assert.deepEqual(
      entries.map(({ event, attempt, outcome, reason }) => [
        event,
        attempt,
        outcome ?? reason,
      ]),
      [
        ["queue.entry.start", 1, undefined],
        ["queue.entry.end", 1, "transport"],
        ["retry", 1, "transport"],
        ["queue.entry.start", 2, undefined],
        ["queue.entry.end", 2, "ok"],
      ],
    );
    assert.equal(new Set(entries.map(({ entry }) => entry)).size, 1);
    const between = (start: Event, end: Event) =>
      events
        .slice(events.indexOf(start) + 1, events.indexOf(end))
        .filter(isLane);
    const first = between(entries[0]!, entries[1]!);
    const second = between(entries[3]!, entries[4]!);
    assert.deepEqual([...first, ...second], events.filter(isLane));
    const failed = checkLanes(first);
    assert.equal(failed.length, 1);
    assert.equal(failed[0]!.scenario, "happy");
    assert.equal(failed[0]!.failureKind, "transport");
    assert.deepEqual(checkLanes(second), []);
  } else assert.deepEqual(checkLanes(events.filter(isLane)), []);
}

/**
 * Checks one stream against the contract and returns its event names. Each
 * failure names the first thing wrong.
 */
function checkStream(
  lines: readonly string[],
  expected: { run: string; exit: number; launches: boolean },
): string[] {
  if (lines.length === 0) throw new Error("stream is empty");
  lines.forEach((line, index) => {
    const problems = validateProgressLine(line);
    if (problems.length > 0)
      throw new Error(`line ${index + 1}: ${problems.join("; ")}`);
  });
  const events = lines.map((line) => JSON.parse(line) as Event);
  if (events[0]!.event !== "run.start")
    throw new Error(`first event is ${events[0]!.event}, want run.start`);
  const last = events[events.length - 1]!;
  if (last.event !== "run.end")
    throw new Error(`last event is ${last.event}, want run.end`);
  for (const name of ["run.start", "run.end"]) {
    const count = events.filter((e) => e.event === name).length;
    if (count !== 1) throw new Error(`expected 1 ${name}, got ${count}`);
  }
  events.forEach((event, index) => {
    if (event.run !== expected.run)
      throw new Error(
        `event ${index + 1} run is ${event.run}, want ${expected.run}`,
      );
  });
  if (last["exit"] !== expected.exit)
    throw new Error(`run.end exit is ${last["exit"]}, want ${expected.exit}`);
  // Lanes interleave under cycle lanes and queue jobs, so they are counted,
  // never paired by adjacency.
  const open = new Map<string, number>();
  let starts = 0;
  for (const event of events) {
    if (event.event === "lane.start") {
      starts++;
      open.set(laneKey(event), (open.get(laneKey(event)) ?? 0) + 1);
    } else if (event.event === "lane.end") {
      const count = (open.get(laneKey(event)) ?? 0) - 1;
      if (count < 0)
        throw new Error(`lane.end without lane.start: ${laneKey(event)}`);
      open.set(laneKey(event), count);
    }
  }
  const unbalanced = [...open].filter(([, count]) => count !== 0);
  if (unbalanced.length > 0)
    throw new Error(
      `unbalanced lanes: ${unbalanced.map(([key]) => key).join(", ")}`,
    );
  if (expected.launches && starts === 0)
    throw new Error("no lane.start in a launching row");
  return events.map((event) => event.event);
}

/** Splits text into lines that keep their terminators. */
const linesOf = (text: string): string[] =>
  text.split(/(?<=\n)/).filter(Boolean);
const bare = (line: string): string => line.replace(/\r?\n$/, "");

/** Exactly one report line, and nothing else changed. */
function checkMissingDirectory(
  verb: string,
  flagged: Observation,
  unflagged: Observation,
): void {
  const prefix = `evals ${verb}: progress: `;
  const lines = linesOf(flagged.stderr.toString());
  const reports = lines.filter((line) => line.startsWith(prefix));
  if (reports.length !== 1)
    throw new Error(`expected 1 stderr line, got ${reports.length}`);
  const rest = lines.filter((line) => !line.startsWith(prefix)).join("");
  assertSameRun(
    unflagged,
    { ...flagged, stderr: Buffer.from(rest) },
    "missing directory sink changed the run",
  );
}

/** The usage text names no progress flag. */
function checkUsage(side: Observation): void {
  if (/progress/i.test(`${side.stdout}${side.stderr}`))
    throw new Error("progress appears in usage");
}

/** Normalizes a side as the harness does when a scenario has no normalizer. */
function defaultNormalize(
  side: Observation,
  root: string,
  scenario: Scenario,
): void {
  const mask = (bytes: Buffer) =>
    normalizeBytes(bytes, { root, extra: scenario.masks });
  side.stdout = mask(side.stdout);
  side.stderr = mask(side.stderr);
  for (const [name, entry] of side.files)
    side.files.set(name, { kind: entry.kind, bytes: mask(entry.bytes) });
  for (const [name, bytes] of side.records ?? [])
    side.records!.set(name, mask(bytes));
}

/**
 * The scenario with each side's exact native-canonical sandbox root masked
 * before its own normalization. The engine prints the root that the native
 * resolution returns, which differs in spelling from the sandbox's when TEMP is
 * an 8.3 alias (RUNNER~1 on the hosted Windows runner), and the random suffix
 * of each side's sandbox then differs in the comparison.
 */
function withNativeRoot(base: Scenario): Scenario {
  return {
    ...base,
    normalize: (side, ctx) => {
      normalizeDelivery(side.files);
      const root = ctx.sandbox.root;
      const native = realpathSync.native(root);
      if (native !== root) {
        const mask = (bytes: Buffer) => normalizeBytes(bytes, { root: native });
        side.stdout = mask(side.stdout);
        side.stderr = mask(side.stderr);
        for (const [name, entry] of side.files)
          side.files.set(name, { kind: entry.kind, bytes: mask(entry.bytes) });
        for (const [name, bytes] of side.records ?? [])
          side.records!.set(name, mask(bytes));
      }
      if (base.normalize) base.normalize(side, ctx);
      else defaultNormalize(side, root, base);
    },
  };
}

/**
 * The scenario with `--progress -`. Masking rewrites timestamps and
 * durations, which would make the stream unreadable, so the stream lines are
 * taken out of stderr before the harness normalization runs.
 */
function withDash(base: Scenario, captured: { stream: string[] }): Scenario {
  return {
    ...withFlag(base, "-"),
    normalize: (side, ctx) => {
      const kept: string[] = [];
      captured.stream = [];
      for (const line of linesOf(side.stderr.toString())) {
        if (validateProgressLine(bare(line)).length === 0)
          captured.stream.push(bare(line));
        else kept.push(line);
      }
      side.stderr = Buffer.from(kept.join(""));
      if (base.normalize) base.normalize(side, ctx);
      else defaultNormalize(side, ctx.sandbox.root, base);
    },
  };
}

const cases = {
  /** `--progress <file>`: the stream is valid and the run is unchanged. */
  async file(
    verb: Verb,
    name: string,
    launches: boolean,
    cli: Cli,
    dir: string,
  ): Promise<string[]> {
    const unflagged = await plain(name, cli);
    const target = path.join(dir, "progress.jsonl");
    const flagged = completed(
      await sideOf(withFlag(scenarioNamed(name), target), cli),
      `${name} with --progress`,
    );
    const text = readFileSync(target, "utf8");
    if (!text.endsWith("\n"))
      throw new Error("stream does not end in a newline");
    const lines = text.slice(0, -1).split("\n");
    checkGradedSide(name, unflagged);
    checkGradedSide(name, flagged);
    const names = checkStream(lines, {
      run: verb.run,
      exit: graded.has(name) ? 0 : flagged.exitCode,
      launches,
    });
    checkGradedProgress(name, lines);
    assertSameRun(unflagged, flagged, "--progress <file> changed the run");
    return names;
  },

  /** `--progress -`: the stream is on stderr and stdout is unchanged. */
  async dash(
    verb: Verb,
    name: string,
    launches: boolean,
    cli: Cli,
  ): Promise<void> {
    const unflagged = await plain(name, cli);
    const captured = { stream: [] as string[] };
    const flagged = completed(
      await sideOf(withDash(scenarioNamed(name), captured), cli),
      `${name} with --progress -`,
    );
    checkGradedSide(name, unflagged);
    checkGradedSide(name, flagged);
    checkStream(captured.stream, {
      run: verb.run,
      exit: graded.has(name) ? 0 : flagged.exitCode,
      launches,
    });
    checkGradedProgress(name, captured.stream);
    assertSameRun(unflagged, flagged, "--progress - changed the run");
  },

  /** A sink in a missing directory adds one stderr line and nothing else. */
  async missing(
    verb: Verb,
    name: string,
    cli: Cli,
    dir: string,
  ): Promise<void> {
    const unflagged = await plain(name, cli);
    const target = path.join(dir, "missing", "progress.jsonl");
    const flagged = completed(
      await sideOf(withFlag(scenarioNamed(name), target), cli),
      `${name} with a missing directory`,
    );
    checkGradedSide(name, unflagged);
    checkGradedSide(name, flagged);
    checkMissingDirectory(verb.run, flagged, unflagged);
    assert.equal(
      existsSync(path.dirname(target)),
      false,
      "a directory was created at the target",
    );
  },
};

function limitOf(name: string): number {
  return 4 * (scenarioNamed(name).timeoutMs ?? 120000);
}

export {
  cases,
  checkMissingDirectory,
  checkStream,
  checkUsage,
  completed,
  limitOf,
  mainTs,
  plain,
  resolveCli,
  runCli,
  sandboxSkip,
  scenarioNamed,
  sideOf,
  verbs,
  withFlag,
};
export type { Cli, Observation };

export function registerVerbSuites(
  runs: readonly string[],
  requiredEventKinds?: readonly string[],
): void {
  const selected = verbs.filter((verb) => runs.includes(verb.run));
  if (selected.length !== runs.length)
    throw new Error(`unknown verb selection: ${runs.join(", ")}`);

  let scratch: string;
  before(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "agentics-progress-verbs-"));
  });
  after(() => {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  const streamed = new Set<string>();
  let launchingRowsRun = 0;

  for (const verb of selected) {
    describe(`progress stream of ${verb.words}`, { skip: sandboxSkip }, () => {
      const cli = resolveCli();
      const tmp = () => mkdtempSync(path.join(scratch, "sink-"));

      test(
        `${verb.launching}: a launching run streams balanced lanes`,
        { skip: launchSkip, timeout: limitOf(verb.launching) },
        async () => {
          const names = await cases.file(
            verb,
            verb.launching,
            true,
            cli,
            tmp(),
          );
          for (const name of names) streamed.add(name);
          launchingRowsRun++;
        },
      );

      test(
        `${verb.sink}: --progress <file> streams and changes nothing`,
        {
          skip: verb.sinkLaunches ? launchSkip : false,
          timeout: limitOf(verb.sink),
        },
        async () => {
          await cases.file(verb, verb.sink, verb.sinkLaunches, cli, tmp());
        },
      );

      test(
        `${verb.sink}: --progress - writes the stream to stderr`,
        {
          skip: verb.sinkLaunches ? launchSkip : false,
          timeout: limitOf(verb.sink),
        },
        async () => {
          await cases.dash(verb, verb.sink, verb.sinkLaunches, cli);
        },
      );

      test(
        `${verb.sink}: a sink in a missing directory adds one stderr line`,
        {
          skip: verb.sinkLaunches ? launchSkip : false,
          timeout: limitOf(verb.sink),
        },
        async () => {
          await cases.missing(verb, verb.sink, cli, tmp());
        },
      );
    });
  }

  if (requiredEventKinds) {
    test(
      `expected event kinds appear across ${runs.join(", ")} launching rows`,
      { skip: launchSkip || sandboxSkip },
      () => {
        assert.equal(launchingRowsRun, selected.length);
        assert.deepEqual([...streamed].sort(), [...requiredEventKinds].sort());
      },
    );
  }
}
