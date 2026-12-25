import { decodeByteString } from "../encoding/byte-string.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import fs, { type FileHandle } from "node:fs/promises";
import fsSync, { constants, type BigIntStats } from "node:fs";
import path from "node:path";
import {
  DIRECTORY_READ_OP,
  fromNodeError,
  FilesystemError,
  isNotExist,
} from "../platform/fs-error.ts";
import { compareBytes } from "../encoding/text.ts";
import {
  queryWindowsReadDirAsync,
  WindowsReadDirError,
} from "./windows-read-dir.ts";
import { createWindowsPathValidator } from "../repo/windows-path.ts";
import type { OpenedFile } from "./read.ts";
import { sameFileIdentity } from "./root-identity.ts";
import {
  PosixRoot,
  posixDescriptorAlias,
  posixOperationalPath,
  type PosixLease,
} from "./posix-root.ts";
import {
  queryWindowsFileInfoAsync,
  WindowsFileInfoError,
} from "./windows-file-info.ts";
import {
  createWindowsRootPathCleaner,
  WindowsRootPathError,
} from "./windows-root-path.ts";

const originalLstat = fs.lstat;
const originalLstatSync = fsSync.lstatSync;

export interface RootedFile extends OpenedFile {
  readonly name: string;
  readonly fd: number;
  stat: FileHandle["stat"];
}

export interface RootedInfo {
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
  isIrregular(): boolean;
}

/** Bounds one directory listing. */
export interface ReadDirOptions {
  /**
   * Returns at most this many entries and stops enumerating the directory once
   * it has read them. A positive integer. Without it the whole directory is
   * listed.
   */
  limit?: number;
}

/** Checks a listing limit and returns it; `undefined` lists everything. */
export function readDirLimit(options?: ReadDirOptions): number | undefined {
  const limit = options?.limit;
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))
    throw new RangeError(
      `readDir limit must be a positive integer, got ${String(limit)}`,
    );
  return limit;
}

export interface Root {
  // Modifiers affect the resolved native open; consumers own alias/regular-file policies.
  open(name: string, flags?: number): Promise<RootedFile>;
  lstat(name: string): Promise<RootedInfo>;
  stat(name: string): Promise<RootedInfo>;
  readDir(
    name: string,
    options?: ReadDirOptions,
  ): Promise<readonly { name: string; isDirectory: boolean }[]>;
  readlink(name: string): Promise<string>;
  /**
   * Opens `name` as a separate root. A symbolic link inside it cannot reach
   * a sibling directory.
   * The caller closes the returned root separately. Roots that cannot hold a
   * symbolic link, such as in-memory doubles, may leave it out.
   */
  openRoot?(name: string): Promise<Root>;
  close(): Promise<void>;
}

const validWindowsPath = createWindowsPathValidator();
const cleanWindowsRootPath = createWindowsRootPathCleaner();
const changed = () => new Error("path changed during rooted open");
const escapes = () => new Error("path escapes from parent");
type Entry = { path: string; info: BigIntStats };
type Resolution = { path: string; info: BigIntStats; entries: Entry[] };
type RelativePath = { parts: string[]; endsInSlash: boolean };

class RootLookupError extends Error {
  readonly lookupPath: string;
  readonly intermediate: boolean;

  constructor(cause: unknown, lookupPath: string, intermediate: boolean) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.lookupPath = lookupPath;
    this.intermediate = intermediate;
  }
}

