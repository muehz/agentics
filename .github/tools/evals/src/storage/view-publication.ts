import path from "node:path";
import { fromNodeError, isNotExist } from "../platform/fs-error.ts";
import {
  candidateName,
  joinErrors,
  runStagedPublication,
  type StagedSteps,
  type WriteResult,
} from "./staged-publication.ts";
import * as rootedPosix from "./view-rooted-posix.ts";
import * as rootedWindows from "./view-rooted-windows.ts";

type MaybePromise<T> = T | Promise<T>;

const directory = Symbol("viewer directory operations");
const candidateFile = Symbol("viewer candidate operations");

/** The output directory a viewer is published into. */
export interface ViewRoot {
  readonly dir: string;
  readonly [directory]: {
    create(name: string): ViewCandidateFile;
    link(candidate: string, finalName: string): void | ViewLinkResult;
    remove(name: string): void;
    close(): void;
  };
}

/** A candidate file opened for writing. */
export interface ViewCandidateFile {
  /** The name included in write and close diagnostics. */
  readonly displayName: string;
  readonly [candidateFile]: {
    write(data: Uint8Array): number;
    close(): void;
  };
}

export type ViewWriteResult = WriteResult;

interface ViewLinkResult {
  cleanupError: Error;
}

interface RootedOperations<Resource extends { path: string }> {
  openRootDir(dir: string): Resource;
  createCandidate(root: Resource, name: string): Resource;
  writeAll(file: Resource, data: Uint8Array): number;
  closeFile(file: Resource): void;
  linkCandidate(
    root: Resource,
    candidate: string,
    finalName: string,
  ): void | ViewLinkResult;
  removeAt(root: Resource, name: string): void;
  closeRoot(root: Resource): void;
}

/**
 * Filesystem operations of viewer publication. Names are relative to the
 * output directory. Each operation supplies its own diagnostic, including
 * failures thrown by injected implementations.
 */
export interface ViewPublicationDeps {
  openRoot(dir: string): MaybePromise<ViewRoot>;
  candidate(finalName: string): MaybePromise<string>;
  create(root: ViewRoot, name: string): MaybePromise<ViewCandidateFile>;
  write(
    file: ViewCandidateFile,
    data: Uint8Array,
  ): MaybePromise<ViewWriteResult>;
  closeFile(file: ViewCandidateFile): MaybePromise<void>;
  link(
    root: ViewRoot,
    candidate: string,
    finalName: string,
  ): MaybePromise<void | ViewLinkResult>;
  remove(root: ViewRoot, name: string): MaybePromise<void>;
  closeRoot(root: ViewRoot): MaybePromise<void>;
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const wrap = (prefix: string, cause: unknown) =>
  new Error(`${prefix}: ${message(cause)}`, { cause });

async function failure(action: () => MaybePromise<unknown>): Promise<unknown> {
  try {
    await action();
    return undefined;
  } catch (error) {
    return error;
  }
}

function missing(
  error: unknown,
  ancestors: ReadonlySet<Error> = new Set(),
): boolean {
  const seen = new Set(ancestors);
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (seen.has(cause)) return false;
    seen.add(cause);
    if (cause instanceof AggregateError) {
      // One missing operation must not suppress another handle's close failure.
      return (
        cause.errors.length > 0 &&
        cause.errors.every((entry) => missing(entry, seen)) &&
        (cause.cause == null || missing(cause.cause, seen))
      );
    }
  }
  return (
    isNotExist(error) ||
    (error instanceof Error &&
      (error as NodeJS.ErrnoException).code === "ENOENT")
  );
}

function display(root: ViewRoot, name: string): string {
  return root.dir + (/[\\/]$/.test(root.dir) ? "" : path.sep) + name;
}

function openDirectory<Resource extends { path: string }>(
  native: RootedOperations<Resource>,
  dir: string,
): ViewRoot {
  const root = native.openRootDir(dir);
  return {
    dir,
    [directory]: {
      create(name) {
        const file = native.createCandidate(root, name);
        return {
          displayName: file.path,
          [candidateFile]: {
            write: (data) => native.writeAll(file, data),
            close: () => native.closeFile(file),
          },
        };
      },
      link: (candidate, finalName) =>
        native.linkCandidate(root, candidate, finalName),
      remove: (name) => native.removeAt(root, name),
      close: () => native.closeRoot(root),
    },
  };
}

function operationError(
  op: string,
  name: string,
  cause: unknown,
  lookupPath = name,
): Error {
  if (
    cause instanceof rootedPosix.RootedPublicationCapabilityError ||
    cause instanceof rootedWindows.RootedPublicationCapabilityError
  )
    return cause;
  if (cause instanceof AggregateError) {
    // The native bindings join the failed operation with handle-close errors.
    const [primary, ...cleanup] = cause.errors as NodeJS.ErrnoException[];
    const errors = [
      fromNodeError(op, name, primary!, process.platform, lookupPath),
      ...cleanup.map((error) =>
        fromNodeError("close", error.path ?? lookupPath, error),
      ),
    ];
    return new AggregateError(errors, errors.map(message).join("\n"), {
      cause,
    });
  }
  return fromNodeError(
    op,
    name,
    cause as NodeJS.ErrnoException,
    process.platform,
    lookupPath,
  );
}

