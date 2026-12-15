import fs, { type FileHandle } from "node:fs/promises";
import { constants, type BigIntStats } from "node:fs";
import path from "node:path";
import { openRoot, type Root, type RootedInfo } from "../storage/root.ts";
import { PosixRoot } from "../storage/posix-root.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { windowsLstat } from "../platform/windows-lstat.ts";
import { queryWindowsFileInfoAsync } from "../storage/windows-file-info.ts";
import {
  queryWindowsReadDirAsync,
  WindowsReadDirError,
} from "../storage/windows-read-dir.ts";
import { FilesystemError } from "../platform/fs-error.ts";
import {
  joinStageErrors,
  sameStageIdentity,
  stageFsError,
  stageSpelling,
} from "./stage-root.ts";

export interface StageInput {
  read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: null,
  ): Promise<{ bytesRead: number; error?: unknown }>;
  close(): Promise<void>;
}

export interface StageSource {
  lstat(rel: string): Promise<RootedInfo>;
  readDir(
    rel: string,
  ): Promise<readonly { name: string; isDirectory: boolean }[]>;
  openRegular(rel: string): Promise<StageInput>;
  close(): Promise<void>;
}

export interface StageSourceOverrides {
  afterLstat?: (rel: string) => Promise<void>;
  afterOpen?: (rel: string, file: FileHandle) => Promise<void>;
}