function relativeParts(
  name: string,
  prefix: string[] = [],
  suffix: string[] = [],
): RelativePath {
  if (name === "") throw new Error("empty path");
  if (
    process.platform === "win32" ? /^[\\/]/.test(name) : path.isAbsolute(name)
  )
    throw escapes();
  if (process.platform === "win32" && name.includes("?"))
    cleanWindowsRootPath(name, prefix, suffix);
  if (name.includes("\0"))
    throw Object.assign(new Error("invalid argument"), { code: "EINVAL" });
  if (process.platform === "win32") {
    // GetFullPathNameW owns Windows cleanup, including extended-prefix semantics.
    name = cleanWindowsRootPath(name, prefix, suffix);
    if (
      path.isAbsolute(name) ||
      name === ".." ||
      name.startsWith(`..${path.sep}`) ||
      !validWindowsPath(name.replaceAll("\\", "/"))
    )
      throw escapes();
  }
  const parts = name
    .split(path.sep === "\\" ? /[\\/]+/ : /\/+/)
    .filter(Boolean);
  return {
    parts,
    endsInSlash:
      name.endsWith("/") ||
      (process.platform === "win32" && name.endsWith("\\")),
  };
}

function pathError(
  op: string,
  name: string,
  cause: unknown,
  lookupPath?: string,
): FilesystemError {
  if (cause instanceof RootLookupError) {
    if (
      process.platform === "win32" &&
      cause.intermediate &&
      (cause.cause as NodeJS.ErrnoException).code === "ENOENT"
    )
      return new FilesystemError(
        op,
        name,
        "not-exist",
        "The system cannot find the path specified.",
        { cause: cause.cause },
      );
    return pathError(op, name, cause.cause, cause.lookupPath);
  }
  if (
    cause instanceof WindowsRootPathError ||
    cause instanceof WindowsFileInfoError ||
    cause instanceof WindowsReadDirError
  )
    return new FilesystemError(
      op,
      name,
      cause.nativeCode === 2 || cause.nativeCode === 3
        ? "not-exist"
        : cause.nativeCode === 5
          ? "permission"
          : "other",
      cause.message,
      { cause },
    );
  if (cause instanceof Error && "code" in cause) {
    // Native Windows Root lookup reports ERROR_PATH_NOT_FOUND for a file parent.
    if (
      process.platform === "win32" &&
      ["openat", "statat", "readlinkat"].includes(op) &&
      (cause as NodeJS.ErrnoException).code === "ENOTDIR"
    )
      return new FilesystemError(
        op,
        name,
        "not-exist",
        "The system cannot find the path specified.",
        { cause },
      );
    return fromNodeError(
      op,
      name,
      cause as NodeJS.ErrnoException,
      process.platform,
      lookupPath,
    );
  }
  return new FilesystemError(
    op,
    name,
    "other",
    cause instanceof Error ? cause.message : String(cause),
    { cause },
  );
}

class NamedFile implements RootedFile {
  readonly name: string;
  readonly stat: FileHandle["stat"];
  private readonly handle: FileHandle;
  private closed = false;

  constructor(handle: FileHandle, name: string) {
    this.handle = handle;
    this.name = name;
    this.stat = (async (...args: Parameters<FileHandle["stat"]>) => {
      try {
        return await handle.stat(...args);
      } catch (cause) {
        if (this.closed)
          throw new FilesystemError(
            process.platform === "win32" ? "GetFileType" : "stat",
            this.name,
            "other",
            process.platform === "win32"
              ? "The handle is invalid."
              : "file already closed",
            { cause },
          );
        throw pathError(
          process.platform === "win32" ? "GetFileInformationByHandle" : "stat",
          this.name,
          cause,
        );
      }
    }) as FileHandle["stat"];
  }

  get fd(): number {
    return this.handle.fd;
  }

  async read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: null,
  ): Promise<{ bytesRead: number }> {
    try {
      return await this.handle.read(buffer, offset, length, position);
    } catch (cause) {
      if (this.closed)
        throw new FilesystemError(
          "read",
          this.name,
          "other",
          "file already closed",
          {
            cause,
          },
        );
      if (
        process.platform === "win32" &&
        (cause as NodeJS.ErrnoException).code === "EISDIR"
      )
        throw new FilesystemError(
          "read",
          this.name,
          "other",
          "Incorrect function.",
          {
            cause,
          },
        );
      if (cause instanceof Error && "code" in cause)
        throw pathError("read", this.name, cause);
      throw cause;
    }
  }

  async close(): Promise<void> {
    if (this.closed)
      throw new FilesystemError(
        "close",
        this.name,
        "other",
        "file already closed",
      );
    this.closed = true;
    try {
      await this.handle.close();
    } catch (cause) {
      if (cause instanceof Error && "code" in cause)
        throw pathError("close", this.name, cause);
      throw cause;
    }
  }
}

