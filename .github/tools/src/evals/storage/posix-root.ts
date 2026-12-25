import fs, { type FileHandle } from "node:fs/promises";
import { constants, type BigIntStats } from "node:fs";
import path from "node:path";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { sameFileIdentity } from "./root-identity.ts";

export type PosixWalkMode =
  "open" | "lstat" | "readlink" | "parent" | "rename-target";
export type PosixLease = object;
interface PosixEntry {
  path: string;
  info: BigIntStats;
  target?: string;
}
export interface PosixLocation {
  /** Operational path borrowed only until the awaited callback returns. */
  path: string;
  logicalPath: string;
  info: BigIntStats;
  entries: PosixEntry[];
  parent: FileHandle;
  /** True when every recorded entry is a short, non-symlink logical path with no `..` restarts. */
  fastVerify: boolean;
}
const nativeError = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

function partsOf(name: string, prefix: string[] = [], suffix: string[] = []) {
  if (!name) throw new Error("empty path");
  if (name.startsWith("/")) throw new Error("path escapes from parent");
  const parts = name.split(/\/+/).filter(Boolean);
  const endsInSlash = name.endsWith("/");
  return {
    parts: [
      ...prefix,
      ...parts.filter(
        (part, i) =>
          part !== "." || (i === parts.length - 1 && suffix.length === 0),
      ),
      ...suffix,
    ],
    endsInSlash,
  };
}

async function closeIgnored(handle: FileHandle) {
  try {
    await handle.close();
  } catch {
    /* Directory descriptor close errors do not replace the operation result. */
  }
}

/**
 * Resolve a public path naming the directory that `handle` holds open, verified
 * to be that directory, only while its owned handle is alive. Callers append
 * child names to it and enumerate it, so it must resolve by identity rather
 * than by the directory's current path.
 *
 * Linux uses the descriptor's /proc magic link. Darwin's /dev/fd/<fd> cannot
 * serve: stat reports the devfs device rather than the directory's, and lookups
 * below it fail with ENOENT. Darwin instead names the directory by volume and
 * file ID through /.vol/<dev>/<ino>, which the kernel resolves by identity, so
 * a rename or swap of any ancestor cannot redirect it. A volume without /.vol
 * support fails verification and the capability is reported unavailable.
 */
export async function posixDescriptorAlias(
  handle: Pick<FileHandle, "fd" | "stat">,
): Promise<string> {
  if (process.platform !== "linux" && process.platform !== "darwin")
    throw new Error("rooted path capability unavailable: no descriptor alias");
  let alias: string;
  try {
    if (process.platform === "linux") {
      alias = `/proc/self/fd/${handle.fd}`;
      if (
        !sameFileIdentity(
          await fs.stat(alias, { bigint: true }),
          await handle.stat({ bigint: true }),
        )
      )
        throw new Error("descriptor alias identity mismatch");
    } else {
      const opened = await handle.stat({ bigint: true });
      alias = `/.vol/${opened.dev}/${opened.ino}`;
      const resolved = await fs.stat(alias, { bigint: true });
      if (!sameFileIdentity(resolved, opened) || !resolved.isDirectory())
        throw new Error("descriptor alias identity mismatch");
    }
  } catch (cause) {
    throw new Error(
      "rooted path capability unavailable: descriptor alias verification failed",
      { cause },
    );
  }
  return alias;
}

/** Keep short diagnostic/injection spellings; long operations borrow a verified parent alias. */
export async function posixOperationalPath(
  parent: Pick<FileHandle, "fd" | "stat">,
  logicalPath: string,
  basename: string,
): Promise<string> {
  if (
    encodeByteString(logicalPath).length <
    (process.platform === "darwin" ? 1024 : 4096)
  )
    return logicalPath;
  return (await posixDescriptorAlias(parent)) + "/" + basename;
}

/** Checked component traversal with descriptor-relative access and bounded restarts. */
export class PosixRoot {
  readonly directory: string;
  readonly handle: FileHandle;
  readonly identity: BigIntStats;
  private readonly changed: () => Error;
  private closed = false;
  private leases = 0;
  private released = false;
  private readonly activeLeases = new Set<PosixLease>();

  constructor(
    directory: string,
    handle: FileHandle,
    identity: BigIntStats,
    changed: () => Error,
  ) {
    this.directory = directory;
    this.handle = handle;
    this.identity = identity;
    this.changed = changed;
  }

  /** Mark closed immediately; active callbacks retain the descriptor until their last release. */
  async close(): Promise<void> {
    this.closed = true;
    if (!this.leases) await this.releaseHandle();
  }

  private async releaseHandle() {
    if (this.released) return;
    this.released = true;
    await closeIgnored(this.handle);
  }

  async withLease<T>(action: (lease: PosixLease) => Promise<T>): Promise<T> {
    if (this.closed) throw new Error("file already closed");
    const lease = {};
    this.activeLeases.add(lease);
    this.leases++;
    try {
      return await action(lease);
    } finally {
      this.activeLeases.delete(lease);
      this.leases--;
      if (this.closed && !this.leases) await this.releaseHandle();
    }
  }

