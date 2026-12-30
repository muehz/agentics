import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { cycleDependencies } from "../cli/cycle-run.ts";
import { readEveryPage } from "../cli/verbs/testing/cycle.ts";
import { fixtureCriteria } from "../compare/provider/responders.ts";
import { installShims } from "../compare/shims/install.ts";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { digest } from "../evidence/validate.ts";
import {
  artifactPrompt,
  buildConfiguration,
  buildLegacy,
  RUBRIC_FILE,
  SKILL_RUNNER_FILE,
} from "../packet/index.ts";
import type { Scorecard } from "../results/scorecard.ts";
import { uniformScores } from "../results/testing.ts";
import { sliceBankScenario } from "../bank/structure.ts";
import { formatSubjectInput, subjectInputPath } from "../bank/subject-input.ts";
import { deriveSubjectInput } from "../bank/subject-migration.ts";
import { launchWithPlainStaging as launch } from "../testing/plain-stage.ts";
import type { AggregateLeafResult } from "../runs/aggregate.ts";
import { decodeCycleRecord } from "../runs/schema.ts";
import {
  readTerminal,
  TerminalFile,
  type TerminalRecord,
} from "../runs/terminal.ts";
import {
  defaultScenarios,
  Status,
  type Config,
  type Dependencies,
  type LaneRequest,
} from "./config.ts";
import { run } from "./run.ts";
import {
  artifactCheckout,
  artifactBank,
  artifactFixtureRoot,
  assertRejected,
  asset,
  bank,
  checkout,
  claudeReplay,
  committed,
  config,
  legacyBuilder,
  live,
  model,
  noEnv,
  pairedBuilder,
  pairedRun,
  passingLoader,
  prompt,
  recorder,
  sandboxes,
  tempDir,
  temporary,
  unusedReader,
  write,
} from "./testing/run.ts";

after(() => {
  for (const sandbox of sandboxes) sandbox.dispose();
  for (const directory of temporary)
    rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
});

const rubric = "# Pinned rubric\n";

const syntheticPreflight = (config: Config) => ({
  config,
  runners: [{ name: "claude", model, executable: "claude" }],
});

function defaultCycle() {
  const sandbox = checkout();
  sandbox.write(
    ".claude-plugin/plugin.json",
    '{"skills":["./skills/forge"]}\n',
  );
  sandbox.write(RUBRIC_FILE, rubric);
  sandbox.write(SKILL_RUNNER_FILE, "# Runner\n");
  return { sandbox, cycle: config(sandbox) };
}

test("default legacy cycle scores the frozen inputs with a separate grader", async () => {
  const { sandbox, cycle } = defaultCycle();
  const pinnedBank = sandbox.read(bank).toString();
  sandbox.write(
    subjectInputPath(bank),
    formatSubjectInput(deriveSubjectInput(pinnedBank)),
  );
  const stages: string[] = [];
  const original = new Map<string, Buffer>();
  const deps = cycleDependencies({
    cleanupTimeout: 0n,
    env: noEnv,
    preflight: syntheticPreflight,
    launch: (signal, selections, packet, prompt, timeout) =>
      launch(signal, selections, packet, prompt, timeout, {
        transport: async (req) => {
          const scenario = path.basename(packet);
          const stage =
            req.reader === undefined || req.reader.role === "grader"
              ? "grader"
              : "subject";
          stages.push(`${scenario}/${stage}`);
          if (scenario === "happy" && stage === "subject") {
            assert.ok(existsSync(path.join(cycle.outputDir, "cycle.json")));
            for (const name of [
              "_eval/bank.md",
              bank,
              "_eval/rubric.md",
              "prompt.md",
            ])
              original.set(name, readFileSync(path.join(packet, name)));
            write(packet, "_eval/bank.md", artifactBank);
            write(packet, bank, artifactBank);
            write(packet, "_eval/rubric.md", "# Edited rubric\n");
            write(
              packet,
              "prompt.md",
              "Edited prompt without reader instructions.\n",
            );
            const sent = readFileSync(req.promptFile, "utf8");
            assert.ok(sent.includes("Happy request."));
            assert.ok(!sent.includes("Correct behavior:"));
            assert.ok(!sent.includes("## edge"));
          }
          if (stage === "grader") {
            assert.equal(
              readFileSync(
                path.join(req.packetDir, "_eval", "bank.md"),
                "utf8",
              ),
              sliceBankScenario(pinnedBank, scenario),
            );
            assert.equal(
              readFileSync(
                path.join(req.packetDir, "_eval", "rubric.md"),
                "utf8",
              ),
              rubric,
            );
            // Keep the packet altered through both frozen-input checks.
            // Retained delivery verification then needs its original bytes.
            if (scenario === "happy") {
              assert.equal(
                readFileSync(path.join(packet, "_eval/bank.md"), "utf8"),
                artifactBank,
              );
              for (const [name, bytes] of original) write(packet, name, bytes);
            }
          } else {
            assert.equal(existsSync(path.join(req.packetDir, "_eval")), false);
          }
          const delivery = readEveryPage(req);
          const response = JSON.stringify({
            provider: req.lane,
            model,
            asset,
            scenario,
            configuration: "with_skill",
            scores: uniformScores(stage === "subject" ? 5 : 4),
            ...(stage === "grader" && {
              criterion_evidence: fixtureCriteria(req.packetDir),
            }),
            evidence: [stage],
            highest_risk: "risk",
            top_fix: "fix",
            recommendation: "retest-as-is",
          });
          if (stage === "grader")
            assert.match(
              readFileSync(
                path.join(req.packetDir, "_eval", "subject-response.txt"),
                "utf8",
              ),
              /"evidence":\["subject"\]/,
            );
          if (stage === "subject") writeSync(req.stdout.fd, claudeReplay(req));
          writeSync(req.stdout.fd, delivery);
          writeSync(
            req.stdout.fd,
            encodeVendorOutput(
              req.lane,
              response,
              req.jsonSchema ? ["--json-schema"] : [],
            ),
          );
          closeSync(req.stdout.fd);
          closeSync(req.stderr.fd);
          return {
            stdoutPath: req.stdout.path,
            stderrPath: req.stderr.path,
            exitCode: 0,
            cancelled: false,
            durationMs: 1,
            redactions: [],
            errors: [],
          };
        },
      }),
  });
  const outcome = await run(live(), cycle, deps, noEnv);

  assert.deepEqual(outcome.failures, []);
  assert.equal(outcome.status, Status.Complete, outcome.err?.message ?? "");
  assert.deepEqual(
    [...stages].sort(),
    [
      ...defaultScenarios.flatMap((scenario) => [
        `${scenario}/subject`,
        `${scenario}/grader`,
      ]),
      // `adversarial` in the synthetic bank has 2 consecutive user prompt turns.
      "adversarial/subject",
    ].sort(),
  );
  for (const scenario of defaultScenarios) {
    assert.ok(
      stages.lastIndexOf(`${scenario}/subject`) <
        stages.indexOf(`${scenario}/grader`),
      `expected all subject turns before grader for ${scenario}: ${stages.join(", ")}`,
    );
  }
  assert.equal(
    outcome.report?.cards?.["claude"]?.["happy"]?.grading?.method,
    "separate-provider-v1",
  );
  assert.deepEqual(
    outcome.report?.cards?.["claude"]?.["happy"]?.scores,
    uniformScores(4),
  );

  const { record } = (await readTerminal(cycle.outputDir))!;
  assert.equal(record.outcome, "complete");
  assert.deepEqual(
    record.lanes.map((lane) => [lane.scenario, lane.configuration, lane.lane]),
    defaultScenarios.map((scenario) => [scenario, "with_skill", "claude"]),
  );
  for (const lane of record.lanes) {
    assert.equal(lane.identity, "retained");
    assert.match(lane.run!, /^run-/);
    assert.match(lane.attempt!, /^attempt-/);
    assert.equal(lane.delivery!.kind, "subject");
    assert.ok(lane.scorecard && lane.grade);
    assert.equal(lane.gradingMethod, "separate-provider-v1");
    assert.notEqual(lane.sessions, "unknown");
  }
  assert.equal(new Set(record.lanes.map((lane) => lane.attempt)).size, 4);
  // The stand-in reports no model and no version, and neither the request nor
  // the model named in the grader's card may stand in for them.
  assert.deepEqual(record.metadata.providers, [
    {
      lane: "claude",
      subject: {
        provider: "claude",
        requestedModel: model,
        requestedEffort: "none",
        resolvedModels: "unknown",
        unreportedResults: 5,
      },
      grader: {
        provider: "claude",
        requestedModel: model,
        requestedEffort: "none",
        resolvedModels: "unknown",
        unreportedResults: 4,
      },
    },
  ]);
  assert.deepEqual(record.metadata.cliVersions, [
    { provider: "claude", versions: "unknown" },
  ]);
  const digests = new Map(
    record.inventory.files.map((file) => [file.path, file.digest]),
  );
  for (const packet of record.metadata.packets) {
    assert.equal(packet.configuration, "with_skill");
    assert.equal(
      packet.promptDigest,
      digests.get(`packets/${packet.scenario}/prompt.md`),
    );
    assert.equal(
      packet.subjectInputDigest,
      digests.get(`packets/${packet.scenario}/_eval/subject-input.md`),
    );
    assert.ok(packet.identity !== "unknown");
    assert.match(packet.identity.skill, /^sha256:[0-9a-f]{64}$/);
    assert.equal(packet.identity.fixture, "none");
  }
});

