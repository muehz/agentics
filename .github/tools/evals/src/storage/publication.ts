import { decodeByteString } from "../encoding/byte-string.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import fs, { type FileHandle } from "node:fs/promises";
import { constants, type BigIntStats } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { PosixRoot } from "./posix-root.ts";
import { sameFileIdentity } from "./root-identity.ts";
import {
  fromNodeError,
  FilesystemError,
  isNotExist,
} from "../platform/fs-error.ts";
import { createWindowsPathValidator } from "../repo/windows-path.ts";
import {
  createWindowsRootPathCleaner,
  WindowsRootPathError,
} from "./windows-root-path.ts";
import {
  windowsLink,
  windowsRename,
  WindowsPublicationError,
} from "./windows-publication.ts";

import {
  candidateName,
  joinErrors,
  runStagedPublication,
  type StagedSteps,
  type WriteResult,
} from "./staged-publication.ts";

type MaybePromise<T> = T | Promise<T>;
export type { WriteResult };
export interface PublicationDeps {
  candidate(finalName: string): MaybePromise<string>;
  openFile(name: string): Promise<FileHandle>;
  write(file: FileHandle, data: Uint8Array): MaybePromise<WriteResult>;
  closeFile(file: FileHandle): MaybePromise<void>;
  closeRoot(root: { close(): Promise<void> }): MaybePromise<void>;
  chmod(name: string, mode: number): MaybePromise<void>;
  rename(source: string, destination: string): MaybePromise<void>;
  remove(name: string): MaybePromise<void>;
}
export interface NoReplacePublicationDeps {
  createTemp(
    directory: string,
    pattern: string,
  ): Promise<{ file: FileHandle; name: string }>;
  write: PublicationDeps["write"];
  closeFile: PublicationDeps["closeFile"];
  link(source: string, destination: string): MaybePromise<void>;
  remove(name: string): MaybePromise<void>;
}

