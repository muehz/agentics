import { closeSync, openSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  open as openFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import type { Redaction } from "../evidence/bindings.ts";
import { message } from "../platform/error-message.ts";
import { fromNodeError } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { maxRawOutputBytes } from "../provider/redaction.ts";
import { decodeOutput, readRetainedStdout } from "../provider/response.ts";
import { runProvider } from "../provider/run.ts";
import { tempDirectory } from "../provider/temp-directory.ts";
import type { FailureClass, ProviderRequest } from "../provider/types.ts";
import type { AssetKind } from "../results/kind.ts";
import type { Scorecard } from "../results/scorecard.ts";
import type { UsageCounts } from "../results/usage.ts";
import type { OutputHandle } from "../run/outputs.ts";
import type { SelectionRequest, Transport } from "../run/run.ts";
import { portablePath } from "../storage/paths.ts";
import { publishMetadata } from "../storage/publication.ts";
import { readFileBounded, type RootedOpener } from "../storage/read.ts";
import {
  createRootedArtifactCapture,
  type ArtifactStage,
  type InputReader,
} from "./artifacts.ts";
import { capabilityRequestFlags } from "./capabilities.ts";

/** Supplies provider identity, grading contracts, and retained-output boundaries. */
export interface Selection {
  /** Reads a staged input back for the capture hook. */
  readInput: InputReader;
  /** The provider name and the file stem; an unknown one fails at the answer extraction. */
  name: string;
  model: string;
  configuration: string;
  codexToolFree?: boolean;
  /** Gives subject turns Codex's todo-list tool; the grader never receives it. */
  codexPlanTool?: boolean;
  /** Gives Claude subject turns its task tools; the grader never receives them. */
  claudeTaskTools?: boolean;
  /** A schema file inside the staged tree; absent or empty means none. */
  outputSchemaPath?: string;
  kind: AssetKind;
  /** The grader schema bytes. */
  schema: Uint8Array;
  /** Declared outputs to capture after the provider exits; null captures nothing. */
  artifacts: ArtifactStage | null;
  /** Builds the provider request members for a stage with these artifacts. */
  transport: (artifacts: ArtifactStage | null) => SelectionRequest;
  validateRetained: (output: string, card: Scorecard) => Promise<void>;
  publishCard: (path: string, card: Scorecard) => Promise<void>;
  /** The caller's environment, read only for the credentials to redact. */
  env: NodeJS.ProcessEnv;
}

/** What one stage retained: the answer, the redacted raw stdout, and the run's measurements. */
export interface StageResult {
  final: Uint8Array;
  raw: Uint8Array;
  redactions: Redaction[];
  /** The provider run's measured duration in milliseconds. */
  durationMs: number;
  /** Measurements from the accepted provider envelope, when present. */
  usage?: UsageCounts;
  /** The provider runtime's resolved model, when reported. */
  resolvedModel?: string;
}

/** Provider execution metadata attached to a failed stage error. */
export interface StageOutcomeMetadata {
  readonly failure?: FailureClass;
  readonly cancelled: boolean;
  readonly resolvedModel?: string;
}

const stageOutcomes = new WeakMap<Error, StageOutcomeMetadata>();

function attachStageOutcome(
  error: Error,
  metadata: StageOutcomeMetadata,
): Error {
  stageOutcomes.set(error, metadata);
  return error;
}

/** Returns provider outcome metadata recorded when a stage failed, if any. */
export function readStageOutcome(
  error: unknown,
): StageOutcomeMetadata | undefined {
  return error instanceof Error ? stageOutcomes.get(error) : undefined;
}

/** Replaceable collaborators; production callers omit them. */
export interface StageDependencies {
  transport?: Transport;
  /** The directory the stage's temporary tree is created in. */
  tempRoot?: () => Promise<string>;
  /** Removes the temporary tree and everything under it. */
  remove?: (directory: string) => Promise<void>;
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

// Preserve a single error and join multiple messages one per line.
function joinErrors(errors: readonly Error[]): Error {
  if (errors.length === 1) return errors[0]!;
  return new AggregateError(errors, errors.map(message).join("\n"));
}

/**
 * Reports `context deadline exceeded` for a `TimeoutError` reason and
 * `context canceled` for any other
 * abort. The abort reason is kept as the cause only. A live signal gives null.
 */
export function contextError(signal: AbortSignal): Error | null {
  if (!signal.aborted) return null;
  const reason: unknown = signal.reason;
  const expired =
    typeof reason === "object" &&
    reason !== null &&
    (reason as { name?: unknown }).name === "TimeoutError";
  return new Error(expired ? "context deadline exceeded" : "context canceled", {
    cause: reason,
  });
}

const plainFiles: RootedOpener = {
  async open(path) {
    let file;
    try {
      file = await openFile(nodeFsPath(path), "r");
    } catch (cause) {
      throw fromNodeError("open", path, cause as NodeJS.ErrnoException);
    }
    return {
      async read(buffer, offset, length, position) {
        try {
          return await file.read(buffer, offset, length, position);
        } catch (cause) {
          throw fromNodeError("read", path, cause as NodeJS.ErrnoException);
        }
      },
      async close() {
        try {
          await file.close();
        } catch (cause) {
          throw fromNodeError("close", path, cause as NodeJS.ErrnoException);
        }
      },
    };
  },
};

/**
 * Reads the file at `path`, refusing more than `maxBytes`. A file that cannot
 * be opened reads `open <path>: open <path>: <reason>`, and one over the bound
 * `read <path>: input exceeds <maxBytes>-byte limit`.
 */
export async function readBounded(
  path: string,
  maxBytes: number,
): Promise<Uint8Array> {
  // The retained-stdout reader carries the native Windows error texts, and it
  // serves only this one bound.
  if (maxBytes === maxRawOutputBytes) return readRetainedStdout(path);
  return readFileBounded(plainFiles, path, maxBytes);
}

function createExclusive(path: string): OutputHandle {
  try {
    return { path, fd: openSync(nodeFsPath(path), "wx", 0o600) };
  } catch (error) {
    throw fromNodeError("open", path, error as NodeJS.ErrnoException);
  }
}

function closeHandle(handle: OutputHandle): void {
  try {
    closeSync(handle.fd);
  } catch (error) {
    throw fromNodeError("close", handle.path, error as NodeJS.ErrnoException);
  }
}

/**
 * Opens two streams as a pair. When the second cannot be opened the first is
 * closed, a close failure is joined after the open failure, and the first
 * file stays on disk.
 */
export function openStreamPair(
  open: (path: string) => OutputHandle,
  first: string,
  second: string,
  close: (handle: OutputHandle) => void = closeHandle,
): [OutputHandle, OutputHandle] {
  const a = open(first);
  let b: OutputHandle;
  try {
    b = open(second);
  } catch (error) {
    const errors = [asError(error)];
    try {
      close(a);
    } catch (closeError) {
      errors.push(asError(closeError));
    }
    throw joinErrors(errors);
  }
  return [a, b];
}

/**
 * Creates `<stage>.stdout` and `<stage>.stderr` in `output` for one provider
 * run. Each is created exclusively and private, so evidence a previous run
 * retained is never overwritten.
 */
function openStageStreams(
  output: string,
  stageName: string,
): [OutputHandle, OutputHandle] {
  return openStreamPair(
    createExclusive,
    join(output, `${stageName}.stdout`),
    join(output, `${stageName}.stderr`),
  );
}

async function writeTree(
  directory: string,
  files: ReadonlyMap<string, Uint8Array>,
): Promise<void> {
  for (const [name, data] of files) {
    portablePath(name);
    const destination = join(directory, ...name.split("/"));
    const parent = dirname(destination);
    try {
      await mkdir(parent, { recursive: true, mode: 0o700 });
    } catch (error) {
      throw fromNodeError("mkdir", parent, error as NodeJS.ErrnoException);
    }
    try {
      await writeFile(destination, data, { mode: 0o600 });
    } catch (error) {
      throw fromNodeError("open", destination, error as NodeJS.ErrnoException);
    }
  }
}

/**
 * Runs one provider process over a fresh tree and returns what it retained.
 *
 * In order: an ended `signal` is refused, then a prompt over the retained
 * evidence limit; the prompt is published as `<stage>.prompt.txt` in `output`;
 * `files` (portable slash-separated names) are written into a new private
 * `agentics-observe-` temporary directory; the selection's request is built with
 * that directory as its packet; `<stage>.stdout` and `<stage>.stderr` are
 * created exclusively; the provider runs; its redacted stdout is read back
 * within the limit and the final answer is extracted from it.
 *
 * The temporary directory is removed on every path once it exists, and a
 * removal failure is joined after the stage's own error. Errors the provider
 * reports are thrown joined, unlabelled. With an artifact stage, the declared
 * outputs are captured after a successful exit, with the credential values
 * found in the selection's environment before the run redacted.
 *
 * `timeout` is the stage's own budget in nanoseconds and must be positive:
 * the provider run treats zero as no deadline.
 */
export async function stage(
  signal: AbortSignal,
  selection: Selection,
  files: ReadonlyMap<string, Uint8Array>,
  output: string,
  stageName: string,
  prompt: Uint8Array,
  timeout: bigint,
  deps: StageDependencies = {},
): Promise<StageResult> {
  const ended = contextError(signal);
  if (ended) throw ended;
  if (prompt.byteLength > maxRawOutputBytes)
    throw new Error("observation prompt exceeds retained evidence limit");
  const promptName = `${stageName}.prompt.txt`;
  await publishMetadata(output, promptName, prompt);

  const parent = await (deps.tempRoot ?? tempDirectory)();
  const prefix =
    parent + (/[\\/]$/.test(parent) ? "" : sep) + "agentics-observe-";
  let temp: string;
  try {
    temp = await mkdtemp(prefix);
  } catch (error) {
    throw fromNodeError("mkdir", prefix, error as NodeJS.ErrnoException);
  }
  const remove =
    deps.remove ??
    ((directory: string) => rm(directory, { recursive: true, force: true }));

  const errors: Error[] = [];
  let result: StageResult | undefined;
  let stageOutcome: StageOutcomeMetadata | undefined;
  try {
    result = await runStage(
      signal,
      selection,
      files,
      output,
      stageName,
      join(output, promptName),
      timeout,
      temp,
      deps.transport ?? runProvider,
    );
  } catch (error) {
    const err = asError(error);
    stageOutcome = readStageOutcome(err);
    errors.push(err);
  }
  try {
    await remove(temp);
  } catch (error) {
    errors.push(asError(error));
  }
  if (errors.length > 0) {
    const joined = joinErrors(errors);
    if (stageOutcome !== undefined) attachStageOutcome(joined, stageOutcome);
    else if (result?.resolvedModel !== undefined)
      attachStageOutcome(joined, {
        cancelled: false,
        resolvedModel: result.resolvedModel,
      });
    throw joined;
  }
  return result!;
}

async function runStage(
  signal: AbortSignal,
  selection: Selection,
  files: ReadonlyMap<string, Uint8Array>,
  output: string,
  stageName: string,
  promptFile: string,
  timeout: bigint,
  temp: string,
  transport: Transport,
): Promise<StageResult> {
  await writeTree(temp, files);

  const artifacts = selection.artifacts;
  const request: Omit<ProviderRequest, "stdout" | "stderr"> = {
    ...selection.transport(artifacts),
    ...capabilityRequestFlags(selection),
    packetDir: temp,
    promptFile,
    // The exact budget: a positive one is never rounded down to no deadline.
    timeoutMs: Number(timeout) / 1e6,
    signal,
  };
  // The selection alone decides the schema, so a value the transport set goes.
  if (selection.outputSchemaPath)
    request.outputSchemaPath = selection.outputSchemaPath;
  else delete request.outputSchemaPath;
  if (artifacts) {
    request.postExecution = createRootedArtifactCapture({
      provider: selection.name,
      env: selection.env,
      files,
      output,
      stageName,
      stage: artifacts,
      readInput: selection.readInput,
    });
  }

  // The provider run closes and redacts both streams, so nothing runs between
  // opening them and handing them over.
  const [stdout, stderr] = openStageStreams(output, stageName);
  const ran = await transport({ ...request, stdout, stderr });
  const stageMeta: StageOutcomeMetadata = {
    ...(ran.failure !== undefined && { failure: ran.failure }),
    cancelled: ran.cancelled,
    ...(ran.resolvedModel !== undefined && {
      resolvedModel: ran.resolvedModel,
    }),
  };
  if (ran.errors.length > 0)
    throw attachStageOutcome(joinErrors(ran.errors), stageMeta);
  try {
    const raw = await readBounded(stdout.path, maxRawOutputBytes);
    const { final, usage } = decodeOutput(
      {
        lane: selection.name,
        claudeSingleDocument: !request.claudeTaskTools,
      },
      raw,
    );
    return {
      final,
      raw,
      redactions: ran.redactions,
      durationMs: ran.durationMs,
      ...(usage && { usage }),
      ...(ran.resolvedModel !== undefined && {
        resolvedModel: ran.resolvedModel,
      }),
    };
  } catch (error) {
    throw attachStageOutcome(asError(error), stageMeta);
  }
}
