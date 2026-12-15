import path from "node:path";
import {
  addRetiredSkill,
  addSecondLane,
  baselineMasks,
  baselineModel,
  baselineResponder,
  baselineServices,
  chainCriterion,
  nullRequestedModel,
  storedDir,
} from "../baseline/fixtures.ts";
import {
  writeChainFixture,
  writeStoredBaseline,
} from "../baseline/chain-fixture.ts";
import type { Scenario, ScenarioContext } from "../scenario.ts";

const windows = process.platform === "win32";

// A side runs four cycles of one copilot lane, which is 16 provider launches.
// On Windows one single-lane cycle takes about ten minutes, so a side takes
// about forty; elsewhere a cycle takes seconds and the limit only leaves room
// for a two-CPU runner.
const sideMs = windows ? 7_200_000 : 900_000;

/** The directory the capture writes, relative to the sandbox root. */
const captureDir = "cap";

interface Case {
  name: string;
  args: readonly string[];
  /** The cases that start no provider need no more than a repository marker. */
  fixture?: "marker" | "chain" | "stored";
  /** Runs after the fixture was written, with the sandbox root. */
  setup?(root: string): void;
  mode?: string;
  /** The scenario runs cycles, so a side needs the long limit. */
  launches?: boolean;
}

function entry(item: Case): Scenario {
  const timeoutMs = item.launches ? sideMs : undefined;
  return {
    name: item.name,
    setup: (ctx: ScenarioContext) => {
      // Both engines find the repository root from the working directory,
      // and check it before the model.
      if (item.fixture === "marker")
        ctx.sandbox.write(".claude-plugin/plugin.json", "{}\n");
      else if (item.fixture !== undefined) {
        writeChainFixture(ctx);
        if (item.fixture === "stored")
          writeStoredBaseline(path.join(ctx.sandbox.root, storedDir), {
            model: baselineModel,
          });
      }
      item.setup?.(ctx.sandbox.root);
    },
    args: () => ["baseline", ...item.args],
    services: baselineServices({
      lanes: ["copilot"],
      mode: item.mode ?? "ok",
      responder: baselineResponder,
      // Reader paths under the capture read <OUT> in recorded argv.
      output: captureDir,
      ...(timeoutMs === undefined ? {} : { scenarioTimeoutMs: timeoutMs }),
    }),
    masks: baselineMasks,
    // The short comparison leaves the scenarios that run cycles out.
    ...(item.launches ? { slow: true, timeoutMs } : {}),
  };
}

const model = ["--model", baselineModel];
const compare = ["--compare", storedDir, ...model];

export function scenarios(_options: { repoRoot: string }): Scenario[] {
  const cases: Case[] = [
    {
      name: "baseline:capture",
      fixture: "chain",
      launches: true,
      args: ["--capture", captureDir, ...model],
    },
    {
      name: "baseline:compare-clean",
      fixture: "stored",
      launches: true,
      args: compare,
    },
    {
      name: "baseline:compare-regression",
      fixture: "stored",
      launches: true,
      mode: `lower:intent/happy/${chainCriterion}`,
      args: compare,
    },
    {
      // `spec` is in the default re-banked list, so its scores are not compared.
      name: "baseline:compare-rebanked",
      fixture: "stored",
      launches: true,
      mode: `lower:spec/happy/${chainCriterion}`,
      args: compare,
    },
    {
      name: "baseline:preflight-retired",
      fixture: "stored",
      setup: addRetiredSkill,
      args: compare,
    },
    {
      name: "baseline:preflight-ineligible",
      fixture: "stored",
      setup: addSecondLane,
      args: compare,
    },
    {
      name: "baseline:preflight-null-model",
      fixture: "stored",
      setup: nullRequestedModel,
      args: compare,
    },
    { name: "baseline:no-arguments", args: [] },
    { name: "baseline:unknown-mode", args: ["--bogus"] },
    {
      name: "baseline:bad-model",
      fixture: "marker",
      args: ["--capture", captureDir, "--model", "bad model"],
    },
  ];
  return cases.map(entry);
}
