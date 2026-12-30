import { randomUUID } from "node:crypto";
import { closeSync, realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  sliceBankSubScenarios,
  type BankSubScenarioChunk,
} from "../bank/structure.ts";
import { gradedCompanion } from "../bank/obligations.ts";
import { bankCases } from "../bank/unsupplied-reads.ts";
import { servedScenarioTurns } from "../bank/served.ts";
import { parseScenarioTurns } from "../bank/subject.ts";
import {
  caseSessions,
  requireSubjectText,
  type CaseSession,
} from "../bank/sessions.ts";
import {
  createArtifactLaneLifecycle,
  GraderFailure,
  type ArtifactLaneLifecycle,
} from "../cycle/artifacts.ts";
import { bundledFixtureRoot } from "../cycle/bundled-fixtures.ts";
import {
  distinctGraderModel,
  effectiveGraderEffort,
  effectiveGraderModel,
  effectiveScenarioConcurrency,
  effectiveSubScenarioChunkSize,
} from "../cycle/config.ts";
import type { ArtifactDeclaration } from "../evidence/bindings.ts";
import { maxArtifactBytes } from "../evidence/artifacts.ts";
import { classifyClaudeStream } from "../evidence/claude-stream.ts";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import { message } from "../platform/error-message.ts";
import { fromNodeError, isNotExist } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import {
  parseStrict,
  rejectDuplicateProperties,
} from "../encoding/json-read.ts";
import {
  quoteDiagnostic,
  simpleFoldKey,
  terminalLiteral,
  trimSpace,
} from "../encoding/text.ts";
import { formatDuration } from "../encoding/time.ts";
import type { ArtifactStage } from "../observation/artifacts.ts";
import { skillTarget } from "../packet/target.ts";
import {
  executionOutcome,
  laneEnd,
  laneStart,
  type ProgressEvent,
  type ProgressLane,
} from "../progress/events.ts";
import {
  outputBudgets,
  readerPageBytes,
  scanOutputBudget,
} from "../provider/output-budget.ts";
import {
  decodeRetainedOutput,
  detectAgyCompaction,
  parseJsonStream,
  readRetainedStdout,
  type ParsedJsonStream,
} from "../provider/response.ts";
import {
  homeToolchainReadPaths,
  windowsCodexWorkspaceOptInEnv,
  workspaceSupportError,
} from "../provider/argv.ts";
import { resolvedModel as reportedModel } from "../provider/resolved-model.ts";
import { claudeStructuredFailure } from "../provider/usage.ts";
import { isProviderExit, runProvider } from "../provider/run.ts";
import { continueConversation, openConversation } from "../provider/session.ts";
import type { HookAdapter } from "../provider/hook-policy.ts";
import type { StageOverrides } from "../provider/stage.ts";
import { claudeBatchShimError } from "../provider/executable.ts";
import {
  applyRunSchema,
  batchShim,
  type SchemaRequest,
} from "../provider/schema.ts";
import {
  ProviderTransportError,
  type EffortLevel,
  type Lane,
  type ProviderRequest,
  type ProviderResult,
} from "../provider/types.ts";
import {
  hiddenSubjectPaths,
  checkCoverage,
  CoverageError,
  mergeReaderReceipts,
  parsePromptRoles,
  requiredSet,
  summarizeReaderReceipts,
  type ReaderReceiptSummary,
} from "../reader/coverage.ts";
import { checkDelivery } from "../reader/delivery.ts";
import {
  aggregateChunkScorecards,
  type ChunkScorecardInput,
} from "../results/chunk-aggregate.ts";
import {
  parseCriterionEvidence,
  type CriterionDeclarations,
} from "../results/criterion-evidence.ts";
import { children, nodeAt } from "../results/json-nodes.ts";
import { AssetKind, MaxNormalizedScorecardBytes } from "../results/kind.ts";
import { OutputError, parseOutput } from "../results/output.ts";
import { extractObject } from "../results/provider-output.ts";
import { promptIdentity, runScorecardSchema } from "../results/schema.ts";
import {
  fitObservedUsage,
  marshalNormalizedScorecard,
  type GradingStage,
  type Scorecard,
} from "../results/scorecard.ts";
import {
  combinedUsage,
  observedUsage,
  type ObservedUsage,
  type UsageCounts,
} from "../results/usage.ts";
import { digest } from "../evidence/validate.ts";
import { withStoredRoot } from "../runs/artifacts.ts";
import { readInputBounded } from "../runs/reader.ts";
import type { DeliveryAttempt, RecordedTurn } from "../runs/receipts.ts";
import { FailureKind } from "../runs/failure.ts";
import {
  workspaceSha256,
  type WorkspaceSmoke,
} from "../runs/workspace-smoke.ts";
import { mkdirAll } from "../storage/directories.ts";
import {
  publishNoReplace,
  publishNoReplaceWithReceipt,
  type PublicationReceipt,
} from "../storage/publication.ts";
import { subjectTranscript } from "./criterion-sources.ts";
import {
  bindTurn,
  observeTurn,
  prepareGradingEvidence,
  type SubjectCaseEvidence,
} from "./grading-evidence.ts";
import {
  prepareChunkGradingInput,
  prepareGradingInput,
  type FrozenGradingInput,
} from "./grading-input.ts";
import {
  firstMessage,
  sessionOpening,
  stageSessionDirectory,
  stageSessionMessage,
  type SessionAccess,
} from "./subject-session.ts";
import { LaneBudgetError, startLaneBudget } from "./lane-budget.ts";
import { createHookAttempt, HookAttemptFailure } from "./hook-attempt.ts";
import {
  preflightWorkspaceHooks,
  verifyFrozenHooks,
  type AdmittedHookFactory,
  type HookPreflight,
} from "./hook-preflight.ts";
import {
  openChunkOutputs,
  openGraderOutputs,
  openTurnOutputs,
  writeFailure,
  type OutputHandle,
  type OutputSelection,
} from "./outputs.ts";
import { detectRateLimit } from "./rate-limit.ts";
import {
  captureWorkspaceEvidence,
  persistWorkspaceEvidence,
} from "../workspace/capture.ts";
import {
  dispatchScriptFile,
  dispatchWriteFailure,
  parseDispatchLog,
  type DispatchCall,
  type DispatchScript,
} from "../standin/script.ts";
import { standInServerScript } from "../standin/server-path.ts";
import {
  applyDecidedAssertions,
  workspaceClaimError,
} from "../workspace/checks.ts";
import {
  containerCommandRunner,
  docker,
  shellServerScript,
  startWorkspaceContainer,
  type Docker,
  type WorkspaceContainer,
} from "../workspace/container.ts";
import { stageAgx, wantsAgx, type AgxBuild } from "../workspace/agx.ts";
import type { HookStage } from "../workspace/hook-stage.ts";
import {
  assertRemoteHasContainer,
  loadWorkspaceFixture,
  stageWorkspaceRepo,
} from "../workspace/stage.ts";
import type {
  LoadedWorkspaceFixture,
  StagedWorkspace,
  WorkspaceEvidence,
} from "../workspace/types.ts";

/**
 * One provider lane: the provider request members the caller chooses plus the
 * evaluator-specific bindings. `name` is the provider name and is not
 * validated here; an unknown one fails inside the provider run.
 */
export interface Selection extends OutputSelection {
  executable?: string;
  graderExecutable?: string;
  /** An inline Claude schema the caller already pinned. */
  jsonSchema?: string;
  /** A Codex schema file the caller already pinned. */
  outputSchemaPath?: string;
  /** Process cleanup budget in nanoseconds; absent or zero keeps the provider default. */
  cleanupTimeout?: bigint;
  /** The caller's environment. This module never reads `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** Runs in the staged workspace after a successful exit, before verification. */
  postExecution?: ((dir: string) => Promise<void>) | null;
  /** Caller label for progress. The card uses the frozen packet's identity. */
  configuration: string;
  /** Optional schema inventory. The graded lane derives its inventory from the frozen bank. */
  inventory: ReadonlyMap<string, string> | null;
  /** Unified owner of artifact staging, verification, capture, and card binding. */
  artifactLifecycle?: ArtifactLaneLifecycle | null;
  /** Declared outputs and their capture records, when the scenario has any. */
  artifacts?: ArtifactStage | null;
  /** Fixture sources added to the staged workspace before the provider starts. */
  artifactInputs?: ReadonlyMap<string, Uint8Array> | null;
  /** Cycle's ordered capture declarations, including an empty selection. */
  expectedArtifactDeclarations?: readonly ArtifactDeclaration[];
  /** Legacy publisher for callers that still accept a void result. */
  publishCard?: (path: string, card: Scorecard) => Promise<void>;
  /** Publishes the grade and reports whether cleanup failed after commit. */
  publishGradedCard?: (
    path: string,
    card: Scorecard,
  ) => Promise<PublicationReceipt>;
  /**
   * Maximum `###` sub-scenarios per chunk for large headings without
   * `Artifacts:` declarations (`0` disables chunking; omitted reads
   * `AGENTICS_EVAL_SUB_SCENARIO_CHUNK_SIZE` from `env` or defaults to 1).
   */
  subScenarioChunkSize?: number;
  /** Maximum concurrent sub-scenario chunks within this lane when no cycle slot acquirer is supplied. */
  chunkConcurrency?: number;
  /** Optional cycle-wide per-provider slot acquirer shared across single-shot and chunked lanes. */
  acquireProviderSlot?: () => Promise<() => void>;
  /** Pre-loaded disposable temp-repo workspace fixture (supplied by `cycle` or tests). */
  workspace?: LoadedWorkspaceFixture | null;
  /** Admitted probe and pinned inputs. Each attempt owns its own stage. */
  workspaceHookFactory?: AdmittedHookFactory;
  /** Expected original packet bytes and identity for a workspace smoke lane. */
  workspaceSmoke?: WorkspaceSmoke;
  /**
   * Docker image for a `Workspace:` scenario. The subject's commands and the
   * bank's `command` checks run in containers from it.
   */
  workspaceImage?: string;
  /** Bundled fixture root override for standalone `run` workspace scenarios. */
  workspaceFixtureRoot?: string;
  /** Host repository checkout root that disposable workspaces must never overlap. */
  hostRepoRoot?: string;
  /** Cycle output root holding sibling configurations' packets and results (denied from workspace reads). */
  cycleOutputDir?: string;
  /** Retain the frozen bank, subject input, and prompt beside delivery proof for standalone runs. */
  retainDeliveryInputs?: boolean;
}

/** One lane. `err` is null on success and warnings accompany a parsed grade. */
export interface Result {
  name: string;
  err: Error | null;
  /** The sum of provider stage durations. */
  durationMs: number;
  warnings: string[];
  /**
   * The delivery identity of a workspace command's lane, named even when the
   * lane failed before its first turn. No other caller records it.
   */
  run?: string;
  attempt?: string;
  /** SHA-256 of the `agx` binary mounted into the subject's container. */
  agxDigest?: string;
  /**
   * SHA-256 that identifies the image the subject's container ran. The bank's
   * `command` checks run in the same image. When it is absent, the engine did
   * not name the image, and the checks ran in whatever the tag then named.
   */
  imageDigest?: string;
}

/**
 * Carries the category of a failed attempt. The message is the wrapped
 * error's, unprefixed, and the wrapped error is the `cause`; the outermost
 * Failure's kind is the attempt's kind.
 */
export class Failure extends Error {
  readonly kind: FailureKind;

  constructor(kind: FailureKind, cause: Error) {
    super(cause.message, { cause });
    this.name = "Failure";
    this.kind = kind;
  }
}

/**
 * The provider request members a selection decides. The packet directory,
 * prompt file, budget and parent signal arrive with the launch call.
 */
export interface SelectionRequest extends Pick<
  ProviderRequest,
  | "lane"
  | "model"
  | "effort"
  | "artifactWrites"
  | "executable"
  | "jsonSchema"
  | "outputSchemaPath"
  | "cleanupTimeoutMs"
  | "env"
  | "postExecution"
  | "reader"
> {
  stdout?: OutputHandle;
  stderr?: OutputHandle;
  preExecution: (dir: string) => Promise<void>;
  verify: (dir: string) => Promise<void>;
}

/** Takes ownership of the request's open streams, returning any failure in the result. */
export type Transport = (request: ProviderRequest) => Promise<ProviderResult>;

/** Replaceable collaborators; production callers omit them. */
export interface Dependencies {
  transport?: Transport;
  hookAdapter?: HookAdapter;
  now?: () => number;
  /**
   * Replaces how the lane reads the packet and where it creates the three
   * stages it owns: the packet, the framed prompt and the grader evidence.
   * Tests that never start a provider supply a cheap one; production omits it
   * and gets the owned stages.
   */
  staging?: StageOverrides;
  /** Runs `docker` for a contained subject. Tests replace it. */
  docker?: Docker;
  /** Builds the `agx` binary a contained subject runs. Tests replace it. */
  agxBuild?: AgxBuild;
  /** Host platform override for deterministic cross-platform unit tests; defaults to `process.platform`. */
  platform?: NodeJS.Platform;
}

/**
 * Resolves the evaluator rubric for a repository asset. Every asset is a
 * skill, so the argument is kept only to match the kind-resolver shape.
 */
