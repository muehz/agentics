import { dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { scanBank } from "../bank/structure.ts";
import { bundledFixtureRoot } from "../cycle/bundled-fixtures.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { quoteDiagnostic } from "../encoding/text.ts";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import { readConfigurationInputBounded } from "../packet/controlled-input.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { workspaceSupportError } from "../provider/argv.ts";
import {
  offlineHookExecutable,
  unqualifiedHooks,
} from "../provider/hook-policy.ts";
import { maxRawOutputBytes } from "../provider/redaction.ts";
import { promptIdentity } from "../results/schema.ts";
import { openRoot } from "../storage/root.ts";
import { loadHookInputs } from "../workspace/hook-inputs.ts";
import {
  prepareHookStage,
  type HookStageFactory,
} from "../workspace/hook-stage.ts";
import { bankWorkspaceDeclaration } from "../workspace/schema.ts";
import { loadWorkspaceFixture } from "../workspace/stage.ts";
import type { WorkspaceSpec } from "../workspace/types.ts";
import type { FrozenGradingInput } from "./grading-input.ts";
import type { Dependencies, Selection } from "./run.ts";

type Declaration = Pick<FrozenGradingInput, "workspace" | "identity">;
export type AdmittedHookFactory = HookStageFactory & {
  /** The cycle binds raw declarations before fixture defaults are merged. */
  readonly declaration?: Declaration;
  /** Independent effective settings after merging legitimate defaults. */
  readonly fixtureSpec?: WorkspaceSpec;
};
export interface HookPreflight {
  selections: readonly Selection[];
  declaration?: Declaration;
}

const mismatch = "workspace hooks differ from the frozen bank";
const mixedModes =
  "workspace hook packet declares both Artifacts: and Workspace:";

function rejectArtifactCapture(selection: Selection) {
  const lifecycle = selection.artifactLifecycle;
  if (
    selection.expectedArtifactDeclarations?.length ||
    selection.artifactInputs?.size ||
    selection.artifacts ||
    lifecycle?.inputs?.size ||
    lifecycle?.artifactWrites.length ||
    lifecycle?.stage ||
    lifecycle?.capture ||
    selection.postExecution
  )
    throw new Error(mixedModes);
}

function operatorInputs({ hostRepoRoot, env = {} }: Selection) {
  const values = new Map<string, string | undefined>();
  for (const key of Object.keys(env)) {
    const name = process.platform === "win32" ? key.toUpperCase() : key;
    if (
      name === "AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT" ||
      name === "AGENTICS_EVAL_WORKSPACE_HOOK_ROOT" ||
      name === "AGENTICS_EVAL_WORKSPACE_HOOK_SHA256"
    ) {
      if (values.has(name))
        throw new Error("conflicting workspace hook inputs");
      values.set(name, env[key]);
    }
  }
  return { hostRepoRoot, values };
}

function checkLoadedFixture(
  selection: Selection,
  workspace: Declaration["workspace"],
) {
  const loaded = selection.workspace?.spec;
  if (!loaded) return;
  if (loaded.hooks !== workspace?.hooks) throw new Error(mismatch);
  if (!workspace?.hooks) return;
  const factory = selection.workspaceHookFactory;
  // Empty fixtures have no defaults. A pinned bundled fixture must agree
  // with the merged snapshot as well as the original bank declaration.
  if (
    !isDeepStrictEqual(loaded.fixture, workspace.fixture) ||
    (workspace.fixture.kind === "empty" &&
      !isDeepStrictEqual(loaded, workspace)) ||
    (workspace.fixture.kind === "bundled" &&
      factory &&
      (!factory.declaration || !isDeepStrictEqual(loaded, factory.fixtureSpec)))
  )
    throw new Error(mismatch);
}

export function verifyFrozenHooks(
  expected: Declaration | undefined,
  selection: Selection,
  {
    workspace,
    identity,
    bank,
  }: Pick<FrozenGradingInput, "workspace" | "identity" | "bank">,
) {
  if (workspace?.hooks) {
    // A direct lane can supply no artifact writes even for a hand-built
    // packet declaring outputs, so check the frozen bank independently.
    if (bankArtifactDeclarations(bank, identity.scenario))
      throw new Error(mixedModes);
    rejectArtifactCapture(selection);
  }
  checkLoadedFixture(selection, workspace);
  if (
    expected?.workspace?.hooks !== workspace?.hooks ||
    (selection.workspaceHookFactory !== undefined) !==
      (workspace?.hooks !== undefined) ||
    (expected && !isDeepStrictEqual(expected, { workspace, identity }))
  )
    throw new Error(mismatch);
}

// Match prepareGradingInput's canonical files and heading selection. The legacy
// prompt argument and any alternative paths in the prompt are not authoritative.
async function inspectPacket(packet: string) {
  const root = await openRoot(packet);
  const read = (name: string) =>
    readConfigurationInputBounded(root, name, maxRawOutputBytes);
  try {
    const { ok, ...identity } = promptIdentity(await read("prompt.md"));
    if (!ok) throw new Error("prompt.md: missing asset or scenario identity");
    const bank = await read("_eval/bank.md");
    const lines = scanBank(decodeByteString(bank), {
      carriageReturns: "all-trailing",
    });
    if (
      !lines.some(
        (line) => line.kind === "section" && line.name === identity.scenario,
      )
    )
      throw new Error(
        `_eval/bank.md: missing scenario ${quoteDiagnostic(identity.scenario)}`,
      );
    const workspace = bankWorkspaceDeclaration(bank, identity.scenario);
    if (workspace?.hooks && bankArtifactDeclarations(bank, identity.scenario))
      throw new Error(mixedModes);
    return { identity, workspace };
  } finally {
    await root.close();
  }
}

// The cycle already checked the exported source before removing it. Never
// reopen its inputs or replace its probe with a new standalone admission.
async function packetInputs(
  selections: readonly Selection[],
  protectedRoots: readonly string[],
  deps: Dependencies,
) {
  const first = selections[0]!;
  const pinned = first.workspaceHookFactory?.inputs;
  if (selections.some((s) => s.workspaceHookFactory?.inputs !== pinned))
    throw new Error(mismatch);
  if (pinned) {
    pinned.assertSeparate(...protectedRoots);
    for (const s of selections) {
      if (!s.workspace || s.hostRepoRoot !== pinned.sourceRoot)
        throw new Error(mismatch);
    }
    return pinned;
  }
  if (!deps.hookAdapter) throw new Error(unqualifiedHooks);
  const expected = operatorInputs(first);
  for (const selection of selections.slice(1)) {
    if (!isDeepStrictEqual(expected, operatorInputs(selection)))
      throw new Error("conflicting workspace hook inputs");
  }
  return loadHookInputs({
    env: Object.fromEntries(expected.values),
    hostRepoRoot: expected.hostRepoRoot,
    protectedRoots,
  });
}

export async function preflightWorkspaceHooks(
  packet: string,
  selections: readonly Selection[],
  deps: Dependencies,
): Promise<HookPreflight> {
  const declaration = await inspectPacket(packet).catch((cause) => {
    // An injected source can be virtual. Only an ordinary frozen packet
    // can proceed without an inspected declaration.
    if (deps.staging?.openSource && isNotExist(cause)) return undefined;
    throw cause;
  });
  const workspace = declaration?.workspace;
  for (const selection of selections) {
    const expected = selection.workspaceHookFactory?.declaration;
    if (workspace?.hooks) rejectArtifactCapture(selection);
    if (expected && !isDeepStrictEqual(expected, declaration))
      throw new Error(mismatch);
    checkLoadedFixture(selection, workspace ?? null);
    if (selection.workspaceHookFactory && !workspace?.hooks)
      throw new Error(mismatch);
  }
  if (!workspace?.hooks || !selections.length) return { selections };
  const platform = deps.platform ?? process.platform;
  for (const selection of selections) {
    const refusal = workspaceSupportError(selection.name, platform, {
      env: selection.env,
    });
    if (refusal) throw new Error(refusal);
  }
  if (
    !deps.transport ||
    (platform !== "win32" && platform !== "darwin") ||
    selections.some(
      (s) => s.name !== "codex" || s.executable !== offlineHookExecutable,
    )
  )
    throw new Error(unqualifiedHooks);
  const protectedRoots = [
    resolve(packet),
    ...selections.flatMap((s) => [
      resolve(s.workspaceFixtureRoot ?? bundledFixtureRoot),
      ...(s.stdout ? [resolve(dirname(s.stdout.path))] : []),
      ...(s.cycleOutputDir ? [resolve(s.cycleOutputDir)] : []),
    ]),
  ];
  const inputs = await packetInputs(selections, protectedRoots, deps);
  const admitted: Selection[] = [];
  for (const selection of selections) {
    // Recompute a standalone preload against the engine's fixture manifest.
    // A cycle instead carries the independently checked merged spec.
    const fixture = selection.workspaceHookFactory
      ? selection.workspace!
      : await loadWorkspaceFixture(
          workspace,
          selection.workspaceFixtureRoot ?? bundledFixtureRoot,
          { hostRepoRoot: inputs.sourceRoot },
        ).catch(() => {
          throw new Error("invalid workspace hook fixture");
        });
    if (
      selection.workspace &&
      !isDeepStrictEqual(selection.workspace.spec, fixture.spec)
    )
      throw new Error(mismatch);
    const factory =
      selection.workspaceHookFactory ??
      (await prepareHookStage({
        inputs,
        adapter: deps.hookAdapter,
        executable: selection.executable,
        tempDir: deps.staging?.tempDir,
        denyReadPaths: protectedRoots,
      }));
    const refusal = workspaceSupportError(selection.name, platform, {
      env: selection.env,
      executable: selection.executable,
      workspaceHooks: factory.probe,
    });
    if (refusal) throw new Error(refusal);
    admitted.push({
      ...selection,
      workspace: fixture,
      hostRepoRoot: inputs.sourceRoot,
      workspaceHookFactory: selection.workspaceHookFactory ?? {
        ...factory,
        declaration,
        fixtureSpec: structuredClone(fixture.spec),
      },
    });
  }
  return { selections: admitted, declaration };
}
