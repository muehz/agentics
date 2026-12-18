import { closeSync, openSync, rmSync, statSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fromNodeError } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { indentJson } from "../encoding/json-indent.ts";
import { fields, int64, marshal } from "../encoding/json-write.ts";
import { parseDuration } from "../encoding/time.ts";
import type { EffortLevel } from "../provider/types.ts";

/** An open raw stream file the provider run writes through and closes. */
export interface OutputHandle {
  path: string;
  fd: number;
}

/**
 * The members of a run selection that output reservation and failure evidence
 * read or write. `name` is the provider name and the file stem; `model` is the
 * requested model.
 */
export interface OutputSelection {
  name: string;
  model: string;
  /** Separate model used for the grading stage; omitted when equal to `model`. */
  graderModel?: string;
  graderProvider?: import("../provider/types.ts").Lane;
  /** Reasoning/effort level for subject invocations; omitted when unset. */
  effort?: EffortLevel;
  /** Separate reasoning/effort level for grading invocations; omitted when equal to `effort` or unset. */
  graderEffort?: EffortLevel;
  stdout?: OutputHandle;
  stderr?: OutputHandle;
  /** The packet reader's log; a selection holding it is a reader lane. */
  readerLog?: OutputHandle;
  /** The reader's MCP config, written by the provider run. */
  mcpConfig?: OutputHandle;
  scorecard?: string;
}

const exclusive = "wx";
const privateMode = 0o600;

function createExclusive(path: string): OutputHandle {
  try {
    return { path, fd: openSync(nodeFsPath(path), exclusive, privateMode) };
  } catch (error) {
    throw fromNodeError("open", path, error as NodeJS.ErrnoException);
  }
}

function closeReservation(handle: OutputHandle): void {
  try {
    closeSync(handle.fd);
  } catch {
    // Cleanup must preserve the original reservation error.
  }
}

function removeReservation(path: string): void {
  try {
    rmSync(nodeFsPath(path));
  } catch {
    // Cleanup must preserve the original reservation error.
  }
}

/**
 * Reserve the grader's raw streams (and, when `withReader` is true, its
 * separate packet-reader log and MCP config) and transfer all handles to the
 * caller. On refusal, every handle this call opened is closed and only files
 * created by this call are removed.
 */
export function openGraderOutputs(
  output: string,
  lane: string,
  attempt = 1,
  withReader = false,
): {
  stdout: OutputHandle;
  stderr: OutputHandle;
  readerLog?: OutputHandle;
  mcpConfig?: OutputHandle;
} {
  const retry =
    attempt <= 1 ? "" : attempt === 2 ? ".retry" : `.retry-${attempt}`;
  const created: string[] = [];
  const handles: OutputHandle[] = [];
  const fail = (error: Error): never => {
    for (const handle of handles) closeReservation(handle);
    for (const path of created) removeReservation(path);
    throw error;
  };
  const reserve = (suffix: string): OutputHandle => {
    try {
      const handle = createExclusive(
        join(output, `${lane}.grader${retry}${suffix}`),
      );
      created.push(handle.path);
      handles.push(handle);
      return handle;
    } catch (error) {
      return fail(error as Error);
    }
  };
  const stdout = reserve(".stdout.txt");
  const stderr = reserve(".stderr.txt");
  const readerLog = withReader ? reserve(".reader.jsonl") : undefined;
  const mcpConfig = withReader ? reserve(".mcp.json") : undefined;
  return {
    stdout,
    stderr,
    ...(readerLog !== undefined && { readerLog }),
    ...(mcpConfig !== undefined && { mcpConfig }),
  };
}

/**
 * Reserves raw streams (and, when `withReader` is true, a packet-reader log and
 * MCP config) for one subject provider process after the first. Turn 1 of
 * conversation 1 uses the lane's primary reserved handles; later turns of that
 * conversation are `<lane>.turn-002.*`, and conversation N is
 * `<lane>.case-00N.turn-001.*`. On refusal, every handle this call opened is
 * closed and only files created by this call are removed.
 */