export interface PublicationReceipt {
  committed: true;
  cleanupError: Error | undefined;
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
async function writeCandidate(
  write: () => MaybePromise<WriteResult>,
  name: string,
  override: PublicationDeps["write"] | undefined,
): Promise<WriteResult> {
  if (override) return write();
  let written: WriteResult;
  try {
    written = await write();
  } catch (error) {
    written = { bytesWritten: 0, error };
  }
  return written.error == null
    ? written
    : {
        bytesWritten: written.bytesWritten,
        error: fsError("write", name, written.error),
      };
}

function fsError(
  op: string,
  name: string,
  cause: unknown,
  lookup = name,
): FilesystemError {
  if (
    cause instanceof WindowsPublicationError ||
    cause instanceof WindowsRootPathError
  )
    return new FilesystemError(
      op,
      name,
      [2, 3, 53].includes(cause.nativeCode)
        ? "not-exist"
        : cause.nativeCode === 5
          ? "permission"
          : "other",
      cause.message,
      { cause },
    );
  if (cause instanceof Error && "code" in cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    if (process.platform === "win32" && op === "openat" && code === "EEXIST")
      return fsError(
        op,
        name,
        new WindowsPublicationError(536870942, "file exists", { cause }),
      );
    if (process.platform === "win32" && code === "ENOTDIR")
      return fsError(
        op,
        name,
        new WindowsPublicationError(
          3,
          "The system cannot find the path specified.",
          { cause },
        ),
      );
    return fromNodeError(
      op,
      name,
      cause as NodeJS.ErrnoException,
      process.platform,
      lookup,
    );
  }
  return new FilesystemError(op, name, "other", message(cause), { cause });
}

const cleanWindows = createWindowsRootPathCleaner();
const validWindows = createWindowsPathValidator();
const changed = () => new Error("path changed during publication");
const escapes = () => new Error("path escapes from parent");
type Snapshot = {
  name: string;
  relative?: string;
  renameTarget?: boolean;
  entries: { name: string; info: BigIntStats; target?: string }[];
};

function parts(
  name: string,
  prefix: string[] = [],
  suffix: string[] = [],
): string[] {
  if (name === "") throw new Error("empty path");
  if (
    process.platform === "win32" ? /^[\\/]/.test(name) : path.isAbsolute(name)
  )
    throw escapes();
  if (name.includes("\0"))
    throw Object.assign(new Error("invalid argument"), { code: "EINVAL" });
  if (process.platform === "win32") {
    name = cleanWindows(name, prefix, suffix);
    if (
      path.isAbsolute(name) ||
      name === ".." ||
      name.startsWith("..\\") ||
      !validWindows(name.replaceAll("\\", "/"))
    )
      throw escapes();
  }
  return name
    .split(process.platform === "win32" ? /[\\/]+/ : /\/+/)
    .filter(Boolean);
}

// This is stable-tree containment, not kernel os.Root pinning. Every stage
// rechecks root/parent identities, but concurrent namespace changes can race
// those checks; a renamed or replaced root is refused rather than followed.
class PublicationRoot {
  readonly directory: string;
  readonly identity: BigIntStats;
  readonly posix?: PosixRoot;
  constructor(directory: string, identity: BigIntStats, handle?: FileHandle) {
    this.directory = directory;
    this.identity = identity;
    if (handle)
      this.posix = new PosixRoot(directory, handle, identity, changed);
  }
  async close(): Promise<void> {
    await this.posix?.close();
  }
  async withLocation<T>(
    snapshot: Snapshot,
    action: (name: string) => Promise<T>,
  ): Promise<T> {
    if (!this.posix) return action(snapshot.name);
    return this.posix.withPath(
      snapshot.relative!,
      snapshot.renameTarget ? "rename-target" : "parent",
      (location) => action(location.path),
    );
  }
  async resolve(name: string, renameTarget = false): Promise<Snapshot> {
    if (this.posix)
      return this.posix.withPath(
        name,
        renameTarget ? "rename-target" : "parent",
        async (location) => ({
          name: location.logicalPath,
          relative: name,
          renameTarget,
          entries: location.entries.map((entry) => ({
            name: entry.path,
            info: entry.info,
            ...(entry.target === undefined ? {} : { target: entry.target }),
          })),
        }),
      );
    const root = await fs.lstat(nodeFsPath(this.directory), { bigint: true });
    if (root.isSymbolicLink() || !sameFileIdentity(root, this.identity))
      throw changed();
    let pending = parts(name);
    const resolved: string[] = [];
    const entries: Snapshot["entries"] = [{ name: this.directory, info: root }];
    let links = 0;
    while (pending.length) {
      const part = pending.shift()!;
      if (part === ".") continue;
      if (part === "..") {
        if (!resolved.length) throw escapes();
        resolved.pop();
        continue;
      }
      // Rename and exclusive creation operate on the final entry itself.
      if (!pending.length) {
        resolved.push(part);
        break;
      }
      const next = path.join(this.directory, ...resolved, part);
      let info: BigIntStats;
      try {
        info = await fs.lstat(nodeFsPath(next), { bigint: true });
      } catch (cause) {
        if (
          process.platform === "win32" &&
          (cause as NodeJS.ErrnoException).code === "ENOENT"
        )
          throw new WindowsPublicationError(
            3,
            "The system cannot find the path specified.",
            { cause },
          );
        throw cause;
      }
      entries.push({ name: next, info });
      if (info.isSymbolicLink()) {
        if (++links > 8)
          throw Object.assign(new Error("too many levels of symbolic links"), {
            code: "ELOOP",
          });
        const target = decodeByteString(
          await fs.readlink(nodeFsPath(next), { encoding: "buffer" }),
        );
        entries.at(-1)!.target = target;
        if (process.platform === "win32") {
          pending = parts(target, resolved, pending);
          resolved.length = 0;
        } else pending = [...parts(target), ...pending];
      } else {
        if (!info.isDirectory())
          throw Object.assign(new Error("not a directory"), {
            code: "ENOTDIR",
          });
        resolved.push(part);
      }
    }
    let result = path.join(this.directory, ...resolved);
    // POSIX rename preserves the terminal-directory requirement. Windows
    // Root.Rename intentionally ignores a terminal separator on its destination.
    if (process.platform !== "win32" && name.endsWith("/")) result += "/";
    const snapshot = { name: result, entries };
    await this.check(snapshot);
    return snapshot;
  }
  async check(snapshot: Snapshot): Promise<void> {
    for (const entry of snapshot.entries) {
      if (this.posix) {
        await this.posix.withPath(
          path.relative(this.directory, entry.name) || ".",
          "lstat",
          async (location) => {
            if (!sameFileIdentity(location.info, entry.info)) throw changed();
            if (
              entry.target !== undefined &&
              decodeByteString(
                await fs.readlink(nodeFsPath(location.path), {
                  encoding: "buffer",
                }),
              ) !== entry.target
            )
              throw changed();
          },
        );
        continue;
      }
      const info = await fs.lstat(nodeFsPath(entry.name), { bigint: true });
      if (!sameFileIdentity(info, entry.info)) throw changed();
      // A filesystem can immediately reuse an unlinked symlink's inode.
      if (
        entry.target !== undefined &&
        decodeByteString(
          await fs.readlink(nodeFsPath(entry.name), { encoding: "buffer" }),
        ) !== entry.target
      )
        throw changed();
    }
  }
}

async function rootAt(directory: string): Promise<PublicationRoot> {
  let handle: FileHandle | undefined;
  try {
    const canonical = decodeByteString(
      await fs.realpath(nodeFsPath(directory), { encoding: "buffer" }),
    );
    const identity = await fs.lstat(nodeFsPath(canonical), { bigint: true });
    if (!identity.isDirectory()) throw new Error("not a directory");
    if (process.platform !== "win32") {
      handle = await fs.open(
        nodeFsPath(canonical),
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      if (
        !sameFileIdentity(identity, await handle.stat({ bigint: true })) ||
        !sameFileIdentity(
          identity,
          await fs.lstat(nodeFsPath(canonical), { bigint: true }),
        )
      )
        throw changed();
    }
    return new PublicationRoot(canonical, identity, handle);
  } catch (cause) {
    await handle?.close().catch(() => {});
    throw fsError("open", directory, cause);
  }
}

const defaults: PublicationDeps = {
  candidate: candidateName,
  openFile: (name) => fs.open(nodeFsPath(name), "wx", 0o600),
  async write(file, data) {
    let bytesWritten = 0;
    try {
      while (bytesWritten < data.byteLength) {
        const result = await file.write(data.subarray(bytesWritten));
        bytesWritten += result.bytesWritten;
        if (result.bytesWritten === 0) break;
      }
      return { bytesWritten };
    } catch (error) {
      return { bytesWritten, error };
    }
  },
  closeFile: (file) => file.close(),
  closeRoot: (root) => root.close(),
  chmod: (name, perm) => fs.chmod(nodeFsPath(name), perm),
  async rename(source, destination) {
    if (process.platform === "win32") return windowsRename(source, destination);
    // Root.Rename rejects an existing directory before the native rename;
    // lstat preserves replacement of a symlink that points to a directory.
    const target = await fs
      .lstat(nodeFsPath(destination), { bigint: true })
      .catch(() => undefined);
    if (target?.isDirectory()) {
      const original = await fs.lstat(nodeFsPath(source), { bigint: true });
      if (
        path.basename(source) === path.basename(destination) ||
        !sameFileIdentity(target, original)
      )
        throw Object.assign(new Error("file exists"), { code: "EEXIST" });
    }
    await fs.rename(nodeFsPath(source), nodeFsPath(destination));
  },
  remove: (name) => fs.unlink(nodeFsPath(name)),
};

/** Replaces a root-relative file after fully writing, closing and chmodding its candidate. */
export async function publishFile(
  outputDir: string,
  finalName: string,
  data: Uint8Array,
  perm: number,
  overrides: Partial<PublicationDeps> = {},
): Promise<void> {
  const deps = { ...defaults, ...overrides };
  const root = await rootAt(outputDir);
  let published = false;
  let error: unknown;
  try {
    await publishOpened(
      root,
      outputDir,
      finalName,
      data,
      perm,
      deps,
      overrides,
    );
    published = true;
  } catch (cause) {
    error = cause;
  }
  const close = await failure(() => deps.closeRoot(root));
  if (close != null)
    error = joinErrors(
      error,
      published
        ? new PublishedCloseError(finalName, close)
        : wrap("close output root", close),
    );
  if (error != null) throw error;
}

/** A landed replacement whose injected output-root cleanup reported failure. */
export class PublishedCloseError extends Error {
  constructor(name: string, cause: unknown) {
    super(
      `publish ${name}: publication succeeded; close output root: ${message(cause)}`,
      { cause },
    );
    this.name = "PublishedCloseError";
  }
}

async function publishOpened(
  root: PublicationRoot,
  outputDir: string,
  finalName: string,
  data: Uint8Array,
  perm: number,
  deps: PublicationDeps,
  overrides: Partial<PublicationDeps>,
): Promise<void> {
  const candidate = await deps.candidate(finalName);
  const displayName =
    outputDir + (/[\\/]$/.test(outputDir) ? "" : path.sep) + candidate;
  let location: Snapshot;
  let file: FileHandle;
  try {
    location = await root.resolve(candidate);
    file = await root.withLocation(location, (name) => deps.openFile(name));
  } catch (cause) {
    throw fsError("openat", candidate, cause, path.join(outputDir, candidate));
  }
  let identity: BigIntStats;
  const checkedCandidate = async () => {
    await root.check(location);
    const info = await root.withLocation(location, (name) =>
      fs.lstat(nodeFsPath(name), { bigint: true }),
    );
    if (!sameFileIdentity(info, identity) || info.isSymbolicLink())
      throw changed();
  };
  const remove = async () => {
    try {
      await checkedCandidate();
    } catch (cause) {
      throw fsError("removeat", candidate, cause, location.name);
    }
    try {
      await root.withLocation(location, async (name) => {
        await deps.remove(name);
      });
    } catch (cause) {
      throw overrides.remove
        ? cause
        : fsError("removeat", candidate, cause, location.name);
    }
  };
  const cleanupError = (cause: unknown, removeError: unknown) =>
    wrap(
      removeError != null
        ? `publication failed: incomplete candidate retained at ${path.join(outputDir, candidate)}`
        : "publication failed",
      joinErrors(cause, removeError),
    );
  const steps: StagedSteps = {
    async beforeWrite() {
      identity = await file.stat({ bigint: true });
      await checkedCandidate();
    },
    write: () =>
      writeCandidate(
        () => deps.write(file, data),
        displayName,
        overrides.write,
      ),
    async close() {
      try {
        await deps.closeFile(file);
      } catch (cause) {
        if (!overrides.closeFile) throw fsError("close", displayName, cause);
        if (cause != null) throw cause;
      }
    },
    async prepare() {
      await checkedCandidate();
      try {
        await root.withLocation(location, async (name) => {
          await deps.chmod(name, perm);
        });
      } catch (cause) {
        if (!overrides.chmod)
          throw fsError("chmodat", candidate, cause, location.name);
        if (cause != null) throw cause;
      }
    },
    async commit() {
      let renameCalled = false;
      try {
        await checkedCandidate();
        await root.withLocation(location, async (source) => {
          const destination = await root.resolve(finalName, true);
          await root.check(location);
          await root.check(destination);
          await root.withLocation(destination, async (target) => {
            if (root.posix && finalName.endsWith("/")) {
              const sourceMode = await fs.lstat(nodeFsPath(source), {
                bigint: true,
              });
              if (!sourceMode.isDirectory())
                throw Object.assign(new Error("not a directory"), {
                  code: "ENOTDIR",
                });
            }
            renameCalled = true;
            await deps.rename(source, target);
          });
        });
      } catch (cause) {
        throw wrap(
          `publish ${finalName}: complete candidate retained at ${path.join(outputDir, candidate)}`,
          overrides.rename && renameCalled
            ? cause
            : fsError("renameat", `${candidate} ${finalName}`, cause),
        );
      }
    },
    remove,
  };
  const outcome = await runStagedPublication(() => data.byteLength, steps, {
    removeAfterCommit: false,
    removeAfterCommitFailure: false,
  });
  if (outcome.failed) {
    const { step, error } = outcome.failed;
    if (step === "commit") throw error;
    throw cleanupError(joinErrors(error, outcome.lateClose), outcome.remove);
  }
}

/** Publishes metadata with owner-only permission bits. */
export async function publishMetadata(
  outputDir: string,
  finalName: string,
  data: Uint8Array,
  deps: Partial<PublicationDeps> = {},
): Promise<void> {
  await publishFile(outputDir, finalName, data, 0o600, deps);
}

const noReplaceDefaults: NoReplacePublicationDeps = {
  async createTemp(directory, pattern) {
    for (let attempt = 0; attempt < 10000; attempt++) {
      const suffix = randomBytes(4).readUInt32LE().toString();
      const star = pattern.lastIndexOf("*");
      const candidate =
        star === -1
          ? `${pattern}${suffix}`
          : `${pattern.slice(0, star)}${suffix}${pattern.slice(star + 1)}`;
      const name = path.join(directory, candidate);
      try {
        return { file: await fs.open(nodeFsPath(name), "wx", 0o600), name };
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== "EEXIST")
          throw fsError("open", name, cause);
      }
    }
    throw new FilesystemError(
      "createtemp",
      path.join(directory, pattern),
      "other",
      "file exists",
    );
  },
  write: defaults.write,
  closeFile: defaults.closeFile,
  link: async (source, destination) => {
    try {
      if (process.platform === "win32") windowsLink(source, destination);
      else await fs.link(nodeFsPath(source), nodeFsPath(destination));
    } catch (cause) {
      throw fsError("link", `${source} ${destination}`, cause);
    }
  },
  remove: async (name) => {
    try {
      await fs.unlink(nodeFsPath(name));
    } catch (cause) {
      throw fsError("remove", name, cause);
    }
  },
};

/** Hard-links a complete temporary file to a path without overwriting a winner. */
export async function publishNoReplace(
  finalPath: string,
  data: Uint8Array,
  description: string,
  overrides: Partial<NoReplacePublicationDeps> = {},
): Promise<void> {
  const { cleanupError } = await publishNoReplaceWithReceipt(
    finalPath,
    data,
    description,
    overrides,
  );
  if (cleanupError) throw cleanupError;
}

/** Returns a receipt after a confirmed link, including any later cleanup error. */
export async function publishNoReplaceWithReceipt(
  finalPath: string,
  data: Uint8Array,
  description: string,
  overrides: Partial<NoReplacePublicationDeps> = {},
): Promise<PublicationReceipt> {
  const deps = { ...noReplaceDefaults, ...overrides };
  let temp: { file: FileHandle; name: string };
  try {
    temp = await deps.createTemp(
      path.dirname(finalPath),
      `.${path.basename(finalPath)}.tmp-*`,
    );
  } catch (cause) {
    throw wrap(`create ${description} temp for ${finalPath}`, cause);
  }
  const steps: StagedSteps = {
    write: () =>
      writeCandidate(
        () => deps.write(temp.file, data),
        temp.name,
        overrides.write,
      ),
    async close() {
      try {
        await deps.closeFile(temp.file);
      } catch (cause) {
        if (!overrides.closeFile) throw fsError("close", temp.name, cause);
        if (cause != null) throw cause;
      }
    },
    async commit() {
      await deps.link(temp.name, finalPath);
    },
    remove: () => deps.remove(temp.name),
  };
  const outcome = await runStagedPublication(() => data.byteLength, steps, {
    removeAfterCommit: true,
    removeAfterCommitFailure: true,
  });
  const wrapClose = (cause: unknown) =>
    wrap(`close ${description} temp ${temp.name}`, cause);
  let error: unknown;
  if (outcome.failed) {
    const { step, error: cause } = outcome.failed;
    try {
      switch (step) {
        case "inspect":
          error = cause;
          break;
        case "write":
          error = wrap(`write ${description} temp ${temp.name}`, cause);
          break;
        case "close":
          error = wrapClose(cause);
          break;
        default:
          error = wrap(`publish ${description} ${finalPath}`, cause);
      }
    } catch (formatError) {
      error = formatError;
    }
  }
  if (outcome.lateClose != null)
    error = joinErrors(error, wrapClose(outcome.lateClose));
  const removeError = outcome.remove;
  const cleanupError =
    removeError != null &&
    !isNotExist(removeError) &&
    (removeError as NodeJS.ErrnoException).code !== "ENOENT"
      ? wrap(`remove ${description} temp ${temp.name}`, removeError)
      : undefined;
  if (!outcome.committed)
    throw (
      joinErrors(error, cleanupError) ??
      new Error(`publish ${description} ${finalPath}: link was not confirmed`, {
        cause: outcome.failed?.error,
      })
    );
  return { committed: true, cleanupError };
}