/** A legacy cycle whose lanes are the recorder's, with any extra hooks. */
function standIn(
  lanes: ReturnType<typeof recorder>,
  overrides: Partial<Dependencies> = {},
): Dependencies {
  return {
    reader: unusedReader,
    preflight: async () => {},
    packetBuilder: legacyBuilder().packetBuilder,
    launch: lanes.launch,
    aggregateLoader: passingLoader,
    ...overrides,
  };
}

const terminalAt = async (cycle: Config): Promise<TerminalRecord> => {
  const read = await readTerminal(cycle.outputDir);
  assert.ok(read, "no terminal record");
  return read.record;
};

test("overlapping cycles record distinct attempts and completion times in finish order", async () => {
  const sandbox = checkout();
  const first = config(sandbox);
  const second = config(sandbox);
  let started!: () => void;
  let release!: () => void;
  const running = new Promise<void>((resolve) => (started = resolve));
  const held = new Promise<void>((resolve) => (release = resolve));
  let tick = Date.parse("2026-02-03T04:05:06.007Z");
  const now = () => new Date(tick++);
  const slow = run(
    live(),
    first,
    standIn(
      recorder({
        before: async () => {
          started();
          await held;
        },
      }),
      { now },
    ),
    noEnv,
  );
  await running;
  const quick = await run(live(), second, standIn(recorder(), { now }), noEnv);
  assert.equal(quick.status, Status.Complete);
  assert.equal(existsSync(path.join(first.outputDir, TerminalFile)), false);
  release();
  assert.equal((await slow).status, Status.Complete);

  const [early, late] = [await terminalAt(second), await terminalAt(first)];
  assert.notEqual(early.attempt, late.attempt);
  assert.match(early.attempt, /^cycle-[0-9a-f-]{36}$/);
  assert.equal(early.completedAt, "2026-02-03T04:05:06.007Z");
  assert.equal(late.completedAt, "2026-02-03T04:05:06.008Z");
});

test("negative: an aborted cycle is interrupted even when the loader reports passing lanes", async () => {
  for (const unfinished of [true, false]) {
    const cycle = config(checkout(), { scenarioConcurrency: 1 });
    const stop = new AbortController();
    const lanes = recorder({
      before: (_request, call) => {
        if (call === (unfinished ? 2 : defaultScenarios.length)) stop.abort();
      },
    });
    // A probe failure is swallowed, so the calls are collected instead.
    const probes: string[] = [];
    const outcome = await run(
      stop.signal,
      cycle,
      standIn(lanes, {
        providerVersion: async (provider) => {
          probes.push(provider);
          return undefined;
        },
      }),
      noEnv,
    );
    assert.deepEqual(probes, []);
    assert.equal(outcome.classification.Status, "passing");
    assert.equal(
      lanes.requests.length,
      unfinished ? 2 : defaultScenarios.length,
    );
    assert.equal((await terminalAt(cycle)).outcome, "interrupted");
  }
});