export function openTurnOutputs(
  output: string,
  lane: string,
  turnNumber: number,
  withReader = false,
  conversation = 1,
): {
  stdout: OutputHandle;
  stderr: OutputHandle;
  readerLog?: OutputHandle;
  mcpConfig?: OutputHandle;
} {
  const padded = (n: number) => String(n).padStart(3, "0");
  const tag =
    (conversation > 1 ? `.case-${padded(conversation)}` : "") +
    `.turn-${padded(turnNumber)}`;
  const created: string[] = [];
  const handles: OutputHandle[] = [];
  const fail = (error: Error): never => {
    for (const handle of handles) closeReservation(handle);
    for (const path of created) removeReservation(path);
    throw error;
  };
  const reserve = (suffix: string): OutputHandle => {
    try {
      const handle = createExclusive(join(output, `${lane}${tag}${suffix}`));
      created.push(handle.path);
      handles.push(handle);
      return handle;
    } catch (error) {
      return fail(error as Error);
    }
  };
  const stdout = reserve(".stdout");
  const stderr = reserve(".stderr");
  const readerLog = withReader ? reserve(".reader.jsonl") : undefined;
  const mcpConfig = withReader ? reserve(".mcp.json") : undefined;
  return {
    stdout,
    stderr,
    ...(readerLog !== undefined && { readerLog }),
    ...(mcpConfig !== undefined && { mcpConfig }),
  };
}

function exists(path: string): boolean {
  try {
    statSync(nodeFsPath(path));
    return true;
  } catch {
    // Only a successful stat refuses; any stat error leaves the path free.
    return false;
  }
}

/**
 * Reserves `<name>.stdout`, `<name>.stderr` and the packet reader's
 * `<name>.reader.jsonl` and `<name>.mcp.json` for every selection in order,
 * which makes each a reader lane, and refuses to run over an existing
 * scorecard or failure record. The cards
 * are written after the run, so they are only checked here, never created.
 * On refusal every stream any selection holds is closed and only the files
 * this call created are removed, so a colliding file of an earlier run stays.
 */
export function openOutputs(
  output: string,
  selections: OutputSelection[],
): void {
  const created: string[] = [];
  const fail = (error: Error): never => {
    for (const selection of selections)
      for (const handle of [
        selection.stdout,
        selection.stderr,
        selection.readerLog,
        selection.mcpConfig,
      ])
        if (handle) closeReservation(handle);
    for (const path of created) removeReservation(path);
    throw error;
  };
  for (const selection of selections) {
    // The check order fixes which refusal a caller sees when several apply.
    const reserve = (suffix: string): OutputHandle => {
      try {
        const handle = createExclusive(join(output, selection.name + suffix));
        created.push(handle.path);
        return handle;
      } catch (error) {
        return fail(error as Error);
      }
    };
    selection.stdout = reserve(".stdout");
    selection.stderr = reserve(".stderr");
    selection.readerLog = reserve(".reader.jsonl");
    selection.mcpConfig = reserve(".mcp.json");

    const scorecard = join(output, `${selection.name}.scorecard.json`);
    // Use a stable file-exists diagnostic across platforms.
    if (exists(scorecard)) fail(new Error(`open ${scorecard}: file exists`));
    selection.scorecard = scorecard;

    const failure = join(output, `${selection.name}.failure.json`);
    if (exists(failure)) fail(new Error(`open ${failure}: file exists`));
  }
}

/**
 * Reserves per-chunk raw streams for a single lane inside `chunkDir`. Only
 * reserves `<lane>.reader.jsonl` and `<lane>.mcp.json` when `withReader` is
 * true, matching the parent lane's reader configuration.
 */
