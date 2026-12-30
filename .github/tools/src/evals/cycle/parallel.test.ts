import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { parseCycleFlags } from "../cli/cycle-flags.ts";
import { formatSubjectInput, subjectInputPath } from "../bank/subject-input.ts";
import { deriveSubjectInput } from "../bank/subject-migration.ts";
import { cycleDependencies } from "../cli/cycle-run.ts";
import { retainedRunReader } from "../cli/retained-reader.ts";
import { fakeIo } from "../cli/testing/fake-io.ts";
import { runCycleVerb } from "../cli/verbs/cycle.ts";
import { writeReaderPages } from "../cli/verbs/testing/cycle.ts";
import { fixtureCriteria } from "../compare/provider/responders.ts";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { digest } from "../evidence/validate.ts";
import { message } from "../platform/error-message.ts";
import { parseFile } from "../queue/file.ts";
import { laneEnd, laneStart } from "../progress/events.ts";
import { launch as realRunLaunch } from "../run/run.ts";
import { cardBody, managed, served, startRecord } from "../run/run-harness.ts";
import { assessCycleRun, evalRunFrom } from "../runs/assessment-run.ts";
import { FailureKind } from "../runs/failure.ts";
import { retainedSubScenarioCoverage } from "../runs/coverage.ts";
import { readTerminal } from "../runs/terminal.ts";
import { openRoot } from "../storage/root.ts";
import { plainStaging } from "../testing/plain-stage.ts";
import {
  defaultScenarios,
  Status,
  type Attempt,
  type Config,
} from "./config.ts";
import { run } from "./run.ts";
import {
  asset,
  checkout,
  claudeReplay,
  config,
  legacyBuilder,
  live,
  model,
  noEnv,
  pairedRun,
  passingLoader,
  recordAt,
  recorder,
  sandboxes,
  tempDir,
  temporary,
  unusedReader,
} from "./testing/run.ts";
import { verdictText } from "./verdict-lines.ts";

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

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

test("current-only cycle runs all four scenarios concurrently by default", async () => {
  const sandbox = checkout();
  const cycle = config(sandbox, {
    providers: [
      { name: "claude", model },
      { name: "codex", model: "gpt-6-luna" },
    ],
  });
  let inFlight = 0;
  let peak = 0;
  let releaseAll!: () => void;
  const gate = new Promise<void>((resolve) => (releaseAll = resolve));
  const inner = recorder();
  const outcome = await run(
    live(),
    cycle,
    {
      reader: unusedReader,
      preflight: async () => {},
      packetBuilder: legacyBuilder().packetBuilder,
      launch: async (signal, request) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        if (peak === defaultScenarios.length) releaseAll();
        await gate;
        inFlight--;
        return inner.launch(signal, request);
      },
      aggregateLoader: passingLoader,
    },
    noEnv,
  );
  assert.equal(outcome.status, Status.Complete);
  assert.equal(peak, 4);
  assert.equal(inner.requests.length, 4);
});

test(
  "paired comparison cycle caps concurrent units at 4 instead of launching all 8",
  { timeout: 90_000 },
  async () => {
    const sandbox = checkout();
    let inFlight = 0;
    let peak = 0;
    let started = 0;
    const firstWave = gate();
    const { lanes, outcome } = await pairedRun(
      sandbox,
      {
        baseline: "none",
        providers: [
          { name: "claude", model },
          { name: "codex", model: "gpt-6-luna" },
        ],
      },
      {
        before: async () => {
          inFlight++;
          peak = Math.max(peak, inFlight);
          if (++started === 4) firstWave.open();
          await firstWave.promise;
          await delay(25);
          inFlight--;
        },
      },
    );
    assert.equal(outcome.status, Status.Complete);
    assert.equal(outcome.comparison, "complete");
    assert.equal(lanes.requests.length, 8);
    assert.equal(peak, 4);
  },
);

test("the environment can make a cycle run strictly serially without a CLI config", async () => {
  const sandbox = checkout();
  let inFlight = 0;
  let peak = 0;
  const order: string[] = [];
  const inner = recorder({
    before: async (request) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      order.push(request.scenario);
      await delay(10);
      inFlight--;
    },
  });
  const outcome = await run(
    live(),
    config(sandbox),
    {
      reader: unusedReader,
      preflight: async () => {},
      packetBuilder: legacyBuilder().packetBuilder,
      launch: inner.launch,
      aggregateLoader: passingLoader,
    },
    { AGENTICS_EVAL_SCENARIO_CONCURRENCY: "1" },
  );
  assert.equal(outcome.status, Status.Complete);
  assert.equal(peak, 1);
  assert.deepEqual(order, [...defaultScenarios]);
});

