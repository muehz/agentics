import { rmdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { runManaged } from "../process/index.ts";
import { managedOutcomeFacts } from "../process/outcome.ts";
import { providerEnv } from "../provider/environment.ts";
import { tempDirectory } from "../provider/temp-directory.ts";
import { isProviderLane } from "../provider/types.ts";
import {
  cyclePaired,
  cycleScenarios,
  providerNames,
  subject,
  type Attempt,
  type Config,
  type Dependencies,
  type Failure,
  type Outcome,
  type Status,
  type Warning,
} from "../cycle/config.ts";
import { createArtifactLaneLifecycle } from "../cycle/artifacts.ts";
import { cardCount } from "../cycle/inventory.ts";
import {
  preflight as cyclePreflight,
  type PreflightPlan,
} from "../cycle/preflight.ts";
import { loadCycleLeaf, run } from "../cycle/run.ts";
import { verdictText } from "../cycle/verdict-lines.ts";
import type { ProgressEvent } from "../progress/events.ts";
import { digestProtectedPaths } from "../digest/digest.ts";
import { digestDirectories } from "../progress/outside.ts";
import { message } from "../platform/error-message.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { reserve } from "../repo/evalroot.ts";
import {
  offlineHookExecutable,
  unqualifiedHooks,
} from "../provider/hook-policy.ts";
import type { Lane } from "../results/aggregate.ts";
import type { CycleClassification } from "../results/classification.ts";
import type { Scorecard } from "../results/scorecard.ts";

import { validateConfigurationManifest } from "../runs/assessment.ts";
import {
  formatSubScenarioCoverage,
  retainedSubScenarioCoverage,
} from "../runs/coverage.ts";
import {
  assetKind,
  Failure as RunFailure,
  launch as runLaunch,
  type Selection,
  type Transport,
} from "../run/run.ts";
import { openOutputs } from "../run/outputs.ts";
import { openRoot, type Root } from "../storage/root.ts";
import type { Writer } from "./io.ts";
import {
  publishGradedScorecard,
  publishScorecard,
} from "./publish-scorecard.ts";
import { retainedRunReader } from "./retained-reader.ts";

/**
 * What the command layer hands the cycle wiring. Production callers set only
 * `cleanupTimeout`, `env` and, when they replace a packet builder,
 * `packetBuilders`, and `progress` when the caller streams lane events;
 * `preflight` and `launch` exist so the wiring can be driven without a
 * scenario bank or a provider process.
 */
export interface CycleRunDependencies {
  /** Provider process cleanup budget in nanoseconds; zero keeps the provider default. */
  cleanupTimeout: bigint;
  /** The caller's environment: executables resolve and providers run against it. */
  env: NodeJS.ProcessEnv;
  packetBuilders?: {
    legacy?: Dependencies["packetBuilder"];
    controlled?: Dependencies["configurationPacketBuilder"];
  };
  preflight?: typeof cyclePreflight;
  launch?: typeof runLaunch;
  /** Offline integration only. Discovery requires a matching injected transport. */
  hookAdapter?: Dependencies["hookAdapter"];
  transport?: Transport;
  /** Receives each lane's start and end; absent, launches carry no lane context. */
  progress?: (event: ProgressEvent) => void;
  /** Receives per-phase cycle milestones; observational only. */
  onMilestone?: Dependencies["onMilestone"];
  /** Replaces the `--version` run; replaced lanes are never probed without it. */
  versionProbe?: typeof probeVersion;
}

const versionProbeLimits = { capture: 64 << 10, timeoutMs: 30_000 };

/**
 * Runs `executable --version` under the managed process owner. Only the version
 * number leaves this function, since the child holds provider credentials and
 * could print them.
 */
async function probeVersion(
  provider: string,
  executable: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (!isProviderLane(provider)) return undefined;
  const { capture, timeoutMs } = versionProbeLimits;
  // An empty directory keeps the CLI away from the checkout and the evidence,
  // which it could otherwise read as project configuration.
  const cwd = await mkdtemp(
    join(await tempDirectory(), "agentics-evals-probe-"),
  );
  try {
    const result = await runManaged({
      command: executable,
      args: ["--version"],
      cwd,
      env: Object.fromEntries(
        providerEnv(provider, env).map((entry) => {
          const separator = entry.indexOf("=");
          return [entry.slice(0, separator), entry.slice(separator + 1)];
        }),
      ),
      stdout: { capture },
      stderr: { capture },
      timeoutMs,
      signal,
      cleanupTimeoutMs: 1000,
    });
    if (!managedOutcomeFacts(result).clean) return undefined;
    return /(?:^|[^\w.])v?(\d+\.\d+\.\d+(?:[-+.][0-9A-Za-z.+-]{1,40})?)/.exec(
      decodeByteString(result.captured.stdout ?? new Uint8Array()),
    )?.[1];
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5 }).catch(
      () => undefined,
    );
  }
}

