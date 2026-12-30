import { join } from "node:path";
import type { ArtifactDeclaration } from "../evidence/bindings.ts";
import type { ArtifactStage } from "../observation/artifacts.ts";
import type { ArtifactLaneLifecycle } from "./artifacts.ts";
import { quoteDiagnostic, trimSpace } from "../encoding/text.ts";
import type {
  ConfigurationPacket,
  ConfigurationPacketOptions,
} from "../packet/configuration.ts";
import { validateEffort, type EffortLevel } from "../provider/types.ts";
import { skillTarget, type PacketTarget } from "../packet/target.ts";
import { getenv, type EvalEnv } from "../repo/evalroot.ts";
import type { Lane } from "../results/aggregate.ts";
import type { CycleClassification } from "../results/classification.ts";
import type { Scorecard } from "../results/scorecard.ts";
import type { AggregateLeafResult } from "../runs/aggregate.ts";
import type { FailureKind } from "../runs/failure.ts";
import type {
  ConfigurationProvider,
  ConfigurationRunManifest,
} from "../runs/manifest.ts";
import type { Reader } from "../runs/reader.ts";
import type { CycleRecord, CycleSourceValue } from "../runs/schema.ts";
import type {
  LoadedWorkspaceFixture,
  WorkspaceSpec,
} from "../workspace/types.ts";
import type { HookAdapter } from "../provider/hook-policy.ts";
import type { NoReplacePublicationDeps } from "../storage/publication.ts";
import type { HookStageFactory } from "../workspace/hook-stage.ts";
import type { PromptIdentity } from "../results/schema.ts";

/** Describes the operation independently of command exit values. */
export const Status = {
  /** The requested cycle produced a complete result. */
  Complete: "complete",
  /** The cycle ran but lacks enough accepted evidence. */
  Incomplete: "incomplete",
  /** The cycle request was invalid before preflight. */
  ArgumentRejected: "argument-rejected",
  /** A required safety or environment check refused the cycle. */
  PreflightRejected: "preflight-rejected",
} as const;
export type Status = (typeof Status)[keyof typeof Status];

/** Selects one provider executable, requested model, and optional grader model and effort levels. */
export interface Provider {
  name: string;
  model: string;
  /** Separate model used for the grading stage; omitted when equal to `model`. */
  graderModel?: string;
  graderProvider?: import("../provider/types.ts").Lane;
  /** Reasoning/effort level for subject invocations; omitted when unset. */
  effort?: EffortLevel;
  /** Separate reasoning/effort level for grading invocations; omitted when equal to `effort` or unset. */
  graderEffort?: EffortLevel;
}

/**
 * Default stronger grader models for known floor subject models, keyed by
 * `<provider>/<subjectModel>`.
 */
const defaultGraderModels: ReadonlyMap<string, string> = new Map([
  ["claude/claude-haiku-5-5", "claude-sonnet-5-6"],
  ["codex/gpt-6-luna", "gpt-6.1-terra"],
  ["agy/gemini-helium", "gemini-4-neon"],
  ["agy/gemini-helium-low", "gemini-4-neon-low"],
  ["agy/gemini-helium-medium", "gemini-4-neon-medium"],
  ["agy/gemini-helium-high", "gemini-4-neon-high"],
  ["agy/gemini-helium-xhigh", "gemini-4-neon-xhigh"],
]);

/** Environment variables that override the default grader model per provider lane. */
export const graderModelEnv: Readonly<Record<string, string>> = Object.freeze({
  claude: "AGENTICS_EVAL_CLAUDE_GRADER",
  codex: "AGENTICS_EVAL_CODEX_GRADER",
  copilot: "AGENTICS_EVAL_COPILOT_GRADER",
  agy: "AGENTICS_EVAL_AGY_GRADER",
});

/** Returns the built-in default grader model for a provider and subject model. */
export function defaultGraderModel(
  provider: string,
  subjectModel: string,
): string {
  return defaultGraderModels.get(`${provider}/${subjectModel}`) ?? subjectModel;
}

/**
 * Resolves the effective grader model for one selected provider lane:
 * explicit CLI flag > `AGENTICS_EVAL_<LANE>_GRADER` env var > floor-model default > subject model.
 */
