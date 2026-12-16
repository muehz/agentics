import { randomBytes } from "node:crypto";
import { lstat, open, readFile, rm, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { message } from "../platform/error-message.ts";
import { fromNodeError } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { fields, trimSpace } from "../encoding/text.ts";

const queueLockFile = "queue.lock";

/** Writes the lock content through an open handle; tests inject a failing one. */
export type LockWriter = (
  file: FileHandle,
  content: Uint8Array,
) => Promise<void>;

/** Releases the lock. It never rejects: read and remove failures are ignored. */
export type QueueUnlock = () => Promise<void>;

const defaultWriter: LockWriter = (file, content) => file.writeFile(content);

// Join present error messages with a newline.
function joinErrors(...values: unknown[]): unknown {
  const errors = values.filter((value) => value != null);
  if (errors.length <= 1) return errors[0];
  return new AggregateError(errors, errors.map(message).join("\n"));
}

function notLockFile(file: string): Error {
  return new Error(
    `${file} is not a lock file; queue will not use this root until it is moved aside`,
  );
}

// An entry that exists but is not a regular file is never a lock. The file
// type decides, not the error code, and the check runs before the create
// because Windows follows a dangling symlink on an exclusive create. An lstat
// failure is ignored.
async function isOtherEntry(fullPath: string): Promise<boolean> {
  try {
    return !(await lstat(nodeFsPath(fullPath))).isFile();
  } catch {
    return false;
  }
}

async function lockedError(fullPath: string): Promise<Error> {
  let pid = "unknown";
  try {
    const text = (await readFile(nodeFsPath(fullPath))).toString("utf8");
    if (trimSpace(text) !== "") pid = fields(text)[0]!;
  } catch {
    // An unreadable lock still blocks; only the pid is unknown.
  }
  return new Error(
    `queue root is locked by pid ${pid}: ${fullPath}; remove the file if that process is gone`,
  );
}

/**
 * Takes the exclusive queue lock in root by creating queue.lock with mode 0600
 * and the content `<pid> <32 hex>\n`. A lock is never reclaimed, even from a
 * pid that no longer exists. The returned unlock removes the file only while
 * its content is still what this call wrote.
 */
export async function lockQueueRoot(
  root: string,
  write: LockWriter = defaultWriter,
): Promise<QueueUnlock> {
  const fullPath = path.join(root, queueLockFile);
  if (await isOtherEntry(fullPath)) throw notLockFile(fullPath);
  const content = Buffer.from(
    `${process.pid} ${randomBytes(16).toString("hex")}\n`,
  );
  let handle: FileHandle;
  try {
    handle = await open(nodeFsPath(fullPath), "wx", 0o600);
  } catch (cause) {
    if (await isOtherEntry(fullPath)) throw notLockFile(fullPath);
    const code = (cause as NodeJS.ErrnoException).code;
    if (code === "EEXIST") throw await lockedError(fullPath);
    const detail = fromNodeError(
      "openat",
      queueLockFile,
      cause as NodeJS.ErrnoException,
      process.platform,
      fullPath,
    ).message;
    throw new Error(`create ${fullPath}: ${detail}`, { cause });
  }
  let writeFailure: unknown;
  try {
    await write(handle, content);
  } catch (error) {
    writeFailure = error;
  }
  let closeFailure: unknown;
  try {
    await handle.close();
  } catch (error) {
    closeFailure = error;
  }
  const failure = joinErrors(writeFailure, closeFailure);
  if (failure !== undefined) {
    await rm(nodeFsPath(fullPath), { force: true }).catch(() => undefined);
    throw new Error(`write ${fullPath}: ${message(failure)}`, {
      cause: failure,
    });
  }
  return async () => {
    try {
      const current = await readFile(nodeFsPath(fullPath));
      if (!current.equals(content)) return;
      await rm(nodeFsPath(fullPath), { force: true });
    } catch {
      // Unlock treats read and removal failures as best-effort.
    }
  };
}
