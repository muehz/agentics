import { lstatSync } from "node:fs";
import { message } from "../platform/error-message.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import {
  windowsLstat,
  WindowsLstatCapabilityError,
} from "../platform/windows-lstat.ts";
import { mkdirAll } from "../storage/directories.ts";
import { openRoot } from "../storage/root.ts";
import { WindowsMkdirCapabilityError } from "../storage/windows-mkdir.ts";
import { preflightQueueAssets } from "./assets.ts";
import { openQueueLog } from "./attempts.ts";
import { createQueueSink } from "./events.ts";
import { execute } from "./execute.ts";
import { lockQueueRoot } from "./lock.ts";
import {
  queueLogFile,
  Status,
  type Dependencies,
  type Entry,
  type Options,
  type QueueLog,
  type Result,
} from "./types.ts";

/** An open queue log that the run owns and closes. */
export type QueueLogHandle = QueueLog & {
  /** Throws an error already labelled `close <path>: <reason>`, as the real log handle does. */
  close(): void;
};

/** Replaces collaborators a test cannot reach through the filesystem. */
export interface RunSeams {
  openLog?: (root: string) => QueueLogHandle;
}

const refuse = (status: Status, text: string): Result => ({
  status,
  error: new Error(text),
});

// Only an lstat that succeeds and reports a symlink refuses the root; any other
// error is left for the directory creation to report. A junction is not a
// symbolic link in the native Windows query.
function isSymlink(root: string): boolean {
  try {
    return process.platform === "win32"
      ? windowsLstat(root).isSymbolicLink()
      : lstatSync(nodeFsPath(root)).isSymbolicLink();
  } catch (error) {
    if (error instanceof WindowsLstatCapabilityError) throw error;
    return false;
  }
}

/**
 * Claims the queue root and runs the entries under it. The root is created
 * private, locked for the run, and released on every exit, so a refusal, a
 * failure to log, and a throw from below all leave no lock behind. A refusal
 * resolves with its status and error; only a failure beneath the run rejects.
 */
export async function run(
  signal: AbortSignal,
  entries: readonly Entry[],
  options: Options,
  deps: Dependencies,
  seams: RunSeams = {},
): Promise<Result> {
  const { root } = options;
  try {
    preflightQueueAssets(entries);
  } catch (error) {
    return refuse(Status.InvalidEntries, message(error));
  }
  if (isSymlink(root))
    return refuse(
      Status.RootRejected,
      `queue root must not be a symlink: ${root}`,
    );
  try {
    await mkdirAll(root, 0o700);
  } catch (error) {
    if (
      error instanceof WindowsMkdirCapabilityError ||
      error instanceof WindowsLstatCapabilityError
    )
      throw error;
    return refuse(Status.RootRejected, `create queue root: ${message(error)}`);
  }
  let directory;
  try {
    directory = await openRoot(root);
  } catch (error) {
    return refuse(Status.RootRejected, `open queue root: ${message(error)}`);
  }
  try {
    let unlock;
    try {
      unlock = await lockQueueRoot(root);
    } catch (error) {
      return refuse(Status.RootRejected, message(error));
    }
    try {
      return await runLocked(signal, entries, options, deps, seams);
    } finally {
      await unlock();
    }
  } finally {
    await directory.close().catch(() => undefined);
  }
}

async function runLocked(
  signal: AbortSignal,
  entries: readonly Entry[],
  options: Options,
  deps: Dependencies,
  seams: RunSeams,
): Promise<Result> {
  const { root } = options;
  let log: QueueLogHandle;
  try {
    log = (seams.openLog ?? openQueueLog)(root);
  } catch (error) {
    return refuse(
      Status.RootRejected,
      `open ${queueLogFile}: ${message(error)}`,
    );
  }
  const sink = createQueueSink({
    log,
    ...(deps.observe !== undefined ? { observe: deps.observe } : {}),
  });
  // A close failure is reported and, once the entries have run, downgrades a
  // complete queue because the log may have lost its last bytes. The close also
  // runs when execute throws, so the descriptor is never leaked.
  const closeLog = (): boolean => {
    try {
      log.close();
      return false;
    } catch (cause) {
      // The handle labels its own failure with the operation and path.
      sink.warn(`close ${queueLogFile}: ${message(cause)}`);
      return true;
    }
  };
  let status: Status;
  try {
    status = await execute(
      signal,
      {
        root,
        jobs: options.jobs,
        retries: options.retries,
        probeFirst: options.probe,
        deps,
        sink,
      },
      entries,
    );
  } catch (error) {
    closeLog();
    throw error;
  }
  if (closeLog() && status === Status.Complete) status = Status.Incomplete;
  return { status, error: null };
}