export function resolveGraderModel(
  provider: string,
  subjectModel: string,
  flag: { readonly wasSet: boolean; readonly value: string },
  env: EvalEnv = {},
): string {
  if (flag.wasSet) {
    if (trimSpace(flag.value) === "")
      throw new Error(`--${provider}-grader must name a model`);
    return flag.value;
  }
  const envName = Object.hasOwn(graderModelEnv, provider)
    ? graderModelEnv[provider]
    : undefined;
  if (envName !== undefined) {
    const raw = getenv(env, envName, process.platform);
    if (raw !== "") {
      if (trimSpace(raw) === "")
        throw new Error(`${envName} must name a model`);
      return raw;
    }
  }
  return defaultGraderModel(provider, subjectModel);
}

/** Returns the model used to grade a provider lane, falling back to its subject model. */
export function effectiveGraderModel(provider: {
  readonly model: string;
  readonly graderModel?: string;
}): string {
  return provider.graderModel !== undefined && provider.graderModel !== ""
    ? provider.graderModel
    : provider.model;
}

/** Returns `graderModel` only when non-empty and distinct from `subjectModel`. */
export function distinctGraderModel(
  subjectModel: string,
  graderModel?: string,
): string | undefined {
  return graderModel !== undefined &&
    graderModel !== "" &&
    graderModel !== subjectModel
    ? graderModel
    : undefined;
}

/** Returns `graderEffort` only when set and distinct from `subjectEffort`. */
export function distinctGraderEffort(
  subjectEffort?: EffortLevel,
  graderEffort?: EffortLevel,
): EffortLevel | undefined {
  return graderEffort !== undefined && graderEffort !== subjectEffort
    ? graderEffort
    : undefined;
}

/** Returns the effective effort level for grading, falling back to subject effort. */
export function effectiveGraderEffort(provider: {
  readonly effort?: EffortLevel;
  readonly graderEffort?: EffortLevel;
}): EffortLevel | undefined {
  return provider.graderEffort ?? provider.effort;
}

/**
 * Resolves subject and grader effort for one provider lane with precedence:
 * - subject: `--<lane>-effort` > `--effort` > unset
 * - grader: `--<lane>-grader-effort` > `--<lane>-effort` > `--effort` > unset
 */
export function resolveLaneEffort(
  provider: string,
  globalEffort: EffortLevel | undefined,
  laneEffortFlag: { readonly wasSet: boolean; readonly value: string },
  graderEffortFlag: { readonly wasSet: boolean; readonly value: string },
): { effort?: EffortLevel; graderEffort?: EffortLevel } {
  const laneEffort = laneEffortFlag.wasSet
    ? validateEffort(laneEffortFlag.value, `--${provider}-effort`)
    : undefined;
  const explicitGraderEffort = graderEffortFlag.wasSet
    ? validateEffort(graderEffortFlag.value, `--${provider}-grader-effort`)
    : undefined;
  const subjectEffort = laneEffort ?? globalEffort;
  const graderEffort = explicitGraderEffort ?? laneEffort ?? globalEffort;
  const distinctGrader = distinctGraderEffort(subjectEffort, graderEffort);
  return {
    ...(subjectEffort !== undefined && { effort: subjectEffort }),
    ...(distinctGrader !== undefined && { graderEffort: distinctGrader }),
  };
}

/**
 * The immutable input to a one-skill cycle. It holds no resolved executable
 * paths, and creating it has no filesystem side effects.
 */
export interface Config {
  repoRoot: string;
  skill: string;
  providers: Provider[];
  outputDir: string;
  /** The duration in nanoseconds. */
  timeout: bigint;
  baseline: string;
  /** Distinguishes an explicit empty --baseline from an unset one. */
  baselineSet: boolean;
  /** Commit-ish to build packets from; empty means the checkout. */
  ref: string;
  /**
   * outputDir came from the evidence root rather than --out, so the caller
   * reserves the directory and prints the path the operator never typed.
   */
  outputDefaulted: boolean;
  /**
   * Maximum (scenario, configuration) units to run concurrently. Defaults to
   * `defaultScenarioConcurrency` (4) when omitted; `1` runs serially.
   */
  scenarioConcurrency?: number;
  /**
   * Maximum `###` sub-scenarios per chunk for large category headings without
   * `Artifacts:` declarations. Defaults to `defaultSubScenarioChunkSize` (1)
   * when omitted; `0` disables sub-scenario chunking.
   */
  subScenarioChunkSize?: number;
  /** True when `--sub-scenario-chunk-size` was explicitly supplied on the CLI. */
  subScenarioChunkSizeSet?: boolean;
  /**
   * Iteration mode: skip control configurations (`without_skill` / `old_skill`)
   * even when `--baseline` is set. Recorded in `cycle.json` and refused by `stamp`.
   */
  skipControls?: boolean;
  /**
   * Iteration mode: explicit subset of canonical scenarios to run instead of
   * all four. Recorded in `cycle.json` and refused by `stamp` when incomplete.
   */
  scenarios?: string[];
  /** Provider names whose `--<lane>-grader` flag was explicitly passed on the CLI. */
  graderFlagsSet?: string[];
  /** Provider names whose `--<lane>-grader-effort` flag was explicitly passed on the CLI. */
  graderEffortFlagsSet?: string[];
}

