import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { cycleExitCode } from "../cli/cycle-run.ts";
import { retainedRunReader } from "../cli/retained-reader.ts";
import { readCycleRecord } from "../runs/evalrun.ts";
import { FailureKind } from "../runs/failure.ts";
import {
  defaultScenarios,
  Status,
  type Attempt,
  type LaneRequest,
} from "./config.ts";
import { run } from "./run.ts";
import {
  asset,
  checkout,
  config,
  lane,
  legacyBuilder,
  live,
  model,
  noEnv,
  pairedRun,
  passingLoader,
  prompt,
  recordAt,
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

test("a serial baseline none launches both configurations of each scenario in order", async () => {
  const { cycle, lanes, outcome } = await pairedRun(checkout(), {
    baseline: "none",
    scenarioConcurrency: 1,
  });

  assert.equal(outcome.err, null);
  assert.deepEqual(
    lanes.requests.map((request) => [request.scenario, request.configuration]),
    defaultScenarios.flatMap((scenario) => [
      [scenario, "with_skill"],
      [scenario, "without_skill"],
    ]),
  );
  const control = path.join(cycle.outputDir, "controls", "without_skill");
  for (const [index, scenario] of defaultScenarios.entries()) {
    const request = lanes.requests[index * 2 + 1]!;
    assert.equal(request.packet, path.join(control, "packets", scenario));
    assert.equal(request.resultsDir, path.join(control, scenario));
    assert.deepEqual(
      readFileSync(path.join(request.packet, "prompt.md")),
      Buffer.from(prompt(`without_skill/${scenario}`)),
    );
    assert.deepEqual(request.expectedArtifactDeclarations, []);
  }
  assert.equal(outcome.comparison, "complete");
  assert.equal(outcome.status, Status.Complete);
  assert.equal(outcome.classification.Status, "passing");
  assert.deepEqual(outcome.record?.control, {
    configuration: "without_skill",
    digest: null,
  });
  assert.deepEqual(Object.keys(outcome.report?.cards?.["claude"] ?? {}), [
    ...defaultScenarios,
  ]);
  assert.equal(outcome.report?.lanes?.[0]?.N, 4);
});

test("negative: a missing control card makes the comparison and the run incomplete", async () => {
  const { outcome } = await pairedRun(
    checkout(),
    { baseline: "none" },
    {
      skip: (request) =>
        request.configuration === "without_skill" &&
        request.scenario === "routing_boundary",
    },
  );

  assert.equal(outcome.err, null);
  assert.equal(outcome.classification.Status, "passing");
  assert.deepEqual(outcome.failures, []);
  assert.equal(outcome.comparison, "incomplete");
  assert.equal(outcome.status, Status.Incomplete);
});

test("negative: a truncated control attempt makes the comparison and the run incomplete", async () => {
  const snapshot = tempDir();
  write(snapshot, asset, "old body\n");
  const truncated = new Error(
    "codex read 40001 bytes in one command (cat x.md), over its 40000-byte output budget; 1 of 1 commands were over",
  );
  const { outcome } = await pairedRun(
    checkout(),
    { baseline: snapshot },
    {
      attempts: (request) =>
        request.config.providers.map((provider) => ({
          provider: provider.name,
          kind:
            request.configuration === "old_skill" &&
            request.scenario === "happy"
              ? FailureKind.Truncated
              : ("" as const),
          err:
            request.configuration === "old_skill" &&
            request.scenario === "happy"
              ? truncated
              : null,
          warnings: null,
        })),
    },
  );

  assert.equal(outcome.err, null);
  assert.equal(outcome.classification.Status, "passing");
  assert.deepEqual(outcome.failures, [
    {
      scenario: "happy",
      configuration: "old_skill",
      provider: "claude",
      kind: "truncated",
      err: truncated,
    },
  ]);
  assert.equal(outcome.comparison, "incomplete");
  assert.equal(outcome.status, Status.Incomplete);
  assert.equal(cycleExitCode(outcome.status), 1);
});

test("a baseline path runs an old_skill control digested from its snapshot", async () => {
  const snapshot = tempDir();
  write(snapshot, asset, "old body\n");
  const { cycle, paired, lanes, outcome } = await pairedRun(checkout(), {
    baseline: snapshot,
  });

  assert.equal(outcome.err, null);
  const happy = lanes.requests.filter(
    (request) => request.scenario === "happy",
  );
  assert.deepEqual(happy.map((request) => request.configuration).sort(), [
    "old_skill",
    "with_skill",
  ]);
  assert.equal(
    happy.find((request) => request.configuration === "old_skill")?.packet,
    path.join(cycle.outputDir, "controls", "old_skill", "packets", "happy"),
  );
  assert.deepEqual(
    paired.calls.slice(0, 2).map((call) => call.snapshotRoot),
    ["", snapshot],
  );
  const record = recordAt(cycle.outputDir);
  assert.equal(record.control?.configuration, "old_skill");
  assert.ok(record.control?.digest);
  assert.notEqual(record.control.digest, record.digest);
  assert.equal(outcome.comparison, "complete");
  assert.equal(outcome.status, Status.Complete);
});

test("negative: a card whose requested_model differs from its lane counts as missing", async () => {
  const sandbox = checkout();
  const cycle = config(sandbox);
  const builder = legacyBuilder();
  const lanes = recorder({
    model: (request, provider) =>
      request.scenario === "adversarial"
        ? "other-model"
        : request.config.providers.find((entry) => entry.name === provider)!
            .model,
  });

  const outcome = await run(
    live(),
    cycle,
    {
      reader: retainedRunReader,
      preflight: async () => {},
      packetBuilder: builder.packetBuilder,
      launch: lanes.launch,
    },
    noEnv,
  );

  assert.equal(outcome.err, null);
  assert.deepEqual(outcome.record?.providers, [
    { name: "claude", requestedModel: model },
  ]);
  const claude = outcome.report?.lanes?.[0];
  assert.equal(claude?.N, 3);
  assert.deepEqual(claude?.Missing, ["adversarial"]);
  assert.equal(claude?.Diagnostics?.length, 1);
  const diagnostic = claude?.Diagnostics?.[0] ?? "";
  assert.ok(
    diagnostic.endsWith(
      `requested_model "other-model" does not match lane requested_model "${model}"`,
    ),
    diagnostic,
  );
  assert.deepEqual(outcome.failures, []);
  assert.equal(outcome.classification.Status, "incomplete");
  assert.equal(outcome.status, Status.Incomplete);
});

test("negative: an abort stops before launching later units", async () => {
  const sandbox = checkout();
  const single = new AbortController();
  const builder = legacyBuilder();
  const lanes = recorder({ before: () => single.abort() });
  const cycle = config(sandbox, { scenarioConcurrency: 1 });
  const alone = await run(
    single.signal,
    cycle,
    {
      reader: retainedRunReader,
      preflight: async () => {},
      packetBuilder: builder.packetBuilder,
      launch: lanes.launch,
    },
    noEnv,
  );
  assert.equal(alone.err, null, "an abort sets no error of its own");
  assert.deepEqual(
    lanes.requests.map((request) => request.scenario),
    ["happy"],
  );
  assert.ok(existsSync(path.join(cycle.outputDir, "cycle.json")));
  assert.deepEqual(alone.failures, []);
  assert.deepEqual(alone.report?.lanes?.[0]?.Missing, [
    "edge",
    "routing_boundary",
    "adversarial",
  ]);
  assert.equal(alone.classification.Status, "incomplete");
  assert.equal(alone.status, Status.Incomplete);

  const serialPaired = new AbortController();
  const paired = await pairedRun(
    sandbox,
    { baseline: "none", scenarioConcurrency: 1 },
    { before: () => serialPaired.abort() },
    serialPaired.signal,
  );
  assert.deepEqual(
    paired.lanes.requests.map((request) => [
      request.scenario,
      request.configuration,
    ]),
    [["happy", "with_skill"]],
  );
  assert.equal(paired.outcome.status, Status.Incomplete);
  assert.equal(paired.outcome.comparison, "incomplete");

  // With default concurrency (4), aborting during the first wave stops the second wave.
  const parallelPaired = new AbortController();
  const parallel = await pairedRun(
    sandbox,
    { baseline: "none" },
    { before: () => parallelPaired.abort() },
    parallelPaired.signal,
  );
  assert.equal(parallel.lanes.requests.length, 4);
  assert.equal(parallel.outcome.status, Status.Incomplete);
  assert.equal(parallel.outcome.comparison, "incomplete");
});

test("negative: an aggregate error replaces the lanes and drops the cards", async () => {
  const sandbox = checkout();
  const providers = [
    { name: "claude", model },
    { name: "codex", model: "codex-test-model" },
  ];
  const failed = new Error("card unreadable");
  const seen: unknown[][] = [];
  const cycle = config(sandbox, { providers });
  const outcome = await run(
    live(),
    cycle,
    {
      reader: unusedReader,
      preflight: async () => {},
      packetBuilder: legacyBuilder().packetBuilder,
      launch: recorder().launch,
      aggregateLoader: async (...args) => {
        seen.push(args);
        return {
          leaf: {
            Lanes: [lane("claude", 4, "passing"), lane("codex", 4, "passing")],
            Cards: { claude: {} },
            ExcludedCards: {},
          },
          errors: [failed],
          error: failed,
        };
      },
    },
    noEnv,
  );

  assert.deepEqual(seen, [
    [cycle.outputDir, defaultScenarios, ["claude", "codex"], asset],
  ]);
  assert.equal(outcome.err, null);
  assert.deepEqual(outcome.report?.lanes, [lane("claude"), lane("codex")]);
  assert.equal(outcome.report?.cards, null);
  assert.equal(outcome.report?.aggregateErr, failed);
  assert.deepEqual(outcome.classification, {
    Status: "incomplete",
    Reason:
      'claude has 0 cards, want 4; claude lane has invalid or incomplete verdict ""; ' +
      'codex has 0 cards, want 4; codex lane has invalid or incomplete verdict ""',
    RetestRecommended: false,
  });
  assert.deepEqual(outcome.failures, []);
  assert.notEqual(outcome.record, null);
  assert.equal(outcome.status, Status.Incomplete);
});

test("negative: a failed attempt is recorded and makes the run incomplete", async () => {
  const sandbox = checkout();
  const providers = [
    { name: "claude", model },
    { name: "codex", model: "codex-test-model" },
  ];
  const broke = new Error("exit status 2");
  const unclassified = new Error("not a classified failure");
  const attempts: Record<string, Attempt[]> = {
    happy: [
      { provider: "claude", kind: "", err: null, warnings: null },
      {
        provider: "codex",
        kind: FailureKind.Process,
        err: broke,
        warnings: ["a", "b"],
      },
    ],
    edge: [
      { provider: "claude", kind: "", err: null, warnings: ["only"] },
      { provider: "codex", kind: "", err: null, warnings: [] },
    ],
    routing_boundary: [
      { provider: "claude", kind: "", err: unclassified, warnings: null },
    ],
    adversarial: [],
  };
  const attempt = (answer: (request: LaneRequest) => Attempt[]) =>
    run(
      live(),
      config(sandbox, { providers }),
      {
        reader: unusedReader,
        preflight: async () => {},
        packetBuilder: legacyBuilder().packetBuilder,
        launch: recorder({ attempts: answer }).launch,
        aggregateLoader: passingLoader,
      },
      noEnv,
    );

  const outcome = await attempt((request) => attempts[request.scenario]!);
  assert.equal(outcome.err, null);
  assert.deepEqual(outcome.failures, [
    {
      scenario: "happy",
      configuration: "with_skill",
      provider: "codex",
      kind: "process",
      err: broke,
    },
    {
      scenario: "routing_boundary",
      configuration: "with_skill",
      provider: "claude",
      kind: "",
      err: unclassified,
    },
  ]);
  assert.equal(outcome.failures?.[0]?.err, broke);
  assert.deepEqual(outcome.report?.warnings, [
    { scenario: "happy", provider: "codex", message: "a; b" },
    { scenario: "edge", provider: "claude", message: "only" },
  ]);
  assert.equal(outcome.classification.Status, "passing");
  assert.equal(outcome.status, Status.Incomplete);

  const clean = await attempt(() => [
    { provider: "claude", kind: "", err: null, warnings: null },
  ]);
  assert.deepEqual(clean.failures, []);
  assert.equal(clean.report?.warnings, null);
  assert.equal(clean.status, Status.Complete);
});

test("negative: a truncated Codex attempt is recorded and makes the run incomplete", async () => {
  const sandbox = checkout();
  const providers = [
    { name: "claude", model },
    { name: "codex", model: "codex-test-model" },
  ];
  const truncated = new Error(
    "codex read 40001 bytes in one command (cat x.md), over its 40000-byte output budget; 1 of 1 commands were over",
  );
  const outcome = await run(
    live(),
    config(sandbox, { providers }),
    {
      reader: unusedReader,
      preflight: async () => {},
      packetBuilder: legacyBuilder().packetBuilder,
      launch: recorder({
        attempts: (request) => [
          { provider: "claude", kind: "", err: null, warnings: null },
          request.scenario === "happy"
            ? {
                provider: "codex",
                kind: FailureKind.Truncated,
                err: truncated,
                warnings: null,
              }
            : { provider: "codex", kind: "", err: null, warnings: null },
        ],
      }).launch,
      aggregateLoader: passingLoader,
    },
    noEnv,
  );

  assert.equal(outcome.err, null);
  assert.deepEqual(outcome.failures, [
    {
      scenario: "happy",
      configuration: "with_skill",
      provider: "codex",
      kind: "truncated",
      err: truncated,
    },
  ]);
  assert.equal(outcome.classification.Status, "passing");
  assert.equal(outcome.status, Status.Incomplete);
  assert.equal(cycleExitCode(outcome.status), 1);
});

test("the returned record equals the record cycle.json holds: without_skill control", async () => {
  const { cycle, outcome } = await pairedRun(checkout(), { baseline: "none" });

  assert.equal(outcome.err, null);
  assert.equal(outcome.record?.control?.configuration, "without_skill");
  assert.deepEqual(
    await readCycleRecord(retainedRunReader, cycle.outputDir),
    outcome.record,
  );
});

test("the returned record equals the record cycle.json holds: old_skill control", async () => {
  const snapshot = tempDir();
  write(snapshot, asset, "old body\n");
  const { cycle, outcome } = await pairedRun(checkout(), {
    baseline: snapshot,
  });

  assert.equal(outcome.err, null);
  assert.equal(outcome.record?.control?.configuration, "old_skill");
  assert.deepEqual(
    await readCycleRecord(retainedRunReader, cycle.outputDir),
    outcome.record,
  );
});
