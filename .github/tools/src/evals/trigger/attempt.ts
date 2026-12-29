import { isUtf8 } from "node:buffer";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Provider } from "../cycle/config.ts";
import { fromNodeError, FilesystemError } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { fields, marshal } from "../encoding/json-write.ts";
import { decodeValues } from "../evidence/json-stream.ts";
import { readOutput, runProvider } from "../provider/index.ts";
import type { Lane, ProviderResult } from "../provider/types.ts";
import {
  preparePrivateInvocation,
  removePromptFile,
  type PrivateInvocation,
} from "../run/private-invocation.ts";
import type { SelectionRequest, Transport } from "../run/run.ts";
import { mkdirAll } from "../storage/directories.ts";
import { parseSelection } from "./preflight.ts";
import { rosterEntryFields, type RosterEntry } from "./roster.ts";

/** One routing query and where its evidence goes. */
export interface AttemptRequest {
  roster: RosterEntry[];
  query: string;
  provider: Provider;
  /** The attempt's own budget in nanoseconds. It must be positive. */
  timeout: bigint;
  /** The attempt directory; it must not exist yet. */
  evidenceDir: string;
}

/** The skill an attempt selected and where its raw streams were kept. */
export interface AttemptResult {
  selection: string;
  stdoutPath: string;
  stderrPath: string;
}

/**
 * One routing attempt. It rejects with the provider's own error text when the
 * attempt fails, and then holds no result: the evidence stays at
 * `<evidenceDir>/stdout.txt` and `<evidenceDir>/stderr.txt`.
 */
export type AttemptFunc = (
  signal: AbortSignal,
  request: AttemptRequest,
) => Promise<AttemptResult>;

/** Replaceable collaborators; production callers omit them. */
export interface AttemptDependencies {
  transport?: Transport;
}

const promptInstructions =
  "Select the single best matching skill for this request. Return exactly its name, or NONE if no skill applies. Return no explanation or other text.";
const claudeInstructions =
  "Select the single best matching skill for this request. Set selection to its exact roster name, or NONE if no skill applies.";
const directoryMode = 0o700;

function selectionSchema(roster: readonly RosterEntry[]): string {
  return JSON.stringify({
    type: "object",
    properties: {
      selection: {
        type: "string",
        enum: [...roster.map(({ name }) => name), "NONE"],
      },
    },
    required: ["selection"],
    additionalProperties: false,
  });
}