/** Reserve both CLI limits in stable order before starting the lane or chunk clock. */
async function acquireLaneSlots(
  acquire: (name: string) => Promise<() => void>,
  subject: string,
  grader?: string,
) {
  if (!grader || grader === subject) return acquire(subject);
  const [first, second] = [subject, grader].sort();
  const releaseFirst = await acquire(first!);
  try {
    const releaseSecond = await acquire(second!);
    return () => {
      try {
        releaseSecond();
      } finally {
        releaseFirst();
      }
    };
  } catch (error) {
    releaseFirst();
    throw error;
  }
}

/**
 * Binds the cycle to the typed execution and retained-input owners. The
 * preflight plan lives in this call's closure, so the launch hook sees the
 * executables the last preflight resolved; before any preflight it launches
 * no provider. Omitted packet builders keep the cycle's own defaults.
 */
export function cycleDependencies(deps: CycleRunDependencies): Dependencies {
  const checkPreflight = deps.preflight ?? cyclePreflight;
  const launchLanes = deps.launch ?? runLaunch;
  const { transport } = deps;
  const hookAdapter = transport && deps.hookAdapter;
  let plan: PreflightPlan | null = null;
  const owned: Dependencies = {
    ...(hookAdapter && { hookAdapter }),
    reader: retainedRunReader,
    validateManifest: (output, m) =>
      validateConfigurationManifest(retainedRunReader, output, m, false),
    aggregateLoader: (output, scenarios, providers, asset) =>
      loadCycleLeaf(
        retainedRunReader,
        output,
        scenarios,
        providers,
        asset,
        plan?.runners ?? [],
      ),
    preflight: async (config) => {
      plan = checkPreflight(config, deps.env);
    },
    launch: async (signal, request) => {
      const { workspaceHookFactory } = request;
      if (workspaceHookFactory && !hookAdapter)
        throw new Error(unqualifiedHooks);
      // Fresh selections every call: opening the outputs fills them in place.
      const selections: Selection[] = (plan?.runners ?? []).map((r) => {
        const selected: Selection = {
          ...r,
          cleanupTimeout: deps.cleanupTimeout,
          env: deps.env,
          configuration: request.configuration,
          inventory: null,
          expectedArtifactDeclarations:
            request.expectedArtifactDeclarations ?? [],
          publishCard: publishScorecard,
          publishGradedCard: publishGradedScorecard,
          ...(request.config.subScenarioChunkSize !== undefined && {
            subScenarioChunkSize: request.config.subScenarioChunkSize,
          }),
          ...(request.chunkConcurrency !== undefined && {
            chunkConcurrency: request.chunkConcurrency,
          }),
          ...(request.acquireProviderSlot !== undefined && {
            acquireProviderSlot: () =>
              acquireLaneSlots(
                request.acquireProviderSlot!,
                r.name,
                r.graderProvider,
              ),
          }),
          ...(request.workspace !== undefined &&
            request.workspace !== null && {
              workspace: request.workspace,
            }),
          ...(request.hostRepoRoot !== undefined && {
            hostRepoRoot: request.hostRepoRoot,
          }),
          ...(workspaceHookFactory && {
            workspaceHookFactory,
            executable: offlineHookExecutable,
          }),
          cycleOutputDir: request.config.outputDir,
        };
        const capture = request.captures.get(r.name);
        if (capture !== undefined) {
          selected.artifactLifecycle =
            capture.lifecycle ??
            createArtifactLaneLifecycle({
              inputs: capture.inputs,
              stage: capture.stage,
              capture: capture.capture,
            });
          selected.artifactInputs = capture.inputs;
          selected.artifacts = capture.stage;
          selected.postExecution = capture.capture;
        }
        return selected;
      });
      // The streams are created only here, and the provider transport closes them.
      openOutputs(request.resultsDir, selections);
      const lanes =
        deps.progress === undefined
          ? undefined
          : { scenario: request.scenario, emit: deps.progress };
      const results = await launchLanes(
        signal,
        selections,
        request.packet,
        new Uint8Array(), // The lane reads the prompt from its frozen packet.
        request.config.timeout,
        transport ? { transport, hookAdapter } : undefined,
        lanes,
      );
      return results.map((r): Attempt => ({
        provider: r.name,
        kind: r.err instanceof RunFailure ? r.err.kind : "",
        err: r.err,
        warnings: r.warnings,
      }));
    },
  };
  if (deps.packetBuilders?.legacy)
    owned.packetBuilder = deps.packetBuilders.legacy;
  if (deps.packetBuilders?.controlled)
    owned.configurationPacketBuilder = deps.packetBuilders.controlled;
  if (deps.onMilestone) owned.onMilestone = deps.onMilestone;
  const versionProbe =
    deps.versionProbe ?? (deps.launch || transport ? undefined : probeVersion);
  if (versionProbe)
    owned.providerVersion = async (provider, signal) => {
      for (const runner of plan?.runners ?? []) {
        const executable =
          runner.name === provider
            ? runner.executable
            : runner.graderProvider === provider
              ? runner.graderExecutable
              : undefined;
        if (executable)
          return versionProbe(provider, executable, deps.env, signal);
      }
      return undefined;
    };
  return owned;
}