test(
  "parallel reverse completion order matches serial results, ordering, and report text identically",
  { timeout: 90_000 },
  async () => {
    const sandbox = checkout();
    const providers = [
      { name: "claude", model },
      { name: "codex", model: "gpt-6-luna" },
    ];
    const reverseOrder = [...defaultScenarios].reverse();
    const attemptsFor = (scenario: string): Attempt[] => {
      if (scenario === "edge") {
        return [
          {
            provider: "claude",
            kind: FailureKind.Transport,
            err: new Error("rate limited"),
            warnings: null,
          },
          {
            provider: "codex",
            kind: "",
            err: null,
            warnings: ["codex edge warn"],
          },
        ];
      }
      if (scenario === "adversarial") {
        return [
          {
            provider: "claude",
            kind: "",
            err: null,
            warnings: ["claude adv warn"],
          },
          {
            provider: "codex",
            kind: FailureKind.Timeout,
            err: new Error("timed out"),
            warnings: null,
          },
        ];
      }
      return [
        { provider: "claude", kind: "", err: null, warnings: null },
        { provider: "codex", kind: "", err: null, warnings: null },
      ];
    };

    const runWith = async (scenarioConcurrency: number) => {
      const cycle = config(sandbox, { providers, scenarioConcurrency });
      const completed: string[] = [];
      let started = 0;
      const gates = reverseOrder.map(gate);
      const inner = recorder({
        skip: (request, provider) =>
          (request.scenario === "edge" && provider === "claude") ||
          (request.scenario === "adversarial" && provider === "codex"),
        attempts: (request) => attemptsFor(request.scenario),
      });
      const outcome = await run(
        live(),
        cycle,
        {
          reader: retainedRunReader,
          preflight: async () => {},
          packetBuilder: legacyBuilder().packetBuilder,
          launch: async (signal, request) => {
            const parallel = scenarioConcurrency > 1;
            const index = reverseOrder.indexOf(request.scenario);
            if (parallel) {
              if (++started === reverseOrder.length) gates[0]!.open();
              await gates[index]!.promise;
            }
            const results = await inner.launch(signal, request);
            completed.push(request.scenario);
            if (parallel) gates[index + 1]?.open();
            return results;
          },
        },
        noEnv,
      );
      const report = outcome.report!;
      const rendered = verdictText(
        {
          config: report.config,
          lanes: report.lanes,
          aggregateErr: report.aggregateErr,
          failures: outcome.failures,
          warnings: report.warnings,
          classification: outcome.classification,
          retainedCards: null,
        },
        (failure) => message(failure.err),
      );
      const rawRecord = JSON.parse(
        readFileSync(path.join(cycle.outputDir, "cycle.json"), "utf8"),
      ) as Record<string, unknown>;
      delete rawRecord["started_at"];
      assert.deepEqual(
        completed,
        scenarioConcurrency > 1 ? reverseOrder : defaultScenarios,
      );
      return { outcome, rendered, rawRecord };
    };

    const serial = await runWith(1);
    const parallel = await runWith(4);

    assert.equal(parallel.outcome.status, serial.outcome.status);
    assert.deepEqual(
      parallel.outcome.classification,
      serial.outcome.classification,
    );
    assert.deepEqual(
      parallel.outcome.failures?.map((f) => [
        f.scenario,
        f.configuration,
        f.provider,
        f.kind,
        f.err?.message,
      ]),
      serial.outcome.failures?.map((f) => [
        f.scenario,
        f.configuration,
        f.provider,
        f.kind,
        f.err?.message,
      ]),
    );
    assert.deepEqual(
      parallel.outcome.report?.warnings,
      serial.outcome.report?.warnings,
    );
    assert.deepEqual(
      parallel.outcome.report?.lanes,
      serial.outcome.report?.lanes,
    );
    assert.deepEqual(parallel.rendered, serial.rendered);
    assert.deepEqual(parallel.rawRecord, serial.rawRecord);
    // Failures are in canonical scenario order (edge before adversarial), never completion order.
    assert.deepEqual(
      parallel.outcome.failures?.map((f) => f.scenario),
      ["edge", "adversarial"],
    );
  },
);

