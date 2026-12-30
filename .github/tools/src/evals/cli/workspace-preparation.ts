import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { gradedCompanion } from "../bank/obligations.ts";
import { bundledFixtureRoot } from "../cycle/bundled-fixtures.ts";
import { encodeByteString } from "../encoding/byte-string.ts";
import { FlagSet, repeatRejecting } from "../flags/flagset.ts";
import { parseVerbFlags } from "../flags/usage.ts";
import { buildConfiguration, artifactPrompt } from "../packet/index.ts";
import type { ConfigurationIdentity } from "../packet/identity.ts";
import { readWorkspaceBank } from "../packet/workspace-bank.ts";
import { message } from "../platform/error-message.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { addProgressFlag } from "../progress/flag.ts";
import { workspaceSupportError } from "../provider/argv.ts";
import type { Lane } from "../provider/types.ts";
import { EVALS_WORKSPACE_DIR } from "../repo/eval-paths.ts";
import { resolveRepoPath } from "../repo/paths.ts";
import { marker, repoRoot } from "../repo/root.ts";
import {
  decodeWorkspaceSmoke,
  encodeWorkspaceSmoke,
  validateWorkspaceSelection,
  WorkspaceSmokeFile,
  type WorkspaceSmoke,
} from "../runs/workspace-smoke.ts";
import { mkdirAll } from "../storage/directories.ts";
import { publishNoReplace } from "../storage/publication.ts";
import { openRoot } from "../storage/root.ts";
import { loadWorkspaceFixture } from "../workspace/stage.ts";
import type { LoadedWorkspaceFixture } from "../workspace/types.ts";
import type { Io } from "./io.ts";
import {
  standaloneLaneFlags,
  type StandaloneSelection,
} from "./standalone-lanes.ts";

export interface WorkspacePreparationDependencies {
  platform?: NodeJS.Platform;
  resolve?: (name: Lane) => string;
  /** The directory that holds the engine's bundled fixtures. Tests point it at a scratch tree. */
  fixtureRoot?: string;
}

export interface PreparedWorkspace {
  configuration: "with_skill" | "without_skill";
  selections: StandaloneSelection[];
  fixture: LoadedWorkspaceFixture;
  hostRepoRoot: string;
  outputRoot: string;
  laneDir: string;
  packetDir: string;
  smoke: WorkspaceSmoke;
  /** Whether the heading is a graded companion. The run derives this again from the frozen packet. */
  graded: boolean;
  /** The packet's digests by role. Its `fixture` covers context files, not the workspace. */
  identity: ConfigurationIdentity;
  timeout: bigint;
  progress: string;
}