export function assetKind(_asset: string): AssetKind {
  return AssetKind.Skill;
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

// Preserve a single error and join multiple messages one per line.
function joinErrors(errors: readonly Error[]): Error {
  if (errors.length === 1) return errors[0]!;
  return new AggregateError(errors, errors.map((e) => e.message).join("\n"));
}

function wrap(prefix: string, cause: unknown): Error {
  return new Error(`${prefix}: ${message(cause)}`, { cause });
}

// A filesystem path: the reader runs as its own node process.
const readerScript = fileURLToPath(
  new URL("../reader/server.ts", import.meta.url),
);

/**
 * Pins a supported provider's output schema to the identity the packet
 * prompt names. A lane without a reserved stdout, with a schema already set,
 * outside Codex and Claude, behind a Claude batch shim, or with a prompt that
 * names no identity is returned unchanged. The input is never mutated.
 */
export async function prepareSchema(
  selection: Selection,
  prompt: Uint8Array,
): Promise<Selection> {
  if (!selection.stdout || selection.outputSchemaPath || selection.jsonSchema)
    return selection;
  if (
    selection.name !== "codex" &&
    selection.name !== "agy" &&
    (selection.name !== "claude" || batchShim(selection.executable ?? ""))
  )
    return selection;
  const identity = promptIdentity(prompt);
  if (!identity.ok) return selection;
  const applied = await prepareIdentitySchema<SchemaRequest>(
    {
      lane: selection.name,
      stdout: selection.stdout,
      ...(selection.executable !== undefined && {
        executable: selection.executable,
      }),
    },
    identity,
    selection.inventory,
  );
  return {
    ...selection,
    ...(applied.jsonSchema !== undefined && { jsonSchema: applied.jsonSchema }),
    ...(applied.outputSchemaPath !== undefined && {
      outputSchemaPath: applied.outputSchemaPath,
    }),
  };
}

type FrozenInputs = FrozenGradingInput;

function prepareIdentitySchema<T extends SchemaRequest>(
  request: T,
  identity: FrozenInputs["identity"],
  inventory: ReadonlyMap<string, string> | null,
  schemaStem?: string,
): Promise<T> {
  return applyRunSchema(
    request,
    runScorecardSchema(
      request.lane,
      identity.asset,
      identity.scenario,
      identity.configuration,
      assetKind(identity.asset),
      inventory,
      true,
    ),
    process.platform,
    schemaStem,
  );
}

function selectionArtifactLifecycle(
  selection: Pick<
    Selection,
    "artifactLifecycle" | "artifactInputs" | "artifacts" | "postExecution"
  >,
): ArtifactLaneLifecycle {
  if (selection.artifactLifecycle) return selection.artifactLifecycle;
  return createArtifactLaneLifecycle({
    inputs: selection.artifactInputs ?? null,
    stage: selection.artifacts ?? null,
    capture: selection.postExecution ?? null,
  });
}

/**
 * Builds the provider request for a selection. Artifact staging, workspace
 * fingerprinting, output allowlist verification, capture, and packet integrity
 * verification are delegated to the selection's `ArtifactLaneLifecycle`.
 * A selection holding the reader files `openOutputs` reserved gets the packet
 * reader at its lane's page size; any other selection's request carries no reader.
 */
export function request(
  selection: Omit<Selection, "configuration" | "inventory" | "publishCard">,
  options: { captureOutputs?: boolean; stageInputs?: boolean } = {},
): SelectionRequest {
  const lifecycle = selectionArtifactLifecycle(selection);
  const hooks = lifecycle.prepareExecution(options);
  const built: SelectionRequest = {
    // An unknown name is refused by the provider run, where it is a process failure.
    lane: selection.name as Lane,
    model: selection.model,
    artifactWrites: hooks.artifactWrites,
    preExecution: hooks.preExecution,
    verify: hooks.verify,
  };
  if (selection.stdout) built.stdout = selection.stdout;
  if (selection.stderr) built.stderr = selection.stderr;
  if (selection.effort !== undefined) built.effort = selection.effort;
  if (selection.executable !== undefined)
    built.executable = selection.executable;
  if (selection.jsonSchema !== undefined)
    built.jsonSchema = selection.jsonSchema;
  if (selection.outputSchemaPath !== undefined)
    built.outputSchemaPath = selection.outputSchemaPath;
  if (selection.env) built.env = selection.env;
  if (hooks.postExecution) built.postExecution = hooks.postExecution;
  if (selection.readerLog && selection.mcpConfig)
    built.reader = {
      script: readerScript,
      // An unknown lane has no page size; the provider run refuses it first.
      pageBytes: readerPageBytes.get(selection.name) ?? 0,
      log: selection.readerLog,
      mcpConfig: selection.mcpConfig,
    };
  // The provider run refuses a non-positive cleanup budget, so zero means its default.
  if (selection.cleanupTimeout)
    built.cleanupTimeoutMs = Number(selection.cleanupTimeout) / 1e6;
  return built;
}

/**
 * Where a launch reports lane events. The caller owns the scenario because a
 * selection knows only its configuration; `configuration` replaces the
 * selection's in events alone, so recorded cards keep theirs. The sink behind
 * `emit` stamps the verb and the time.
 */
export interface LaneProgress {
  scenario: string;
  configuration?: string;
  emit(event: ProgressEvent): void;
}

/**
 * Runs every selection concurrently and returns the results in selection
 * order. A zero timeout gives the lanes no deadline of their own. With
 * `lanes`, each selection reports `lane.start` before its attempt and
 * `lane.end` after it; reporting never changes a result.
 */
export async function launch(
  parent: AbortSignal,
  selections: readonly Selection[],
  packet: string,
  _prompt: Uint8Array,
  timeout: bigint,
  deps: Dependencies = {},
  lanes?: LaneProgress,
): Promise<Result[]> {
  let preflight: HookPreflight | Error = { selections };
  try {
    if (selections.length && !parent.aborted)
      preflight = await preflightWorkspaceHooks(packet, selections, deps);
  } catch (error) {
    // Even on packet-wide refusal each lane still owns its reservations,
    // progress and failure record.
    preflight = asError(error);
  }
  if (!(preflight instanceof Error)) selections = preflight.selections;
  const runId = "run-" + randomUUID();
  return Promise.all(
    selections.map(async (selection) => {
      const run = () =>
        attempt(parent, selection, packet, timeout, deps, preflight, {
          run: runId,
          attempt: "attempt-" + randomUUID(),
          lane: selection.name,
        });
      return lanes ? reported(selection, lanes, run) : (await run()).result;
    }),
  );
}

async function reported(
  selection: Selection,
  lanes: LaneProgress,
  run: () => ReturnType<typeof attempt>,
): Promise<Result> {
  const identity = {
    scenario: lanes.scenario,
    configuration: lanes.configuration ?? selection.configuration,
    lane: selection.name as ProgressLane,
    model: selection.model,
  };
  // The sink contract forbids throwing; a custom callback must still not
  // change the run it observes.
  const emit = (event: ProgressEvent): void => {
    try {
      lanes.emit(event);
    } catch {
      // Observational only.
    }
  };
  emit(laneStart(identity));
  const start = performance.now();
  const { result, resolvedModel } = await run();
  const kind = result.err instanceof Failure ? result.err.kind : "";
  emit(
    laneEnd({
      ...identity,
      ...(resolvedModel !== undefined && { resolvedModel }),
      outcome: executionOutcome(result.err ? [kind] : [], ""),
      durationMs: Math.trunc(performance.now() - start),
      ...(result.err && { failureKind: kind }),
    }),
  );
  return result;
}

function closeHandle(handle: OutputHandle | undefined, errors: Error[]): void {
  if (!handle) return;
  try {
    closeSync(handle.fd);
  } catch (error) {
    errors.push(
      fromNodeError("close", handle.path, error as NodeJS.ErrnoException),
    );
  }
}

/**
 * Runs one two-stage provider lane and reports failures in the result.
 * The legacy prompt parameter is superseded by the prompt read from the
 * frozen packet. A failed lane leaves a diagnostic beside the raw streams.
 */
export async function within(
  parent: AbortSignal,
  selection: Selection,
  packet: string,
  _prompt: Uint8Array,
  timeout: bigint,
  deps: Dependencies = {},
): Promise<Result> {
  return (
    await launch(parent, [selection], packet, _prompt, timeout, deps)
  )[0]!;
}

function checkWorkspaceSmoke(
  expected: WorkspaceSmoke,
  configuration: string,
  frozen: FrozenInputs,
) {
  const { identity, workspace, bank, prompt } = frozen;
  if (
    identity.asset !== skillTarget(expected.skill).asset ||
    identity.scenario !== expected.scenario ||
    identity.configuration !== configuration
  )
    throw new Error("workspace smoke: frozen prompt identity mismatch");
  if (workspace === null)
    throw new Error("workspace smoke: missing Workspace: declaration");
  if (workspaceSha256(bank) !== expected.bank_sha256)
    throw new Error("workspace smoke: frozen _eval/bank.md hash mismatch");
  if (workspaceSha256(prompt) !== expected.prompt_sha256)
    throw new Error("workspace smoke: frozen prompt.md hash mismatch");
}

function checkCaptureSelection(
  selection: Selection,
  lifecycle: ArtifactLaneLifecycle,
  frozen: FrozenInputs,
) {
  const selected = lifecycle.stage?.declarations ?? [];
  const expected =
    selection.expectedArtifactDeclarations ?? lifecycle.stage?.declarations;
  if (expected === undefined) return;

  const { bank, identity } = frozen;
  const declared = bankArtifactDeclarations(bank, identity.scenario) ?? [];
  if (
    !sameDeclarations(declared, expected) ||
    !sameDeclarations(declared, selected)
  )
    throw new Error(
      `_eval/bank.md: scenario ${quoteDiagnostic(identity.scenario)} artifact capture declarations differ from the frozen bank`,
    );
  return declared;
}

function sameDeclarations(
  a: readonly ArtifactDeclaration[],
  b: readonly ArtifactDeclaration[],
): boolean {
  return (
    a.length === b.length &&
    a.every(({ turn, source, path, assertion_id }, i) => {
      const other = b[i]!;
      return (
        BigInt(turn) === BigInt(other.turn) &&
        source === other.source &&
        path === other.path &&
        assertion_id === other.assertion_id
      );
    })
  );
}

function scenarioSessions(
  frozen: FrozenInputs,
  workspaceSmoke: WorkspaceSmoke | undefined,
  caseNumber?: (position: number) => number,
): CaseSession[] {
  const bank = decodeByteString(frozen.bank);
  const { scenario } = frozen.identity;
  // The separate workspace command pins a self-contained smoke bank and
  // prompt. A Workspace: block in a development bank grants no such exception.
  const parsed = workspaceSmoke
    ? parseScenarioTurns(bank, scenario)
    : servedScenarioTurns(bank, scenario, frozen.subjectInput);
  const sessions = parsed === null ? [] : caseSessions(parsed, caseNumber);
  requireSubjectText(scenario, sessions);
  return sessions;
}

function stageIdentity(
  provider: string,
  requestedModel: string,
  resolvedModel: string | undefined,
  effort?: EffortLevel,
): GradingStage {
  return {
    provider,
    requested_model: requestedModel,
    ...(resolvedModel !== undefined &&
      trimSpace(resolvedModel) !== "" && {
        resolved_model: resolvedModel,
      }),
    ...(effort !== undefined && { effort }),
  };
}

type PreparedStageRequest = Required<
  Pick<ProviderRequest, "packetDir" | "promptFile" | "stage">
>;

interface SubjectHooks {
  stage: HookStage;
  deadlineMs: number;
  attempt: ReturnType<typeof createHookAttempt>;
}

interface InvokeOptions {
  keepOwnedStage?: boolean;
  hookTurn?: SubjectHooks & { turn: number };
}

// Abort only this subject on bridge loss. The transport owns managed
// shutdown and must finish before the journal can be reconciled.
async function monitorBridge(
  attempt: SubjectHooks["attempt"],
  parent: AbortSignal,
  transport: Transport,
  request: ProviderRequest,
) {
  const stop = new AbortController();
  const timer = setInterval(() => {
    if (!attempt.check()) stop.abort();
  }, 25);
  try {
    return await transport({
      ...request,
      signal: AbortSignal.any([parent, stop.signal]),
    });
  } finally {
    clearInterval(timer);
  }
}

async function settleSubjectHooks(
  attempt: SubjectHooks["attempt"],
  primary: Error | undefined,
  budget: ReturnType<typeof startLaneBudget>,
  warnings: string[],
) {
  try {
    warnings.push(...(await attempt.settle(primary)));
  } catch (cause) {
    warnings.push(...attempt.cleanupWarnings);
    // Keep an earlier deadline/cancellation. Otherwise check for one
    // that arrived during publication or private cleanup.
    const interrupted =
      cause instanceof LaneBudgetError ||
      (cause instanceof Failure &&
        (cause.kind === FailureKind.Cancelled ||
          cause.kind === FailureKind.Timeout));
    if (!interrupted) budget.remainingMs();
    throw cause;
  }
}

// The subject's runtime model remains the one used for lane progress.
async function attempt(
  parent: AbortSignal,
  selection: Selection,
  packet: string,
  timeout: bigint,
  deps: Dependencies,
  preflight: HookPreflight | Error,
  attemptId: DeliveryAttempt,
): Promise<{ result: Result; resolvedModel?: string }> {
  let budget = startLaneBudget(parent, timeout, deps.now);
  const handles = new Set([
    selection.stdout,
    selection.stderr,
    selection.readerLog,
    selection.mcpConfig,
  ]);
  let releaseStage: (() => Promise<void>) | undefined;
  // A transport may decline before acquiring the prepared stage. Keep the
  // release until the transport actually takes responsibility for it.
  const ownStage = <T extends PreparedStageRequest>(
    prepared: T,
    release: () => Promise<void>,
  ): T => {
    releaseStage = release;
    return {
      ...prepared,
      stage: async (source) => {
        const stage = await prepared.stage(source);
        return {
          ...stage,
          release: () => {
            releaseStage = undefined;
            return stage.release();
          },
        };
      },
    };
  };
  const closeStage = async () => {
    const cleanup = releaseStage;
    releaseStage = undefined;
    await cleanup?.();
  };
  let durationMs = 0;
  let warnings: string[] = [];
  let phase = "subject preparation";
  let resolvedModel: string | undefined;
  let err: Error | null = null;
  const mounted: Pick<Result, "agxDigest" | "imageDigest"> = {};
  let verifyDeclaration: (() => void) | undefined;
  let retainPartial: (() => Promise<void>) | undefined;

  const invoke = async (
    stage: Omit<ProviderRequest, "signal" | "timeoutMs">,
    options: InvokeOptions = {},
  ): Promise<ProviderResult> => {
    const hooks = options.hookTurn;
    if (hooks) {
      stage.workspaceHooks = hooks.stage.bindTurn(
        hooks.turn,
        hooks.deadlineMs,
        [
          ...(stage.workspaceDenyReadPaths ?? []),
          stage.packetDir,
          stage.promptFile,
          ...(stage.reader
            ? [stage.reader.log.path, stage.reader.mcpConfig.path]
            : []),
        ],
        stage.workspaceEphemeralDenyReadPaths ?? [],
      );
    }
    // Every launch must still match the frozen workspace, including grader retries.
    if (verifyDeclaration) budget.handoff(verifyDeclaration);
    const timeoutMs = budget.remainingMs();
    hooks?.attempt.start(hooks.turn);
    // The provider owns the outputs as soon as it receives the request.
    handles.delete(stage.stdout);
    handles.delete(stage.stderr);
    handles.delete(stage.reader?.log);
    handles.delete(stage.reader?.mcpConfig);
    const request = { ...stage, timeoutMs, signal: parent };
    const transport = deps.transport ?? runProvider;
    const result = hooks
      ? await monitorBridge(hooks.attempt, parent, transport, request)
      : await transport(request);
    durationMs += result.durationMs;
    if (hooks) {
      budget.remainingMs();
      if (!hooks.attempt.check() && result.failure !== "timeout")
        throw new HookAttemptFailure(
          FailureKind.Process,
          "workspace hook failed",
        );
    }
    if (result.errors.length) {
      const joined = joinErrors(result.errors);
      if (parent.aborted || result.cancelled)
        throw new Failure(FailureKind.Cancelled, joined);
      if (result.failure === "timeout")
        throw new Failure(
          FailureKind.Timeout,
          new Error(
            `timed out after ${formatDuration(timeout)}: ${message(joined)}`,
            { cause: joined },
          ),
        );
      if (result.exitCode !== null && result.exitCode !== 0) {
        const rateLimit = await detectRateLimit(
          result.stdoutPath,
          result.stderrPath,
        );
        if (rateLimit !== null)
          throw new Failure(
            FailureKind.Transport,
            new Error(
              `provider rate limited (${rateLimit}): ${message(joined)}`,
              {
                cause: joined,
              },
            ),
          );
      }
      throw new Failure(FailureKind.Process, joined);
    }
    if (!options.keepOwnedStage) await closeStage();
    return result;
  };

  try {
    budget.remainingMs();
    const { stdout, stderr, publishGradedCard } = selection;
    if (!stdout || !stderr)
      throw new Error(`${selection.name} has no reserved stdout and stderr`);
    if (!publishGradedCard)
      throw new Error(`${selection.name} has no graded card publisher`);
    if (preflight instanceof Error) throw preflight;
    if (
      selection.name === "claude" &&
      !selection.jsonSchema &&
      !selection.outputSchemaPath &&
      batchShim(selection.executable ?? "", deps.platform ?? process.platform)
    ) {
      throw new Failure(
        FailureKind.Process,
        new Error(claudeBatchShimError(selection.executable ?? "")),
      );
    }

    const lifecycle = selectionArtifactLifecycle(selection);
    const artifactWrites = [...lifecycle.artifactWrites];
    const frozen = await prepareGradingInput(
      packet,
      undefined,
      deps.staging,
      artifactWrites,
    );
    verifyFrozenHooks(preflight.declaration, selection, frozen);
    if (selection.workspaceSmoke)
      checkWorkspaceSmoke(
        selection.workspaceSmoke,
        selection.configuration,
        frozen,
      );
    // The pinned heading decides, so no caller can ask for a graded run.
    const smoke =
      selection.workspaceSmoke !== undefined &&
      !gradedCompanion(
        frozen.bank,
        frozen.identity.scenario,
        selection.workspaceSmoke.skill,
      );
    const declarations = checkCaptureSelection(selection, lifecycle, frozen);
    // Check every declaration against the frozen scenario before slicing by
    // position. A missing case would shift later inputs onto earlier keys.
    const sessions = scenarioSessions(frozen, selection.workspaceSmoke);
    // Keep claims across all workers, even after a conversation finishes.
    const claimedSessionIds = new Set<string>();
    const delivery = deliveryLog(
      dirname(stdout.path),
      attemptId,
      frozen,
      sessions,
      smoke,
      // A workspace command's packet already pins the bank and prompt, and it
      // has no subject input to retain.
      selection.retainDeliveryInputs && !selection.workspaceSmoke,
    );
    retainPartial = () => delivery.save("partial");

    const publish = async (card: Scorecard) => {
      try {
        const fitted = fitObservedUsage(card);
        const bytes = marshalNormalizedScorecard(fitted);
        // Bind the entire inventory before judging any advisory objection.
        const assertionIds = fitted.assertions.map((a) => a.id);
        const receipt = await publishGradedCard(
          selection.scorecard ?? "",
          fitted,
        );
        if (receipt?.committed !== true)
          throw new Error("graded card publisher did not confirm publication");
        // Publication is final. A missing grade binding leaves a campaign gap,
        // never a reason to retry a committed card.
        try {
          await delivery.bindGrade(bytes, assertionIds);
        } catch (cause) {
          warnings.push("turn delivery grade binding: " + message(cause));
        }
        return receipt;
      } catch (cause) {
        throw new Failure(FailureKind.IO, asError(cause));
      }
    };
    const chunkSize = effectiveSubScenarioChunkSize(
      { subScenarioChunkSize: selection.subScenarioChunkSize },
      selection.env,
    );
    const chunks =
      chunkSize > 0 &&
      artifactWrites.length === 0 &&
      !lifecycle.stage &&
      (declarations?.length ?? 0) === 0 &&
      frozen.workspace === null &&
      selection.workspace == null
        ? sliceBankSubScenarios(
            decodeByteString(frozen.bank),
            frozen.identity.scenario,
            chunkSize,
          )
        : null;

    if (chunks !== null) {
      // Unused top-level stream reservations are closed immediately so no file
      // descriptors stay open while chunk directories own their own streams.
      const closeTopErrors: Error[] = [];
      for (const handle of handles) closeHandle(handle, closeTopErrors);
      handles.clear();
      if (closeTopErrors.length) throw joinErrors(closeTopErrors);

      const chunked = await runChunkedScenario({
        claimedSessionIds,
        delivery,
        parent,
        selection,
        frozen,
        chunks,
        timeout,
        deps,
        directory: dirname(stdout.path),
        onPhase: (nextPhase) => {
          phase = nextPhase;
        },
        addDuration: (ms) => {
          durationMs += ms;
        },
      });
      await closeStage();
      resolvedModel = chunked.resolvedModel;
      warnings = chunked.warnings;
      const { card } = chunked;
      card.durationMs = BigInt(Math.trunc(durationMs));

      phase = "grader publication";
      // Each chunk already enforced its own per-chunk timeout budget; publication
      // only guards against parent cancellation so multi-wave chunked scenarios
      // do not expire after every chunk succeeds.
      const publishBudget = startLaneBudget(parent, 0n, deps.now);
      const receipt = await publishBudget.handoff(() => publish(card));
      if (receipt.cleanupError)
        warnings.push(
          `grader publication cleanup: ${message(receipt.cleanupError)}`,
        );
    } else {
      const releaseSlot = selection.acquireProviderSlot
        ? await selection.acquireProviderSlot()
        : undefined;
      if (selection.acquireProviderSlot !== undefined) {
        // Start execution timeout after leaving the provider slot queue so
        // waiting behind earlier scenarios does not consume execution budget.
        budget = startLaneBudget(parent, timeout, deps.now);
      }
      let subjectOutcome!: SubjectOutcome;
      let graded!: Awaited<ReturnType<typeof gradeWithRetries>>;
      let capture: ArtifactStage | undefined;
      let workspaceEvidence: WorkspaceEvidence | undefined;
      let observation:
        Awaited<ReturnType<typeof persistWorkspaceEvidence>> | undefined;
      let stagedWorkspace: StagedWorkspace | undefined;
      let container: WorkspaceContainer | undefined;
      let hooks: SubjectHooks | undefined;
      try {
        if (parent.aborted) {
          throw new Failure(FailureKind.Cancelled, new Error("run cancelled"));
        }
        if (frozen.workspace || selection.workspace)
          verifyDeclaration = () =>
            verifyFrozenHooks(preflight.declaration, selection, frozen);
        verifyDeclaration?.();
        const directory = dirname(stdout.path);
        let workspaceFixture = selection.workspace ?? null;
        if (workspaceFixture === null && frozen.workspace !== null) {
          workspaceFixture = await loadWorkspaceFixture(
            frozen.workspace,
            selection.workspaceFixtureRoot ?? bundledFixtureRoot,
            {
              ...(selection.hostRepoRoot !== undefined && {
                hostRepoRoot: selection.hostRepoRoot,
              }),
            },
          );
        }
        // Hook preflight admits only the offline simulator, never a live
        // subject. Its journal and the pinned smoke runs are diagnostics.
        const observationKind = selection.workspaceHookFactory
          ? "offline-hooks"
          : smoke
            ? "smoke"
            : "graded";
        // A bare workspace declaration can provide context for advice. It
        // supplies no action evidence, even when a subject edits its scratch
        // tree. Check the effective fixture as well as the frozen declaration.
        const exercise =
          sessions.length > 1 &&
          observationKind === "graded" &&
          workspaceFixture !== null &&
          frozen.workspace !== null &&
          selection.workspaceImage === undefined &&
          [workspaceFixture.spec, frozen.workspace].every(
            (spec) =>
              !spec.checks.length && !spec.snapshots.length && !spec.dispatch,
          ) &&
          sessions.every((session) => !session.dispatch);
        if (sessions.length > 1) {
          // A workspace observation describes one repository, so independent
          // graded cases must use separate headings and attempts. Legacy smoke
          // banks may still exercise a sequence, without proving action grades.
          if (workspaceFixture && observationKind === "graded" && !exercise)
            throw new Error("require one case per graded workspace");
          if ((declarations?.length ?? 0) > 0)
            throw new Error(
              `_eval/bank.md: scenario ${quoteDiagnostic(frozen.identity.scenario)} declares Artifacts:, which needs a single case, and has ${sessions.length}`,
            );
        }
        const subject = request(selection);
        delete subject.jsonSchema;
        delete subject.outputSchemaPath;
        let captureWorkspace: (() => Promise<void>) | undefined;
        let nextExercise: (() => Promise<StagedWorkspace>) | undefined;
        if (workspaceFixture !== null) {
          const hostPlatform = deps.platform ?? process.platform;
          const image = selection.workspaceImage;
          const supportErr = workspaceSupportError(
            selection.name,
            hostPlatform,
            {
              env: selection.env ?? process.env,
              executable: selection.executable,
              image,
              workspaceHooks: selection.workspaceHookFactory?.probe,
            },
          );
          if (supportErr !== null) {
            throw new Error(supportErr);
          }
          // Windows host-read opt-in is insufficient for grading. An injected
          // transport can exercise a keyless protocol probe, but cannot turn
          // that probe into an authoritative capture.
          const requireIsolation = () => {
            if (
              observationKind === "graded" &&
              hostPlatform === "win32" &&
              image === undefined
            )
              throw new Error(
                "cannot isolate workspace grading materials on this host",
              );
          };
          if (
            !exercise &&
            (!deps.transport ||
              workspaceFixture.spec.checks.length ||
              frozen.hasDeclaredInventory)
          )
            requireIsolation();
          assertRemoteHasContainer(workspaceFixture.spec, image);
          const loadedFixture = workspaceFixture;
          const stageOptions = {
            privateRoots: [
              packet,
              directory,
              ...(selection.cycleOutputDir ? [selection.cycleOutputDir] : []),
            ],
            ...(deps.staging?.tempDir !== undefined && {
              tempDir: deps.staging.tempDir,
            }),
            ...(selection.hostRepoRoot !== undefined && {
              hostRepoRoot: selection.hostRepoRoot,
            }),
            ...(selection.env !== undefined && { parentEnv: selection.env }),
          };
          stagedWorkspace = await stageWorkspaceRepo(
            loadedFixture,
            stageOptions,
          );
          if (exercise) {
            nextExercise = async () => {
              await stagedWorkspace!.release();
              stagedWorkspace = await stageWorkspaceRepo(
                loadedFixture,
                stageOptions,
              );
              return stagedWorkspace;
            };
          }
          const liveWorkspace = stagedWorkspace;
          if (selection.workspaceHookFactory) {
            const remaining = budget.remainingMs();
            const deadlineMs = remaining
              ? Date.now() + Math.floor(remaining)
              : 0;
            const stage =
              await selection.workspaceHookFactory.stage(liveWorkspace);
            hooks = {
              stage,
              deadlineMs,
              attempt: createHookAttempt({
                stage,
                directory,
                lane: subject.lane,
              }),
            };
          }
          let agx: string | undefined;
          if (image !== undefined) {
            if (wantsAgx(loadedFixture.spec)) {
              agx = await stageAgx(join(liveWorkspace.rootDir, "bin"), {
                ...(deps.docker && { run: deps.docker }),
                ...(deps.agxBuild && { build: deps.agxBuild }),
              });
              Object.assign(mounted, await agxFact(agx));
            }
            container = await startWorkspaceContainer(
              image,
              liveWorkspace.repoDir,
              deps.docker,
              undefined,
              {
                ...(agx !== undefined && { agx }),
                ...(liveWorkspace.originDir !== undefined && {
                  originDir: liveWorkspace.originDir,
                }),
              },
            );
            Object.assign(mounted, await imageFact(container.id, deps.docker));
          }
          const running = container;
          captureWorkspace = async () => {
            requireIsolation();
            if (workspaceEvidence)
              throw new Error("duplicate runner workspace observation");
            // Nothing the subject left running may change the repository
            // while it is captured.
            await running?.remove();
            workspaceEvidence = await captureWorkspaceEvidence({
              workspace: liveWorkspace,
              spec: loadedFixture.spec,
              lane: selection.name,
              parentEnv: selection.env,
              ...(image !== undefined && {
                // The tag can move while the subject runs. The checks need
                // the image that the record names, and fail the lane if the
                // engine dropped it along with its tag.
                runCommand: containerCommandRunner(
                  mounted.imageDigest === undefined
                    ? image
                    : `sha256:${mounted.imageDigest}`,
                  deps.docker,
                  undefined,
                  { ...(agx !== undefined && { agx }) },
                ),
                commandLog: await readCommandLog(liveWorkspace),
              }),
            });
            observation = await persistWorkspaceEvidence(
              directory,
              selection.name,
              workspaceEvidence,
              {
                ...attemptId,
                ...frozen.identity,
                kind: observationKind,
                bankDigest: digest(frozen.bank),
                ...(sessions.length === 1 && { caseId: sessions[0]!.id }),
              },
            );
          };
        }

        let subjectFailure: Error | undefined;
        try {
          subjectOutcome = await runSubjectSessions({
            claimedSessionIds,
            delivery,
            parent,
            selection,
            subject,
            frozen,
            sessions,
            declarations: declarations ?? [],
            directory,
            originalPacketDir: packet,
            stdout,
            stderr,
            ...(stagedWorkspace !== undefined && { stagedWorkspace }),
            ...(nextExercise && { nextExercise }),
            ...(workspaceFixture?.spec.dispatch !== undefined && {
              workspaceDispatch: workspaceFixture.spec.dispatch,
            }),
            ...(container !== undefined && { container }),
            hooks,
            ...(!exercise &&
              captureWorkspace !== undefined && { captureWorkspace }),
            sessionBudget: (index) => {
              if (index > 0)
                budget = startLaneBudget(parent, timeout, deps.now);
              return budget;
            },
            deps,
            handles,
            invoke,
            onPhase: (nextPhase) => {
              phase = nextPhase;
            },
          });
          // A final-turn mismatch must reach settlement before evidence is sealed.
          if (verifyDeclaration) {
            phase = "subject";
            budget.handoff(verifyDeclaration);
          }
        } catch (cause) {
          subjectFailure = asError(cause);
          throw cause;
        } finally {
          if (hooks)
            await settleSubjectHooks(
              hooks.attempt,
              subjectFailure,
              budget,
              warnings,
            );
          if (container !== undefined) {
            const running = container;
            container = undefined;
            await running.remove();
          }
          if (stagedWorkspace !== undefined) {
            const ws = stagedWorkspace;
            stagedWorkspace = undefined;
            await ws.release();
          }
        }
        resolvedModel = subjectOutcome.resolvedModel;

        if (
          workspaceFixture &&
          !exercise &&
          observationKind !== "offline-hooks" &&
          !observation
        )
          throw new Error("missing runner workspace observation");
        await delivery.save(
          exercise ? "workspace-exercise" : "complete",
          !exercise && observationKind === "graded"
            ? observation?.digest
            : undefined,
        );
        capture = lifecycle.snapshotCapture(declarations ?? []);

        graded = await gradeWithRetries({
          unit: "scenario",
          parent,
          selection,
          subject,
          frozen,
          directory,
          stdoutPath: stdout.path,
          subjectOutcome,
          ...(capture && { capture }),
          ...(workspaceEvidence && { workspace: workspaceEvidence }),
          ...(observation && { verifyWorkspace: observation.verify }),
          deliveryVersion: smoke ? undefined : 1,
          budget,
          deps,
          handles,
          ownStage,
          invoke,
          onPhase: (nextPhase) => {
            phase = nextPhase;
          },
        });
      } finally {
        try {
          await container?.remove();
        } catch {
          // Preserve primary failure; the container also removes itself.
        }
        if (stagedWorkspace !== undefined) {
          try {
            await stagedWorkspace.release();
          } catch {
            // Preserve primary failure while ensuring temp-repo cleanup.
          }
        }
        releaseSlot?.();
      }
      warnings = [...graded.warnings, ...warnings];
      const { card } = graded;
      const graderModel = effectiveGraderModel(selection);
      const distinctGrader = distinctGraderModel(selection.model, graderModel);
      const graderEffort = effectiveGraderEffort(selection);
      if (capture) lifecycle.bindCard(card, capture);
      if (workspaceEvidence) {
        await observation!.verify();
        warnings.push(
          ...applyDecidedAssertions(card, workspaceEvidence.checks),
        );
        const wsClaimErr = workspaceClaimError(card, workspaceEvidence.checks);
        if (wsClaimErr) throw new GraderFailure(FailureKind.Grader, wsClaimErr);
      }
      card.grading = {
        method: "separate-provider-v1",
        subject: stageIdentity(
          selection.name,
          selection.model,
          subjectOutcome.resolvedModel,
          selection.effort,
        ),
        grader: stageIdentity(
          selection.graderProvider ?? selection.name,
          graderModel,
          graded.ranGrader.resolvedModel,
          graderEffort,
        ),
      };
      if (distinctGrader !== undefined) card.graderModel = distinctGrader;
      card.durationMs = BigInt(Math.trunc(durationMs));
      if (graded.usage) card.observedUsage = graded.usage;
      card.tokens = combinedUsage(graded.usage)?.tokens ?? null;

      phase = "grader publication";
      const receipt = await budget.handoff(() => {
        verifyDeclaration?.();
        return publish(card);
      });
      if (receipt.cleanupError)
        warnings.push(
          `grader publication cleanup: ${message(receipt.cleanupError)}`,
        );
    }
  } catch (cause) {
    const kind =
      cause instanceof Failure ||
      cause instanceof HookAttemptFailure ||
      cause instanceof LaneBudgetError ||
      cause instanceof GraderFailure
        ? cause.kind
        : cause instanceof ProviderTransportError ||
            phase === "subject evidence"
          ? FailureKind.Transport
          : FailureKind.Process;
    const failures = [wrap(phase, cause)];
    try {
      await retainPartial?.();
    } catch (failure) {
      failures.push(wrap("retain partial turn delivery", failure));
    }
    try {
      await closeStage();
    } catch (cleanup) {
      failures.push(wrap(phase + " cleanup", cleanup));
    }
    for (const handle of handles) closeHandle(handle, failures);
    err = new Failure(kind, joinErrors(failures));
    try {
      writeFailure(selection, durationMs, err);
    } catch (recordError) {
      err = new Failure(
        FailureKind.IO,
        joinErrors([err, asError(recordError)]),
      );
    }
  }
  return {
    result: {
      name: selection.name,
      err,
      durationMs,
      warnings,
      ...(selection.workspaceSmoke && {
        run: attemptId.run,
        attempt: attemptId.attempt,
      }),
      ...mounted,
    },
    ...(resolvedModel !== undefined &&
      trimSpace(resolvedModel) !== "" && {
        resolvedModel,
      }),
  };
}

/** Hashes the staged helper. The digest is a record, so failing to read it never fails a lane. */
async function agxFact(path: string): Promise<Pick<Result, "agxDigest">> {
  try {
    return { agxDigest: digest(await readFile(nodeFsPath(path))) };
  } catch {
    return {};
  }
}

/** Asks the engine which image the started container runs, which a tag cannot say later. */
async function imageFact(
  id: string,
  run: Docker = docker,
): Promise<Pick<Result, "imageDigest">> {
  const { code, output } = await run(["inspect", "--format", "{{.Image}}", id]);
  const image = /^sha256:([0-9a-f]{64})$/.exec(output.trim());
  return code === 0 && image ? { imageDigest: image[1]! } : {};
}

interface TurnStdoutCache {
  loadRaw(): Promise<{ ok: true; raw: Buffer } | { ok: false; error: unknown }>;
  loadParsed(): Promise<
    | { ok: true; raw: Buffer; parsed: ParsedJsonStream }
    | { ok: false; error: unknown }
  >;
}

/** Reads and parses one immutable retained stdout file at most once per turn. */
function createTurnStdoutCache(stdoutPath: string): TurnStdoutCache {
  let state:
    | { ok: true; raw: Buffer; parsed?: ParsedJsonStream }
    | { ok: false; error: unknown }
    | undefined;
  const loadRaw = async () => {
    if (state === undefined) {
      try {
        state = { ok: true, raw: await readRetainedStdout(stdoutPath) };
      } catch (error) {
        state = { ok: false, error };
      }
    }
    return state;
  };
  const loadParsed = async () => {
    const loaded = await loadRaw();
    if (!loaded.ok) return loaded;
    loaded.parsed ??= parseJsonStream(loaded.raw);
    return { ok: true as const, raw: loaded.raw, parsed: loaded.parsed };
  };
  return { loadRaw, loadParsed };
}

async function checkAgyCompaction(
  lane: string,
  turnStdout: TurnStdoutCache,
): Promise<void> {
  if (lane !== "agy") return;
  const loaded = await turnStdout.loadParsed();
  if (!loaded.ok) return;
  const reason = detectAgyCompaction(loaded.raw, loaded.parsed);
  if (reason !== null)
    throw new Failure(FailureKind.Truncated, new Error(`agy ${reason}`));
}

// Fails a lane whose provider cut a command output before its model saw it:
// the card would grade evidence the model never read. A lane without a budget
// is not read, and unreadable stdout is left for the card parse to report.
async function checkOutputBudget(lane: string, turnStdout: TurnStdoutCache) {
  const budget = outputBudgets.get(lane);
  if (budget === undefined) return;
  const loaded = await turnStdout.loadParsed();
  if (!loaded.ok) return;
  const { over, scanned } = scanOutputBudget(budget, loaded.raw, loaded.parsed);
  if (over.length === 0) return;
  const largest = over.reduce((a, b) => (b.bytes > a.bytes ? b : a));
  // Cut before escaping, so the cut never splits an escape and the excerpt
  // stays bounded: each kept code point becomes at most six characters.
  const points = [...largest.command];
  const command =
    points.length > 120
      ? `${terminalLiteral(points.slice(0, 120).join(""))} …`
      : terminalLiteral(largest.command);
  throw new Failure(
    FailureKind.Truncated,
    new Error(
      `${lane} read ${largest.bytes} bytes in one command (${command}), over its ${budget}-byte output budget; ${over.length} of ${scanned} commands were over`,
    ),
  );
}

// The files a conversation must read: the target skill, when the packet has one.
function requiredGuidance(prompt: Uint8Array): string[] {
  const text = Buffer.from(prompt).toString("utf8");
  const { bank } = parsePromptRoles(text);
  return requiredSet(text).filter((path) => path !== bank);
}

// Fails a conversation whose reader logs do not show every page of the target
// skill, and every page of any other file of that skill it opened, served by
// the end of the turn just run; then, on Copilot and Antigravity, whose streams
// do not show the model each served page whole, a turn whose pages were cut. A
// reader server starts with every turn, so each turn's log must show it
// started. An unreadable log counts as a reader that never started; unreadable
// stdout skips the delivery check and is left for the card parse to report.
async function checkReader(
  lane: string,
  logPaths: readonly string[],
  required: readonly string[],
  turnStdout: TurnStdoutCache,
): Promise<{ turn: ReaderReceiptSummary; conversation: ReaderReceiptSummary }> {
  const logs: (string | null)[] = [];
  for (const path of logPaths) {
    try {
      logs.push(await readFile(nodeFsPath(path), "utf8"));
    } catch {
      logs.push(null);
    }
  }
  const logPath = logPaths.at(-1)!;
  const log = logs.at(-1) ?? null;
  try {
    checkCoverage(lane, log, [], logPath);
    const joined = logs.map((text) => text ?? "").join("");
    checkCoverage(lane, joined, required, logPath);
    const receipts = {
      turn: summarizeReaderReceipts(log, required),
      conversation: summarizeReaderReceipts(joined, required),
    };
    if ((lane !== "copilot" && lane !== "agy") || log === null) return receipts;
    const loaded = await turnStdout.loadRaw();
    if (!loaded.ok) return receipts;
    checkDelivery(lane, log, loaded.raw.toString("utf8"));
    return receipts;
  } catch (error) {
    if (error instanceof CoverageError) throw new Failure(error.kind, error);
    throw error;
  }
}

const engineGradeFields = new Set(
  [
    "observation",
    "artifacts",
    "duration_ms",
    "tokens",
    "observed_usage",
    "grading",
  ].map(simpleFoldKey),
);

// Check the response identity before parseOutput supplies the configuration.
// Preserve raw value bytes so score and evidence validation keep their rules.
function gradeBody(
  output: Uint8Array,
  identity: FrozenInputs["identity"],
): Buffer {
  const body = extractObject(output);
  const duplicate = rejectDuplicateProperties(body);
  if (duplicate !== null) throw new Error(`invalid JSON: ${duplicate}`);
  const fields = children(body, nodeAt(body, 0));
  const values = new Map(
    fields.map(({ key, value }) => [simpleFoldKey(key), value]),
  );
  if (values.has(simpleFoldKey("rubric_check")))
    throw new Error("rubric_check is reserved for the engine");
  for (const field of ["asset", "scenario", "configuration"] as const) {
    const value = values.get(simpleFoldKey(field));
    const actual = value
      ? parseStrict(body.subarray(value.start, value.end))
      : field === "configuration"
        ? "with_skill"
        : undefined;
    if (actual !== identity[field])
      throw new Error(
        `${field} does not match the frozen packet (${quoteDiagnostic(identity[field])})`,
      );
  }
  const parts: Uint8Array[] = [Buffer.from("{")];
  for (const { key, value } of fields) {
    if (engineGradeFields.has(simpleFoldKey(key))) continue;
    if (parts.length > 1) parts.push(Buffer.from(","));
    parts.push(
      Buffer.from(JSON.stringify(key) + ":"),
      body.subarray(value.start, value.end),
    );
  }
  parts.push(Buffer.from("}"));
  return Buffer.concat(parts);
}

function isUnreadableEvidenceFailure(error: unknown): boolean {
  return (
    error instanceof Failure &&
    error.cause instanceof OutputError &&
    error.cause.unreadableEvidence
  );
}

function isAssertionInventoryFailure(error: unknown): boolean {
  return (
    error instanceof Failure &&
    error.cause instanceof OutputError &&
    error.cause.inventory
  );
}

function buildInventoryRetryNote(
  diagnostic: string,
  inventory: ReadonlyMap<string, string>,
): string {
  const expectedIds = [...inventory.keys()];
  const idHint =
    expectedIds.length > 0
      ? ` Required assertion ids (${expectedIds.length} total, each exactly once): ${expectedIds.join(", ")}.`
      : "";
  return (
    `Retry correction: your previous scorecard was rejected due to an assertion-id mismatch (${diagnostic}). ` +
    `Emit every required assertion id exactly once with no duplicates, no omissions, and no invented ids.${idHint}`
  );
}

const maxUnreadableGraderRetries = 1;
const maxInventoryGraderRetries = 2;
const maxTotalGraderAttempts = 3;

interface SubjectOutcome {
  /** The access the engine gave every subject session; the grader's evidence rules follow it. */
  accessKind: SessionAccess["kind"];
  /** Every call the dispatch stand-in recorded, by conversation, when a case opted in. */
  dispatchCalls?: { session: string; call: DispatchCall }[];
  resolvedModel?: string;
  readerReceipts?: ReaderReceiptSummary;
  subjectResponse: Buffer;
  subjectCalls: (UsageCounts | undefined)[];
  subjectWarnings: string[];
  subjectCases: SubjectCaseEvidence[];
}

function commandLogPath(workspace: StagedWorkspace): string {
  // Beside the repository, so the subject's container cannot reach it.
  return join(workspace.tmpDir, "commands.jsonl");
}

async function readCommandLog(workspace: StagedWorkspace): Promise<string> {
  try {
    return await readFile(nodeFsPath(commandLogPath(workspace)), "utf8");
  } catch (cause) {
    // The shell server creates the log when it starts.
    throw wrap("workspace shell never started", cause);
  }
}

function pathVariants(raw: string): string[] {
  const abs = resolve(raw);
  const variants = [abs];
  try {
    const real = realpathSync(nodeFsPath(abs));
    if (real !== abs) variants.push(real);
  } catch {
    // Non-existent path in synthetic tests keeps its resolved spelling.
  }
  return variants;
}

function isSameOrAncestorPath(candidate: string, target: string): boolean {
  const normCandidate = candidate.replaceAll("\\", "/").replace(/\/+$/, "");
  const normTarget = target.replaceAll("\\", "/").replace(/\/+$/, "");
  return (
    normTarget === normCandidate || normTarget.startsWith(`${normCandidate}/`)
  );
}

function claudeTempDenyReadPaths(
  workspaceRootDir: string,
  parentEnv?: Readonly<Record<string, string | undefined>>,
): string[] {
  const deny: string[] = [...pathVariants(dirname(workspaceRootDir))];
  const parentTmp = parentEnv?.["TMPDIR"] ?? process.env["TMPDIR"];
  if (parentTmp !== undefined && parentTmp !== "") {
    deny.push(...pathVariants(parentTmp));
  }
  return deny;
}

function sharedClaudeTempDenyWrites(
  workspaceRootDir: string,
  parentEnv?: Readonly<Record<string, string | undefined>>,
): string[] {
  const deny: string[] = ["/tmp/claude", "/private/tmp/claude"];
  const uid =
    typeof process.getuid === "function" ? process.getuid() : undefined;
  if (uid !== undefined) {
    deny.push(`/tmp/claude-${uid}`, `/private/tmp/claude-${uid}`);
  }
  const rootVariants = pathVariants(workspaceRootDir);
  const parentTmp = parentEnv?.["TMPDIR"] ?? process.env["TMPDIR"];
  if (parentTmp !== undefined && parentTmp !== "") {
    for (const tmpVariant of pathVariants(parentTmp)) {
      deny.push(join(tmpVariant, "claude"));
      if (uid !== undefined) {
        deny.push(join(tmpVariant, `claude-${uid}`));
      }
      if (
        !rootVariants.some((rootPath) =>
          isSameOrAncestorPath(tmpVariant, rootPath),
        )
      ) {
        deny.push(tmpVariant);
      }
    }
  }
  return deny;
}

async function runSubjectSessions(params: {
  chunk?: string;
  claimedSessionIds: Set<string>;
  delivery: ReturnType<typeof deliveryLog>;
  parent: AbortSignal;
  selection: Selection;
  subject: SelectionRequest;
  frozen: FrozenInputs;
  sessions: readonly CaseSession[];
  declarations: readonly ArtifactDeclaration[];
  directory: string;
  originalPacketDir?: string;
  stdout: OutputHandle;
  stderr: OutputHandle;
  stagedWorkspace?: StagedWorkspace;
  nextExercise?: () => Promise<StagedWorkspace>;
  /** The dispatch results a `Workspace:` scenario scripts, for each of its conversations. */
  workspaceDispatch?: DispatchScript;
  /** The running container, when the subject's commands run in one. */
  container?: WorkspaceContainer;
  hooks?: SubjectHooks;
  captureWorkspace?: () => Promise<void>;
  /**
   * The budget for the case at `index`. Each case gets the whole lane
   * timeout, and the grade shares the last case's.
   */
  sessionBudget: (index: number) => ReturnType<typeof startLaneBudget>;
  deps: Dependencies;
  handles: Set<OutputHandle | undefined>;
  invoke: (
    stage: Omit<ProviderRequest, "signal" | "timeoutMs">,
    options?: InvokeOptions,
  ) => Promise<ProviderResult>;
  onPhase: (phase: string) => void;
}): Promise<SubjectOutcome> {
  const {
    parent,
    selection,
    subject,
    frozen,
    sessions,
    declarations,
    directory,
    originalPacketDir,
    stdout,
    stderr,
    workspaceDispatch,
    container,
    hooks,
    captureWorkspace,
    sessionBudget,
    deps,
    handles,
    invoke,
    onPhase,
  } = params;

  function workspaceFields(stagedWorkspace: StagedWorkspace | undefined) {
    const workspaceDenyReadPaths =
      stagedWorkspace !== undefined
        ? [
            ...(originalPacketDir !== undefined
              ? pathVariants(originalPacketDir)
              : []),
            ...(selection.hostRepoRoot !== undefined
              ? pathVariants(selection.hostRepoRoot)
              : []),
            ...(selection.cycleOutputDir !== undefined
              ? pathVariants(selection.cycleOutputDir)
              : []),
            ...pathVariants(directory),
          ]
        : [];
    const workspaceTempDenyReadPaths =
      stagedWorkspace !== undefined && selection.name === "claude"
        ? claudeTempDenyReadPaths(stagedWorkspace.rootDir, selection.env)
        : [];
    const allowWindowsCodexWorkspace =
      selection.name === "codex" &&
      (selection.env ?? process.env)[windowsCodexWorkspaceOptInEnv] === "1";
    const workspaceAllowReadPaths =
      stagedWorkspace !== undefined && selection.name === "claude"
        ? homeToolchainReadPaths({
            homeDir: selection.env?.["HOME"] ?? process.env["HOME"],
            execPath: process.execPath,
            pathEnv: selection.env?.["PATH"] ?? process.env["PATH"],
            denyReadPaths: [
              ...workspaceDenyReadPaths,
              ...workspaceTempDenyReadPaths,
              stagedWorkspace.homeDir,
            ],
          })
        : [];
    // A container subject runs from the guidance directory like a read-only one
    // and reaches the repository only through the shell server.
    return container !== undefined && stagedWorkspace !== undefined
      ? {
          workspaceShell: {
            script: shellServerScript,
            container: container.id,
            log: commandLogPath(stagedWorkspace),
          },
        }
      : stagedWorkspace !== undefined
        ? {
            workspaceExecution: true as const,
            workingDirectory: stagedWorkspace.repoDir,
            extraEnv: {
              ...stagedWorkspace.subjectEnv,
              ...(selection.name === "claude" && {
                CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
                CLAUDE_CODE_TMPDIR: stagedWorkspace.tmpDir,
                TMPDIR: stagedWorkspace.tmpDir,
              }),
            },
            workspaceDenyReadPaths,
            workspaceEphemeralDenyReadPaths: [
              stagedWorkspace.homeDir,
              ...(hooks ? [hooks.stage.privateDir] : []),
            ],
            ...(allowWindowsCodexWorkspace && {
              allowWindowsCodexWorkspace: true,
            }),
            ...(selection.name === "claude" && {
              workspaceTempDenyReadPaths,
              workspaceTmpDir: stagedWorkspace.tmpDir,
              workspaceDenyWritePaths: sharedClaudeTempDenyWrites(
                stagedWorkspace.rootDir,
                selection.env,
              ),
              ...(workspaceAllowReadPaths.length > 0 && {
                workspaceAllowReadPaths,
              }),
            }),
          }
        : {};
  }

  const withReader = subject.reader !== undefined;
  const promptText = Buffer.from(frozen.prompt).toString("utf8");
  const declaredWrites = [
    ...new Set([...subject.artifactWrites, ...declarations.map((d) => d.path)]),
  ];
  const access: SessionAccess =
    container !== undefined
      ? { kind: "container" }
      : params.stagedWorkspace !== undefined
        ? { kind: "workspace" }
        : declaredWrites.length > 0
          ? { kind: "artifacts", paths: declaredWrites }
          : { kind: "read-only" };
  const dispatchCalls: { session: string; call: DispatchCall }[] = [];
  let dispatchOptedIn = false;
  // The grading rubric is itself a file under skills/ in a packet.
  const hidden = hiddenSubjectPaths(parsePromptRoles(promptText));

  const subjectCases: SubjectCaseEvidence[] = [];
  const conversationReceipts: ReaderReceiptSummary[] = [];
  const subjectWarnings: string[] = [];
  const subjectCalls: (UsageCounts | undefined)[] = [];
  let resolvedModel: string | undefined;
  // The hook stage and attempt accept only consecutive turns, so the number
  // keeps counting across sessions while `turnNumber` restarts for each one.
  let hookTurn = 0;

  for (const [sessionIndex, session] of sessions.entries()) {
    onPhase("subject preparation");
    const stagedWorkspace =
      sessionIndex > 0 && params.nextExercise
        ? await params.nextExercise()
        : params.stagedWorkspace;
    const workspaceInvokeFields = workspaceFields(stagedWorkspace);
    const script = session.dispatch ?? workspaceDispatch;
    if (script?.agent.some((entry) => entry.files) && !container)
      throw new Error("dispatch files require a container workspace");
    // The stand-in's script and log sit beside the lane's other evidence, out
    // of the subject's reach, and each conversation has its own.
    const dispatchFiles =
      script === undefined
        ? undefined
        : {
            scriptFile: join(
              directory,
              `${selection.name}.dispatch.${session.id}.script.json`,
            ),
            log: join(
              directory,
              `${selection.name}.dispatch.${session.id}.jsonl`,
            ),
          };
    if (script !== undefined && dispatchFiles !== undefined) {
      if (selection.name !== "claude")
        throw new Error(
          `the dispatch stand-in is wired for a claude subject only; ${selection.name} is not supported`,
        );
      if (!withReader)
        throw new Error("the dispatch stand-in needs the packet reader");
      dispatchOptedIn = true;
      await writeFile(
        nodeFsPath(dispatchFiles.scriptFile),
        dispatchScriptFile(script),
        { flag: "wx", mode: 0o600 },
      );
    }
    const opening = sessionOpening(
      promptText,
      access,
      withReader,
      script !== undefined,
    );
    let seenCalls = 0;
    const budget = sessionBudget(sessionIndex);
    const remaining = budget.remainingMs();
    if (hooks && sessionIndex > 0)
      hooks.deadlineMs = remaining ? Date.now() + Math.floor(remaining) : 0;
    // A fixture source may name a file the packet's skills also hold. The
    // fixture's bytes are the ones the case is about, and input staging
    // creates its files exclusively.
    const inputs = selectionArtifactLifecycle(selection).inputs;
    if (stagedWorkspace !== undefined && session.files !== undefined)
      throw new Error(
        "%% file is not supported in a Workspace: scenario; put the file in the workspace fixture",
      );
    const directoryStage = await stageSessionDirectory(
      new Map(
        [...frozen.guidance].filter(
          ([path]) => !inputs?.has(path) && !hidden.has(path),
        ),
      ),
      deps.staging,
    );
    try {
      const totalTurns = session.messages.length;
      const turns: SubjectCaseEvidence["turns"][number][] = [];
      const logPaths: string[] = [];
      let conversation = openConversation(selection.name, totalTurns);
      let receipts: ReaderReceiptSummary | undefined;

      for (let turnNumber = 1; turnNumber <= totalTurns; turnNumber++) {
        if (parent.aborted) {
          throw new Failure(FailureKind.Cancelled, new Error("run cancelled"));
        }
        onPhase("subject preparation");
        budget.remainingMs();

        const primary = sessionIndex === 0 && turnNumber === 1;
        const outputs = primary
          ? {
              stdout,
              stderr,
              ...(selection.readerLog !== undefined && {
                readerLog: selection.readerLog,
              }),
              ...(selection.mcpConfig !== undefined && {
                mcpConfig: selection.mcpConfig,
              }),
            }
          : openTurnOutputs(
              directory,
              selection.name,
              turnNumber,
              withReader,
              sessionIndex + 1,
            );
        if (!primary) {
          handles.add(outputs.stdout);
          handles.add(outputs.stderr);
          handles.add(outputs.readerLog);
          handles.add(outputs.mcpConfig);
        }

        // Outputs are writable and captured only on the turn that declares
        // them. A lane that is one turn long captures on that turn.
        const onlyTurn = sessions.length === 1 && totalTurns === 1;
        const hasTurnArtifacts =
          onlyTurn ||
          (selection.artifacts !== null &&
            selection.artifacts !== undefined &&
            declarations.some((d) => Number(d.turn) === turnNumber));
        const turnRequest = request(
          {
            ...selection,
            stdout: outputs.stdout,
            stderr: outputs.stderr,
            readerLog: outputs.readerLog,
            mcpConfig: outputs.mcpConfig,
            jsonSchema: undefined,
            outputSchemaPath: undefined,
          },
          { captureOutputs: hasTurnArtifacts, stageInputs: turnNumber === 1 },
        );
        if (turnRequest.reader) turnRequest.reader.role = "session";
        // Artifact inputs are staged once before the first process, even
        // when the case also names an identical file on a later turn.
        const artifactSources: { path: string; digest: string }[] = [];
        if (turnNumber === 1 && inputs?.size) {
          const stage = turnRequest.preExecution;
          turnRequest.preExecution = async (dir) => {
            await stage(dir);
            await withStoredRoot(dir, async (root) => {
              for (const [path, expected] of inputs) {
                const bytes = await readInputBounded(
                  root,
                  path,
                  maxArtifactBytes,
                );
                if (!bytes.equals(expected))
                  throw new Error(
                    "Staged artifact input differs from source: " + path,
                  );
                artifactSources.push({ path, digest: digest(bytes) });
              }
            });
          };
        }
        if (
          captureWorkspace !== undefined &&
          sessionIndex === sessions.length - 1 &&
          turnNumber === totalTurns
        ) {
          const priorPost = turnRequest.postExecution;
          turnRequest.postExecution = async (dir) => {
            await captureWorkspace();
            await priorPost?.(dir);
          };
        }

        const supplied = session.files?.[turnNumber - 1];
        const additions = new Map(
          [...(supplied ?? [])]
            // A declared artifact source is staged by the lane itself.
            .filter(([path]) => !inputs?.has(path))
            .map(
              ([path, content]) =>
                [path, Buffer.from(encodeByteString(content))] as const,
            ),
        );
        if (supplied?.size) await directoryStage.add(additions);
        const text = session.messages[turnNumber - 1]!;
        const sent = turnNumber === 1 ? firstMessage(opening, text) : text;
        const binding = bindTurn(
          params.delivery.identity,
          session.id,
          turnNumber,
          sent,
          selection.name === "claude" && !hooks,
        );
        const input = await stageSessionMessage(sent, deps.staging);
        try {
          onPhase("subject");
          const ran = await invoke(
            {
              ...turnRequest,
              ...(binding.messageId && { deliveryId: binding.messageId }),
              conversation,
              packetDir: directoryStage.dir,
              promptFile: input.promptFile,
              // The conversation owns the directory: a CLI resumes a session
              // from the directory it started in.
              stage: async () => ({
                dir: directoryStage.dir,
                release: async () => {},
              }),
              ...workspaceInvokeFields,
              ...(dispatchFiles !== undefined && {
                dispatch: {
                  script: standInServerScript,
                  scriptFile: dispatchFiles.scriptFile,
                  log: dispatchFiles.log,
                },
              }),
              stdout: outputs.stdout,
              stderr: outputs.stderr,
            },
            { hookTurn: hooks && { ...hooks, turn: ++hookTurn } },
          );
          if (
            resolvedModel === undefined &&
            ran.resolvedModel !== undefined &&
            trimSpace(ran.resolvedModel) !== ""
          )
            resolvedModel = ran.resolvedModel;
        } finally {
          await input.release();
        }
        budget.remainingMs();
        const turnStdout = createTurnStdoutCache(outputs.stdout.path);
        await checkOutputBudget(selection.name, turnStdout);
        await checkAgyCompaction(selection.name, turnStdout);
        let turnReceipts: ReaderReceiptSummary | undefined;
        if (turnRequest.reader) {
          logPaths.push(turnRequest.reader.log.path);
          const checked = await checkReader(
            selection.name,
            logPaths,
            // Read after the provider call, so a prompt the reader rules
            // cannot parse does not hide a provider failure.
            requiredGuidance(frozen.prompt),
            turnStdout,
          );
          turnReceipts = checked.turn;
          receipts = checked.conversation;
        }
        // The calls this turn made are the log's new lines.
        let turnCalls: DispatchCall[] | undefined;
        if (dispatchFiles !== undefined) {
          let logged: DispatchCall[];
          try {
            logged = parseDispatchLog(
              await readFile(nodeFsPath(dispatchFiles.log), "utf8"),
            );
          } catch (cause) {
            // The stand-in creates the log when it starts.
            throw wrap("dispatch stand-in never started", cause);
          }
          turnCalls = logged.slice(seenCalls);
          if (turnCalls.some((call) => call.error === dispatchWriteFailure))
            throw new Error(
              "dispatch file application failed in container workspace",
            );
          seenCalls = logged.length;
          for (const call of turnCalls)
            dispatchCalls.push({ session: session.id, call });
        }
        onPhase("subject evidence");
        let output: ReturnType<typeof decodeRetainedOutput>;
        try {
          const loaded = await turnStdout.loadParsed();
          if (!loaded.ok) throw loaded.error;
          const { delivery, answer } = observeTurn(
            binding,
            loaded.parsed,
            loaded.raw,
          );
          output = decodeRetainedOutput(
            { lane: selection.name },
            loaded.raw,
            answer,
          );
          conversation = continueConversation(
            selection.name,
            conversation,
            loaded.parsed,
          );
          if (turnNumber === 1 && conversation.kind === "resume") {
            if (params.claimedSessionIds.has(conversation.id))
              throw new ProviderTransportError(
                `${quoteDiagnostic(selection.name)} session id already owned by another conversation`,
              );
            params.claimedSessionIds.add(conversation.id);
          }
          // Replay streams can end with trailing command_lifecycle wrappers;
          // classify the framed answer stream to find the result document for
          // model reporting.
          if (
            selection.name === "claude" &&
            binding.messageId &&
            !resolvedModel &&
            answer.error === undefined
          ) {
            const frame = classifyClaudeStream(answer.values);
            const terminal =
              frame.kind === "stream"
                ? frame.result
                : frame.kind === "single" && !frame.extra
                  ? frame.value
                  : undefined;
            if (terminal)
              resolvedModel = reportedModel(
                selection.name,
                encodeByteString(terminal.raw),
              );
          }
          params.delivery.record({
            ...delivery,
            ...(turnNumber === 1 && {
              opening: {
                access,
                reader: withReader,
                dispatch: script !== undefined,
                chunk: params.chunk,
                ...(artifactSources.length && { artifactSources }),
              },
            }),
            fixtures: [...additions].map(([path, bytes]) => ({
              path,
              digest: digest(bytes),
            })),
          });
          turns.push({
            message: sent,
            final: output.final,
            delivery,
            ...(supplied?.size && { files: supplied }),
            ...(turnReceipts !== undefined && { receipts: turnReceipts }),
            ...(turnCalls !== undefined && { dispatch: turnCalls }),
          });
        } catch (cause) {
          if (cause instanceof ProviderTransportError) throw cause;
          throw new ProviderTransportError(message(cause), { cause });
        }
        subjectCalls.push(output.usage);
        for (const warning of output.warnings) {
          subjectWarnings.push(
            sessions.length === 1 && totalTurns === 1
              ? warning
              : `[${session.id} turn ${turnNumber}] ${warning}`,
          );
        }
      }

      if (receipts !== undefined) conversationReceipts.push(receipts);
      subjectCases.push({ id: session.id, turns });
    } catch (cause) {
      // The case's own failure is the one to report, so a cleanup failure
      // behind it is dropped.
      await directoryStage.release().catch(() => {});
      throw cause;
    }
    await directoryStage.release();
  }

  return {
    accessKind: access.kind,
    ...(resolvedModel !== undefined && { resolvedModel }),
    readerReceipts: withReader
      ? mergeReaderReceipts(conversationReceipts)
      : undefined,
    ...(dispatchOptedIn && { dispatchCalls }),
    subjectResponse: subjectTranscript(subjectCases),
    subjectCalls,
    subjectWarnings,
    subjectCases,
  };
}

// All chunks feed one attempt. Keep the order of the unsliced bank even
// when providers finish out of order. Only a published grade can supply
// the second, independent binding to these immutable subject observations.
function deliveryLog(
  directory: string,
  identity: DeliveryAttempt,
  frozen: FrozenInputs,
  sessions: readonly CaseSession[],
  smoke: boolean,
  retainInputs?: boolean,
) {
  const stem = join(directory, identity.lane + "." + identity.attempt);
  const turns = new Map<string, RecordedTurn>();
  let deliveryDigest: string | undefined;
  let attempted = false;

  function record(turn: RecordedTurn) {
    const key = turn.caseId + ":" + turn.turn;
    if (
      attempted ||
      turns.has(key) ||
      turn.run !== identity.run ||
      turn.attempt !== identity.attempt ||
      turn.lane !== identity.lane
    )
      throw new ProviderTransportError("turn delivery identity mismatch");
    turns.set(key, turn);
  }

  async function save(
    mode: "partial" | "complete" | "workspace-exercise",
    workspaceDigest?: string,
  ) {
    const partial = mode === "partial";
    if (attempted || (partial && !turns.size)) return;
    attempted = true;
    const ordered = sessions.flatMap((session) =>
      session.messages.flatMap((_, i) => {
        const turn = turns.get(session.id + ":" + (i + 1));
        if (!turn) {
          if (partial) return [];
          throw new ProviderTransportError("missing staged turn binding");
        }
        const {
          caseId,
          turn: number,
          messageId,
          servedDigest,
          stdoutDigest,
          receipt,
        } = turn;
        return [
          {
            caseId,
            turn: number,
            messageId,
            servedDigest,
            stdoutDigest,
            receipt,
            opening: turn.opening,
            fixtures: turn.fixtures,
            prerequisite: null,
          },
        ];
      }),
    );
    if (ordered.length !== turns.size)
      throw new ProviderTransportError("turn delivery identity mismatch");
    const groups = bankCases(
      decodeByteString(frozen.bank),
      frozen.identity.scenario,
    );
    // The bank binds assertions to headings. Only a single conversation
    // has the heading's exact ID. Independent siblings have no such binding.
    const sessionIds = new Set(sessions.map(({ id }) => id));
    const assertionsByCase = Object.fromEntries(
      groups.flatMap(({ assertions }, index) =>
        assertions.length && sessionIds.has("s" + index)
          ? [["s" + index, assertions.map(({ id }) => id)]]
          : [],
      ),
    );
    const retain = !partial && Boolean(retainInputs) && !smoke;
    if (retain && frozen.subjectInputBytes === undefined)
      throw new Failure(
        FailureKind.IO,
        new Error("missing frozen subject input bytes"),
      );
    const bytes = Buffer.from(
      JSON.stringify(
        {
          ...identity,
          ...frozen.identity,
          kind: smoke
            ? "workspace-smoke"
            : mode === "complete"
              ? "subject"
              : mode,
          ...(retain && { retainedInputs: true }),
          bankDigest: digest(frozen.bank),
          ...(workspaceDigest && { workspaceDigest }),
          promptDigest: digest(frozen.prompt),
          inputDigest: frozen.inputDigest,
          assertionsByCase,
          turns: ordered,
        },
        null,
        2,
      ) + "\n",
    );
    try {
      if (retain) {
        await publishNoReplace(
          stem + ".delivery-bank.md",
          frozen.bank,
          "turn delivery bank",
        );
        await publishNoReplace(
          stem + ".delivery-subject-input.md",
          frozen.subjectInputBytes!,
          "turn delivery subject input",
        );
        await publishNoReplace(
          stem + ".delivery-prompt.md",
          frozen.prompt,
          "turn delivery prompt",
        );
      }
      await publishNoReplace(stem + ".delivery.json", bytes, "turn delivery");
    } catch (cause) {
      throw new Failure(FailureKind.IO, asError(cause));
    }
    if (!partial) deliveryDigest = digest(bytes);
  }

  async function bindGrade(expected: Buffer, assertionIds: string[]) {
    if (!deliveryDigest) throw new Error("missing subject delivery record");
    // An in-memory publisher has no retained grade and cannot create an origin.
    const actual = await withStoredRoot(directory, (root) =>
      readInputBounded(
        root,
        identity.lane + ".scorecard.json",
        MaxNormalizedScorecardBytes,
      ),
    ).catch((cause: unknown) => {
      if (!isNotExist(cause)) throw cause;
    });
    if (!actual) return;
    if (!actual.equals(expected))
      throw new Error("published scorecard differs from the graded card");
    const binding = {
      ...identity,
      deliveryDigest,
      scorecardDigest: digest(actual),
      assertionIds,
    };
    await publishNoReplace(
      stem + ".delivery-grade.json",
      Buffer.from(JSON.stringify(binding, null, 2) + "\n"),
      "turn delivery grade",
    );
  }
  return { identity, record, save, bindGrade };
}

async function gradeWithRetries(params: {
  unit: string;
  parent: AbortSignal;
  selection: Pick<
    Selection,
    | "name"
    | "model"
    | "graderProvider"
    | "graderExecutable"
    | "graderModel"
    | "effort"
    | "graderEffort"
    | "jsonSchema"
    | "outputSchemaPath"
  >;
  subject: Pick<
    SelectionRequest,
    "lane" | "model" | "executable" | "env" | "cleanupTimeoutMs" | "reader"
  >;
  frozen: FrozenInputs;
  directory: string;
  stdoutPath: string;
  subjectOutcome: SubjectOutcome;
  capture?: ArtifactStage;
  workspace?: WorkspaceEvidence;
  verifyWorkspace?: () => Promise<void>;
  /** Absent for a smoke card, which carries no delivery claim. */
  deliveryVersion: 1 | undefined;
  budget: ReturnType<typeof startLaneBudget>;
  deps: Dependencies;
  handles: Set<OutputHandle | undefined>;
  ownStage: <T extends PreparedStageRequest>(
    prepared: T,
    release: () => Promise<void>,
  ) => T;
  invoke: (
    stage: Omit<ProviderRequest, "signal" | "timeoutMs">,
    options?: { keepOwnedStage?: boolean },
  ) => Promise<ProviderResult>;
  onPhase: (phase: string) => void;
}): Promise<{
  card: Scorecard;
  usage: ObservedUsage | undefined;
  ranGrader: ProviderResult;
  warnings: string[];
}> {
  const {
    parent,
    selection,
    subject,
    frozen,
    directory,
    stdoutPath,
    subjectOutcome: {
      accessKind,
      subjectResponse,
      subjectWarnings,
      subjectCalls,
      subjectCases,
      readerReceipts,
      dispatchCalls: standInCalls,
    },
    capture,
    workspace,
    budget,
    deps,
    handles,
    ownStage,
    invoke,
    onPhase,
  } = params;

  const graderCalls: (UsageCounts | undefined)[] = [];
  let evidenceWarnings: string[] = [];
  let ranGrader!: ProviderResult;
  let parsed!: { card: Scorecard; warnings: string[] };
  const lane = selection.graderProvider ?? subject.lane;
  const cross = lane !== subject.lane;
  let retriedStructuredOutput = false;
  let unreadableRetries = 0;
  let inventoryRetries = 0;
  let retryNote: string | undefined;

  for (
    let graderAttempt = 1;
    graderAttempt <= maxTotalGraderAttempts;
    graderAttempt++
  ) {
    onPhase("subject evidence");
    budget.remainingMs();
    await params.verifyWorkspace?.();
    const evidence = await prepareGradingEvidence({
      frozen,
      lane: selection.name,
      graderProvider: cross || lane === "agy" ? lane : undefined,
      accessKind,
      stdoutPath,
      subjectResponse,
      subjectWarnings,
      subjectCases,
      ...(readerReceipts && { readerReceipts }),
      ...(standInCalls !== undefined && { dispatchCalls: standInCalls }),
      ...(retryNote !== undefined && { retryNote }),
      ...(capture && { capture: { directory, stage: capture } }),
      ...(workspace && { workspace }),
      ...(deps.staging?.openParent && {
        openParent: deps.staging.openParent,
      }),
    });
    evidenceWarnings = evidence.warnings;
    const graderStage = ownStage(evidence.grader, evidence.release);

    onPhase("grader preparation");
    budget.remainingMs();
    const withGraderReader = cross || subject.reader !== undefined;
    const graderOutputs = openGraderOutputs(
      directory,
      selection.name,
      graderAttempt,
      withGraderReader,
    );
    handles.add(graderOutputs.stdout);
    handles.add(graderOutputs.stderr);
    handles.add(graderOutputs.readerLog);
    handles.add(graderOutputs.mcpConfig);
    const graderModel = effectiveGraderModel(selection);
    const graderEffort = effectiveGraderEffort(selection);
    const grader = await prepareIdentitySchema(
      {
        lane,
        model: graderModel,
        ...(graderEffort !== undefined && { effort: graderEffort }),
        executable: cross ? selection.graderExecutable : subject.executable,
        env: subject.env,
        cleanupTimeoutMs: subject.cleanupTimeoutMs,
        ...(!cross && {
          jsonSchema: selection.jsonSchema,
          outputSchemaPath: selection.outputSchemaPath,
        }),
        ...graderStage,
        stdout: graderOutputs.stdout,
        stderr: graderOutputs.stderr,
        ...(graderOutputs.readerLog &&
          graderOutputs.mcpConfig && {
            reader: {
              script: readerScript,
              pageBytes: readerPageBytes.get(lane) ?? 0,
              log: graderOutputs.readerLog,
              mcpConfig: graderOutputs.mcpConfig,
              role: "grader" as const,
            },
          }),
      },
      frozen.identity,
      frozen.inventory,
      cross ? selection.name + ".grader" : undefined,
    );
    if (
      grader.lane === "claude" &&
      !grader.jsonSchema &&
      !grader.outputSchemaPath &&
      batchShim(grader.executable ?? "", deps.platform ?? process.platform)
    ) {
      throw new Failure(
        FailureKind.Process,
        new Error(claudeBatchShimError(grader.executable ?? "")),
      );
    }
    onPhase("grader");
    try {
      ranGrader = await invoke(grader);
    } catch (cause) {
      if (
        lane !== "claude" ||
        parent.aborted ||
        retriedStructuredOutput ||
        graderAttempt >= maxTotalGraderAttempts ||
        !(cause instanceof Failure) ||
        cause.kind !== FailureKind.Process ||
        !isProviderExit(cause.cause, 1)
      )
        throw cause;
      // Preserve the process failure if the retained envelope cannot prove exhaustion.
      const failed = await readRetainedStdout(grader.stdout.path)
        .then(claudeStructuredFailure)
        .catch(() => undefined);
      if (!failed || parent.aborted) throw cause;
      budget.remainingMs();
      graderCalls.push(failed.usage);
      retriedStructuredOutput = true;
      continue;
    }
    budget.remainingMs();
    const graderStdout = createTurnStdoutCache(grader.stdout.path);
    await checkAgyCompaction(grader.lane, graderStdout);
    if (cross) await checkOutputBudget(lane, graderStdout);
    let log: string | null = null;
    if (grader.reader) {
      const verifyDelivery = cross && (lane === "agy" || lane === "copilot");
      try {
        log = await readFile(nodeFsPath(grader.reader.log.path), "utf8");
      } catch (cause) {
        // Keep delivery failures distinct from missing rubric receipts.
        if (verifyDelivery) throw cause;
      }
      if (verifyDelivery && log !== null) {
        try {
          const loaded = await graderStdout.loadRaw();
          if (!loaded.ok) throw loaded.error;
          checkDelivery(lane, log, loaded.raw.toString("utf8"));
        } catch (error) {
          if (error instanceof CoverageError)
            throw new Failure(error.kind, error);
          throw error;
        }
      }
    }
    try {
      const output = await readGrade(grader, graderStdout);
      // Even a refused grade contributed work. Preserve gaps as well as counts.
      graderCalls.push(output.usage);
      const grade = parseLaneOutput(
        output,
        lane,
        frozen,
        selection.model,
        params.deliveryVersion,
      );
      // The provider has released this stage. Only the frozen packet and
      // the current attempt's own receipts can support the returned grade.
      grade.card.rubricCheck = {
        version: 1,
        unit: params.unit,
        ...evidence.coverage(
          evidence.sources.bind(grade.declarations),
          grader.reader
            ? { log, pageBytes: grader.reader.pageBytes }
            : undefined,
        ),
      };
      parsed = grade;
      // Validate the response against the judge CLI, then key retained evidence by subject.
      parsed.card.provider = selection.name;
      break;
    } catch (cause) {
      if (parent.aborted || graderAttempt >= maxTotalGraderAttempts) {
        throw cause;
      }
      if (
        isUnreadableEvidenceFailure(cause) &&
        unreadableRetries < maxUnreadableGraderRetries
      ) {
        try {
          budget.remainingMs();
        } catch {
          // Budget expired before retry; surface the original scorecard failure.
          throw cause;
        }
        unreadableRetries++;
        retryNote = undefined;
        continue;
      }
      if (
        isAssertionInventoryFailure(cause) &&
        inventoryRetries < maxInventoryGraderRetries
      ) {
        try {
          budget.remainingMs();
        } catch {
          throw cause;
        }
        inventoryRetries++;
        retryNote = buildInventoryRetryNote(message(cause), frozen.inventory);
        continue;
      }
      throw cause;
    }
  }

  const retryWarnings: string[] = [];
  if (retriedStructuredOutput)
    retryWarnings.push(
      "grader: retried once after Claude structured output exhaustion",
    );
  if (unreadableRetries > 0) {
    retryWarnings.push(
      "grader: retried once after unreadable-evidence all-zero scorecard",
    );
  }
  if (inventoryRetries > 0) {
    retryWarnings.push(
      inventoryRetries === 1
        ? "grader: retried once after assertion-id mismatch"
        : `grader: retried ${inventoryRetries} times after assertion-id mismatch`,
    );
  }
  return {
    card: parsed.card,
    usage: observedUsage(subjectCalls, graderCalls),
    ranGrader,
    warnings: [
      ...evidenceWarnings.map((warning) => `subject: ${warning}`),
      ...retryWarnings,
      ...parsed.warnings.map((warning) => `grader: ${warning}`),
    ],
  };
}

function chunkDirName(chunk: BankSubScenarioChunk): string {
  const width = Math.max(2, String(chunk.chunkCount).length);
  return `chunk-${String(chunk.chunkIndex).padStart(width, "0")}`;
}

function chunkTag(chunk: BankSubScenarioChunk): string {
  const name = chunkDirName(chunk);
  const ids: string[] = [];
  if (chunk.includesLeadSlot) ids.push("s0");
  for (const sub of chunk.subScenarios) ids.push(`s${sub.index}`);
  if (ids.length === 0) return name;
  if (ids.length === 1) return `${name} (${ids[0]})`;
  return `${name} (${ids[0]}-${ids.at(-1)})`;
}

async function runChunkedScenario(params: {
  claimedSessionIds: Set<string>;
  delivery: ReturnType<typeof deliveryLog>;
  parent: AbortSignal;
  selection: Selection;
  frozen: FrozenInputs;
  chunks: readonly BankSubScenarioChunk[];
  timeout: bigint;
  deps: Dependencies;
  directory: string;
  onPhase: (phase: string) => void;
  addDuration: (ms: number) => void;
}): Promise<{
  card: Scorecard;
  warnings: string[];
  resolvedModel?: string;
}> {
  const {
    parent,
    selection,
    frozen,
    chunks,
    timeout,
    deps,
    directory,
    onPhase,
    addDuration,
  } = params;

  const chunksRoot = join(directory, "chunks");
  await mkdirAll(chunksRoot, 0o755);

  const chunkAbort = new AbortController();
  const forwardAbort = () => chunkAbort.abort(parent.reason);
  if (parent.aborted) {
    chunkAbort.abort(parent.reason);
  } else {
    parent.addEventListener("abort", forwardAbort, { once: true });
  }

  interface ChunkOutcome {
    chunk: BankSubScenarioChunk;
    card: Scorecard;
    warnings: string[];
    readerReceipts?: ReaderReceiptSummary;
    subjectResolvedModel?: string;
    graderResolvedModel?: string;
  }

  const outcomes: Array<ChunkOutcome | undefined> = Array.from({
    length: chunks.length,
  });
  let firstError: Error | null = null;
  const withReader = Boolean(selection.readerLog && selection.mcpConfig);

  interface PreparedChunk {
    outputs: ReturnType<typeof openChunkOutputs>;
    subject: SubjectOutcome;
    durationMs: number;
    budget: ReturnType<typeof startLaneBudget>;
    resume: () => void;
  }
  const prepared: PreparedChunk[] = [];
  const executeOneChunk = async (
    chunk: BankSubScenarioChunk,
    slotIndex: number,
    phase: "subject" | "grader",
  ): Promise<void> => {
    if (chunkAbort.signal.aborted) return;
    const tag = chunkTag(chunk);
    const chunkDir = join(chunksRoot, chunkDirName(chunk));
    const localHandles = new Set<OutputHandle | undefined>();
    let releaseLocalStage: (() => Promise<void>) | undefined;
    const ownLocalStage = <T extends PreparedStageRequest>(
      prepared: T,
      release: () => Promise<void>,
    ): T => {
      releaseLocalStage = release;
      return {
        ...prepared,
        stage: async (source) => {
          const stage = await prepared.stage(source);
          return {
            ...stage,
            release: () => {
              releaseLocalStage = undefined;
              return stage.release();
            },
          };
        },
      };
    };
    const closeLocalStage = async () => {
      const cleanup = releaseLocalStage;
      releaseLocalStage = undefined;
      await cleanup?.();
    };

    const prior = phase === "grader" ? prepared[slotIndex]! : undefined;
    let chunkDurationMs = prior?.durationMs ?? 0;
    let chunkPhase = prior ? "grader preparation" : "subject preparation";
    let chunkOutputs: ReturnType<typeof openChunkOutputs> | undefined;
    // Each chunk receives a fresh timeout budget once it begins executing (after
    // leaving any provider slot queue), preventing queued multi-wave chunks from
    // expiring on a shared category-level clock.
    let chunkBudget =
      prior?.budget ?? startLaneBudget(chunkAbort.signal, timeout, deps.now);
    prior?.resume();

    const invokeChunk = async (
      stage: Omit<ProviderRequest, "signal" | "timeoutMs">,
      options: { keepOwnedStage?: boolean } = {},
    ): Promise<ProviderResult> => {
      const timeoutMs = chunkBudget.remainingMs();
      localHandles.delete(stage.stdout);
      localHandles.delete(stage.stderr);
      localHandles.delete(stage.reader?.log);
      localHandles.delete(stage.reader?.mcpConfig);
      const result = await (deps.transport ?? runProvider)({
        ...stage,
        timeoutMs,
        signal: chunkAbort.signal,
      });
      chunkDurationMs += result.durationMs;
      addDuration(result.durationMs);
      if (result.errors.length) {
        const joined = joinErrors(result.errors);
        if (parent.aborted || chunkAbort.signal.aborted || result.cancelled)
          throw new Failure(FailureKind.Cancelled, joined);
        if (result.failure === "timeout")
          throw new Failure(
            FailureKind.Timeout,
            new Error(
              `timed out after ${formatDuration(timeout)}: ${message(joined)}`,
              { cause: joined },
            ),
          );
        if (result.exitCode !== null && result.exitCode !== 0) {
          const rateLimit = await detectRateLimit(
            result.stdoutPath,
            result.stderrPath,
          );
          if (rateLimit !== null)
            throw new Failure(
              FailureKind.Transport,
              new Error(
                `provider rate limited (${rateLimit}): ${message(joined)}`,
                { cause: joined },
              ),
            );
        }
        throw new Failure(FailureKind.Process, joined);
      }
      if (!options.keepOwnedStage) await closeLocalStage();
      return result;
    };

    try {
      chunkBudget.remainingMs();
      if (prior) chunkOutputs = prior.outputs;
      else {
        await mkdirAll(chunkDir, 0o755);
        chunkOutputs = openChunkOutputs(chunkDir, selection.name, withReader);
        localHandles.add(chunkOutputs.stdout);
        localHandles.add(chunkOutputs.stderr);
        localHandles.add(chunkOutputs.readerLog);
        localHandles.add(chunkOutputs.mcpConfig);
      }

      const chunkFrozen = prepareChunkGradingInput(frozen, chunk);
      const chunkSelection: Selection = {
        ...selection,
        stdout: chunkOutputs.stdout,
        stderr: chunkOutputs.stderr,
        readerLog: chunkOutputs.readerLog,
        mcpConfig: chunkOutputs.mcpConfig,
        scorecard: chunkOutputs.scorecard,
        artifactLifecycle: null,
        artifacts: null,
        artifactInputs: null,
        expectedArtifactDeclarations: [],
        jsonSchema: undefined,
        outputSchemaPath: undefined,
      };
      const chunkSubject = request(chunkSelection);
      delete chunkSubject.jsonSchema;
      delete chunkSubject.outputSchemaPath;

      if (!prior) {
        const sessions = scenarioSessions(
          chunkFrozen,
          undefined,
          (position) => chunk.subScenarios[position - 1]!.index,
        );
        const chunkSubjectOutcome = await runSubjectSessions({
          chunk: chunkDirName(chunk),
          claimedSessionIds: params.claimedSessionIds,
          delivery: params.delivery,
          parent: chunkAbort.signal,
          selection: chunkSelection,
          subject: chunkSubject,
          frozen: chunkFrozen,
          sessions,
          declarations: [],
          directory: chunkDir,
          stdout: chunkOutputs.stdout,
          stderr: chunkOutputs.stderr,
          sessionBudget: (index) => {
            if (index > 0)
              chunkBudget = startLaneBudget(
                chunkAbort.signal,
                timeout,
                deps.now,
              );
            return chunkBudget;
          },
          deps,
          handles: localHandles,
          invoke: invokeChunk,
          onPhase: (nextPhase) => {
            chunkPhase = nextPhase;
          },
        });

        prepared[slotIndex] = {
          outputs: chunkOutputs,
          subject: chunkSubjectOutcome,
          durationMs: chunkDurationMs,
          budget: chunkBudget,
          resume: chunkBudget.pause(),
        };
        return;
      }

      const chunkSubjectOutcome = prior.subject;
      const graded = await gradeWithRetries({
        unit: chunkDirName(chunk),
        parent: chunkAbort.signal,
        selection: chunkSelection,
        subject: chunkSubject,
        frozen: chunkFrozen,
        directory: chunkDir,
        stdoutPath: chunkOutputs.stdout.path,
        subjectOutcome: chunkSubjectOutcome,
        deliveryVersion: 1,
        budget: chunkBudget,
        deps,
        handles: localHandles,
        ownStage: ownLocalStage,
        invoke: invokeChunk,
        onPhase: (nextPhase) => {
          chunkPhase = nextPhase;
        },
      });
      const chunkGraderModel = effectiveGraderModel(selection);
      const chunkDistinctGrader = distinctGraderModel(
        selection.model,
        chunkGraderModel,
      );
      const chunkGraderEffort = effectiveGraderEffort(selection);
      const chunkCard: Scorecard = {
        ...graded.card,
        ...(chunkDistinctGrader !== undefined && {
          graderModel: chunkDistinctGrader,
        }),
        grading: {
          method: "separate-provider-v1",
          subject: stageIdentity(
            selection.name,
            selection.model,
            chunkSubjectOutcome.resolvedModel,
            selection.effort,
          ),
          grader: stageIdentity(
            selection.graderProvider ?? selection.name,
            chunkGraderModel,
            graded.ranGrader.resolvedModel,
            chunkGraderEffort,
          ),
        },
        durationMs: BigInt(Math.trunc(chunkDurationMs)),
        ...(graded.usage && { observedUsage: graded.usage }),
        tokens: combinedUsage(graded.usage)?.tokens ?? null,
      };

      chunkPhase = "grader publication";
      const chunkScorecardPath = chunkOutputs.scorecard;
      const { card, chunkReceipt } = await chunkBudget.handoff(async () => {
        try {
          const card = fitObservedUsage(chunkCard);
          const chunkReceipt = await publishNoReplaceWithReceipt(
            chunkScorecardPath,
            marshalNormalizedScorecard(card),
            "scorecard",
          );
          return { card, chunkReceipt };
        } catch (cause) {
          throw new Failure(FailureKind.IO, asError(cause));
        }
      });
      const chunkWarnings = [...graded.warnings];
      if (chunkReceipt.cleanupError) {
        chunkWarnings.push(
          `grader publication cleanup: ${message(chunkReceipt.cleanupError)}`,
        );
      }

      outcomes[slotIndex] = {
        chunk,
        card,
        warnings: chunkWarnings.map((w) => `[${chunkDirName(chunk)}] ${w}`),
        readerReceipts: chunkSubjectOutcome.readerReceipts,
        subjectResolvedModel: chunkSubjectOutcome.resolvedModel,
        graderResolvedModel: graded.ranGrader.resolvedModel,
      };
    } catch (cause) {
      const kind =
        cause instanceof Failure ||
        cause instanceof LaneBudgetError ||
        cause instanceof GraderFailure
          ? cause.kind
          : cause instanceof ProviderTransportError ||
              chunkPhase === "subject evidence"
            ? FailureKind.Transport
            : FailureKind.Process;
      const failures = [wrap(`${tag}: ${chunkPhase}`, cause)];
      try {
        await closeLocalStage();
      } catch (cleanup) {
        failures.push(wrap(`${tag}: ${chunkPhase} cleanup`, cleanup));
      }
      for (const handle of localHandles) closeHandle(handle, failures);
      const chunkErr = new Failure(kind, joinErrors(failures));
      if (chunkOutputs !== undefined) {
        try {
          writeFailure(
            {
              ...selection,
              stdout: chunkOutputs.stdout,
            },
            chunkDurationMs,
            chunkErr,
          );
        } catch {
          // Per-chunk failure record is best-effort; parent writes the canonical failure record.
        }
      }
      if (firstError === null) {
        firstError = chunkErr;
        onPhase(chunkPhase);
        chunkAbort.abort(chunkErr);
      }
    }
  };

  const runPhase = async (phase: "subject" | "grader") => {
    if (selection.acquireProviderSlot !== undefined) {
      const acquire = selection.acquireProviderSlot;
      await Promise.all(
        chunks.map(async (chunk, index) => {
          if (chunkAbort.signal.aborted) return;
          const releaseSlot = await acquire();
          try {
            if (!chunkAbort.signal.aborted) {
              await executeOneChunk(chunk, index, phase);
            }
          } finally {
            releaseSlot();
          }
        }),
      );
    } else {
      const limit = Math.max(
        1,
        Math.min(
          selection.chunkConcurrency ??
            effectiveScenarioConcurrency({}, selection.env),
          chunks.length,
        ),
      );
      let next = 0;
      const worker = async () => {
        while (next < chunks.length) {
          if (chunkAbort.signal.aborted) return;
          const index = next++;
          await executeOneChunk(chunks[index]!, index, phase);
        }
      };
      await Promise.all(Array.from({ length: limit }, () => worker()));
    }
  };
  try {
    // A contradictory acknowledgement anywhere invalidates the lane. Release
    // each subject slot before waiting for siblings, even with a one-slot pool.
    await runPhase("subject");
    if (!chunkAbort.signal.aborted) {
      await params.delivery.save("complete");
      if (!chunkAbort.signal.aborted) await runPhase("grader");
    }
  } finally {
    parent.removeEventListener("abort", forwardAbort);
  }

  if (firstError !== null) throw firstError;
  if (parent.aborted) {
    throw new Failure(FailureKind.Cancelled, new Error("run cancelled"));
  }

  onPhase("chunk aggregation");
  const chunkInputs: ChunkScorecardInput[] = [];
  const chunkReceipts: ReaderReceiptSummary[] = [];
  const allWarnings: string[] = [];
  let subjectResolvedModel: string | undefined;
  let graderResolvedModel: string | undefined;

  for (const outcome of outcomes) {
    if (outcome === undefined) {
      throw new Failure(
        FailureKind.Process,
        new Error("incomplete chunked execution: missing chunk result"),
      );
    }
    chunkInputs.push({
      chunkIndex: outcome.chunk.chunkIndex,
      chunkCount: outcome.chunk.chunkCount,
      subScenarioIndices: outcome.chunk.subScenarios.map((s) => s.index),
      includesLeadSlot: outcome.chunk.includesLeadSlot,
      card: outcome.card,
    });
    if (outcome.readerReceipts !== undefined) {
      chunkReceipts.push(outcome.readerReceipts);
    }
    allWarnings.push(...outcome.warnings);
    if (
      subjectResolvedModel === undefined &&
      outcome.subjectResolvedModel !== undefined &&
      trimSpace(outcome.subjectResolvedModel) !== ""
    ) {
      subjectResolvedModel = outcome.subjectResolvedModel;
    }
    if (
      graderResolvedModel === undefined &&
      outcome.graderResolvedModel !== undefined &&
      trimSpace(outcome.graderResolvedModel) !== ""
    ) {
      graderResolvedModel = outcome.graderResolvedModel;
    }
  }

  let aggregated: Scorecard;
  try {
    aggregated = aggregateChunkScorecards({
      chunks: chunkInputs,
      fullInventory: frozen.inventory,
      fullAssertionTiers: frozen.assertionTiers,
    });
  } catch (cause) {
    throw new Failure(FailureKind.Grader, asError(cause));
  }
  const aggregatedGraderModel = effectiveGraderModel(selection);
  const aggregatedDistinctGrader = distinctGraderModel(
    selection.model,
    aggregatedGraderModel,
  );
  const aggregatedGraderEffort = effectiveGraderEffort(selection);
  if (aggregatedDistinctGrader !== undefined) {
    aggregated.graderModel = aggregatedDistinctGrader;
  }
  aggregated.grading = {
    method: "separate-provider-v1",
    subject: stageIdentity(
      selection.name,
      selection.model,
      subjectResolvedModel,
      selection.effort,
    ),
    grader: stageIdentity(
      selection.graderProvider ?? selection.name,
      aggregatedGraderModel,
      graderResolvedModel,
      aggregatedGraderEffort,
    ),
  };

  const mergedReceipts = mergeReaderReceipts(chunkReceipts);
  if (mergedReceipts.available) {
    try {
      await publishNoReplaceWithReceipt(
        join(directory, `${selection.name}.reader-receipts.json`),
        Buffer.from(JSON.stringify(mergedReceipts, null, 2) + "\n", "utf8"),
        "reader receipts",
      );
    } catch {
      // Merged receipt summary beside the scorecard is advisory debugging evidence.
    }
  }

  return {
    card: aggregated,
    warnings: allWarnings,
    ...(subjectResolvedModel !== undefined && {
      resolvedModel: subjectResolvedModel,
    }),
  };
}

async function readGrade(
  request: Pick<
    ProviderRequest,
    "lane" | "stdout" | "jsonSchema" | "outputSchemaPath"
  >,
  turnStdout: TurnStdoutCache,
) {
  try {
    const loaded = await turnStdout.loadParsed();
    if (!loaded.ok) throw loaded.error;
    return decodeRetainedOutput(
      {
        lane: request.lane,
        ...(request.jsonSchema !== undefined && {
          jsonSchema: request.jsonSchema,
        }),
        ...(request.outputSchemaPath !== undefined && {
          outputSchemaPath: request.outputSchemaPath,
        }),
        claudeSingleDocument: true,
      },
      loaded.raw,
      loaded.parsed,
    );
  } catch (error) {
    throw new Failure(FailureKind.Transport, asError(error));
  }
}

// Validate the returned grade against the frozen packet and the actual judge.
function parseLaneOutput(
  output: ReturnType<typeof decodeRetainedOutput>,
  lane: string,
  frozen: FrozenInputs,
  subjectModel: string,
  deliveryVersion: 1 | undefined,
): {
  card: Scorecard;
  warnings: string[];
  declarations: CriterionDeclarations;
} {
  try {
    let body: Buffer;
    try {
      body = gradeBody(output.final, frozen.identity);
    } catch (cause) {
      throw wrap("invalid scorecard", cause);
    }
    const card = parseOutput(
      lane,
      subjectModel,
      frozen.identity.configuration,
      assetKind,
      body,
      frozen.inventory,
      frozen.assertionTiers,
      deliveryVersion,
    );
    // Legacy response parsing can remove formatting characters from identifiers.
    return {
      card: { ...card, ...frozen.identity },
      warnings: [...output.warnings],
      declarations: parseCriterionEvidence(body),
    };
  } catch (error) {
    const inventory = error instanceof OutputError && error.inventory;
    throw new Failure(
      inventory ? FailureKind.Grader : FailureKind.Scorecard,
      asError(error),
    );
  }
}
