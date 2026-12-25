/**
 * A skill's packet holds the guidance its references reach, including other
 * skills' files, and artifact sources are created exclusively in the same
 * directory. A bank can therefore declare a source that no packet accepts, and
 * nothing short of building the packet shows it.
 */
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import {
  artifactPrompt,
  buildConfigurationBatch,
  buildLegacyBatch,
} from "../packet/index.ts";
import { skillTarget } from "../packet/target.ts";
import { EVALS_SKILLS_DIR } from "../repo/eval-paths.ts";
import { requireAgenticsCheckout } from "../testing/agentics.ts";
import { artifactPlan, stageArtifactInputs } from "./artifacts.ts";
import { defaultScenarios } from "./config.ts";

const root = requireAgenticsCheckout();

async function artifactScenarios(): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  for (const file of await readdir(path.join(root, EVALS_SKILLS_DIR))) {
    if (!file.endsWith(".md") || file === "README.md") continue;
    const bank = await readFile(path.join(root, EVALS_SKILLS_DIR, file));
    const scenarios = defaultScenarios.filter(
      (scenario) => bankArtifactDeclarations(bank, scenario)?.length,
    );
    if (scenarios.length > 0) found.set(file.slice(0, -3), scenarios);
  }
  return found;
}

type Build = (
  skill: string,
  scenarios: readonly string[],
  outDirFor: (scenario: string) => string,
) => Promise<unknown>;

// The depth and configuration `cycle` uses for the guidance-bearing packet.
const builders: [string, Build][] = [
  [
    "legacy",
    (skill, scenarios, outDirFor) =>
      buildLegacyBatch(root, skill, scenarios, outDirFor, 2, artifactPrompt),
  ],
  [
    "controlled",
    (skill, scenarios, outDirFor) =>
      buildConfigurationBatch({
        repoRoot: root,
        skill,
        scenarios,
        configurations: [
          {
            configuration: "with_skill",
            snapshotRoot: "",
            outputDirFor: outDirFor,
          },
        ],
        depth: 2,
        artifactPrompt,
      }),
  ],
];

for (const [name, build] of builders)
  test(`every development bank's artifact sources stage into its ${name} packets`, async () => {
    const banks = await artifactScenarios();
    assert.ok(banks.has("forge"), "no bank declares artifact sources");
    const dir = await mkdtemp(
      path.join(await realpath(tmpdir()), "agentics-artifact-dev-"),
    );
    try {
      for (const [skill, scenarios] of banks) {
        const outDirFor = (scenario: string) => path.join(dir, skill, scenario);
        await build(skill, scenarios, outDirFor);
        const plan = await artifactPlan(root, skillTarget(skill), scenarios);
        for (const scenario of scenarios)
          await assert.doesNotReject(
            stageArtifactInputs(
              outDirFor(scenario),
              plan.get(scenario)!.inputs,
            ),
            `${skill} ${scenario}`,
          );
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