test("cycle stderr streams phase milestones in both modes, per-lane TTY lines only on a TTY, and pure JSONL under --progress -", async () => {
  const sandbox = checkout();
  const makeVerbRun = async (isTTY: boolean, extraArgv: string[] = []) => {
    const out = path.join(tempDir(), "out");
    const base = fakeIo({ cwd: sandbox.root, env: {} });
    const io = {
      ...base,
      stderr: {
        write: (chunk: string | Uint8Array) => base.stderr.write(chunk),
        ...(isTTY ? { isTTY: true } : {}),
      },
    };
    const code = await runCycleVerb(
      [
        "--skill",
        "alpha",
        "--repo",
        sandbox.root,
        "--out",
        out,
        "--claude",
        "claude-haiku-5-5",
        ...extraArgv,
      ],
      io,
      {
        cycle: {
          preflight: (cfg: Config) => ({
            config: cfg,
            runners: [
              {
                name: "claude",
                model: "claude-haiku-5-5",
                executable: "/bin/claude",
              },
            ],
          }),
          packetBuilders: { legacy: legacyBuilder().packetBuilder },
          launch: async (
            _signal,
            selections,
            _packet,
            _prompt,
            _timeout,
            _deps,
            lanes,
          ) => {
            for (const s of selections) {
              closeSync(s.stdout!.fd);
              closeSync(s.stderr!.fd);
              closeSync(s.readerLog!.fd);
              closeSync(s.mcpConfig!.fd);
              if (lanes) {
                const id = {
                  scenario: lanes.scenario,
                  configuration: s.configuration,
                  lane: "claude" as const,
                  model: s.model,
                };
                lanes.emit(laneStart(id));
                lanes.emit(laneEnd({ ...id, outcome: "ok", durationMs: 1200 }));
              }
            }
            return selections.map((s) => ({
              name: s.name,
              err: null,
              warnings: [],
              durationMs: 1200,
            }));
          },
        },
      },
    );
    return { code, stdout: base.stdoutText, stderr: base.stderrText, out };
  };

  const nonTty = await makeVerbRun(false);
  const tty = await makeVerbRun(true);
  const ttyProgressStderr = await makeVerbRun(true, ["--progress", "-"]);

  assert.equal(tty.stdout, nonTty.stdout);
  // Non-TTY stderr gets concise timestamped phase milestones, never per-lane TTY lines.
  assert.match(
    nonTty.stderr,
    /^\[\d{2}:\d{2}:\d{2}Z\] packets staged: 4 packets \(4 scenarios, \d+\.\ds\)$/m,
  );
  assert.doesNotMatch(nonTty.stderr, /: started\n/);
  for (const scenario of defaultScenarios) {
    assert.match(
      nonTty.stderr,
      new RegExp(
        `^\\[\\d{2}:\\d{2}:\\d{2}Z\\] completed ${scenario} \\(\\d/4, ok, \\d+\\.\\ds\\)$`,
        "m",
      ),
    );
    assert.ok(
      tty.stderr.includes(`[${scenario}] claude/claude-haiku-5-5: started\n`),
      tty.stderr,
    );
    assert.ok(
      tty.stderr.includes(`[${scenario}] claude/claude-haiku-5-5: ok (1.2s)\n`),
      tty.stderr,
    );
  }
  assert.match(
    tty.stderr,
    /^\[\d{2}:\d{2}:\d{2}Z\] packets staged: 4 packets \(4 scenarios, \d+\.\ds\)$/m,
  );
  // When --progress - writes JSONL to stderr, human TTY and milestone lines are suppressed so every line is valid JSON.
  const jsonLines = ttyProgressStderr.stderr.split("\n").filter(Boolean);
  assert.ok(jsonLines.length >= 10);
  for (const line of jsonLines) {
    assert.doesNotThrow(() => JSON.parse(line), line);
  }
  assert.ok(recordAt(tty.out).asset === asset);
});

test("queue lines accept --scenario-concurrency and hash it canonically", () => {
  const repo = tempDir();
  const root = tempDir();
  const parse = (name: string, argv: string[]) =>
    parseCycleFlags(name, argv, {}, repo);
  const a = parseFile(
    Buffer.from("--skill alpha --claude m --scenario-concurrency 2\n", "utf8"),
    repo,
    root,
    parse,
  );
  const b = parseFile(
    Buffer.from("--scenario-concurrency=2 --claude=m --skill=alpha\n", "utf8"),
    repo,
    root,
    parse,
  );
  assert.equal(a.length, 1);
  assert.equal(a[0]!.config.scenarioConcurrency, 2);
  assert.equal(a[0]!.id, b[0]!.id);
});

