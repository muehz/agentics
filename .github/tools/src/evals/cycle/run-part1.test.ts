import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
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
import {
  artifactPrompt,
  buildConfiguration,
  buildLegacy,
  RUBRIC_FILE,
  SKILL_RUNNER_FILE,
} from "../packet/index.ts";
import { uniformScores } from "../results/testing.ts";
import { sliceBankScenario } from "../bank/structure.ts";
import { formatSubjectInput, subjectInputPath } from "../bank/subject-input.ts";
import { deriveSubjectInput } from "../bank/subject-migration.ts";
import { launchWithPlainStaging as launch } from "../testing/plain-stage.ts";
import { decodeCycleRecord } from "../runs/schema.ts";
import {
  defaultScenarios,
  Status,
  type Config,
  type Dependencies,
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
