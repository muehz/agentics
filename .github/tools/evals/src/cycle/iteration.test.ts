import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { retainedRunReader } from "../cli/retained-reader.ts";
import { decodeCycleRecord } from "../runs/schema.ts";
import { Status } from "./config.ts";
import { run } from "./run.ts";
import {
  checkout,
  config,
  legacyBuilder,
  live,
  model,
  noEnv,
  passingLoader,
  recordAt,
  recorder,
  sandboxes,
  temporary,
  unusedReader,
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

test("--skip-controls runs only current-skill packets even when --baseline none is set", async () => {
  const sandbox = checkout();
  const cycle = config(sandbox, {
    baseline: "none",
    baselineSet: true,
    skipControls: true,
    providers: [{ name: "claude", model }],
  });
  const built: string[] = [];
  const inner = recorder();
  const outcome = await run(
    live(),
    cycle,
    {
      reader: unusedReader,
      preflight: async () => {},
      packetBuilder: async (root, skill, scenario, out, depth) => {
        built.push(scenario);
        return legacyBuilder().packetBuilder(root, skill, scenario, out, depth);
      },
      launch: inner.launch,
      aggregateLoader: passingLoader,
    },
    noEnv,
  );
  assert.equal(outcome.status, Status.Complete);
  assert.equal(outcome.comparison, "");
  assert.deepEqual(built, ["happy", "edge", "routing_boundary", "adversarial"]);
  assert.equal(inner.requests.length, 4);
  assert.equal(
    existsSync(path.join(cycle.outputDir, "configurations.json")),
    false,
  );
  assert.equal(existsSync(path.join(cycle.outputDir, "controls")), false);

  const raw = readFileSync(path.join(cycle.outputDir, "cycle.json"), "utf8");
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  assert.equal(parsed.controls_skipped, true);
  assert.equal("scenario_subset" in parsed, false);
  const decoded = decodeCycleRecord(Buffer.from(raw));
  assert.equal(decoded.controlsSkipped, true);
  assert.equal(decoded.scenarioSubset, undefined);
});

test("--scenarios runs only the selected categories and marks scenario_subset in cycle.json", async () => {
  const sandbox = checkout();
  const cycle = config(sandbox, {
    scenarios: ["edge", "routing_boundary"],
    providers: [{ name: "claude", model }],
  });
  const built: string[] = [];
  const inner = recorder();
  const outcome = await run(
    live(),
    cycle,
    {
      reader: retainedRunReader,
      preflight: async () => {},
      packetBuilder: async (root, skill, scenario, out, depth) => {
        built.push(scenario);
        return legacyBuilder().packetBuilder(root, skill, scenario, out, depth);
      },
      launch: inner.launch,
    },
    noEnv,
  );
  assert.equal(outcome.status, Status.Complete);
  assert.deepEqual(built, ["edge", "routing_boundary"]);
  assert.deepEqual(inner.requests.map((r) => r.scenario).sort(), [
    "edge",
    "routing_boundary",
  ]);
  assert.equal(outcome.report?.lanes?.length, 1);
  assert.equal(outcome.report?.lanes?.[0]!.N, 2);

  const raw = readFileSync(path.join(cycle.outputDir, "cycle.json"), "utf8");
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  assert.equal(parsed.scenario_subset, true);
  assert.equal("controls_skipped" in parsed, false);
  const decoded = decodeCycleRecord(Buffer.from(raw));
  assert.equal(decoded.scenarioSubset, true);
  assert.equal(decoded.controlsSkipped, undefined);
});

test("a full 4/4 run without --skip-controls omits controls_skipped and scenario_subset", async () => {
  const sandbox = checkout();
  const cycle = config(sandbox, {
    scenarios: ["happy", "edge", "routing_boundary", "adversarial"],
    providers: [{ name: "claude", model }],
  });
  const inner = recorder();
  const outcome = await run(
    live(),
    cycle,
    {
      reader: unusedReader,
      preflight: async () => {},
      packetBuilder: legacyBuilder().packetBuilder,
      launch: inner.launch,
      aggregateLoader: passingLoader,
    },
    noEnv,
  );
  assert.equal(outcome.status, Status.Complete);
  const raw = readFileSync(path.join(cycle.outputDir, "cycle.json"), "utf8");
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  assert.equal("controls_skipped" in parsed, false);
  assert.equal("scenario_subset" in parsed, false);
  assert.equal(recordAt(cycle.outputDir).controlsSkipped, undefined);
  assert.equal(recordAt(cycle.outputDir).scenarioSubset, undefined);
});