export function openChunkOutputs(
  chunkDir: string,
  lane: string,
  withReader: boolean,
): {
  stdout: OutputHandle;
  stderr: OutputHandle;
  readerLog?: OutputHandle;
  mcpConfig?: OutputHandle;
  scorecard: string;
} {
  const created: string[] = [];
  const handles: OutputHandle[] = [];
  const fail = (error: Error): never => {
    for (const handle of handles) closeReservation(handle);
    for (const path of created) removeReservation(path);
    throw error;
  };
  const reserve = (suffix: string): OutputHandle => {
    try {
      const handle = createExclusive(join(chunkDir, lane + suffix));
      created.push(handle.path);
      handles.push(handle);
      return handle;
    } catch (error) {
      return fail(error as Error);
    }
  };
  const stdout = reserve(".stdout");
  const stderr = reserve(".stderr");
  const readerLog = withReader ? reserve(".reader.jsonl") : undefined;
  const mcpConfig = withReader ? reserve(".mcp.json") : undefined;
  const scorecard = join(chunkDir, `${lane}.scorecard.json`);
  if (exists(scorecard)) fail(new Error(`open ${scorecard}: file exists`));
  const failure = join(chunkDir, `${lane}.failure.json`);
  if (exists(failure)) fail(new Error(`open ${failure}: file exists`));
  return {
    stdout,
    stderr,
    ...(readerLog !== undefined && { readerLog }),
    ...(mcpConfig !== undefined && { mcpConfig }),
    scorecard,
  };
}

/**
 * Resolves the packet path a provider runs in. A relative `--packet` names a
 * different directory than the child's working directory, so the absolute
 * form is used; when the working directory cannot be read the raw value is
 * kept rather than inventing a path.
 */
export function packetDir(packet: string): string {
  try {
    return resolve(process.cwd(), packet);
  } catch {
    return packet;
  }
}

/**
 * Stores a failed attempt's provider, requested model, duration and
 * diagnostic beside its stdout file. The record is created exclusively so an
 * earlier attempt's evidence is never replaced.
 */
export function writeFailure(
  selection: OutputSelection,
  durationMs: number,
  diagnostic: Error,
): void {
  if (!selection.stdout)
    throw new Error(`publish launch failure: ${selection.name} has no stdout`);
  const recordFields: (readonly [string, unknown])[] = [
    ["provider", selection.name],
    ["requested_model", selection.model],
  ];
  if (selection.graderProvider)
    recordFields.push(["grader_provider", selection.graderProvider]);
  if (
    selection.graderModel !== undefined &&
    selection.graderModel !== "" &&
    selection.graderModel !== selection.model
  )
    recordFields.push(["grader_model", selection.graderModel]);
  if (selection.effort !== undefined)
    recordFields.push(["effort", selection.effort]);
  if (
    selection.graderEffort !== undefined &&
    selection.graderEffort !== selection.effort
  )
    recordFields.push(["grader_effort", selection.graderEffort]);
  recordFields.push(
    ["duration_ms", int64(BigInt(Math.trunc(durationMs)))],
    ["diagnostic", diagnostic.message],
  );
  const data = indentJson(marshal(fields(recordFields)));
  const path = join(
    dirname(selection.stdout.path),
    `${selection.name}.failure.json`,
  );
  const publishError = (cause: Error): Error =>
    new Error(`publish launch failure ${path}: ${cause.message}`, { cause });
  let fd: number;
  try {
    fd = createExclusive(path).fd;
  } catch (error) {
    throw publishError(error as Error);
  }
  const errors: Error[] = [];
  try {
    const bytes = Buffer.from(`${data}\n`, "utf8");
    for (let offset = 0; offset < bytes.length;)
      offset += writeSync(fd, bytes, offset, bytes.length - offset);
  } catch (error) {
    errors.push(fromNodeError("write", path, error as NodeJS.ErrnoException));
  }
  try {
    closeSync(fd);
  } catch (error) {
    errors.push(fromNodeError("close", path, error as NodeJS.ErrnoException));
  }
  if (errors.length === 1) throw publishError(errors[0]!);
  if (errors.length > 1)
    throw publishError(
      new AggregateError(errors, errors.map((e) => e.message).join("\n")),
    );
}

const defaultTimeout = 15n * 60n * 1_000_000_000n;

/**
 * Returns the standalone provider budget in nanoseconds. An absent flag means
 * 15 minutes whatever its text; an explicit budget must parse and be positive.
 * Nanosecond precision keeps a `1ns` budget from truncating to "no deadline".
 */
export function standaloneTimeout(flag: {
  value: string;
  wasSet: boolean;
}): bigint {
  if (!flag.wasSet) return defaultTimeout;
  let duration = 0n;
  try {
    duration = parseDuration(flag.value);
  } catch {
    // An unparsable budget gets the same refusal as a non-positive one.
  }
  if (duration <= 0n) throw new Error("--timeout must be a positive duration");
  return duration;
}