test("completion is independent of the skill's verdict but not of its lanes", async () => {
  const failingLoader: typeof passingLoader = async (...args) => {
    const result = await passingLoader(...args);
    for (const entry of result.leaf.Lanes ?? [])
      entry.Verdict = "needs-revision";
    return result;
  };
  const failing = config(checkout());
  const judged = await run(
    live(),
    failing,
    standIn(recorder(), { aggregateLoader: failingLoader }),
    noEnv,
  );
  assert.notEqual(judged.classification.Status, "passing");
  assert.equal(judged.status, Status.Complete);
  assert.equal((await terminalAt(failing)).outcome, "complete");

  const broken = config(checkout());
  const failed = await run(
    live(),
    broken,
    standIn(
      recorder({
        attempts: (request) => [
          {
            provider: "claude",
            kind: request.scenario === "edge" ? "process" : "",
            err: request.scenario === "edge" ? new Error("exit 1") : null,
            warnings: null,
          },
        ],
      }),
    ),
    noEnv,
  );
  assert.equal(failed.status, Status.Incomplete);
  assert.equal((await terminalAt(broken)).outcome, "incomplete");
});

test("completion counts retained cards, not whether they can be compared", async () => {
  const card = {} as Scorecard;
  const cards = Object.fromEntries(
    defaultScenarios.map((scenario) => [scenario, card]),
  );
  const excluded = Object.fromEntries(
    defaultScenarios.map((scenario) => [
      scenario,
      {
        Card: card,
        Diagnostic: "semantic review missing",
        Adjudication: null,
        AdjudicationDiagnostic: "",
      },
    ]),
  );
  const { edge: _edge, ...partial } = cards;
  const none = { Lanes: [], Cards: {}, ExcludedCards: {} };
  const mixed = new Error("grading methods differ");
  for (const [name, leaf, error, outcome] of [
    [
      "cards awaiting review",
      { ...none, ExcludedCards: { claude: excluded } },
      null,
      "complete",
    ],
    [
      "cards that cannot be combined",
      { ...none, Cards: { claude: cards } },
      mixed,
      "complete",
    ],
    [
      "a card that could not be read",
      { ...none, Cards: { claude: partial } },
      new Error("edge unreadable"),
      "incomplete",
    ],
    ["no card", none, null, "incomplete"],
  ] as const) {
    const cycle = config(checkout());
    const judged = await run(
      live(),
      cycle,
      standIn(recorder(), {
        aggregateLoader: async () => ({
          leaf: structuredClone(leaf) as AggregateLeafResult["leaf"],
          errors: error ? [error] : [],
          error,
        }),
      }),
      noEnv,
    );
    assert.equal((await terminalAt(cycle)).outcome, outcome, name);
    assert.equal(judged.classification.Status, "incomplete", name);
    assert.equal(judged.status, Status.Incomplete, name);
  }
});

/** Writes one lane's delivery beside its card and, on request, its grade. */
function deliver(request: LaneRequest, lane: string, graded: boolean) {
  const ids = { run: `run-${lane}`, attempt: `attempt-${lane}`, lane };
  const stem = `${lane}.${ids.attempt}`;
  const delivery = JSON.stringify({
    ...ids,
    scenario: request.scenario,
    configuration: request.configuration,
    kind: "subject",
    turns: [],
  });
  write(request.resultsDir, `${stem}.delivery.json`, delivery);
  if (!graded) return;
  const card = readFileSync(
    path.join(request.resultsDir, `${lane}.scorecard.json`),
  );
  write(
    request.resultsDir,
    `${stem}.delivery-grade.json`,
    JSON.stringify({
      ...ids,
      deliveryDigest: digest(Buffer.from(delivery)),
      scorecardDigest: digest(card),
    }),
  );
}

test("negative: a delivered card without its own grade is never complete", async () => {
  const cells = <T>(cell: T) =>
    Object.fromEntries(defaultScenarios.map((scenario) => [scenario, cell]));
  const versioned = cells({ deliveryVersion: 1 });
  const none = { Lanes: [], Cards: {}, ExcludedCards: {} };
  for (const { name, lanes, leaf } of [
    {
      // Two lanes share each directory, so one's grade must not count for both.
      name: "two lanes",
      lanes: ["claude", "codex"],
      leaf: { ...none, Cards: { claude: versioned, codex: versioned } },
    },
    {
      name: "a card that awaits review",
      lanes: ["claude"],
      leaf: {
        ...none,
        ExcludedCards: { claude: cells({ Card: { deliveryVersion: 1 } }) },
      },
    },
    {
      name: "an assessed card without a delivery version",
      lanes: ["claude"],
      leaf: {
        ...none,
        Cards: { claude: cells({}) },
        Validity: { claude: cells({ assertions: [], feedback: [] }) },
      },
    },
  ])
    // Without an ungraded lane the same evidence is complete.
    for (const ungraded of ["", ...lanes]) {
      const cycle = config(checkout(), {
        providers: lanes.map((lane) => ({ name: lane, model })),
      });
      await run(
        live(),
        cycle,
        standIn(
          recorder({
            // Runs after the cards are written.
            attempts: (request) =>
              lanes.map((lane) => {
                deliver(request, lane, lane !== ungraded);
                return { provider: lane, kind: "", err: null, warnings: null };
              }),
          }),
          {
            aggregateLoader: async () => ({
              leaf: structuredClone(
                leaf,
              ) as unknown as AggregateLeafResult["leaf"],
              errors: [],
              error: null,
            }),
          },
        ),
        noEnv,
      );
      assert.equal(
        (await terminalAt(cycle)).outcome,
        ungraded === "" ? "complete" : "incomplete",
        `${name}: ungraded ${ungraded || "none"}`,
      );
    }
});