/** The production operations. */
export const defaultViewPublicationDeps: ViewPublicationDeps = {
  openRoot(dir) {
    try {
      if (process.platform === "win32")
        return openDirectory(rootedWindows, dir);
      if (process.platform === "linux" || process.platform === "darwin")
        return openDirectory(rootedPosix, dir);
      throw new rootedPosix.RootedPublicationCapabilityError(
        `unsupported ${process.platform}`,
      );
    } catch (cause) {
      throw operationError("open", dir, cause);
    }
  },
  candidate: candidateName,
  create(root, name) {
    try {
      return root[directory].create(name);
    } catch (cause) {
      throw operationError("openat", name, cause, display(root, name));
    }
  },
  write(file, data) {
    try {
      return { bytesWritten: file[candidateFile].write(data) };
    } catch (cause) {
      return {
        bytesWritten: 0,
        error: operationError("write", file.displayName, cause),
      };
    }
  },
  closeFile(file) {
    try {
      file[candidateFile].close();
    } catch (cause) {
      throw operationError("close", file.displayName, cause);
    }
  },
  link(root, candidate, finalName) {
    let result: void | ViewLinkResult;
    try {
      result = root[directory].link(candidate, finalName);
    } catch (cause) {
      throw operationError(
        "linkat",
        `${candidate} ${finalName}`,
        cause,
        display(root, finalName),
      );
    }
    if (result)
      return {
        cleanupError: operationError(
          "close",
          display(root, candidate),
          result.cleanupError,
        ),
      };
  },
  remove(root, name) {
    try {
      root[directory].remove(name);
    } catch (cause) {
      throw operationError("removeat", name, cause, display(root, name));
    }
  },
  closeRoot(root) {
    try {
      root[directory].close();
    } catch (cause) {
      throw operationError("close", root.dir, cause);
    }
  },
};

interface Progress {
  published: boolean;
}

/**
 * Creates a viewer without replacing an existing destination: the body goes to
 * a candidate opened exclusively with owner-only permissions, the candidate is
 * hard-linked to the final name, and the candidate is always removed. A link
 * onto an existing name fails, so a concurrent or earlier file is never
 * overwritten.
 *
 * The opened directory stays pinned through publication and cleanup, even
 * when the caller's original path is renamed or replaced.
 */
export async function publishViewFile(
  output: string,
  body: Uint8Array,
  overrides: Partial<ViewPublicationDeps> = {},
): Promise<void> {
  const deps = { ...defaultViewPublicationDeps, ...overrides };
  const root = await deps.openRoot(path.dirname(output));
  const progress: Progress = { published: false };
  let error: unknown;
  try {
    await publishOpened(root, path.basename(output), body, deps, progress);
  } catch (cause) {
    error = cause;
  }
  error = joinErrors(error, await failure(() => deps.closeRoot(root)));
  if (progress.published && error != null)
    error = wrap("viewer published successfully; cleanup failed", error);
  if (error != null) throw error;
}

async function publishOpened(
  root: ViewRoot,
  finalName: string,
  body: Uint8Array,
  deps: ViewPublicationDeps,
  progress: Progress,
): Promise<void> {
  const candidate = await deps.candidate(finalName);
  const file = await deps.create(root, candidate);
  const steps: StagedSteps = {
    write: () => deps.write(file, body),
    async close() {
      const error = await failure(() => deps.closeFile(file));
      if (error != null) throw error;
    },
    commit: () => deps.link(root, candidate, finalName),
    remove: () => deps.remove(root, candidate),
  };
  const outcome = await runStagedPublication(() => body.byteLength, steps, {
    removeAfterCommit: true,
    removeAfterCommitFailure: true,
  });
  progress.published = outcome.committed;
  let error = outcome.commitCleanup;
  if (outcome.failed) {
    const { step, error: cause } = outcome.failed;
    const prefix =
      step === "commit" ? "publish viewer" : `${step} viewer candidate`;
    let primary = cause;
    if (step !== "inspect") {
      try {
        primary = wrap(prefix, cause);
      } catch (formatError) {
        primary = formatError;
      }
    }
    error = joinErrors(primary, outcome.lateClose);
  }
  const removeError = outcome.remove;
  if (removeError != null && !missing(removeError))
    error = joinErrors(
      error,
      wrap(`remove viewer candidate ${candidate}`, removeError),
    );
  if (error != null) throw error;
}