  /**
   * Re-verifies a short, non-symlink, restart-free snapshot via `lstat` on each
   * recorded ancestor without reopening every intermediate directory descriptor.
   */
  async verifySnapshot(
    entries: readonly PosixEntry[],
    lease?: PosixLease,
  ): Promise<void> {
    if (this.closed && (!lease || !this.activeLeases.has(lease)))
      throw new Error("file already closed");
    this.leases++;
    try {
      const root = await fs.lstat(nodeFsPath(this.directory), { bigint: true });
      if (
        root.isSymbolicLink() ||
        !sameFileIdentity(root, this.identity) ||
        !sameFileIdentity(root, entries[0]!.info)
      )
        throw this.changed();
      for (let i = 1; i < entries.length; i++) {
        const entry = entries[i]!;
        const prev = entries[i - 1]!;
        if (entry.path === prev.path && sameFileIdentity(entry.info, prev.info))
          continue;
        const st = await fs.lstat(nodeFsPath(entry.path), { bigint: true });
        if (st.isSymbolicLink() || !sameFileIdentity(st, entry.info))
          throw this.changed();
      }
    } finally {
      this.leases--;
      if (this.closed && !this.leases) await this.releaseHandle();
    }
  }

  async withPath<T>(
    name: string,
    mode: PosixWalkMode,
    action: (location: PosixLocation) => Promise<T>,
    lease?: PosixLease,
  ): Promise<T> {
    if (this.closed && (!lease || !this.activeLeases.has(lease)))
      throw new Error("file already closed");
    this.leases++;
    let current = this.handle;
    try {
      const root = await fs.lstat(nodeFsPath(this.directory), { bigint: true });
      if (root.isSymbolicLink() || !sameFileIdentity(root, this.identity))
        throw this.changed();
      const initial = partsOf(name);
      let parts = initial.parts,
        endsInSlash = initial.endsInSlash;
      let index = 0,
        steps = 0,
        restarts = 0,
        symlinks = 0,
        usedAlias = false;
      const entries: PosixEntry[] = [{ path: this.directory, info: root }];
      for (;;) {
        steps++;
        if (steps > 255 && restarts > 8)
          throw nativeError("ENAMETOOLONG", "file name too long");
        const part = parts[index]!;
        if (part === "..") {
          restarts++;
          let end = index + 1;
          while (parts[end] === "..") end++;
          const count = end - index;
          if (count > index) throw new Error("path escapes from parent");
          parts.splice(index - count, end - index + count);
          if (!parts.length) parts = ["."];
          index = 0;
          if (current !== this.handle) await closeIgnored(current);
          current = this.handle;
          continue;
        }
        if (part.includes("\0"))
          throw nativeError("EINVAL", "invalid argument");
        const final = index === parts.length - 1;
        const logicalPath = path.join(
          this.directory,
          ...parts.slice(0, index + 1),
        );
        let operational = await posixOperationalPath(
          current,
          logicalPath,
          part,
        );
        if (operational !== logicalPath) usedAlias = true;
        if (
          (mode === "parent" || (mode === "rename-target" && !endsInSlash)) &&
          final
        ) {
          if (endsInSlash) operational += "/";
          return await action({
            path: operational,
            logicalPath: logicalPath + (endsInSlash ? "/" : ""),
            info: root,
            entries,
            parent: current,
            fastVerify: false,
          });
        }
        let info: BigIntStats;
        try {
          info = await fs.lstat(nodeFsPath(operational), { bigint: true });
        } catch (cause) {
          if (
            mode === "rename-target" &&
            final &&
            endsInSlash &&
            (cause as NodeJS.ErrnoException).code === "ENOENT"
          ) {
            return await action({
              path: operational,
              logicalPath,
              info: root,
              entries,
              parent: current,
              fastVerify: false,
            });
          }
          throw cause;
        }
        entries.push({ path: logicalPath, info });
        if (
          info.isSymbolicLink() &&
          (!final || mode === "open" || endsInSlash)
        ) {
          if (++symlinks > 8)
            throw nativeError("ELOOP", "too many levels of symbolic links");
          const target = decodeByteString(
            await fs.readlink(nodeFsPath(operational), { encoding: "buffer" }),
          );
          entries.at(-1)!.target = target;
          const expanded = partsOf(
            target,
            parts.slice(0, index),
            parts.slice(index + 1),
          );
          parts = expanded.parts;
          if (final && expanded.endsInSlash) endsInSlash = true;
          continue;
        }
        if ((!final || endsInSlash) && !info.isDirectory())
          throw nativeError("ENOTDIR", "not a directory");
        if (final)
          return await action({
            path: operational,
            logicalPath,
            info,
            entries,
            parent: current,
            fastVerify:
              restarts === 0 &&
              symlinks === 0 &&
              !usedAlias &&
              !info.isSymbolicLink(),
          });
        const next = await fs.open(
          nodeFsPath(operational),
          constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
        );
        try {
          if (!sameFileIdentity(info, await next.stat({ bigint: true })))
            throw this.changed();
        } catch (cause) {
          await closeIgnored(next);
          throw cause;
        }
        const previous = current;
        current = next;
        if (previous !== this.handle) await closeIgnored(previous);
        index++;
      }
    } finally {
      if (current !== this.handle) await closeIgnored(current);
      this.leases--;
      if (this.closed && !this.leases) await this.releaseHandle();
    }
  }
}