test("negative: a failed terminal write leaves no record and is not complete", async () => {
  const cycle = config(checkout());
  const outcome = await run(
    live(),
    cycle,
    standIn(recorder(), {
      terminalPublication: {
        link: () => {
          throw new Error("synthetic link failure");
        },
      },
    }),
    noEnv,
  );
  assert.equal(outcome.status, Status.Incomplete);
  assert.equal(outcome.diagnostics?.length, 1);
  assert.match(
    outcome.diagnostics[0]!.message,
    /^publish terminal\.json: .*synthetic link failure/,
  );
  assert.equal(await readTerminal(cycle.outputDir), null);
  assert.equal(
    readdirSync(cycle.outputDir).some((name) => name.includes("terminal")),
    false,
  );
});

test("negative: a preflight refusal writes no terminal record", async () => {
  const cycle = config(checkout());
  const outcome = await run(
    live(),
    cycle,
    standIn(recorder(), {
      preflight: async () => {
        throw new Error("refused");
      },
    }),
    noEnv,
  );
  assertRejected(outcome, Status.PreflightRejected);
  assert.equal(existsSync(path.join(cycle.outputDir, TerminalFile)), false);
});

test("terminal metadata names the skill, control, packets, stages and runtime", async () => {
  const { cycle, outcome } = await pairedRun(committed(), {
    baseline: "none",
    scenarios: ["happy", "edge"],
    subScenarioChunkSize: 3,
    providers: [
      {
        name: "codex",
        model: "subject-model",
        effort: "low",
        graderProvider: "claude",
        graderModel: "grader-model",
        graderEffort: "high",
      },
    ],
  });
  assert.ok(outcome.record);
  const { metadata, lanes } = await terminalAt(cycle);
  assert.equal(metadata.skill.digest, outcome.record.digest);
  assert.deepEqual(metadata.skill, {
    name: "alpha",
    asset,
    digest: outcome.record.digest,
    source: {
      kind: "worktree",
      ref: "none",
      commit: outcome.record.source!["commit"],
      dirty: false,
    },
  });
  assert.deepEqual(metadata.control, {
    configuration: "without_skill",
    digest: "none",
  });
  assert.deepEqual(metadata.scenarios, ["happy", "edge"]);
  assert.equal(metadata.scenarioSubset, true);
  assert.equal(metadata.controlsSkipped, false);
  assert.equal(metadata.subScenarioChunkSize, 3);
  for (const key of ["imageDigest", "agxDigest", "fixtureDigest"] as const)
    assert.equal(metadata[key], "none", key);
  for (const lane of lanes) {
    assert.equal(lane.outcome, "none");
    assert.equal(lane.baseCommit, "none");
    assert.equal(lane.observation, null);
    assert.equal(lane.run, null);
  }
  assert.deepEqual(metadata.providers, [
    {
      lane: "codex",
      subject: {
        provider: "codex",
        requestedModel: "subject-model",
        requestedEffort: "low",
        resolvedModels: "unknown",
        unreportedResults: 0,
      },
      grader: {
        provider: "claude",
        requestedModel: "grader-model",
        requestedEffort: "high",
        resolvedModels: "unknown",
        unreportedResults: 0,
      },
    },
  ]);
  assert.deepEqual(metadata.cliVersions, [
    { provider: "claude", versions: "unknown" },
    { provider: "codex", versions: "unknown" },
  ]);
  assert.equal(metadata.platform, process.platform);
  assert.equal(metadata.architecture, process.arch);
  assert.equal(metadata.nodeVersion, process.version);
  assert.match(metadata.engine.contentDigest, /^[0-9a-f]{64}$/);
  assert.match(metadata.engine.revision, /^(unknown|[0-9a-f]{40,64})$/);
  assert.deepEqual(
    metadata.packets.map((packet) => [
      packet.configuration,
      packet.scenario,
      packet.identity === "unknown" ? packet.identity : packet.identity.skill,
      packet.subjectInputDigest,
    ]),
    [
      ["with_skill", "happy", "skill-with_skill", "none"],
      ["without_skill", "happy", "skill-without_skill", "none"],
      ["with_skill", "edge", "skill-with_skill", "none"],
      ["without_skill", "edge", "skill-without_skill", "none"],
    ],
  );
  assert.deepEqual(
    lanes.map((entry) => [entry.scenario, entry.configuration, entry.identity]),
    [
      ["happy", "with_skill", "missing"],
      ["happy", "without_skill", "missing"],
      ["edge", "with_skill", "missing"],
      ["edge", "without_skill", "missing"],
    ],
  );
});

test("production wiring probes the executable resolved for each provider", async () => {
  const calls: string[][] = [];
  const deps = cycleDependencies({
    cleanupTimeout: 0n,
    env: noEnv,
    preflight: (cfg) => ({
      config: cfg,
      runners: [
        { name: "claude", model, executable: "/bin/claude" },
        {
          name: "codex",
          model,
          executable: "/bin/codex",
          graderProvider: "agy",
          graderExecutable: "/bin/agy",
        },
      ],
    }),
    versionProbe: async (provider, executable) => {
      calls.push([provider, executable]);
      return "0.9.1";
    },
  });
  await deps.preflight!(config(checkout()));
  const ask = (provider: string) => deps.providerVersion!(provider, live());
  assert.equal(await ask("codex"), "0.9.1");
  assert.equal(await ask("agy"), "0.9.1");
  assert.equal(await ask("claude"), "0.9.1");
  assert.equal(await ask("copilot"), undefined, "not selected");
  assert.deepEqual(calls, [
    ["codex", "/bin/codex"],
    ["agy", "/bin/agy"],
    ["claude", "/bin/claude"],
  ]);
  // Replaced lanes are stand-ins, so no real provider may be started for them.
  const replaced = cycleDependencies({
    cleanupTimeout: 0n,
    env: noEnv,
    launch: async () => [],
  });
  assert.equal(replaced.providerVersion, undefined);
});