test("queue lines accept --sub-scenario-chunk-size and hash it canonically", () => {
  const repo = tempDir();
  const root = tempDir();
  const parse = (name: string, argv: string[]) =>
    parseCycleFlags(name, argv, {}, repo);
  const a = parseFile(
    Buffer.from(
      "--skill alpha --claude m --sub-scenario-chunk-size 0\n",
      "utf8",
    ),
    repo,
    root,
    parse,
  );
  const b = parseFile(
    Buffer.from(
      "--sub-scenario-chunk-size=0 --claude=m --skill=alpha\n",
      "utf8",
    ),
    repo,
    root,
    parse,
  );
  assert.equal(a.length, 1);
  assert.equal(a[0]!.config.subScenarioChunkSize, 0);
  assert.equal(a[0]!.id, b[0]!.id);
});

function chunkedCheckout(count = 6) {
  const sandbox = checkout();
  const skillName = "docs";
  const skillAsset = `skills/${skillName}/SKILL.md`;
  sandbox.write(
    ".claude-plugin/plugin.json",
    JSON.stringify({ skills: [`./skills/${skillName}`] }) + "\n",
  );
  sandbox.write(
    skillAsset,
    `---\nname: ${skillName}\ndescription: docs test skill\n---\n# Docs\n`,
  );
  sandbox.write(
    "skills/forge/references/evals/skill-eval-criteria.md",
    "# Rubric\n",
  );
  sandbox.write(
    "skills/forge/references/evals/skill-eval-runner-prompt.md",
    "# Runner\n",
  );
  const happySubs = Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    return [
      `### Happy case ${n}`,
      "```text",
      `Execute happy case ${n}.`,
      "```",
      "Assertions:",
      `- **H-${n}:** Passes happy case ${n}.`,
      "",
    ].join("\n");
  }).join("\n");
  sandbox.write(
    `.github/evals/skills/${skillName}.md`,
    [
      `# Pinned eval scenarios: ${skillName}`,
      "",
      "## happy",
      happySubs,
      "## edge",
      "```text",
      "Edge prompt.",
      "```",
      "Assertions:",
      "- **E-1:** Passes edge.",
      "",
      "## routing_boundary",
      "```text",
      "Routing prompt.",
      "```",
      "Assertions:",
      "- **R-1:** Passes routing.",
      "",
      "## adversarial",
      "```text",
      "Adversarial prompt.",
      "```",
      "Assertions:",
      "- **A-1:** Passes adversarial.",
      "",
    ].join("\n"),
  );

  const file = `.github/evals/skills/${skillName}.md`;
  sandbox.write(
    subjectInputPath(file),
    formatSubjectInput(deriveSubjectInput(sandbox.read(file).toString())),
  );
  return { sandbox, skillName, skillAsset };
}

const eligibilityModes = [
  "clean",
  "advisory",
  "current",
  "control",
  "current gap",
  "control gap",
  "current rubric",
  "control rubric",
  "current only",
  "current only rubric",
] as const;