/** Default cap on concurrent (scenario, configuration) units per cycle. */
export const defaultScenarioConcurrency = 4;

/** Environment variable that overrides the default scenario concurrency. */
export const scenarioConcurrencyEnv = "AGENTICS_EVAL_SCENARIO_CONCURRENCY";

/**
 * Default maximum number of `###` sub-scenarios executed per chunk. One case per
 * chunk keeps each grader call from seeing, or averaging over, another case.
 */
export const defaultSubScenarioChunkSize = 1;

/** Environment variable that overrides the default sub-scenario chunk size (`0` disables chunking). */
export const subScenarioChunkSizeEnv = "AGENTICS_EVAL_SUB_SCENARIO_CHUNK_SIZE";

export function parseScenarioConcurrency(
  value: string,
  source: string,
): number {
  const parsed = Number(value);
  if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < 1)
    throw new Error(`${source} must be a positive integer`);
  return parsed;
}

/** Resolves the effective concurrency limit for a cycle configuration. */
export function effectiveScenarioConcurrency(
  config: Pick<Config, "scenarioConcurrency">,
  env: EvalEnv = {},
): number {
  if (config.scenarioConcurrency !== undefined)
    return config.scenarioConcurrency;
  const value = getenv(env, scenarioConcurrencyEnv, process.platform);
  return value === ""
    ? defaultScenarioConcurrency
    : parseScenarioConcurrency(value, scenarioConcurrencyEnv);
}

/** Parses a non-negative integer sub-scenario chunk size (`0` disables chunking). */
export function parseSubScenarioChunkSize(
  value: string,
  source: string,
): number {
  const parsed = Number(value);
  if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < 0)
    throw new Error(
      `${source} must be a non-negative integer (0 disables chunking)`,
    );
  return parsed;
}

/** Resolves the effective sub-scenario chunk size (`0` disables chunking). */
export function effectiveSubScenarioChunkSize(
  config: Pick<Config, "subScenarioChunkSize">,
  env: EvalEnv = {},
): number {
  if (config.subScenarioChunkSize !== undefined)
    return config.subScenarioChunkSize;
  const value = getenv(env, subScenarioChunkSizeEnv, process.platform);
  return value === ""
    ? defaultSubScenarioChunkSize
    : parseSubScenarioChunkSize(value, subScenarioChunkSizeEnv);
}

/** One provider attempt that could not produce an accepted card. */
export interface Failure {
  scenario: string;
  configuration: string;
  provider: string;
  /** Empty when the attempt's error is not a classified failure. */
  kind: FailureKind | "";
  err: Error | null;
}

/** A recovered provider diagnostic. */
export interface Warning {
  scenario: string;
  provider: string;
  message: string;
}

/** Retains accepted run identity and the operation disposition. */
export interface Outcome {
  classification: CycleClassification;
  status: Status;
  err: Error | null;
  /** `null` represents an absent list. */
  diagnostics: Error[] | null;
  report: Report | null;
  /** `null` represents an absent list. */
  failures: Failure[] | null;
  record: CycleRecord | null;
  comparison: string;
}

/** Retains aggregation data for a caller to present after execution. */
export interface Report {
  config: Config;
  /** `null` represents an absent list. */
  lanes: Lane[] | null;
  aggregateErr: Error | null;
  /** `null` represents an absent list. */
  warnings: Warning[] | null;
  /** Keyed by provider and scenario. `null` represents an absent map. */
  cards: Record<string, Record<string, Scorecard>> | null;
}

/** Binds one provider's capture hook to its private staged evidence. */
export interface ArtifactLane {
  inputs: Map<string, Uint8Array> | null;
  stage: ArtifactStage | null;
  /** Receives the provider's output directory after execution. */
  capture: ((output: string) => Promise<void>) | null;
  /** Unified owner of staging, snapshotting, output verification, capture, and card binding. */
  lifecycle?: ArtifactLaneLifecycle;
}

