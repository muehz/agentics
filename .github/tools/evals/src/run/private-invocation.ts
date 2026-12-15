import { closeSync, mkdirSync, openSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fromNodeError } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import type { OutputHandle } from "./outputs.ts";

/** Where one private provider invocation keeps its files and what it reads. */
export interface PrivateInvocationLayout {
  /** The existing directory that receives `work` and the three files. */
  dir: string;
  stdoutName: string;
  stderrName: string;
  promptName: string;
  /** The exact bytes the provider reads from the prompt file. */
  prompt: string | Uint8Array;
}

/** The prepared invocation: an empty workspace, two open streams, the prompt. */
export interface PrivateInvocation {
  work: string;
  promptFile: string;
  stdout: OutputHandle;
  stderr: OutputHandle;
}

const directoryMode = 0o700;
const fileMode = 0o600;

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

function createExclusive(path: string): OutputHandle {
  try {
    return { path, fd: openSync(nodeFsPath(path), "wx", fileMode) };
  } catch (cause) {
    throw fromNodeError("open", path, cause as NodeJS.ErrnoException);
  }
}

function closeHandle(handle: OutputHandle, errors: Error[]): void {
  try {
    closeSync(handle.fd);
  } catch (cause) {
    errors.push(
      fromNodeError("close", handle.path, cause as NodeJS.ErrnoException),
    );
  }
}

/**
 * Creates `<dir>/work` at 0700, then the stdout, stderr and prompt files
 * exclusively at 0600, in that order, and writes the prompt. The prompt handle
 * is closed before return; the two streams are returned open for the provider
 * run to own. A failure closes what was opened and throws: one error is thrown
 * as itself, several are joined one per line (the preparation error, then the
 * stdout close, then the stderr close). The first error is always the failing
 * step's own error: a `FilesystemError` naming `work`, the stdout path or the stderr
 * path for the first three steps, and the prompt step's own open, write or
 * close error (a raw Node error when the prompt handle fails to close) for the
 * prompt step. A prompt file that already exists is never removed here; the
 * caller keeps its own cleanup.
 */
export function preparePrivateInvocation(
  layout: PrivateInvocationLayout,
): PrivateInvocation {
  const work = join(layout.dir, "work");
  makeDirectory(work);
  const stdout = createExclusive(join(layout.dir, layout.stdoutName));
  let stderr: OutputHandle;
  try {
    stderr = createExclusive(join(layout.dir, layout.stderrName));
  } catch (cause) {
    const errors = [asError(cause)];
    closeHandle(stdout, errors);
    throw joinErrors(errors);
  }

  const promptFile = join(layout.dir, layout.promptName);
  try {
    const handle = createExclusive(promptFile);
    try {
      writeFileSync(handle.fd, layout.prompt);
    } catch (cause) {
      throw fromNodeError("write", promptFile, cause as NodeJS.ErrnoException);
    } finally {
      closeSync(handle.fd);
    }
  } catch (cause) {
    const errors = [asError(cause)];
    closeHandle(stdout, errors);
    closeHandle(stderr, errors);
    throw joinErrors(errors);
  }
  return { work, promptFile, stdout, stderr };
}

/** Removes a prompt file, pushing a `remove <path>: ...` error when it fails. */
export function removePromptFile(path: string, errors: Error[]): void {
  try {
    rmSync(nodeFsPath(path), { force: true });
  } catch (cause) {
    errors.push(fromNodeError("remove", path, cause as NodeJS.ErrnoException));
  }
}