/**
 * Reserves the defaulted evidence directory before any work and prints it,
 * because the operator never typed it. `config.outputDir` is updated to the
 * reserved directory. The returned release removes that directory only while
 * it is still empty; an explicit `--out` is left alone.
 */
export function reserveCycleOutput(config: Config, stdout: Writer): () => void {
  if (!config.outputDefaulted) return () => {};
  const dir = reserve(config.outputDir);
  config.outputDir = dir;
  stdout.write(encodeByteString(`out: ${dir}\n`));
  return () => {
    try {
      // Non-recursive: evidence written by the run must survive the release.
      rmdirSync(nodeFsPath(dir));
    } catch {
      // A directory holding evidence, or already gone, is the expected case.
    }
  };
}

/**
 * The directories one cycle of `config` creates or walks after a progress
 * stream has opened: its output directory and the digest inputs of its skill
 * in the checkout and, for a snapshot baseline, in the snapshot.
 */
export function cycleDirectories(config: Config): string[] {
  const current = digestProtectedPaths(config.repoRoot, config.skill);
  const paths = [
    config.outputDir,
    ...digestDirectories(config.repoRoot, current.repo),
  ];
  if (
    cyclePaired(config) &&
    config.baseline !== "none" &&
    config.baseline !== ""
  ) {
    const control = digestProtectedPaths(
      config.repoRoot,
      config.skill,
      config.baseline,
    );
    paths.push(
      ...digestDirectories(config.baseline, control.snapshot),
      ...digestDirectories(config.repoRoot, control.repo),
    );
  }
  return [...new Set(paths)];
}

/** Splits at every newline; each chunk keeps its newline and no empty chunk trails. */
function chunks(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/**
 * Prints the cycle's lane verdicts, attempt failures and warnings, packet
 * coverage, and classification. After an aggregate error no lane verdict is
 * trusted, and the card count comes from the retained cards instead.
 */
export async function presentCycleReport(
  w: Writer,
  config: Config,
  lanes: readonly Lane[] | null,
  classification: CycleClassification,
  aggregateErr: Error | null,
  failures: readonly Failure[] | null,
  warnings: readonly Warning[] | null,
  resultsRoot: string,
  cards: Record<string, Record<string, Scorecard>> | null,
): Promise<void> {
  const write = (text: string) => void w.write(encodeByteString(text));
  const scenarios = cycleScenarios(config);
  const retainedCards =
    aggregateErr === null
      ? null
      : await cardCount(
          config.outputDir,
          subject(config).asset,
          providerNames(config.providers),
          assetKind,
          scenarios,
        );
  const text = verdictText(
    {
      config,
      lanes,
      aggregateErr,
      failures,
      warnings,
      classification,
      retainedCards,
    },
    (failure) => message(failure.err),
  );
  for (const chunk of chunks(text.head)) write(chunk);

  // A results root that will not open leaves every scenario without a
  // prompt, so the block is empty.
  let root: Root | null = null;
  try {
    root = await openRoot(resultsRoot);
  } catch {
    root = null;
  }
  try {
    const providers = providerNames(config.providers);
    const block = formatSubScenarioCoverage(
      await retainedSubScenarioCoverage({
        root,
        configurationRoot: ".",
        scenarios,
        providers,
        cards: cards ?? {},
      }),
      providers,
    );
    if (block !== "") await w.write(block);
  } finally {
    try {
      await root?.close();
    } catch {
      // A root that was only read from has nothing worth reporting on close.
    }
  }
  for (const chunk of chunks(text.tail)) write(chunk);
}

/** Maps a cycle disposition to the command's historic exit values. */
export function cycleExitCode(status: Status | ""): number {
  switch (status) {
    case "complete":
    case "":
      return 0;
    case "argument-rejected":
      return 2;
    case "preflight-rejected":
      return 3;
    default:
      return 1;
  }
}

/**
 * Runs one cycle, writes its diagnostics to `stderr` and its report and
 * comparison to `stdout`, and returns the cycle's outcome unchanged. The
 * report reads captured prompts under `config.outputDir`, the directory this
 * caller chose. `runCycle` replaces the cycle in tests; production callers
 * omit it.
 */
export async function runPresentedCycle(
  signal: AbortSignal,
  config: Config,
  stdout: Writer,
  stderr: Writer,
  deps: Dependencies,
  env: Readonly<Record<string, string | undefined>>,
  runCycle: typeof run = run,
): Promise<Outcome> {
  const outcome = await runCycle(signal, config, deps, env);
  for (const diagnostic of outcome.diagnostics ?? [])
    stderr.write(encodeByteString(`evals cycle: ${message(diagnostic)}\n`));
  const report = outcome.report;
  if (report !== null)
    await presentCycleReport(
      stdout,
      report.config,
      report.lanes,
      outcome.classification,
      report.aggregateErr,
      outcome.failures,
      report.warnings,
      config.outputDir,
      report.cards,
    );
  if (outcome.comparison !== "")
    stdout.write(encodeByteString(`comparison: ${outcome.comparison}\n`));
  return outcome;
}