function selectionBytes(final: Uint8Array): Buffer {
  if (!isUtf8(final)) throw new Error("invalid UTF-8 in selection object");
  // Preserve duplicate keys so an ambiguous response cannot silently pick the last value.
  const [document] = decodeValues(Buffer.from(final).toString("utf8"));
  const members = document?.members;
  const field = members?.[0];
  if (
    members?.length !== 1 ||
    field?.[0] !== "selection" ||
    typeof field[1].value !== "string"
  )
    throw new Error("expected exactly one selection string");
  return Buffer.from(field[1].value);
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

// Preserve a single error and join multiple messages one per line.
function joinErrors(errors: readonly Error[]): Error {
  if (errors.length === 1) return errors[0]!;
  return new AggregateError(errors, errors.map((e) => e.message).join("\n"));
}

function makeDirectory(path: string): void {
  try {
    mkdirSync(nodeFsPath(path), { mode: directoryMode });
  } catch (cause) {
    throw fromNodeError("mkdir", path, cause as NodeJS.ErrnoException);
  }
}

// The prompt uses JSON with no trailing newline, declared field order,
// and HTML escaping. A plain object would be
// written with sorted keys.
function promptBytes(
  roster: readonly RosterEntry[],
  query: string,
  instructions: string,
): Buffer {
  return Buffer.from(
    marshal(
      fields([
        ["roster", roster.map(rosterEntryFields)],
        ["query", query],
        ["instructions", instructions],
      ]),
    ),
    "utf8",
  );
}

/**
 * What `runAttempt` throws after a failed preparation; exported for its test
 * only. The prompt is removed only when the prompt step failed, that is, when
 * the first error is not the `FilesystemError` of `work` or a stream path; an early
 * step's error is returned as the owner threw it. Otherwise the errors are
 * flattened into one list with the removal error last.
 */
export function attemptPreparationError(
  cause: unknown,
  paths: {
    work: string;
    stdoutPath: string;
    stderrPath: string;
    promptFile: string;
  },
): Error {
  const errors =
    cause instanceof AggregateError
      ? [...(cause.errors as Error[])]
      : [asError(cause)];
  const first = errors[0];
  if (
    first instanceof FilesystemError &&
    (first.path === paths.work ||
      first.path === paths.stdoutPath ||
      first.path === paths.stderrPath)
  )
    return cause as Error;
  removePromptFile(paths.promptFile, errors);
  return joinErrors(errors);
}

/**
 * Stages and runs one routing request and returns the selected skill name or
 * `NONE`. `selection` carries the provider members the caller chose (the
 * output of `request` in `run/run.ts`); the lane and model are overwritten
 * from `request.provider`. The provider runs in an empty `<evidenceDir>/work`
 * directory and reads the prompt on stdin, never in argv.
 *
 * Creates the evidence path in order: missing parents at mode 0700, the
 * evidence directory exclusively, then `work` and the
 * two stream files. A failure rejects with the provider's error text
 * unlabelled. Callers guarantee a non-empty roster and a positive timeout
 * (trigger preflight and the standalone timeout flag refuse anything else): a
 * zero budget would omit the provider deadline, and an empty roster would
 * be written as `[]`.
 */
export async function runAttempt(
  signal: AbortSignal,
  request: AttemptRequest,
  selection: SelectionRequest,
  deps: AttemptDependencies = {},
): Promise<AttemptResult> {
  const dir = request.evidenceDir;
  const stdoutPath = join(dir, "stdout.txt");
  const stderrPath = join(dir, "stderr.txt");
  await mkdirAll(dirname(dir), directoryMode);
  makeDirectory(dir);
  // The owner's fixed workspace name; its layout has no `workName`, so keep this in step with it.
  const work = join(dir, "work");
  const promptFile = join(dir, "prompt.json");
  const claude = request.provider.name === "claude";
  const jsonSchema = claude
    ? selectionSchema(request.roster)
    : selection.jsonSchema;

  // The provider reads its prompt from a file. It sits beside the streams, not
  // in the packet the provider is staged from, and is removed before return.
  let prepared: PrivateInvocation;
  try {
    prepared = preparePrivateInvocation({
      dir,
      stdoutName: "stdout.txt",
      stderrName: "stderr.txt",
      promptName: "prompt.json",
      prompt: promptBytes(
        request.roster,
        request.query,
        claude ? claudeInstructions : promptInstructions,
      ),
    });
  } catch (cause) {
    throw attemptPreparationError(cause, {
      work,
      stdoutPath,
      stderrPath,
      promptFile,
    });
  }
  const { stdout, stderr } = prepared;

  // The provider run owns both streams from here and closes them.
  let ran: ProviderResult | undefined;
  const errors: Error[] = [];
  try {
    ran = await (deps.transport ?? runProvider)({
      ...selection,
      ...(jsonSchema !== undefined && { jsonSchema }),
      lane: request.provider.name as Lane,
      model: request.provider.model,
      packetDir: work,
      promptFile,
      timeoutMs: Number(request.timeout) / 1e6,
      signal,
      stdout,
      stderr,
    });
  } catch (cause) {
    errors.push(asError(cause));
  }
  if (ran) errors.push(...ran.errors);
  removePromptFile(promptFile, errors);
  if (errors.length > 0) throw joinErrors(errors);

  const { final } = await readOutput({
    lane: request.provider.name,
    stdoutPath,
    ...(jsonSchema !== undefined && { jsonSchema }),
    claudeSingleDocument: true,
  });
  return {
    selection: parseSelection(
      claude ? selectionBytes(final) : final,
      request.roster,
    ),
    stdoutPath,
    stderrPath,
  };
}