/**
 * A checked Node root, not atomic os.Root confinement. Component checks and file
 * descriptor identities reject stable escapes and observed namespace swaps.
 * Concurrent namespace changes can still race the checks; roots are not followed
 * across renames, and an observed root replacement is rejected.
 */
class CheckedRoot implements Root {
  readonly directory: string;
  readonly handle: FileHandle;
  readonly identity: BigIntStats;
  readonly name: string;
  private closed = false;
  private readonly posix?: PosixRoot;

  constructor(
    directory: string,
    handle: FileHandle,
    identity: BigIntStats,
    name: string,
  ) {
    this.directory = directory;
    this.handle = handle;
    this.identity = identity;
    this.name = name;
    if (process.platform !== "win32")
      this.posix = new PosixRoot(directory, handle, identity, changed);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.posix) await this.posix.close();
    else await this.handle.close();
  }

  private async leased<T>(
    op: string,
    name: string,
    action: (lease: PosixLease) => Promise<T>,
  ): Promise<T> {
    if (this.closed)
      throw pathError(op, name, new Error("file already closed"));
    return this.posix!.withLease(action);
  }

  private async resolve(
    name: string,
    operation: "open" | "lstat" | "readlink" = "open",
    lease?: PosixLease,
  ): Promise<Resolution> {
    if (this.closed && !lease) throw new Error("file already closed");
    if (this.posix)
      return this.posix.withPath(
        name,
        operation,
        async (location) => ({
          path: location.logicalPath,
          info: location.info,
          entries: location.entries,
        }),
        lease,
      );
    const root = await fs.lstat(nodeFsPath(this.directory), { bigint: true });
    if (root.isSymbolicLink() || !sameFileIdentity(root, this.identity))
      throw changed();
    const initial = relativeParts(name);
    let pending = initial.parts;
    // Keep the trailing-slash requirement that normalizing '.' would erase.
    let requireDirectory =
      initial.endsInSlash &&
      !(operation === "readlink" && process.platform === "win32");
    const resolved: string[] = [];
    const entries: Entry[] = [{ path: this.directory, info: root }];
    let info = root;
    let links = 0;
    while (pending.length) {
      const part = pending.shift()!;
      if (part === ".") continue;
      if (part === "..") {
        if (resolved.length === 0) throw escapes();
        resolved.pop();
        info = await fs.lstat(
          nodeFsPath(path.join(this.directory, ...resolved)),
          {
            bigint: true,
          },
        );
        continue;
      }
      const candidate = path.join(this.directory, ...resolved, part);
      let candidateInfo: BigIntStats;
      try {
        candidateInfo = await fs.lstat(nodeFsPath(candidate), { bigint: true });
      } catch (cause) {
        throw new RootLookupError(cause, candidate, pending.length > 0);
      }
      entries.push({ path: candidate, info: candidateInfo });
      if (operation !== "open" && pending.length === 0 && !requireDirectory) {
        if (
          operation === "readlink" &&
          process.platform === "win32" &&
          initial.endsInSlash &&
          !candidateInfo.isDirectory() &&
          (!candidateInfo.isSymbolicLink() ||
            ((
              await queryWindowsFileInfoAsync([
                path.toNamespacedPath(candidate),
              ])
            )[0]!.attributes &
              0x10) ===
              0)
        )
          throw Object.assign(new Error("not a directory"), {
            code: "ENOTDIR",
          });
        resolved.push(part);
        info = candidateInfo;
        break;
      }
      if (candidateInfo.isSymbolicLink()) {
        if (++links > 8)
          throw Object.assign(new Error("too many levels of symbolic links"), {
            code: "ELOOP",
          });
        const target = decodeByteString(
          await fs.readlink(nodeFsPath(candidate), { encoding: "buffer" }),
        );
        const lastPart = pending.length === 0;
        if (process.platform === "win32") {
          const expanded = relativeParts(target, resolved, pending);
          pending = expanded.parts;
          if (lastPart && expanded.endsInSlash) requireDirectory = true;
          resolved.length = 0;
          info = root;
        } else {
          const expanded = relativeParts(target);
          pending = [...expanded.parts, ...pending];
          if (lastPart && expanded.endsInSlash) requireDirectory = true;
        }
        continue;
      }
      info = candidateInfo;
      if ((pending.length > 0 || requireDirectory) && !info.isDirectory())
        throw Object.assign(new Error("not a directory"), { code: "ENOTDIR" });
      resolved.push(part);
    }
    return { path: path.join(this.directory, ...resolved), info, entries };
  }

  private async checkSnapshot(
    before: Resolution,
    name: string,
    operation: "open" | "lstat" | "readlink",
    lease?: PosixLease,
  ): Promise<void> {
    const after = await this.resolve(name, operation, lease);
    if (
      before.path !== after.path ||
      before.entries.length !== after.entries.length ||
      !sameFileIdentity(before.info, after.info) ||
      before.entries.some(
        (entry, i) =>
          entry.path !== after.entries[i]!.path ||
          !sameFileIdentity(entry.info, after.entries[i]!.info),
      )
    )
      throw changed();
  }

  private async metadata(
    name: string,
    follow: boolean,
    lease?: PosixLease,
  ): Promise<RootedInfo> {
    if (this.posix && !lease)
      return this.leased("statat", name, (token) =>
        this.metadata(name, follow, token),
      );
    try {
      const operation = follow ? "open" : "lstat";
      const before = await this.resolve(name, operation, lease);
      let symbolic = before.info.isSymbolicLink();
      let directory = before.info.isDirectory();
      let regular = before.info.isFile();
      let irregular = false;
      if (process.platform === "win32") {
        const [native] = await queryWindowsFileInfoAsync([
          path.toNamespacedPath(before.path),
        ]);
        const { attributes, tag } = native!;
        const reparse = (attributes & 0x400) !== 0;
        const surrogate = reparse && (tag & 0x20000000) !== 0;
        symbolic = reparse && tag === 0xa000000c;
        irregular =
          reparse && ![0xa000000c, 0x80000023, 0x80000013].includes(tag);
        directory = !surrogate && (attributes & 0x10) !== 0;
        regular =
          !directory &&
          !symbolic &&
          !irregular &&
          !(reparse && tag === 0x80000023) &&
          before.info.isFile();
      }
      await this.checkSnapshot(before, name, operation, lease);
      return {
        isFile: () => regular,
        isDirectory: () => directory,
        isSymbolicLink: () => symbolic,
        isIrregular: () => irregular,
      };
    } catch (cause) {
      throw pathError("statat", name, cause, path.join(this.directory, name));
    }
  }

  async lstat(name: string): Promise<RootedInfo> {
    return this.metadata(name, false);
  }

  async stat(name: string): Promise<RootedInfo> {
    return this.metadata(name, true);
  }

  async readDir(
    name: string,
    options?: ReadDirOptions,
  ): Promise<readonly { name: string; isDirectory: boolean }[]> {
    return this.readDirLeased(name, undefined, readDirLimit(options));
  }

  private async readDirLeased(
    name: string,
    lease?: PosixLease,
    limit?: number,
  ): Promise<readonly { name: string; isDirectory: boolean }[]> {
    if (
      /[\ud800-\udfff]/u.test(name) ||
      (name !== "." &&
        name
          .split("/")
          .some((part) => part === "" || part === "." || part === "..")) ||
      (process.platform === "win32" && name.includes("\\"))
    )
      throw new FilesystemError("readdir", name, "other", "invalid argument");
    if (this.posix && !lease)
      return this.leased("openat", name, (token) =>
        this.readDirLeased(name, token, limit),
      );
    let before: Resolution;
    try {
      before = await this.resolve(name, "open", lease);
    } catch (cause) {
      throw pathError("openat", name, cause, path.join(this.directory, name));
    }
    const separator =
      this.name.endsWith(path.sep) ||
      (process.platform === "win32" && this.name.endsWith("/"))
        ? ""
        : path.sep;
    const openedName = this.name + separator + name;
    const entries: { name: string; isDirectory: boolean }[] = [];
    if (process.platform === "win32") {
      try {
        const result = await queryWindowsReadDirAsync(
          path.toNamespacedPath(before.path),
          limit === undefined ? {} : { limit },
        );
        if (
          result.id !== null &&
          result.volume !== null &&
          (result.id !== before.info.ino || result.volume !== before.info.dev)
        )
          throw changed();
        await this.checkSnapshot(before, name, "open", lease);
        for (const entry of result.entries) {
          entries.push({
            name: entry.name,
            isDirectory:
              (entry.attributes & 0x10) !== 0 &&
              !(
                (entry.attributes & 0x400) !== 0 &&
                (entry.tag & 0x20000000) !== 0
              ),
          });
        }
      } catch (cause) {
        const op =
          cause instanceof WindowsReadDirError ? cause.operation : "readdir";
        throw pathError(op, op === "openat" ? name : openedName, cause);
      }
    } else {
      const file = await this.openLeased(name, constants.O_RDONLY, lease);
      let directory: Awaited<ReturnType<typeof fs.opendir>> | undefined;
      try {
        await this.checkSnapshot(before, name, "open", lease);
        const lstatMocked =
          fs.lstat !== originalLstat || fsSync.lstatSync !== originalLstatSync;
        let directoryPath = before.path;
        let descriptorAlias: string | undefined;
        if (
          Buffer.isBuffer(nodeFsPath(before.path)) ||
          Buffer.byteLength(before.path) >=
            (process.platform === "darwin" ? 1024 : 4096)
        ) {
          // Latin1 dirents need a string parent for Node's DT_UNKNOWN lookup.
          // Keep the owned descriptor alive and verify the public fd alias.
          descriptorAlias = await posixDescriptorAlias(file);
          directoryPath = descriptorAlias;
        } else if (!lstatMocked) {
          try {
            // Bind both opendir and entry lstat to the already-opened directory
            // descriptor so a pre-opendir ABA swap cannot hide entries.
            descriptorAlias = await posixDescriptorAlias(file);
            directoryPath = descriptorAlias;
          } catch {
            // Volumes without descriptor aliases (or non-directories on Darwin)
            // fall back to the logical path and per-entry snapshot checks.
          }
        }
        try {
          directory = await fs.opendir(directoryPath, {
            encoding: "latin1",
            bufferSize: 64,
          });
        } catch (cause) {
          // The platform is read at call time, not through DIRECTORY_OPEN_OP: the Darwin policy test swaps
          // process.platform after this module has loaded.
          throw pathError(
            process.platform === "darwin" ? "fdopendir" : "readdirent",
            openedName,
            cause,
          );
        }
        for (;;) {
          let entryName: string;
          try {
            const entry = await directory.read();
            if (entry === null) break;
            entryName = decodeByteString(Buffer.from(entry.name, "latin1"));
          } catch (cause) {
            // Node's implicit DT_UNKNOWN lookup encodes Latin1 as UTF-8. Recover
            // the basename and inspect its real bytes before accepting an error.
            const native = cause as NodeJS.ErrnoException;
            if (native.syscall === "lstat" && typeof native.path === "string") {
              const basename = path.basename(native.path);
              let ascii = true;
              for (let i = 0; i < basename.length; i++) {
                if (basename.charCodeAt(i) > 0x7f) {
                  ascii = false;
                  break;
                }
              }
              if (ascii) {
                const failure = pathError(
                  "fstatat",
                  openedName + "/" + basename,
                  cause,
                );
                if (isNotExist(failure)) continue;
                throw failure;
              }
              entryName = decodeByteString(Buffer.from(basename, "latin1"));
            } else {
              throw pathError(DIRECTORY_READ_OP, openedName, cause);
            }
          }
          if (!lstatMocked && descriptorAlias !== undefined) {
            try {
              // Stat through the verified descriptor alias so entry metadata stays bound
              // to the open directory handle without per-entry ancestor re-walks.
              const info = fsSync.lstatSync(
                nodeFsPath(descriptorAlias + "/" + entryName),
                {
                  bigint: true,
                },
              );
              entries.push({
                name: entryName,
                isDirectory: info.isDirectory(),
              });
            } catch (cause) {
              const failure = pathError(
                "fstatat",
                openedName + "/" + entryName,
                cause,
              );
              if (!isNotExist(failure)) throw failure;
            }
          } else {
            await this.checkSnapshot(before, name, "open", lease);
            try {
              // Use metadata for every directory entry, even when d_type is available.
              const info = await fs.lstat(
                nodeFsPath(
                  await posixOperationalPath(
                    file,
                    path.join(before.path, entryName),
                    entryName,
                  ),
                ),
                {
                  bigint: true,
                },
              );
              entries.push({
                name: entryName,
                isDirectory: info.isDirectory(),
              });
            } catch (cause) {
              const failure = pathError(
                "fstatat",
                openedName + "/" + entryName,
                cause,
              );
              if (!isNotExist(failure)) throw failure;
            }
          }
          // Apply the caller's bound during enumeration.
          if (limit !== undefined && entries.length >= limit) break;
        }
        await this.checkSnapshot(before, name, "open", lease);
      } catch (cause) {
        if (cause instanceof FilesystemError) throw cause;
        throw pathError(DIRECTORY_READ_OP, openedName, cause);
      } finally {
        try {
          await directory?.close();
        } catch {
          /* fs.ReadDir ignores deferred close failures. */
        }
        try {
          await file.close();
        } catch {
          /* The borrowed root is never closed here. */
        }
      }
    }
    return entries.sort((a, b) => compareBytes(a.name, b.name));
  }

  async readlink(name: string): Promise<string> {
    return this.readlinkLeased(name);
  }

  private async readlinkLeased(
    name: string,
    lease?: PosixLease,
  ): Promise<string> {
    if (this.posix && !lease)
      return this.leased("readlinkat", name, (token) =>
        this.readlinkLeased(name, token),
      );
    try {
      const before = await this.resolve(name, "readlink", lease);
      // Open the reparse point with FILE_GENERIC_READ before inspecting it.
      // Node readlink alone can bypass sharing and read-access failures.
      if (process.platform === "win32")
        await queryWindowsFileInfoAsync([path.toNamespacedPath(before.path)]);
      let target: string;
      try {
        target = this.posix
          ? await this.posix.withPath(
              name,
              "readlink",
              async (location) =>
                decodeByteString(
                  await fs.readlink(nodeFsPath(location.path), {
                    encoding: "buffer",
                  }),
                ),
              lease,
            )
          : decodeByteString(
              await fs.readlink(nodeFsPath(before.path), {
                encoding: "buffer",
              }),
            );
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "EINVAL")
          throw new FilesystemError(
            "readlinkat",
            name,
            "other",
            process.platform === "win32"
              ? "The file or directory is not a reparse point."
              : "invalid argument",
            { cause },
          );
        throw cause;
      }
      await this.checkSnapshot(before, name, "readlink", lease);
      return target;
    } catch (cause) {
      if (cause instanceof FilesystemError && cause.op === "readlinkat")
        throw cause;
      throw pathError(
        "readlinkat",
        name,
        cause,
        path.join(this.directory, name),
      );
    }
  }

  async open(
    name: string,
    flags: number = constants.O_RDONLY,
  ): Promise<RootedFile> {
    return this.openLeased(name, flags);
  }

  async openRoot(name: string): Promise<Root> {
    return this.openRootLeased(name);
  }

  private async openRootLeased(
    name: string,
    lease?: PosixLease,
  ): Promise<Root> {
    if (this.posix && !lease)
      return this.leased("openat", name, (token) =>
        this.openRootLeased(name, token),
      );
    let handle: FileHandle | undefined;
    try {
      const before = await this.resolve(name, "open", lease);
      // A plain error, not ENOTDIR: Windows lookups map that code to a missing path.
      if (!before.info.isDirectory()) throw new Error("not a directory");
      handle = this.posix
        ? await this.posix.withPath(
            name,
            "open",
            (location) => fs.open(nodeFsPath(location.path), "r"),
            lease,
          )
        : await fs.open(nodeFsPath(before.path), "r");
      const identity = await handle.stat({ bigint: true });
      if (!sameFileIdentity(before.info, identity)) throw changed();
      await this.checkSnapshot(before, name, "open", lease);
      const separator =
        this.name.endsWith(path.sep) ||
        (process.platform === "win32" && this.name.endsWith("/"))
          ? ""
          : path.sep;
      return new CheckedRoot(
        before.path,
        handle,
        identity,
        this.name + separator + name,
      );
    } catch (cause) {
      if (handle) await handle.close();
      throw pathError("openat", name, cause, path.join(this.directory, name));
    }
  }

  private async openLeased(
    name: string,
    flags: number,
    lease?: PosixLease,
  ): Promise<RootedFile> {
    if (this.posix && !lease)
      return this.leased("openat", name, (token) =>
        this.openLeased(name, flags, token),
      );
    let file: FileHandle | undefined;
    try {
      const modifiers = constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0);
      if (!Number.isInteger(flags) || flags < 0 || (flags & ~modifiers) !== 0)
        throw new Error("unsupported open flags");
      const before = await this.resolve(name, "open", lease);
      file = this.posix
        ? await this.posix.withPath(
            name,
            "open",
            (location) => fs.open(nodeFsPath(location.path), flags),
            lease,
          )
        : await fs.open(nodeFsPath(before.path), flags);
      if (!sameFileIdentity(before.info, await file.stat({ bigint: true })))
        throw changed();
      await this.checkSnapshot(before, name, "open", lease);
      // os.File.Name keeps the supplied spellings, including aliases and dots.
      const separator =
        this.name.endsWith(path.sep) ||
        (process.platform === "win32" && this.name.endsWith("/"))
          ? ""
          : path.sep;
      return new NamedFile(file, this.name + separator + name);
    } catch (cause) {
      const failure = pathError(
        "openat",
        name,
        cause,
        path.join(this.directory, name),
      );
      if (file) {
        try {
          await file.close();
        } catch (closeCause) {
          const closeFailure = pathError("close", name, closeCause);
          throw new AggregateError(
            [failure, closeFailure],
            `${failure.message}\n${closeFailure.message}`,
          );
        }
      }
      throw failure;
    }
  }
}

// Owns a root handle until close(); each open() transfers a separate file handle.
export async function openRoot(directory: string): Promise<Root> {
  let handle: FileHandle | undefined;
  try {
    const canonical = decodeByteString(
      await fs.realpath(nodeFsPath(directory), { encoding: "buffer" }),
    );
    const before = await fs.lstat(nodeFsPath(canonical), { bigint: true });
    handle = await fs.open(nodeFsPath(canonical), "r");
    const identity = await handle.stat({ bigint: true });
    if (!identity.isDirectory()) throw new Error("not a directory");
    const after = await fs.lstat(nodeFsPath(canonical), { bigint: true });
    if (
      before.isSymbolicLink() ||
      after.isSymbolicLink() ||
      !sameFileIdentity(before, identity) ||
      !sameFileIdentity(identity, after)
    )
      throw changed();
    return new CheckedRoot(canonical, handle, identity, directory);
  } catch (cause) {
    if (handle) await handle.close();
    throw pathError("open", directory, cause);
  }
}