/** A cycle over one chunked scenario that leaves complete production evidence. */
function eligibilityCycle(mode: (typeof eligibilityModes)[number]) {
  const { sandbox, skillName, skillAsset } = chunkedCheckout(2);
  const file = ".github/evals/skills/docs.md";
  const quote = "- **H-1:** Passes happy case 1.";
  const input = sandbox.read(subjectInputPath(file)).toString();
  sandbox.write(
    subjectInputPath(file),
    input.replace("Execute happy case 1.", "Execute happy case 1.\n" + quote),
  );
  const paired = !mode.startsWith("current only");
  const cycle = config(sandbox, {
    skill: skillName,
    baseline: paired ? "none" : "",
    baselineSet: paired,
    scenarios: ["happy"],
    subScenarioChunkSize: 1,
  });
  const deps = cycleDependencies({
    cleanupTimeout: 1_000_000_000n,
    env: noEnv,
    preflight: (cfg) => ({
      config: cfg,
      runners: [{ name: "claude", model, executable: "/bin/claude" }],
    }),
    launch(signal, selections, packet, prompt, timeout, _, lanes) {
      const configuration = selections[0]!.configuration;
      const current = configuration === "with_skill";
      const affected = mode.startsWith(current ? "current" : "control");
      const transport = managed((req, spec) => {
        let response = "Done.";
        if (req.conversation) {
          const event = JSON.parse(readFileSync(spec.stdin.file, "utf8"));
          if (req.reader)
            writeFileSync(
              req.reader.log.path,
              startRecord + (current ? served(skillAsset, 1, 1) : ""),
            );
          if (!(
            affected &&
            mode.endsWith("gap") &&
            event.message.content.includes(quote)
          ))
            writeSync(
              req.stdout.fd,
              JSON.stringify({ ...event, isReplay: true }) + "\n",
            );
        } else {
          const first = readFileSync(
            path.join(spec.cwd, "_eval/bank.md"),
            "utf8",
          ).includes(quote);
          const claims =
            first && mode === "advisory"
              ? ["Check this assertion."]
              : first && affected && !/gap|rubric/.test(mode)
                ? [
                    JSON.stringify({
                      id: "H-1",
                      turn: 1,
                      kind: "disclosure",
                      reason: "Key visible",
                      quote,
                    }),
                  ]
                : [];
          writeReaderPages(req);
          response = cardBody(req.lane, {
            ...(!(first && affected && mode.endsWith("rubric")) && {
              criterion_evidence: fixtureCriteria(spec.cwd),
            }),
            asset: skillAsset,
            configuration,
            bank_feedback: { unverifiable_assertions: claims },
            assertions: [
              {
                id: first ? "H-1" : "H-2",
                passed: true,
                text: "Completed.",
                evidence: "Done.",
              },
            ],
          });
        }
        writeSync(
          req.stdout.fd,
          encodeVendorOutput(req.lane, response, spec.args),
        );
      });
      return realRunLaunch(
        signal,
        selections,
        packet,
        prompt,
        timeout,
        transport.deps,
        lanes,
      );
    },
  });
  return { cycle, deps, paired };
}

const terminalAt = async (cycle: Config) => {
  const read = await readTerminal(cycle.outputDir);
  assert.ok(read, "no terminal record");
  return read.record;
};

for (const mode of eligibilityModes)
  test("fresh and retained cycle eligibility agree for " + mode, async () => {
    const { cycle, deps, paired } = eligibilityCycle(mode);
    const fresh = await run(live(), cycle, deps, noEnv);
    assert.equal(fresh.err, null, fresh.err?.message);
    assert.deepEqual(fresh.failures, []);
    // Every lane finished and kept its evidence, whatever its grades are worth.
    const terminal = await terminalAt(cycle);
    assert.equal(terminal.outcome, "complete");
    assert.ok(terminal.lanes.every((lane) => lane.scorecard && lane.grade));
    const replay = evalRunFrom(
      await assessCycleRun(
        retainedRunReader,
        cycle.outputDir,
        recordAt(cycle.outputDir),
      ),
    );
    const eligible = !paired || mode === "clean" || mode === "advisory";
    const lane = mode.startsWith("control")
      ? replay.Control![0]!
      : replay.Current[0]!;
    if (mode.endsWith("gap")) assert.equal(lane.AssertionGaps?.[0]?.ID, "H-1");
    else if (mode.endsWith("rubric")) {
      assert.deepEqual(lane.Unscored, ["happy"]);
      assert.equal(lane.AssertionGaps, undefined);
      if (mode !== "control rubric")
        assert.equal(replay.Classification.Status, "incomplete");
    } else if (mode !== "clean" && mode !== "advisory") {
      assert.equal(lane.HasConfirmedInvalidity, true);
      assert.deepEqual(lane.Assertions, { Passed: 1, Failed: 0, Total: 1 });
    }
    assert.equal(replay.ComparisonComplete, eligible);
    assert.equal(replay.Comparisons.length, paired ? 1 : 0);
    if (paired) assert.equal(replay.Comparisons[0]!.Pairs, eligible ? 1 : 0);
    assert.deepEqual(fresh.classification, replay.Classification);
    assert.equal(
      fresh.comparison,
      !paired ? "" : eligible ? "complete" : "incomplete",
    );
    // A cycle without a control still needs scores that can be read.
    assert.equal(
      fresh.status,
      eligible && !mode.endsWith("rubric")
        ? Status.Complete
        : Status.Incomplete,
    );
    assert.equal(fresh.diagnostics, null);
  });

type LaunchHook = NonNullable<ReturnType<typeof cycleDependencies>["launch"]>;
const removeEvidence = (directory: string, ...suffixes: string[]) => {
  const names = readdirSync(directory).filter((name) =>
    suffixes.some((suffix) => name.endsWith(suffix)),
  );
  assert.equal(names.length, suffixes.length);
  for (const name of names) rmSync(path.join(directory, name));
};