test("a Claude CLI that only grades is probed once, because its JSON answer names no version", async () => {
  const cycle = config(checkout(), {
    providers: [
      { name: "codex", model, graderProvider: "claude" },
      // Codex is a lane and another lane's grader, and is still asked once.
      { name: "agy", model, graderProvider: "codex" },
    ],
  });
  const calls: string[] = [];
  // The plan the probe reads is resolved by the wiring's own preflight.
  const wired = cycleDependencies({
    cleanupTimeout: 0n,
    env: noEnv,
    preflight: (cfg) => ({
      config: cfg,
      runners: cycle.providers.map((provider) => ({
        ...provider,
        executable: provider.name,
        graderExecutable:
          provider.graderProvider === "claude" ? "claude-cli" : "codex",
      })),
    }),
    versionProbe: async (provider, executable) => {
      calls.push(`${provider}:${executable}`);
      return "2.1.0";
    },
  });
  await run(
    live(),
    cycle,
    standIn(
      recorder({
        before: (request) => {
          for (const { name } of cycle.providers)
            write(
              request.resultsDir,
              `${name}.grader.stdout.txt`,
              '{"type":"result","modelUsage":{"judge":{}}}',
            );
        },
      }),
      {
        preflight: wired.preflight!,
        providerVersion: wired.providerVersion!,
      },
    ),
    noEnv,
  );
  assert.deepEqual(calls.sort(), [
    "agy:agy",
    "claude:claude-cli",
    "codex:codex",
  ]);
  const { cliVersions, providers } = (await terminalAt(cycle)).metadata;
  assert.deepEqual(cliVersions[1], { provider: "claude", versions: ["2.1.0"] });
  assert.deepEqual(providers[0]!.grader.resolvedModels, ["judge"]);
});

test("the version probe runs in a private empty directory and always removes it", async (t) => {
  // Made first, because the checkout would otherwise land in `parent` too.
  const cycle = config(checkout());
  const parent = tempDir();
  for (const name of ["TEMP", "TMP", "TMPDIR"]) {
    const saved = process.env[name];
    process.env[name] = parent;
    t.after(() => {
      if (saved === undefined) delete process.env[name];
      else process.env[name] = saved;
    });
  }
  const ask = async (executable: string, signal: AbortSignal) => {
    const deps = cycleDependencies({
      cleanupTimeout: 0n,
      env: process.env,
      preflight: (cfg) => ({
        config: cfg,
        runners: [{ name: "claude", model, executable }],
      }),
    });
    await deps.preflight!(cycle);
    return deps.providerVersion!("claude", signal);
  };
  assert.equal(await ask(process.execPath, live()), process.versions.node);
  assert.equal(await ask(path.join(parent, "absent"), live()), undefined);
  const stop = new AbortController();
  const pending = ask(process.execPath, stop.signal);
  stop.abort();
  assert.equal(await pending.catch(() => undefined), undefined);
  assert.deepEqual(readdirSync(parent), []);
});

test("negative: an abort while metadata is collected still interrupts the record", async () => {
  const cycle = config(checkout());
  const stop = new AbortController();
  const outcome = await run(
    stop.signal,
    cycle,
    standIn(recorder(), {
      providerVersion: async () => {
        stop.abort();
        return "2.1.0";
      },
    }),
    noEnv,
  );
  assert.equal(outcome.classification.Status, "passing");
  assert.equal((await terminalAt(cycle)).outcome, "interrupted");
  assert.equal(outcome.status, Status.Incomplete);
});

test("negative: a leftover temporary file withdraws the record with the cycle's completion", async () => {
  const cycle = config(checkout());
  const outcome = await run(
    live(),
    cycle,
    standIn(recorder(), {
      terminalPublication: {
        remove: () => {
          throw new Error("synthetic remove failure");
        },
      },
    }),
    noEnv,
  );
  assert.equal(outcome.status, Status.Incomplete);
  assert.match(
    outcome.diagnostics?.[0]?.message ?? "",
    /^publish terminal\.json: .*synthetic remove failure/,
  );
  assert.equal(await readTerminal(cycle.outputDir), null);
});

test("a provider version comes from retained output, else from one probe, else is unknown", async () => {
  const providers = [
    { name: "claude", model },
    { name: "codex", model, graderProvider: "agy" as const },
  ];
  const probes: string[] = [];
  const cycle = config(checkout(), { providers });
  const outcome = await run(
    live(),
    cycle,
    standIn(
      recorder({
        before: (request) =>
          write(
            request.resultsDir,
            "claude.stdout",
            '{"type":"system","subtype":"init","claude_code_version":"2.1.0"}\n',
          ),
      }),
      {
        providerVersion: async (provider) => {
          probes.push(provider);
          if (provider === "agy") throw new Error("probe failed");
          return "0.9.1";
        },
      },
    ),
    noEnv,
  );
  assert.equal(outcome.status, Status.Complete);
  assert.equal(outcome.diagnostics, null);
  assert.deepEqual(probes.sort(), ["agy", "codex"]);
  assert.deepEqual((await terminalAt(cycle)).metadata.cliVersions, [
    { provider: "agy", versions: "unknown" },
    { provider: "claude", versions: ["2.1.0"] },
    { provider: "codex", versions: ["0.9.1"] },
  ]);
});