export async function openStageSource(
  directory: string,
  overrides: StageSourceOverrides = {},
): Promise<StageSource> {
  const first =
    process.platform === "win32"
      ? windowsLstat(directory)
      : await fs.lstat(nodeFsPath(directory));
  if (!first.isDirectory() || first.isSymbolicLink())
    throw new Error("packet root is not a regular directory");
  let root: Root | undefined;
  let posix: PosixRoot | undefined;
  let handle: FileHandle | undefined;
  let canonical: string;
  let identity: BigIntStats;
  const changed = () => new Error("path changed during rooted open");
  try {
    canonical = decodeByteString(
      await fs.realpath(nodeFsPath(directory), { encoding: "buffer" }),
    );
    identity = await fs.lstat(nodeFsPath(canonical), { bigint: true });
    root = await openRoot(directory);
    if (process.platform !== "win32") {
      handle = await fs.open(
        nodeFsPath(canonical),
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      if (!sameStageIdentity(identity, await handle.stat({ bigint: true })))
        throw changed();
      posix = new PosixRoot(canonical, handle, identity, changed);
    }
    if (
      !sameStageIdentity(
        identity,
        await fs.lstat(nodeFsPath(canonical), { bigint: true }),
      )
    )
      throw changed();
  } catch (e) {
    const errors: unknown[] = [stageFsError("open", directory, e)];
    if (root)
      try {
        await root.close();
      } catch (close) {
        errors.push(close);
      }
    if (posix)
      try {
        await posix.close();
      } catch (close) {
        errors.push(close);
      }
    else if (handle)
      try {
        await handle.close();
      } catch (close) {
        errors.push(close);
      }
    throw joinStageErrors(errors);
  }
  const reader = root;
  let closed = false;
  const verifyRoot = async () => {
    if (closed) throw new Error("file already closed");
    let now: BigIntStats;
    try {
      now = await fs.lstat(nodeFsPath(canonical), { bigint: true });
    } catch (e) {
      throw stageFsError("stat", directory, e);
    }
    if (
      !now.isDirectory() ||
      now.isSymbolicLink() ||
      !sameStageIdentity(now, identity)
    )
      throw changed();
  };
  const checked = (rel: string) => {
    if (rel === ".") return [];
    const parts = rel.split("/");
    if (
      !parts.length ||
      parts.some(
        (p) =>
          !p ||
          p === "." ||
          p === ".." ||
          p.includes("\0") ||
          (process.platform === "win32" && /[\\:]/.test(p)),
      )
    )
      throw new Error("path escapes from parent");
    return parts;
  };
  const observe = async (rel: string) => {
    await verifyRoot();
    const parts = checked(rel);
    if (posix)
      return posix.withPath(rel, "lstat", async (location) => {
        if (location.entries.some((entry) => entry.info.isSymbolicLink()))
          throw new Error("not a regular file (source link)");
        return {
          names: location.entries.map((entry) => entry.path),
          infos: location.entries.map((entry) => entry.info),
        };
      });
    const names = [
      canonical,
      ...parts.map((_p, i) => path.join(canonical, ...parts.slice(0, i + 1))),
    ];
    const infos = await Promise.all(
      names.map((p) => fs.lstat(nodeFsPath(p), { bigint: true })),
    );
    const tags =
      process.platform === "win32"
        ? await queryWindowsFileInfoAsync(
            names.map((p) => path.toNamespacedPath(p)),
          )
        : undefined;
    for (let i = 0; i < infos.length; i++) {
      const info = infos[i]!;
      if (
        info.isSymbolicLink() ||
        (tags && (tags[i]!.attributes & 0x400) !== 0)
      ) {
        // Staging never resolves an observed source alias, including in ancestors.
        if (tags && tags[i]!.tag === 0x80000013 && i === infos.length - 1)
          continue;
        throw new Error("not a regular file (source link)");
      }
      if (i < infos.length - 1 && !info.isDirectory()) throw changed();
    }
    return { names, infos };
  };
  return {
    async lstat(rel) {
      checked(rel);
      await verifyRoot();
      return reader.lstat(
        process.platform === "win32" ? rel.replaceAll("/", "\\") : rel,
      );
    },
    async readDir(rel) {
      checked(rel);
      await verifyRoot();
      if (process.platform === "win32") {
        const before = await observe(rel);
        let result: Awaited<ReturnType<typeof queryWindowsReadDirAsync>>;
        try {
          result = await queryWindowsReadDirAsync(
            path.toNamespacedPath(before.names.at(-1)!),
            { unboundedResponse: true },
          );
        } catch (cause) {
          if (cause instanceof WindowsReadDirError)
            throw new FilesystemError(
              cause.operation,
              stageSpelling(directory, rel),
              cause.nativeCode === 2 || cause.nativeCode === 3
                ? "not-exist"
                : cause.nativeCode === 5
                  ? "permission"
                  : "other",
              cause.message,
              { cause },
            );
          throw stageFsError("readdir", stageSpelling(directory, rel), cause);
        }
        const identity = before.infos.at(-1)!;
        if (
          result.id !== null &&
          result.volume !== null &&
          (result.id !== identity.ino || result.volume !== identity.dev)
        )
          throw changed();
        const after = await observe(rel);
        if (
          before.infos.some(
            (info, i) => !sameStageIdentity(info, after.infos[i]!),
          )
        )
          throw changed();
        return result.entries.map((entry) => ({
          name: entry.name,
          isDirectory: (entry.attributes & 0x10) !== 0,
        }));
      }
      return reader.readDir(rel);
    },
    async openRegular(rel) {
      let file: FileHandle | undefined;
      try {
        const before = await observe(rel);
        if (!before.infos.at(-1)!.isFile())
          throw new Error("not a regular file");
        await overrides.afterLstat?.(rel);
        const acquire = async (location: string) => {
          file = await fs.open(
            nodeFsPath(location),
            constants.O_RDONLY |
              constants.O_NONBLOCK |
              (process.platform === "win32" ? 0 : constants.O_NOFOLLOW),
          );
          await overrides.afterOpen?.(rel, file);
          const info = await file.stat({ bigint: true });
          if (!info.isFile()) throw new Error("not a regular file");
          const after = await observe(rel);
          if (
            !sameStageIdentity(info, before.infos.at(-1)!) ||
            before.infos.some(
              (item, i) => !sameStageIdentity(item, after.infos[i]!),
            )
          )
            throw changed();
        };
        if (posix)
          await posix.withPath(rel, "lstat", (location) =>
            acquire(location.path),
          );
        else await acquire(before.names.at(-1)!);
        const owned = file!;
        return {
          async read(buffer, offset, length, position) {
            try {
              return {
                bytesRead: (await owned.read(buffer, offset, length, position))
                  .bytesRead,
              };
            } catch (e) {
              throw stageFsError("read", stageSpelling(directory, rel), e);
            }
          },
          async close() {
            try {
              await owned.close();
            } catch (e) {
              throw stageFsError("close", stageSpelling(directory, rel), e);
            }
          },
        };
      } catch (e) {
        if (file) await file.close().catch(() => {});
        const cause =
          e instanceof Error &&
          /not a regular file|changed|closed/.test(e.message)
            ? e
            : stageFsError("openat", rel, e);
        throw new Error(`${rel}: ${cause.message}`, { cause });
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      const errors: unknown[] = [];
      try {
        await reader.close();
      } catch (e) {
        errors.push(e);
      }
      if (posix)
        try {
          await posix.close();
        } catch (e) {
          errors.push(e);
        }
      if (errors.length) throw joinStageErrors(errors);
    },
  };
}