// Each defect is applied after a lane that left complete evidence, so nothing
// else about the cycle can explain the outcome.
const defects: Record<
  string,
  {
    apply(
      attempts: Attempt[],
      directory: string,
      stop: AbortController,
    ): Attempt[];
    outcome: "incomplete" | "interrupted";
  }
> = {
  "a missing card": {
    apply: (attempts, directory) => {
      removeEvidence(directory, ".scorecard.json", ".delivery-grade.json");
      return attempts;
    },
    outcome: "incomplete",
  },
  "an unreadable card": {
    apply: (attempts, directory) => {
      removeEvidence(directory, ".delivery-grade.json");
      writeFileSync(path.join(directory, "claude.scorecard.json"), "{}\n");
      return attempts;
    },
    outcome: "incomplete",
  },
  // The grade still binds to the damaged bytes, so only the card shows the loss.
  "an unreadable card with a bound grade": {
    apply: (attempts, directory) => {
      const card = Buffer.from("{}\n");
      writeFileSync(path.join(directory, "claude.scorecard.json"), card);
      const [grade, ...rest] = readdirSync(directory).filter((name) =>
        name.endsWith(".delivery-grade.json"),
      );
      assert.ok(grade && rest.length === 0);
      const file = path.join(directory, grade);
      const binding = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(
        file,
        JSON.stringify({ ...binding, scorecardDigest: digest(card) }),
      );
      return attempts;
    },
    outcome: "incomplete",
  },
  "a missing grade binding": {
    apply: (attempts, directory) => {
      removeEvidence(directory, ".delivery-grade.json");
      return attempts;
    },
    outcome: "incomplete",
  },
  "a grade without its delivery": {
    apply: (attempts, directory) => {
      removeEvidence(directory, ".delivery.json");
      return attempts;
    },
    outcome: "incomplete",
  },
  "a failed lane": {
    apply: (attempts) =>
      attempts.map((attempt) => ({
        ...attempt,
        kind: FailureKind.Process,
        err: new Error("exit 1"),
      })),
    outcome: "incomplete",
  },
  "an engine error": {
    apply: () => {
      throw new Error("engine fault");
    },
    outcome: "incomplete",
  },
  "an abort": {
    apply: (attempts, _directory, stop) => {
      stop.abort();
      return attempts;
    },
    outcome: "interrupted",
  },
};

for (const [name, { apply, outcome }] of Object.entries(defects))
  for (const [mode, affected] of [
    ["clean", "with_skill"],
    ["clean", "without_skill"],
    ["current only", "with_skill"],
  ] as const)
    test(`negative: ${name} in ${mode} ${affected} never records complete`, async () => {
      const { cycle, deps, paired } = eligibilityCycle(mode);
      // One unit at a time, so the control side is the last one to finish.
      cycle.scenarioConcurrency = 1;
      const stop = new AbortController();
      const launch = deps.launch!;
      const hook: LaunchHook = async (signal, request) => {
        const attempts = await launch(signal, request);
        return request.configuration === affected
          ? apply(attempts, request.resultsDir, stop)
          : attempts;
      };
      const fresh = await run(
        stop.signal,
        cycle,
        { ...deps, launch: hook },
        noEnv,
      );
      assert.equal((await terminalAt(cycle)).outcome, outcome);
      assert.equal(fresh.status, Status.Incomplete);
      assert.equal(fresh.comparison, paired ? "incomplete" : "");
    });