export interface CycleHookFactory extends HookStageFactory {
  /** Independent snapshot after merging the bundled fixture defaults. */
  readonly fixtureSpec: WorkspaceSpec;
  /** Checked before fan-out and compared again against the launch packet. */
  readonly declaration: {
    readonly identity: Omit<PromptIdentity, "ok">;
    readonly workspace: WorkspaceSpec;
  };
}

/** Binds one provider launch group to its packet and selected capture plan. */
export interface LaneRequest {
  config: Config;
  configuration: string;
  scenario: string;
  packet: string;
  resultsDir: string;
  /** The selection to check against the frozen bank. Omission means no declarations. */
  expectedArtifactDeclarations?: readonly ArtifactDeclaration[];
  /** Compatibility fields for callers that previously supplied these values. */
  prompt?: Uint8Array;
  inventory?: Map<string, string> | null;
  /** Keyed by provider name. */
  captures: Map<string, ArtifactLane>;
  /** Pre-loaded disposable temp-repo workspace fixture when the scenario declares `Workspace:`. */
  workspace?: LoadedWorkspaceFixture | null;
  /** Per-packet discovery result. Each subject attempt stages a private copy. */
  workspaceHookFactory?: CycleHookFactory;
  /** Host repository checkout root that disposable workspaces must never overlap. */
  hostRepoRoot?: string;
  /** Effective per-provider concurrency cap for sub-scenario chunks. */
  chunkConcurrency?: number;
  /** Optional cycle-wide per-provider slot acquirer shared by single-shot and chunked lanes. */
  acquireProviderSlot?: (provider: string) => Promise<() => void>;
}

/** A normalized provider result returned by the transport adapter. */
export interface Attempt {
  provider: string;
  /** Empty when the attempt succeeded. */
  kind: FailureKind | "";
  err: Error | null;
  /** `null` represents an absent list. */
  warnings: string[] | null;
}

/**
 * Creates a symbolic link `name` holding `target` inside the exported tree
 * whose resolved directory path is `directory`.
 */
export type SymlinkCreator = (
  directory: string,
  target: string,
  name: string,
) => Promise<void>;

/** Observational phase milestone emitted during a cycle run. */
export type CycleMilestone =
  | { kind: "unsupplied-reads"; warnings: readonly string[] }
  | {
      kind: "packets-staged";
      scenarios: number;
      configurations: number;
      packets: number;
      durationMs: number;
    }
  | {
      kind: "unit-complete";
      completed: number;
      total: number;
      scenario: string;
      configuration: string;
      failed: boolean;
      durationMs: number;
    };

/**
 * Supplies execution adapters without upward imports. An absent hook selects
 * the default implementation. `reader` always takes part.
 */
export interface Dependencies {
  /** Injected offline discovery only. Production has no qualified adapter. */
  hookAdapter?: HookAdapter;
  exportSymlink?: SymlinkCreator;
  configurationPacketBuilder?: (
    options: Omit<ConfigurationPacketOptions, "artifactPrompt">,
  ) => Promise<ConfigurationPacket>;
  /** Builds a legacy packet: repository, skill, scenario, output, depth. */
  packetBuilder?: (
    repoRoot: string,
    skill: string,
    scenario: string,
    outputDir: string,
    depth: number,
  ) => Promise<string[]>;
  preflight?: (config: Config) => Promise<void>;
  /** The directory that holds the engine's bundled fixtures; tests point it at a scratch tree. */
  fixtureRoot?: string;
  /** Aborting the signal cancels the launch. */
  launch?: (signal: AbortSignal, request: LaneRequest) => Promise<Attempt[]>;
  reader: Reader;
  validateManifest?: (
    output: string,
    manifest: ConfigurationRunManifest,
  ) => Promise<void>;
  aggregateLoader?: (
    output: string,
    scenarios: readonly string[],
    providers: readonly string[],
    asset: string,
  ) => Promise<AggregateLeafResult>;
  /** Receives per-phase milestones as packet staging and scenario units finish. */
  onMilestone?: (milestone: CycleMilestone) => void;
  /** Host platform override for deterministic cross-platform unit tests; defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /**
   * Returns a provider's CLI version, or undefined when it reports none. Asked
   * at most once per provider and cycle, and only when no retained output names
   * a version. A rejection leaves the version unknown and never fails a cycle.
   */
  providerVersion?: (
    provider: string,
    signal: AbortSignal,
  ) => Promise<string | undefined>;
  /** Reads the completion time; tests make it deterministic. */
  now?: () => Date;
  /** Publication steps of the terminal record that tests replace. */
  terminalPublication?: Partial<NoReplacePublicationDeps>;
}