function parseWorkspace(
  argv: string[],
  io: Io,
  deps: WorkspacePreparationDependencies,
) {
  const flags = new FlagSet("evals workspace");
  const skill = flags.value(
    "skill",
    repeatRejecting(),
    `skill name for ${EVALS_WORKSPACE_DIR}/<skill>.md`,
  );
  const scenario = flags.value(
    "scenario",
    repeatRejecting(),
    "one workspace smoke heading to run",
  );
  const out = flags.value(
    "out",
    repeatRejecting(),
    "new results directory relative to the checkout or absolute",
  );
  const repo = flags.value(
    "repo",
    repeatRejecting(),
    "agentics checkout root (default: enclosing checkout)",
  );
  const depth = flags.value(
    "depth",
    repeatRejecting("2"),
    "positive guidance link depth",
  );
  const image = flags.value(
    "image",
    repeatRejecting(),
    "Docker image to run the subject's commands and the bank's command checks in (claude subjects)",
  );
  const withoutSkill = flags.bool(
    "without-skill",
    false,
    "run the subject without the skill's guidance",
  );
  const laneFlags = standaloneLaneFlags(flags, "workspace");
  const progress = addProgressFlag(flags);
  const parsed = parseVerbFlags(flags, argv, io);
  if (parsed.status !== "ok") return parsed.status === "help" ? 0 : 2;
  const fail = (reason: string) => {
    io.stderr.write(encodeByteString(`evals workspace: ${reason}\n`));
    return 2 as const;
  };
  if (flags.args().length) return fail("unexpected positional arguments");
  if (!skill.value || !scenario.value || !out.value)
    return fail("--skill, --scenario, and --out are required");
  if (image.wasSet && !/^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/.test(image.value))
    return fail("--image must name a Docker image");

  // Use packet's signed, base-0 integer parser after rejecting repeated flags.
  const integers = new FlagSet(flags.name);
  const hops = integers.int("depth", 2, "");
  const result = integers.parse(["--depth", depth.value]);
  if (result.status === "error") return fail(result.message);
  if (hops.value < 1n) return fail("--depth must be at least 1");

  try {
    validateWorkspaceSelection(skill.value, scenario.value);
    const hostRepoRoot = repo.value
      ? resolve(io.cwd, repo.value)
      : repoRoot(io.cwd);
    if (!hostRepoRoot)
      return fail(
        `no agentics checkout found above the working directory (missing ${marker}); pass --repo`,
      );
    const outputRoot = resolveRepoPath("out", out.value, hostRepoRoot, io.cwd);
    const timeout = laneFlags.timeout();
    const selections = laneFlags.selections(io, deps.resolve);
    const refused = selections
      .map(({ name }) =>
        workspaceSupportError(name, deps.platform ?? process.platform, {
          env: io.env,
          ...(image.wasSet && { image: image.value }),
        }),
      )
      .filter((reason) => reason !== null);
    if (refused.length) return fail(refused.join("\n"));
    if (image.wasSet)
      for (const selection of selections)
        selection.workspaceImage = image.value;
    return {
      skill: skill.value,
      scenario: scenario.value,
      depth: Number(hops.value),
      configuration: withoutSkill.value
        ? ("without_skill" as const)
        : ("with_skill" as const),
      hostRepoRoot,
      outputRoot,
      selections,
      timeout,
      progress: progress(),
    };
  } catch (cause) {
    return fail(message(cause));
  }
}

/** Validate the entire selection and publish a fresh, inspectable packet before launch. */
export async function prepareWorkspace(
  argv: string[],
  io: Io,
  deps: WorkspacePreparationDependencies = {},
): Promise<PreparedWorkspace | 0 | 1 | 2> {
  const parsed = parseWorkspace(argv, io, deps);
  if (typeof parsed === "number") return parsed;
  const {
    skill,
    scenario,
    depth,
    configuration,
    hostRepoRoot,
    outputRoot,
    selections,
    timeout,
    progress,
  } = parsed;
  try {
    const root = await openRoot(hostRepoRoot);
    let workspaceBank;
    try {
      workspaceBank = await readWorkspaceBank(root, skill, scenario);
    } finally {
      await root.close();
    }
    const fixture = await loadWorkspaceFixture(
      workspaceBank.declaration,
      deps.fixtureRoot ?? bundledFixtureRoot,
      { hostRepoRoot },
    );
    const packetDir = join(outputRoot, "packets", scenario);
    const laneDir = join(outputRoot, scenario);
    await mkdirAll(dirname(outputRoot), 0o755);
    // Only the winner of this non-recursive mkdir can publish to the root.
    await mkdir(nodeFsPath(outputRoot), { mode: 0o755 });
    const { identity, smokeHashes } = await buildConfiguration({
      repoRoot: hostRepoRoot,
      snapshotRoot: "",
      skill,
      scenario,
      configuration,
      outputDir: packetDir,
      depth,
      workspaceBank,
      artifactPrompt,
    });
    if (!smokeHashes) throw new Error("workspace packet missing smoke hashes");
    await mkdirAll(laneDir, 0o755);
    const bytes = encodeWorkspaceSmoke({
      skill,
      scenario,
      providers: selections.map((s) => s.name),
      ...smokeHashes,
    });
    const smoke = decodeWorkspaceSmoke(bytes);
    await publishNoReplace(
      join(outputRoot, WorkspaceSmokeFile),
      bytes,
      "workspace smoke record",
    );
    return {
      configuration,
      selections,
      fixture,
      hostRepoRoot,
      outputRoot,
      laneDir,
      packetDir,
      smoke,
      graded: gradedCompanion(workspaceBank.bytes, scenario, skill),
      identity,
      timeout,
      progress,
    };
  } catch (cause) {
    io.stderr.write(encodeByteString(`evals workspace: ${message(cause)}\n`));
    return 1;
  }
}