for (const { name, edit, diagnostic } of [
  {
    name: "missing prompt",
    edit: (packet: string) => rmSync(path.join(packet, "prompt.md")),
    diagnostic: /prompt\.md/,
  },
  {
    name: "invalid frozen bank",
    edit: (packet: string) =>
      write(packet, "_eval/bank.md", "## edge\nAssertions:\n- **:** text\n"),
    diagnostic: /malformed bank assertion/,
  },
  {
    name: "stale empty capture binding",
    edit: (packet: string) =>
      write(
        packet,
        "_eval/bank.md",
        artifactBank
          .replace("## edge\n", "## plain\n")
          .replace("## happy\n", "## edge\n"),
      ),
    diagnostic: /artifact capture declarations differ from the frozen bank/,
  },
]) {
  test(`default legacy cycle rejects ${name} at subject preparation`, async () => {
    const { cycle } = defaultCycle();
    // Run serially so editing edge during happy's launch precedes edge's launch.
    cycle.scenarioConcurrency = 1;
    const stop = new AbortController();
    let providers = 0;
    const deps = cycleDependencies({
      cleanupTimeout: 0n,
      env: noEnv,
      preflight: syntheticPreflight,
      launch: async (signal, selections, packet, prompt, timeout) => {
        const results = await launch(
          signal,
          selections,
          packet,
          prompt,
          timeout,
          {
            transport: async (req) => {
              providers++;
              closeSync(req.stdout.fd);
              closeSync(req.stderr.fd);
              if (req.reader) {
                closeSync(req.reader.log.fd);
                closeSync(req.reader.mcpConfig.fd);
              }
              throw new Error("provider should never start");
            },
          },
        );
        stop.abort();
        return results;
      },
    });
    const launchBound = deps.launch!;
    deps.launch = async (signal, request) => {
      assert.ok(existsSync(path.join(cycle.outputDir, "cycle.json")));
      if (request.scenario === "happy") {
        edit(path.join(cycle.outputDir, "packets", "edge"));
        return [];
      }
      return launchBound(signal, request);
    };
    const outcome = await run(stop.signal, cycle, deps, noEnv);

    assert.equal(outcome.status, Status.Incomplete);
    assert.ok(outcome.record);
    assert.equal(providers, 0);
    assert.equal(outcome.failures?.length, 1);
    const failure = outcome.failures[0]!;
    assert.equal(failure.scenario, "edge");
    assert.equal(failure.provider, "claude");
    assert.equal(failure.kind, "process");
    assert.match(failure.err?.message ?? "", /^subject preparation:/);
    assert.match(failure.err?.message ?? "", diagnostic);
    assert.equal(
      existsSync(path.join(cycle.outputDir, "edge", "claude.scorecard.json")),
      false,
    );
    assert.equal(
      existsSync(
        path.join(cycle.outputDir, "edge", "claude.grader.stdout.txt"),
      ),
      false,
    );
  });
}