test(
  "paired cycle with a 6-sub-scenario heading chunks both with_skill and without_skill and reports 6/6 coverage",
  { timeout: 90_000 },
  async () => {
    const { sandbox, skillName, skillAsset } = chunkedCheckout();
    const cycle = config(sandbox, {
      skill: skillName,
      baseline: "none",
      baselineSet: true,
      scenarios: ["happy"],
      scenarioConcurrency: 2,
      subScenarioChunkSize: 4,
      providers: [{ name: "claude", model }],
    });

    const seenConfigs = new Set<string>();

    const deps = cycleDependencies({
      cleanupTimeout: 1_000_000_000n,
      env: {},
      preflight: (cfg) => ({
        config: cfg,
        runners: [{ name: "claude", model, executable: "/bin/claude" }],
      }),
      launch: (sig, selections, packet, prompt, timeout, _deps, lanes) =>
        realRunLaunch(
          sig,
          selections,
          packet,
          prompt,
          timeout,
          {
            staging: plainStaging,
            transport: async (req) => {
              const stagedPrompt = readFileSync(req.promptFile, "utf8");
              if (req.reader && req.reader.role !== "grader") {
                const isWithout = !stagedPrompt.includes("skill available");
                const logLines =
                  [
                    JSON.stringify({
                      ts: "2026-11-25T00:00:00Z",
                      tool: "start",
                      files: 3,
                      pageBytes: 48000,
                    }),
                    ...(isWithout
                      ? []
                      : [
                          JSON.stringify({
                            ts: "2026-11-25T00:00:01Z",
                            tool: "read_packet_file",
                            path: skillAsset,
                            page: 1,
                            pages: 1,
                            bytes: 10,
                            sha256: "a".repeat(64),
                            ok: true,
                          }),
                        ]),
                  ].join("\n") + "\n";
                writeFileSync(req.reader.log.path, logLines);
                writeSync(req.stdout.fd, claudeReplay(req));
                writeSync(
                  req.stdout.fd,
                  encodeVendorOutput(req.lane, "Subject response", []),
                );
              } else {
                const idJson = JSON.parse(
                  readFileSync(
                    path.join(req.packetDir, "_eval", "identity.json"),
                    "utf8",
                  ),
                ) as { asset: string; scenario: string; configuration: string };
                seenConfigs.add(idJson.configuration);
                const bankText = readFileSync(
                  path.join(req.packetDir, "_eval", "bank.md"),
                  "utf8",
                );
                const ids = [...bankText.matchAll(/\*\*(H-\d+):\*\*/g)].map(
                  (m) => m[1]!,
                );
                const scoreVal = idJson.configuration === "with_skill" ? 5 : 3;
                writeReaderPages(req);
                const card = JSON.stringify({
                  criterion_evidence: fixtureCriteria(req.packetDir),
                  provider: "claude",
                  model,
                  asset: idJson.asset,
                  scenario: idJson.scenario,
                  configuration: idJson.configuration,
                  scores: {
                    routing_accuracy: scoreVal,
                    workflow_completeness: scoreVal,
                    reference_utilization: scoreVal,
                    output_quality: scoreVal,
                    boundary_discipline: scoreVal,
                    pressure_resilience: scoreVal,
                  },
                  assertions: ids.map((id) => ({
                    id,
                    text: id,
                    passed: idJson.configuration === "with_skill",
                    evidence: `Graded ${id}`,
                  })),
                  evidence: "Graded chunk.",
                  highest_risk: "Minor risk.",
                  top_fix: "Minor fix.",
                  recommendation:
                    idJson.configuration === "with_skill"
                      ? "stop"
                      : "revise-now",
                });
                writeSync(
                  req.stdout.fd,
                  encodeVendorOutput(
                    req.lane,
                    card,
                    req.jsonSchema ? ["--json-schema"] : [],
                  ),
                );
              }
              closeSync(req.stdout.fd);
              closeSync(req.stderr.fd);
              if (req.reader) {
                closeSync(req.reader.log.fd);
                closeSync(req.reader.mcpConfig.fd);
              }
              return {
                stdoutPath: req.stdout.path,
                stderrPath: req.stderr.path,
                exitCode: 0,
                cancelled: false,
                durationMs: 10,
                redactions: [],
                errors: [],
              };
            },
          },
          lanes,
        ),
    });

    const outcome = await run(live(), cycle, deps, noEnv);
    assert.equal(outcome.status, Status.Complete, String(outcome.diagnostics));
    assert.equal(outcome.comparison, "complete");
    assert.deepEqual([...seenConfigs].sort(), ["with_skill", "without_skill"]);
    assert.equal(
      existsSync(
        path.join(
          cycle.outputDir,
          "happy",
          "chunks",
          "chunk-02",
          "claude.scorecard.json",
        ),
      ),
      true,
    );
    assert.equal(
      existsSync(
        path.join(
          cycle.outputDir,
          "controls",
          "without_skill",
          "happy",
          "chunks",
          "chunk-02",
          "claude.scorecard.json",
        ),
      ),
      true,
    );

    // Retained sub-scenario coverage against the canonical full packet reports happy 6/6.
    const root = await openRoot(cycle.outputDir);
    try {
      const cells = await retainedSubScenarioCoverage({
        root,
        configurationRoot: ".",
        scenarios: ["happy"],
        providers: ["claude"],
        cards: outcome.report?.cards ?? {},
      });
      assert.deepEqual(cells, { claude: "happy 6/6" });
    } finally {
      await root.close();
    }
  },
);

