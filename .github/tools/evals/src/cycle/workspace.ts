import { message } from "../platform/error-message.ts";
import { readConfigurationInputBounded } from "../packet/controlled-input.ts";
import type { PacketTarget } from "../packet/target.ts";
import { maxRawOutputBytes } from "../provider/redaction.ts";
import { openRoot } from "../storage/root.ts";
import { bankWorkspaceDeclaration } from "../workspace/schema.ts";
import { loadWorkspaceFixture } from "../workspace/stage.ts";
import type {
  LoadedWorkspaceFixture,
  WorkspaceSpec,
} from "../workspace/types.ts";
import type { RootOpener } from "./artifacts.ts";
import { bundledFixtureRoot } from "./bundled-fixtures.ts";

function wrap(prefix: string, cause: unknown): Error {
  return new Error(`${prefix}: ${message(cause)}`, { cause });
}

export interface PlannedWorkspace {
  declaration: WorkspaceSpec;
  fixture: LoadedWorkspaceFixture;
}

/**
 * Loads and preflights every scenario's opt-in `Workspace:` declaration and
 * bundled workspace fixture. Scenarios without a `Workspace:` block have no
 * entry in the returned map.
 */
export async function workspacePlan(
  repoRoot: string,
  subject: PacketTarget,
  scenarios: readonly string[],
  openDir: RootOpener = openRoot,
  fixtureRoot: string = bundledFixtureRoot,
): Promise<Map<string, PlannedWorkspace>> {
  const plan = new Map<string, PlannedWorkspace>();
  if (subject.kind !== "skill") return plan;
  const repo = await openDir(repoRoot);
  try {
    const bank = await readConfigurationInputBounded(
      repo,
      subject.bank,
      maxRawOutputBytes,
    );
    for (const scenario of scenarios) {
      let spec;
      try {
        spec = bankWorkspaceDeclaration(bank, scenario, subject.name);
      } catch (cause) {
        throw wrap(subject.bank, cause);
      }
      if (spec === null) continue;
      try {
        const loaded = await loadWorkspaceFixture(spec, fixtureRoot, {
          hostRepoRoot: repoRoot,
        });
        plan.set(scenario, { declaration: spec, fixture: loaded });
      } catch (cause) {
        throw wrap(
          `${subject.bank}: scenario ${scenario}: workspace fixture ${spec.fixture.identity}`,
          cause,
        );
      }
    }
  } finally {
    await repo.close();
  }
  return plan;
}
