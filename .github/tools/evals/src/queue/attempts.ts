import {
  closeSync,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import type { Writer } from "../cli/io.ts";
import { fromNodeError, FilesystemError } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";

const directoryMode = 0o700;
const fileMode = 0o600;
const attemptName = /^attempt-([1-9][0-9]*)(\.stdout|\.stderr)?$/;
const maxInt64 = 9223372036854775807n;
const logName = "queue.jsonl";

/** One attempt's output file: a synchronous writer over an exclusively created descriptor. */
export interface AttemptStream extends Writer {
  readonly fd: number;
  write(chunk: string | Uint8Array): void;
  close(): void;
}

/** The two output files of one attempt. */
export interface AttemptStreams {
  stdout: AttemptStream;
  stderr: AttemptStream;
}

/** The queue log: an append descriptor that satisfies the sink's synchronous writer. */
export interface QueueLogFile {
  readonly fd: number;
  write(data: string | Uint8Array): void;
  close(): void;
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

// Preserve a single error and join multiple messages one per line.
function joinErrors(errors: readonly Error[]): Error {
  if (errors.length === 1) return errors[0]!;
  return new AggregateError(errors, errors.map((e) => e.message).join("\n"));
}

// Use the path the file was opened with in failed-operation diagnostics.
function fileError(op: string, path: string, error: unknown): Error {
  return fromNodeError(op, path, error as NodeJS.ErrnoException);
}

function writeAll(fd: number, path: string, chunk: string | Uint8Array): void {
  const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
  let offset = 0;
  try {
    while (offset < bytes.length)
      offset += writeSync(fd, bytes, offset, bytes.length - offset);
  } catch (error) {
    throw fileError("write", path, error);
  }
}

function closedFileError(path: string): Error {
  return new FilesystemError("write", path, "other", "file already closed");
}

function openStream(
  fd: number,
  path: string,
  close: (fd: number) => void,
): AttemptStream {
  let closed = false;
  return {
    fd,
    write(chunk) {
      if (closed) throw closedFileError(path);
      writeAll(fd, path, chunk);
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        close(fd);
      } catch (error) {
        throw fileError("close", path, error);
      }
    },
  };
}

/**
 * Wraps an attempt number to signed 64 bits. The attempt after
 * `attempt-9223372036854775807` is `attempt--9223372036854775808`.
 */
export function wrapAttemptNumber(value: bigint): bigint {
  return BigInt.asIntN(64, value);
}

/**
 * Returns the highest attempt number among a queue entry's attempt files and streams, or 0 when none exist. The
 * number uses `bigint` to preserve every int64 name exactly.
 */
export function latestAttempt(dir: string): bigint {
  let names: string[];
  try {
    names = readdirSync(nodeFsPath(dir));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return 0n;
    if (code === "ENOTDIR") {
      // Treat a file where a directory is expected as absent on Windows.
      if (process.platform === "win32") return 0n;
      throw new FilesystemError("open", dir, "other", "not a directory");
    }
    throw fromNodeError("open", dir, error as NodeJS.ErrnoException);
  }
  let latest = 0n;
  for (const name of names) {
    const match = attemptName.exec(name);
    if (match === null) continue;
    const number = BigInt(match[1]!);
    // Ignore attempt numbers outside int64 range.
    if (number > maxInt64) continue;
    if (number > latest) latest = number;
  }
  return latest;
}

/**
 * Creates the entry directory when missing and exclusively creates `<name>.stdout` and `<name>.stderr` in it,
 * refusing links and non-directory entry paths, including Windows junctions.
 */
export function openAttemptStreams(
  root: string,
  id: string,
  name: string,
  close: (fd: number) => void = closeSync,
): AttemptStreams {
  const entry = join(root, id);
  try {
    mkdirSync(nodeFsPath(entry), { mode: directoryMode });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST")
      throw fromNodeError(
        "mkdirat",
        id,
        error as NodeJS.ErrnoException,
        undefined,
        entry,
      );
  }
  let info;
  try {
    info = lstatSync(nodeFsPath(entry));
  } catch (error) {
    throw fromNodeError(
      "statat",
      id,
      error as NodeJS.ErrnoException,
      undefined,
      entry,
    );
  }
  if (info.isSymbolicLink())
    throw new Error(
      `entry directory ${id} is a symlink; queue will not follow it`,
    );
  if (!info.isDirectory())
    throw new Error(`entry directory ${id} is not a directory`);

  const create = (suffix: string): number => {
    const relative = join(id, name + suffix);
    try {
      return openSync(nodeFsPath(join(root, relative)), "wx", fileMode);
    } catch (error) {
      throw fromNodeError(
        "openat",
        relative,
        error as NodeJS.ErrnoException,
        undefined,
        join(root, relative),
      );
    }
  };
  const stdoutFd = create(".stdout");
  let stderrFd: number;
  try {
    stderrFd = create(".stderr");
  } catch (createError) {
    const errors = [asError(createError)];
    try {
      close(stdoutFd);
    } catch (closeError) {
      errors.push(
        fileError("close", join(root, id, name + ".stdout"), closeError),
      );
    }
    throw joinErrors(errors);
  }
  return {
    stdout: openStream(stdoutFd, join(root, id, name + ".stdout"), close),
    stderr: openStream(stderrFd, join(root, id, name + ".stderr"), close),
  };
}

/**
 * Opens `queue.jsonl` under the root for append, refusing a symlink and forcing mode 0600 on a resumed file.
 */
export function openQueueLog(
  root: string,
  chmod: (fd: number, mode: number) => void = fchmodSync,
): QueueLogFile {
  const file = join(root, logName);
  let isLink = false;
  try {
    isLink = lstatSync(nodeFsPath(file)).isSymbolicLink();
  } catch {
    // Let the open report the failure.
  }
  if (isLink)
    throw new Error(`${logName} is a symlink; queue will not follow it`);
  let fd: number;
  try {
    fd = openSync(nodeFsPath(file), "a", fileMode);
  } catch (error) {
    throw fromNodeError(
      "openat",
      logName,
      error as NodeJS.ErrnoException,
      undefined,
      file,
    );
  }
  try {
    chmod(fd, fileMode);
  } catch (chmodError) {
    const errors = [fileError("chmod", file, chmodError)];
    try {
      closeSync(fd);
    } catch (closeError) {
      errors.push(fileError("close", file, closeError));
    }
    throw joinErrors(errors);
  }
  let closed = false;
  return {
    fd,
    write(data) {
      if (closed) throw closedFileError(file);
      writeAll(fd, file, data);
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        closeSync(fd);
      } catch (error) {
        throw fileError("close", file, error);
      }
    },
  };
}