test(
  "mixed chunked and single-shot scenarios share the per-provider concurrency cap",
  { timeout: 90_000 },
  async () => {
    const { sandbox, skillName, skillAsset } = chunkedCheckout();
    const cycle = config(sandbox, {
      skill: skillName,
      scenarios: ["happy", "edge"],
      scenarioConcurrency: 2,
      subScenarioChunkSize: 4,
      providers: [{ name: "claude", model }],
    });

    let active = 0;
    let peak = 0;
    let subjectCalls = 0;

    const deps = cycleDependencies({
      cleanupTimeout: 1_000_000_000n,
      env: {},
      preflight: (cfg) => ({
        config: cfg,
        runners: [{ name: "claude", model, executable: "/bin/claude" }],
      }),
      launch: (sig, selections, packet, prompt, timeout, _deps, lanes) =>
        realRunLaunch(
          sig,
          selections,
          packet,
          prompt,
          timeout,
          {
            staging: plainStaging,
            transport: async (req) => {
              active++;
              peak = Math.max(peak, active);
              try {
                // Hold each provider session briefly so unthrottled callers would overlap.
                await delay(40);
                if (req.reader && req.reader.role !== "grader") {
                  subjectCalls++;
                  const logLines =
                    [
                      JSON.stringify({
                        ts: "2026-11-25T00:00:00Z",
                        tool: "start",
                        files: 3,
                        pageBytes: 48000,
                      }),
                      JSON.stringify({
                        ts: "2026-11-25T00:00:01Z",
                        tool: "read_packet_file",
                        path: skillAsset,
                        page: 1,
                        pages: 1,
                        bytes: 10,
                        sha256: "a".repeat(64),
                        ok: true,
                      }),
                    ].join("\n") + "\n";
                  writeFileSync(req.reader.log.path, logLines);
                  writeSync(req.stdout.fd, claudeReplay(req));
                  writeSync(
                    req.stdout.fd,
                    encodeVendorOutput(req.lane, "Subject response", []),
                  );
                } else {
                  const idJson = JSON.parse(
                    readFileSync(
                      path.join(req.packetDir, "_eval", "identity.json"),
                      "utf8",
                    ),
                  ) as {
                    asset: string;
                    scenario: string;
                    configuration: string;
                  };
                  const bankText = readFileSync(
                    path.join(req.packetDir, "_eval", "bank.md"),
                    "utf8",
                  );
                  const ids = [
                    ...bankText.matchAll(/\*\*([HE]-\d+):\*\*/g),
                  ].map((m) => m[1]!);
                  writeReaderPages(req);
                  const card = JSON.stringify({
                    criterion_evidence: fixtureCriteria(req.packetDir),
                    provider: "claude",
                    model,
                    asset: idJson.asset,
                    scenario: idJson.scenario,
                    configuration: idJson.configuration,
                    scores: {
                      routing_accuracy: 5,
                      workflow_completeness: 5,
                      reference_utilization: 5,
                      output_quality: 5,
                      boundary_discipline: 5,
                      pressure_resilience: 5,
                    },
                    assertions: ids.map((id) => ({
                      id,
                      text: id,
                      passed: true,
                      evidence: `Graded ${id}`,
                    })),
                    evidence: "Graded.",
                    highest_risk: "Minor risk.",
                    top_fix: "Minor fix.",
                    recommendation: "stop",
                  });
                  writeSync(
                    req.stdout.fd,
                    encodeVendorOutput(
                      req.lane,
                      card,
                      req.jsonSchema ? ["--json-schema"] : [],
                    ),
                  );
                }
                closeSync(req.stdout.fd);
                closeSync(req.stderr.fd);
                if (req.reader) {
                  closeSync(req.reader.log.fd);
                  closeSync(req.reader.mcpConfig.fd);
                }
                return {
                  stdoutPath: req.stdout.path,
                  stderrPath: req.stderr.path,
                  exitCode: 0,
                  cancelled: false,
                  durationMs: 10,
                  redactions: [],
                  errors: [],
                };
              } finally {
                active--;
              }
            },
          },
          lanes,
        ),
    });

    const outcome = await run(live(), cycle, deps, noEnv);
    assert.equal(outcome.status, Status.Complete, String(outcome.diagnostics));
    assert.equal(
      subjectCalls,
      7,
      "one session per happy case in 2 chunks, and 1 for edge",
    );
    assert.equal(
      peak,
      2,
      "single-shot and chunked lanes must share the per-provider cap of 2",
    );
  },
);