/**
 * The tree a cycle builds packets from: the checkout, or a private export of
 * one commit that a concurrent commit cannot change. `record` stays a plain
 * object so the writer sorts its keys by byte order.
 */
export interface Source {
  root: string;
  record: { [key: string]: CycleSourceValue };
  remove: () => Promise<void>;
}

/** A digest and the exact bytes it hashed, keyed by slash path. */
export interface DigestSnapshot {
  digest: string;
  files: Map<string, Uint8Array>;
}

/** Includes guidance destinations that were absent or directories at capture. */
export interface PacketDigest extends DigestSnapshot {
  guidance: ReadonlySet<string>;
}

/** The declared fixture bytes staged for one scenario. */
export interface ArtifactScenario {
  declarations: ArtifactDeclaration[] | null;
  inputs: Map<string, Uint8Array> | null;
}

/** Holds typed packets while their raw retained payloads are assembled. */
export interface ConfigurationRecord {
  name: string;
  root: string;
  snapshot: string;
  /** Keyed by scenario. `null` represents an absent map. */
  packets: Map<string, ConfigurationPacket> | null;
  /** Legacy packet sources by scenario, excluding the generated first entry. Never serialized. */
  legacyInputs?: Map<string, string[]>;
}

/** Composes packet-owned values onto the runs-owned retained wire schema. */
export interface Manifest {
  version: bigint;
  /**
   * The retained manifest's optional kind. Skill cycles leave it empty, and
   * readers refuse any value other than empty or "skill".
   */
  kind: string;
  asset: string;
  /** `null` represents an absent list. */
  providers: ConfigurationProvider[] | null;
  scenarios: string[] | null;
  configurations: ConfigurationRecord[] | null;
}

/**
 * The cycle scenarios in execution order. Frozen because callers share it;
 * copy it before handing out a mutable list.
 */
export const defaultScenarios: readonly string[] = Object.freeze([
  "happy",
  "edge",
  "routing_boundary",
  "adversarial",
]);

/** Returns the selected scenarios for a cycle, defaulting to all four canonical scenarios. */
export function cycleScenarios(
  config: Pick<Config, "scenarios">,
): readonly string[] {
  return config.scenarios !== undefined && config.scenarios.length > 0
    ? config.scenarios
    : defaultScenarios;
}

/** Reports whether the cycle runs a paired control configuration. */
export function cyclePaired(
  config: Pick<Config, "baselineSet" | "skipControls">,
): boolean {
  return config.baselineSet && config.skipControls !== true;
}

/**
 * Parses and validates a comma-separated scenario subset for `evals cycle --scenarios`,
 * returning the selected scenarios in canonical order.
 */
export function parseScenarioSelection(
  value: string,
  source: string,
): string[] {
  const parts = value.split(",").map((part) => trimSpace(part));
  if (parts.length === 0 || parts.some((part) => part === ""))
    throw new Error(
      `${source} must be a comma-separated list of canonical scenarios (${defaultScenarios.join(", ")})`,
    );
  const chosen = new Set<string>();
  for (const part of parts) {
    if (!defaultScenarios.includes(part))
      throw new Error(
        `${source}: unknown scenario ${quoteDiagnostic(part)}; must be one of ${defaultScenarios.join(", ")}`,
      );
    if (chosen.has(part))
      throw new Error(`${source}: duplicate scenario ${quoteDiagnostic(part)}`);
    chosen.add(part);
  }
  return defaultScenarios.filter((scenario) => chosen.has(scenario));
}

/** Names the retained cycle identity record. */
export const RecordFile = "cycle.json";

/**
 * Names the retained configuration selection manifest, published only after
 * every captured packet validates.
 */
export const ManifestFile = "configurations.json";

/** Resolves the packet-owned asset identity a cycle selects. */
export function subject(config: Config): PacketTarget {
  return skillTarget(config.skill);
}

/** Locates the captured inputs for a scenario. */
export function packetDir(output: string, scenario: string): string {
  return join(output, "packets", scenario);
}

/** Locates the retained provider outputs for a scenario. */
export function resultDir(output: string, scenario: string): string {
  return join(output, scenario);
}

/** Preserves the selected provider order for aggregation. */
export function providerNames(providers: readonly Provider[]): string[] {
  return providers.map((provider) => provider.name);
}
