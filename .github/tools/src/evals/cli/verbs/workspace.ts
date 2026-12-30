import { randomUUID } from "node:crypto";
import {
  effectiveGraderEffort,
  effectiveGraderModel,
} from "../../cycle/config.ts";
import { worktreeProvenance } from "../../cycle/source.ts";
import { computeRootDigest } from "../../digest/digest.ts";
import { encodeByteString } from "../../encoding/byte-string.ts";
import { marshal } from "../../encoding/json-write.ts";
import { compareBytes, terminalLiteral } from "../../encoding/text.ts";
import { configurationDigest } from "../../packet/identity.ts";
import { skillTarget } from "../../packet/target.ts";
import { message } from "../../platform/error-message.ts";
import { executionOutcome, type Outcome } from "../../progress/events.ts";
import { startProgressSession } from "../../progress/session.ts";
import { openOutputs } from "../../run/outputs.ts";
import {
  Failure,
  launch,
  type Dependencies,
  type Result,
} from "../../run/run.ts";
import { FailureKind } from "../../runs/failure.ts";
import {
  engineIdentity,
  None,
  TerminalFile,
  Unknown,
  writeTerminal,
  type TerminalEvidence,
  type TerminalInput,
  type TerminalLaneRequest,
  type TerminalMetadata,
} from "../../runs/terminal.ts";
import { wantsAgx } from "../../workspace/agx.ts";
import type { LoadedWorkspaceFixture } from "../../workspace/types.ts";
import type { Io } from "../io.ts";
import {
  prepareWorkspace,
  type PreparedWorkspace,
  type WorkspacePreparationDependencies,
} from "../workspace-preparation.ts";

/** Production uses the real provider, clock, resolver, platform and staging. */
export type WorkspaceDependencies = Dependencies &
  WorkspacePreparationDependencies & {
    /** Reads the terminal record's completion time. */
    terminalNow?: () => Date;
    terminalPublication?: TerminalInput["publication"];
  };

/** Launch one prepared workspace heading and retain each lane independently. */
export async function run(
  argv: string[],
  io: Io,
  deps: WorkspaceDependencies = {},
): Promise<number> {
  const prepared = await prepareWorkspace(argv, io, deps);
  if (typeof prepared === "number") return prepared;
  const {
    configuration,
    smoke,
    graded,
    fixture,
    hostRepoRoot,
    outputRoot,
    laneDir,
    packetDir,
    timeout,
    selections,
  } = prepared;
  const stdout = (line: string) =>
    io.stdout.write(encodeByteString(line + "\n"));
  stdout(
    `Workspace ${graded ? "companion" : "smoke"} ${smoke.bank} ## ${smoke.scenario} -> ${terminalLiteral(outputRoot)}`,
  );
  for (const selection of selections) {
    selection.workspaceSmoke = smoke;
    selection.workspace = fixture;
    selection.hostRepoRoot = hostRepoRoot;
    selection.cycleOutputDir = outputRoot;
    selection.configuration = configuration;
    selection.subScenarioChunkSize = 0;
  }
  const failed = (action: string, cause: unknown) => {
    io.stderr.write(
      encodeByteString(`evals workspace: ${action}: ${message(cause)}\n`),
    );
  };
  try {
    openOutputs(laneDir, selections);
  } catch (cause) {
    failed("prepare outputs", cause);
    return 1;
  }
  const { scenario, skill } = smoke;
  const session = prepared.progress
    ? startProgressSession({
        target: prepared.progress,
        context: { verb: "workspace", cwd: io.cwd, stderr: io.stderr },
        directories: [outputRoot],
        start: {
          skill,
          scenarios: [scenario],
          configurations: [configuration],
          lanes: selections.map(({ name, model }) => ({ lane: name, model })),
        },
      })
    : undefined;
  let exit = 1;
  let outcome: Outcome = "process";
  const failures: string[] = [];
  try {
    // A subject can run for minutes, so what it was given is read first.
    const provenance = sourceFacts(prepared, io.signal);
    // The lane reads its prompt from the frozen packet.
    const results = await launch(
      io.signal,
      selections,
      packetDir,
      new Uint8Array(),
      timeout,
      deps,
      session && { scenario, configuration, emit: session.emit },
    );
    for (const { name, err, warnings } of results) {
      if (err !== null) {
        failures.push(err instanceof Failure ? err.kind : "");
        stdout(`${name}: failed: ${message(err)}`);
      } else if (warnings.length)
        stdout(
          `${name}: ok (warning: ${terminalLiteral(warnings.join("; "))})`,
        );
      else stdout(`${name}: ok`);
    }
    exit = failures.length ? 1 : 0;
    try {
      const lanes = results.map((result, index) =>
        laneRequest(prepared, selections[index]!, result),
      );
      await writeTerminal(outputRoot, {
        kind: graded ? "graded" : "smoke",
        attempt: `workspace-${randomUUID()}`,
        lanes,
        metadata: (evidence) =>
          metadata(prepared, provenance, results, evidence),
        outcome: () =>
          lanes.every((lane) => lane.outcome === "complete")
            ? "complete"
            : lanes.some((lane) => lane.outcome === "interrupted")
              ? "interrupted"
              : "incomplete",
        now: deps.terminalNow,
        publication: deps.terminalPublication,
      });
    } catch (cause) {
      failed(`publish ${TerminalFile}`, cause);
      if (!failures.length) failures.push(FailureKind.IO);
      exit = 1;
    }
    outcome = executionOutcome(failures, "", exit);
    return exit;
  } finally {
    session?.end({
      outcome,
      exit,
      ...(failures.length > 0 && { failureKind: failures[0] }),
    });
  }
}

