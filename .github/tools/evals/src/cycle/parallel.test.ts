import assert from "node:assert/strict";
import { digest } from "../evidence/validate.ts";
import {
  closeSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { parseCycleFlags } from "../cli/cycle-flags.ts";
import { cycleDependencies } from "../cli/cycle-run.ts";
import { retainedRunReader } from "../cli/retained-reader.ts";
import { fakeIo } from "../cli/testing/fake-io.ts";
import { runCycleVerb } from "../cli/verbs/cycle.ts";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { message } from "../platform/error-message.ts";
import { parseFile } from "../queue/file.ts";
import { laneEnd, laneStart } from "../progress/events.ts";
import { launch as realRunLaunch } from "../run/run.ts";
import { FailureKind } from "../runs/failure.ts";
import { retainedSubScenarioCoverage } from "../runs/coverage.ts";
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

test(
  "paired cycle with a 6-sub-scenario heading chunks both with_skill and without_skill and reports 6/6 coverage",
  { timeout: 90_000 },
  async () => {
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
    const happySubs = Array.from({ length: 6 }, (_, i) => {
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
                const isWithout = stagedPrompt.includes(
                  "Target guidance: absent",
                );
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
                    JSON.stringify({
                      ts: "2026-11-25T00:00:02Z",
                      tool: "read_packet_file",
                      path: "_eval/bank.md",
                      page: 1,
                      pages: 1,
                      bytes: 10,
                      sha256: digest(
                        readFileSync(path.join(req.packetDir, "_eval/bank.md")),
                      ),
                      ok: true,
                    }),
                    JSON.stringify({
                      ts: "2026-11-25T00:00:03Z",
                      tool: "read_packet_file",
                      path: "_eval/rubric.md",
                      page: 1,
                      pages: 1,
                      bytes: 10,
                      sha256: "c".repeat(64),
                      ok: true,
                    }),
                  ].join("\n") + "\n";
                writeFileSync(req.reader.log.path, logLines);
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
                const card = JSON.stringify({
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
    const happySubs = Array.from({ length: 6 }, (_, i) => {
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
                      JSON.stringify({
                        ts: "2026-11-25T00:00:02Z",
                        tool: "read_packet_file",
                        path: `.github/evals/skills/${skillName}.md`,
                        page: 1,
                        pages: 1,
                        bytes: 10,
                        sha256: digest(
                          readFileSync(
                            path.join(req.packetDir, "_eval/bank.md"),
                          ),
                        ),
                        ok: true,
                      }),
                      JSON.stringify({
                        ts: "2026-11-25T00:00:03Z",
                        tool: "read_packet_file",
                        path: "skills/forge/references/evals/skill-eval-criteria.md",
                        page: 1,
                        pages: 1,
                        bytes: 10,
                        sha256: "c".repeat(64),
                        ok: true,
                      }),
                    ].join("\n") + "\n";
                  writeFileSync(req.reader.log.path, logLines);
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
                  const card = JSON.stringify({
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
      3,
      "2 chunks for happy + 1 single-shot for edge",
    );
    assert.equal(
      peak,
      2,
      "single-shot and chunked lanes must share the per-provider cap of 2",
    );
  },
);