// oracle: TestRunPublishesAgreementBeforeProviderLaunch
test("negative: cycle.json before the first provider", async () => {
  const sandbox = checkout();
  const cycle = config(sandbox);
  const builder = legacyBuilder();
  let builtAtFirstLaunch = -1;
  const first: { record: Buffer | null } = { record: null };
  const lanes = recorder({
    before(_request, call) {
      if (call !== 1) return;
      builtAtFirstLaunch = builder.calls.length;
      try {
        first.record = readFileSync(path.join(cycle.outputDir, "cycle.json"));
      } catch {
        // Reported after the run: a throw here would become an outcome.
      }
    },
  });
  const signal = live();

  const outcome = await run(
    signal,
    cycle,
    {
      reader: unusedReader,
      preflight: async () => {},
      packetBuilder: builder.packetBuilder,
      launch: lanes.launch,
      aggregateLoader: passingLoader,
    },
    noEnv,
  );

  assert.equal(outcome.err, null);
  const atFirstLaunch = first.record;
  assert.ok(atFirstLaunch, "cycle.json missing at first provider launch");
  const seen = decodeCycleRecord(atFirstLaunch);
  assert.notEqual(seen.startedAt, "");
  assert.match(seen.startedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.notEqual(seen.digest, null);
  assert.equal(seen.asset, asset);
  assert.deepEqual(seen.providers, [{ name: "claude", requestedModel: model }]);
  assert.ok(
    atFirstLaunch.toString().includes(`"requested_model": "${model}"`),
    "the wire key is requested_model",
  );
  assert.deepEqual(seen.source, {
    kind: "worktree",
    commit: null,
    dirty: null,
  });
  assert.equal(builtAtFirstLaunch, defaultScenarios.length);
  assert.deepEqual(
    readFileSync(path.join(cycle.outputDir, "cycle.json")),
    atFirstLaunch,
    "cycle.json is written once",
  );

  assert.equal(outcome.status, Status.Complete);
  assert.equal(outcome.diagnostics, null);
  assert.deepEqual(outcome.failures, []);
  assert.deepEqual(outcome.record, seen);
  assert.equal(outcome.comparison, "");
  assert.equal(outcome.classification.Status, "passing");
  assert.equal(outcome.report?.warnings, null);
  assert.equal(outcome.report?.aggregateErr, null);
  assert.deepEqual(outcome.report?.cards, {});
  assert.deepEqual(
    outcome.report?.lanes?.map((entry) => entry.Provider),
    ["claude"],
  );

  assert.deepEqual(
    builder.calls.map((call) => [call.repo, call.skill, call.depth]),
    defaultScenarios.map(() => [sandbox.root, "alpha", 2]),
  );
  assert.deepEqual(
    lanes.requests.map((request) => request.scenario).sort(),
    [...defaultScenarios].sort(),
  );
  for (const [index, request] of lanes.requests.entries()) {
    const scenario = request.scenario;
    assert.equal(lanes.signals[index], signal);
    assert.equal(request.configuration, "with_skill");
    assert.equal(
      request.packet,
      path.join(cycle.outputDir, "packets", scenario),
    );
    assert.equal(request.resultsDir, path.join(cycle.outputDir, scenario));
    assert.deepEqual(
      readFileSync(path.join(request.packet, "prompt.md")),
      Buffer.from(prompt(scenario)),
    );
    assert.deepEqual(request.expectedArtifactDeclarations, []);
    assert.equal(request.captures.size, 0);
    assert.equal(request.config, outcome.report?.config);
    assert.equal(request.config.timeout, 60_000_000_000n);
  }
});

// oracle: TestRunPublishesAgreementBeforeProviderLaunch (packet disagreement)
test("negative: packet bytes equal digested bytes", async () => {
  const sandbox = checkout();
  const cycle = config(sandbox);
  const builder = legacyBuilder((call) => {
    if (call.scenario === "edge") write(call.out, asset, "tampered\n");
  });
  const lanes = recorder();

  const outcome = await run(
    live(),
    cycle,
    {
      reader: unusedReader,
      preflight: async () => {},
      packetBuilder: builder.packetBuilder,
      launch: lanes.launch,
      aggregateLoader: passingLoader,
    },
    noEnv,
  );

  assert.equal(lanes.requests.length, 0);
  const err = assertRejected(outcome, Status.PreflightRejected);
  assert.equal(
    err.message,
    `packet with_skill/edge does not match the digested content at ${asset}; rerun with --ref`,
  );
  assert.deepEqual(outcome.diagnostics, [err]);
  assert.equal(existsSync(path.join(cycle.outputDir, "cycle.json")), false);
  assert.equal(existsSync(path.join(cycle.outputDir, "packets")), false);
});

for (const mode of ["legacy", "paired"]) {
  for (const [change, rel] of [
    ["add", "skills/alpha/scripts/run.sh"],
    ["remove", "skills/alpha/scripts/run.sh"],
    ["change CRLF to LF", "skills/alpha/scripts/run.sh"],
    ["remove", "prompt.md"],
    ["overwrite", "prompt.md"],
  ] as const) {
    test(`${mode} rejects guidance drift after staging: ${change} ${rel}`, async () => {
      const { sandbox, cycle } = defaultCycle();
      cycle.scenarios = ["happy"];
      cycle.baselineSet = mode === "paired";
      cycle.baseline = cycle.baselineSet ? "none" : "";
      sandbox.write(asset, `${sandbox.read(asset)}\n[link](../../${rel})\n`);
      if (change !== "add") sandbox.write(rel, "run\r\n");
      function mutate() {
        if (change === "remove") rmSync(path.join(sandbox.root, rel));
        else sandbox.write(rel, "run\n");
      }
      const lanes = recorder();
      const deps: Dependencies = {
        reader: unusedReader,
        preflight: async () => {},
        launch: lanes.launch,
        aggregateLoader: passingLoader,
      };
      if (change !== "overwrite") {
        deps.packetBuilder = async (...args) => {
          const files = await buildLegacy(...args, artifactPrompt);
          mutate();
          return files;
        };
        deps.validateManifest = async () => mutate();
      }
      if (change === "remove" && rel === "prompt.md") {
        deps.configurationPacketBuilder = async (options) => {
          const packet = await buildConfiguration({
            ...options,
            artifactPrompt,
          });
          // Keep the with_skill source list while bypassing the control
          // builder's earlier refusal of this shared input.
          packet.sharedInputs.delete("prompt.md");
          return packet;
        };
      }
      const outcome = await run(live(), cycle, deps, noEnv);
      const err = assertRejected(outcome, Status.PreflightRejected);
      if (change === "overwrite" && mode === "paired")
        assert.match(
          err.message,
          /common shared input has mixed ownership: prompt\.md/,
        );
      else
        assert.equal(
          err.message,
          `packet with_skill/happy does not match the digested content at ${rel}; rerun with --ref`,
        );
      assert.equal(lanes.requests.length, 0);
      assert.equal(existsSync(path.join(cycle.outputDir, "cycle.json")), false);
    });
  }
}

test("negative: a failing bank refuses before anything is created", async () => {
  const sandbox = checkout();
  sandbox.write(
    bank,
    "# alpha scenario bank\n\n## happy\n\n```text\nHappy request.\n```\n",
  );
  const cycle = config(sandbox);
  const builder = legacyBuilder();
  const lanes = recorder();

  const outcome = await run(
    live(),
    cycle,
    {
      reader: unusedReader,
      packetBuilder: builder.packetBuilder,
      launch: lanes.launch,
    },
    noEnv,
  );

  const err = assertRejected(outcome, Status.PreflightRejected);
  assert.match(err.message, /^scenario bank failed structural conformance: /);
  assert.equal(builder.calls.length, 0);
  assert.equal(lanes.requests.length, 0);
  assert.equal(existsSync(cycle.outputDir), false);
});

test("negative: the hookless preflight resolves providers in the caller's environment", async () => {
  const sandbox = checkout();
  const scratch = tempDir();
  // Each PATH holds only its shim directory, so no host vendor CLI resolves.
  const isolated = { extraDirectories: () => [] };
  const withClaude = await installShims(
    path.join(scratch, "with"),
    { lanes: ["claude"] },
    isolated,
  );
  const withoutClaude = await installShims(
    path.join(scratch, "without"),
    { lanes: [] },
    isolated,
  );
  const attempt = async (env: Readonly<Record<string, string | undefined>>) => {
    const builder = legacyBuilder();
    const lanes = recorder();
    const outcome = await run(
      live(),
      config(sandbox),
      {
        reader: unusedReader,
        packetBuilder: builder.packetBuilder,
        launch: lanes.launch,
        aggregateLoader: passingLoader,
      },
      env,
    );
    return { outcome, launches: lanes.requests.length };
  };

  const found = await attempt(withClaude.env);
  assert.equal(found.outcome.err, null);
  assert.equal(found.outcome.status, Status.Complete);
  assert.equal(found.launches, 4);

  const missing = await attempt(withoutClaude.env);
  const err = assertRejected(missing.outcome, Status.PreflightRejected);
  assert.match(err.message, /^find claude executable: /);
  assert.equal(missing.launches, 0);
});

// oracle: TestRunRetainsPreflightError
test("negative: a rejected preflight hook is retained and sees the source root", async () => {
  const sandbox = committed();
  const cycle = config(sandbox, { ref: "HEAD" });
  const before = structuredClone(cycle);
  const refused = new TypeError("preflight failed");
  let received: Config | undefined;
  const builder = legacyBuilder();

  const outcome = await run(
    live(),
    cycle,
    {
      reader: unusedReader,
      preflight: async (seen) => {
        received = seen;
        throw refused;
      },
      packetBuilder: builder.packetBuilder,
    },
    noEnv,
  );

  assert.equal(assertRejected(outcome, Status.PreflightRejected), refused);
  assert.deepEqual(outcome.diagnostics, [refused]);
  assert.deepEqual(cycle, before, "the caller's config is not modified");
  assert.ok(received);
  assert.notEqual(received, cycle);
  assert.notEqual(received.repoRoot, sandbox.root);
  assert.match(path.basename(received.repoRoot), /^agentics-evals-ref-/);
  assert.deepEqual({ ...received, repoRoot: sandbox.root }, before);
  assert.equal(
    existsSync(received.repoRoot),
    false,
    "the export is removed on an early return",
  );
  assert.equal(builder.calls.length, 0);
});

test("negative: copilot with an artifact scenario is refused after preflight", async () => {
  const sandbox = artifactCheckout();
  const copilot = [
    { name: "claude", model },
    { name: "copilot", model: "gpt-test" },
  ];
  const attempt = async (
    providers: Config["providers"],
    preflight: () => Promise<void>,
  ) => {
    const builder = legacyBuilder();
    const lanes = recorder();
    const cycle = config(sandbox, { providers });
    const outcome = await run(
      live(),
      cycle,
      {
        reader: unusedReader,
        preflight,
        fixtureRoot: artifactFixtureRoot(sandbox),
        packetBuilder: builder.packetBuilder,
        launch: lanes.launch,
        aggregateLoader: passingLoader,
      },
      noEnv,
    );
    return { outcome, cycle, builds: builder.calls.length, lanes };
  };

  const refused = await attempt(copilot, async () => {});
  const err = assertRejected(refused.outcome, Status.ArgumentRejected);
  assert.equal(
    err.message,
    "copilot cannot confine writes to declared outputs; artifact scenario happy refused",
  );
  assert.equal(refused.builds, 0);
  assert.equal(existsSync(refused.cycle.outputDir), false);

  const agyRefused = await attempt(
    [{ name: "agy", model: "gemini-helium" }],
    async () => {},
  );
  const agyErr = assertRejected(agyRefused.outcome, Status.ArgumentRejected);
  assert.equal(
    agyErr.message,
    "agy cannot confine writes to declared outputs; artifact scenario happy refused",
  );
  assert.equal(agyRefused.builds, 0);
  assert.equal(existsSync(agyRefused.cycle.outputDir), false);

  const earlier = new Error("preflight first");
  const ordered = await attempt(copilot, async () => {
    throw earlier;
  });
  assert.equal(
    assertRejected(ordered.outcome, Status.PreflightRejected),
    earlier,
  );

  const allowed = await attempt([{ name: "claude", model }], async () => {});
  assert.equal(allowed.outcome.err, null);
  assert.equal(allowed.outcome.status, Status.Complete);
  assert.equal(allowed.lanes.requests.length, 4);
  const happy = allowed.lanes.requests.find(
    ({ scenario }) => scenario === "happy",
  );
  const edge = allowed.lanes.requests.find(
    ({ scenario }) => scenario === "edge",
  );
  assert.ok(happy && edge);
  assert.deepEqual([...happy.captures.keys()], ["claude"]);
  assert.equal(
    happy.captures.get("claude")?.stage?.declarations[0]?.path,
    "outputs/copy.md",
  );
  assert.deepEqual(happy.expectedArtifactDeclarations, [
    {
      turn: 1,
      source: "docs/original.md",
      path: "outputs/copy.md",
      assertion_id: "H-1",
    },
  ]);
  assert.equal(edge.captures.size, 0);
  assert.deepEqual(edge.expectedArtifactDeclarations, []);
});

test("negative: a blank baseline is refused only when a baseline was set", async () => {
  const sandbox = checkout();
  const attempt = async (overrides: Partial<Config>) => {
    const builder = legacyBuilder();
    const paired = pairedBuilder();
    const lanes = recorder();
    const outcome = await run(
      live(),
      config(sandbox, overrides),
      {
        reader: unusedReader,
        preflight: async () => {},
        packetBuilder: builder.packetBuilder,
        configurationPacketBuilder: paired.configurationPacketBuilder,
        validateManifest: paired.validateManifest,
        launch: lanes.launch,
        aggregateLoader: passingLoader,
      },
      noEnv,
    );
    return {
      outcome,
      builds: builder.calls.length + paired.calls.length,
      launches: lanes.requests.length,
    };
  };

  const blank = await attempt({ baseline: " \t ", baselineSet: true });
  const err = assertRejected(blank.outcome, Status.PreflightRejected);
  assert.equal(err.message, "blank baseline");
  assert.equal(blank.builds, 0);

  const unset = await attempt({ baseline: " \t ", baselineSet: false });
  assert.equal(unset.outcome.err, null);
  assert.equal(unset.outcome.status, Status.Complete);
  assert.equal(unset.outcome.comparison, "");
  assert.equal(unset.launches, 4);
});

for (const [name, assertion, expected] of [
  [
    "a cycle reports a file a case does not supply before its first provider launch",
    "Reads `docs/domain/terms.md` before it answers.",
    [
      "packets-staged",
      "happy: H-1 needs docs/domain/terms.md, which the case does not supply",
      "launch",
    ],
  ],
  [
    "negative: a cycle whose assertions read no file reports nothing",
    "Answers the request.",
    ["packets-staged", "launch"],
  ],
] as const)
  test(name, async () => {
    const sandbox = checkout();
    const cycle = config(sandbox);
    cycle.scenarios = ["happy"];
    const text = `## happy\n\nAssertions:\n\n- **H-1:** ${assertion}\n`;
    sandbox.write(bank, text);
    const builder = legacyBuilder(({ out, scenario }) => {
      write(out, "prompt.md", `Scenario heading: ${scenario}\n`);
      write(out, "_eval/bank.md", text);
    });
    const events: string[] = [];
    const lanes = recorder({
      before() {
        events.push("launch");
      },
    });
    await run(
      live(),
      cycle,
      {
        reader: unusedReader,
        preflight: async () => {},
        packetBuilder: builder.packetBuilder,
        launch: lanes.launch,
        aggregateLoader: passingLoader,
        onMilestone(milestone) {
          if (milestone.kind === "unsupplied-reads")
            events.push(...milestone.warnings);
          else if (milestone.kind === "packets-staged")
            events.push(milestone.kind);
        },
      },
      noEnv,
    );
    assert.deepEqual(events, expected);
  });