type Selected = PreparedWorkspace["selections"][number];

const graderOf = (selection: Selected) =>
  selection.graderProvider ?? selection.name;

function laneRequest(
  { smoke, configuration }: PreparedWorkspace,
  selection: Selected,
  { err, run, attempt }: Result,
): TerminalLaneRequest {
  return {
    scenario: smoke.scenario,
    configuration,
    lane: selection.name,
    grader: graderOf(selection),
    directory: smoke.scenario,
    ...(run && attempt && { identity: { run, attempt } }),
    outcome:
      err === null
        ? "complete"
        : err instanceof Failure && err.kind === FailureKind.Cancelled
          ? "interrupted"
          : "incomplete",
  };
}

/** Identifies the engine and the evaluated skill. Whatever cannot be read stays unknown. */
function sourceFacts(
  { hostRepoRoot, smoke }: PreparedWorkspace,
  signal: AbortSignal,
): Pick<TerminalMetadata, "engine" | "skill"> {
  const target = skillTarget(smoke.skill);
  let digest: string = Unknown;
  try {
    digest = computeRootDigest(hostRepoRoot, smoke.skill);
  } catch {
    // A checkout can lack an input the digest covers.
  }
  const { commit, dirty } = worktreeProvenance(
    signal,
    hostRepoRoot,
    target,
    digest,
  );
  return {
    engine: engineIdentity(),
    skill: {
      name: smoke.skill,
      asset: target.asset,
      digest,
      source: {
        kind: "worktree",
        ref: None,
        commit: typeof commit === "string" ? commit : Unknown,
        // An unknown digest differs from every commit, which says nothing.
        dirty:
          typeof dirty === "boolean" && digest !== Unknown ? dirty : Unknown,
      },
    },
  };
}

function metadata(
  { smoke, configuration, identity, fixture, selections }: PreparedWorkspace,
  provenance: Pick<TerminalMetadata, "engine" | "skill">,
  results: readonly Result[],
  { stages, cliVersions }: TerminalEvidence,
): TerminalMetadata {
  const { scenario } = smoke;
  // An image admits a single Claude subject, so at most one lane reports these.
  const mounted = (key: "imageDigest" | "agxDigest"): string =>
    results.find((result) => result[key])?.[key] ?? Unknown;
  const contained = selections.some(
    (selection) => selection.workspaceImage !== undefined,
  );
  const providers = new Set(
    selections.flatMap((selection) => [selection.name, graderOf(selection)]),
  );
  return {
    ...provenance,
    // One command runs one configuration of one heading, so a cycle's
    // selection, control and chunking do not apply.
    control: None,
    scenarios: [scenario],
    scenarioSubset: None,
    controlsSkipped: None,
    subScenarioChunkSize: None,
    providers: selections.map((selection) => ({
      lane: selection.name,
      subject: {
        provider: selection.name,
        requestedModel: selection.model || Unknown,
        requestedEffort: selection.effort ?? None,
        ...stages[selection.name]!.subject,
      },
      grader: {
        provider: graderOf(selection),
        requestedModel: effectiveGraderModel(selection) || Unknown,
        requestedEffort: effectiveGraderEffort(selection) ?? None,
        ...stages[selection.name]!.grader,
      },
    })),
    packets: [
      {
        configuration,
        scenario,
        identity,
        // The pinned workspace bank holds the turns.
        subjectInputDigest: None,
        promptDigest: smoke.prompt_sha256,
      },
    ],
    imageDigest: contained ? mounted("imageDigest") : None,
    agxDigest:
      contained && wantsAgx(fixture.spec) ? mounted("agxDigest") : None,
    fixtureDigest: fixtureDigest(fixture),
    platform: process.platform,
    architecture: process.arch,
    nodeVersion: process.version,
    cliVersions: [...providers].sort(compareBytes).map((provider) => ({
      provider,
      versions: cliVersions[provider] ?? Unknown,
    })),
  };
}

/**
 * Digests the loaded fixture itself: every file, including those the subject
 * finds untracked, their executable bits, the later commits and the settings
 * merged from the bank and the fixture's manifest.
 */
export function fixtureDigest(fixture: LoadedWorkspaceFixture): string {
  const { files, executableFiles, initialCommits, spec } = fixture;
  // Settings can hold undefined, which only JSON.stringify drops.
  const settings: unknown = JSON.parse(JSON.stringify(spec));
  const parts = new Map<string, Uint8Array>([
    ["settings", Buffer.from(marshal(settings))],
    [
      "executable",
      Buffer.from(marshal([...(executableFiles ?? [])].sort(compareBytes))),
    ],
  ]);
  for (const [path, bytes] of files) parts.set(`files/${path}`, bytes);
  for (const [index, commit] of initialCommits.entries()) {
    parts.set(`commits/${index}`, Buffer.from(commit.message));
    for (const [path, bytes] of commit.files)
      parts.set(`commits/${index}/${path}`, bytes);
  }
  return configurationDigest(parts).slice("sha256:".length);
}
