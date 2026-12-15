import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { scanBank } from "../bank/structure.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import { readConfigurationInputBounded } from "../packet/controlled-input.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { maxRawOutputBytes } from "../provider/redaction.ts";
import { workspaceSupportError } from "../provider/argv.ts";
import { offlineHookExecutable } from "../provider/hook-policy.ts";
import { loadHookInputs } from "../workspace/hook-inputs.ts";
import { prepareHookStage } from "../workspace/hook-stage.ts";
import { openRoot } from "../storage/root.ts";
import { promptIdentity } from "../results/schema.ts";
import { bankWorkspaceDeclaration } from "../workspace/schema.ts";
import { bundledFixtureRoot } from "./bundled-fixtures.ts";
import {
  cycleScenarios,
  packetDir,
  subject,
  type Config,
  type CycleHookFactory,
  type ConfigurationRecord,
  type Dependencies,
} from "./config.ts";
import type { PlannedWorkspace } from "./workspace.ts";

async function inspectPacket(
  cycle: Config,
  packet: string,
  scenario: string,
  configuration: string,
  planned: PlannedWorkspace | undefined,
  requested: boolean,
) {
  // Custom ordinary builders can omit the control directory or carry only
  // the legacy bank already checked by verifyPackets.
  const root = await openRoot(packet).catch((cause) => {
    if (!requested && isNotExist(cause)) return undefined;
    throw cause;
  });
  if (!root) return;
  const read = async (path: string) => {
    try {
      return await readConfigurationInputBounded(root, path, maxRawOutputBytes);
    } catch (cause) {
      if (!requested && isNotExist(cause)) return;
      throw cause;
    }
  };
  try {
    const bank = await read("_eval/bank.md");
    if (!bank) return;
    const actual = bankWorkspaceDeclaration(bank, scenario, cycle.skill);

    if (
      actual?.hooks !== planned?.fixture.spec.hooks ||
      actual?.hooks !== planned?.declaration.hooks ||
      (actual?.hooks !== undefined &&
        !isDeepStrictEqual(actual, planned?.declaration))
    )
      throw new Error("workspace hook declaration mismatch");
    const prompt = await read("prompt.md");
    if (!prompt) return;
    const { ok, ...identity } = promptIdentity(prompt);
    if (!requested) {
      // A changed prompt can select a hook under a different bank heading.
      if (
        ok &&
        identity.scenario !== scenario &&
        bankWorkspaceDeclaration(bank, identity.scenario, cycle.skill)?.hooks
      )
        throw new Error("workspace hook packet identity mismatch");
      return;
    }
    const lines = scanBank(decodeByteString(bank), {
      carriageReturns: "all-trailing",
    });
    if (
      !ok ||
      identity.asset !== subject(cycle).asset ||
      identity.scenario !== scenario ||
      identity.configuration !== configuration ||
      !lines.some((line) => line.kind === "section" && line.name === scenario)
    )
      throw new Error("workspace hook packet identity mismatch");
    if (actual?.hooks && planned) {
      if (bankArtifactDeclarations(bank, scenario)?.length)
        throw new Error(
          "workspace hook packet declares both Artifacts: and Workspace:",
        );
      return {
        declaration: { identity, workspace: actual },
        fixtureSpec: structuredClone(planned.fixture.spec),
      };
    }
  } finally {
    await root.close();
  }
}

export function cycleGuardDenyReadPaths(
  cycle: Pick<Config, "outputDir">,
  configurations: readonly Pick<
    ConfigurationRecord,
    "name" | "root" | "snapshot"
  >[],
  fixtureRoot: string | undefined,
  packet: string,
): string[] {
  return Array.from(
    new Set(
      [
        packet,
        cycle.outputDir,
        fixtureRoot ?? bundledFixtureRoot,
        ...configurations.map((c) => c.snapshot).filter(Boolean),
      ].map((path) => resolve(path)),
    ),
  );
}

// Digest agreement skips without_skill controls. Check their actual bank
// too, against the original request before any fixture defaults were merged.
export async function preflightCycleHooks(
  cycle: Config,
  configurations: readonly ConfigurationRecord[],
  workspaces: ReadonlyMap<string, PlannedWorkspace>,
  checkout: string,
  deps: Dependencies,
  env: NodeJS.ProcessEnv,
) {
  const factories = new Map<string, CycleHookFactory>();
  const requested = [...workspaces.values()].some(
    ({ declaration }) => declaration.hooks,
  );
  const packets = [];
  const hooked = [];
  for (const configuration of configurations) {
    for (const scenario of cycleScenarios(cycle)) {
      const packet = packetDir(
        join(cycle.outputDir, configuration.root),
        scenario,
      );
      packets.push(packet);
      const checked = await inspectPacket(
        cycle,
        packet,
        scenario,
        configuration.name,
        workspaces.get(scenario),
        requested,
      );
      if (checked) hooked.push({ packet, checked });
    }
  }
  if (!hooked.length) return factories;
  const inputs = await loadHookInputs({
    env,
    hostRepoRoot: resolve(checkout),
    ...(cycle.ref !== "" && { exportedSourceRoot: cycle.repoRoot }),
    protectedRoots: [
      cycle.outputDir,
      deps.fixtureRoot ?? bundledFixtureRoot,
      ...configurations.map((c) => c.snapshot).filter(Boolean),
      ...packets,
    ].map((path) => resolve(path)),
  });
  const executable = deps.hookAdapter ? offlineHookExecutable : undefined;
  for (const { packet, checked } of hooked) {
    const factory = await prepareHookStage({
      inputs,
      adapter: deps.hookAdapter,
      executable,
      denyReadPaths: cycleGuardDenyReadPaths(
        cycle,
        configurations,
        deps.fixtureRoot,
        packet,
      ),
    });
    for (const provider of cycle.providers) {
      const refusal = workspaceSupportError(
        provider.name,
        deps.platform ?? process.platform,
        {
          env,
          executable,
          workspaceHooks: factory.probe,
        },
      );
      if (refusal) throw new Error(refusal);
    }
    factories.set(packet, { ...factory, ...checked });
  }
  return factories;
}
