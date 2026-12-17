import { constants, type BigIntStats } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { nodeFsPath } from "../platform/fs-path.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { fromNodeError, FilesystemError } from "../platform/fs-error.ts";
import { posixNodeErrorText } from "../platform/errno.ts";
import { posixDescriptorAlias } from "../storage/posix-root.ts";
import { sameFileIdentity } from "../storage/root-identity.ts";
import { queryWindowsFileInfoAsync } from "../storage/windows-file-info.ts";
import { queryWindowsReadDirAsync } from "../storage/windows-read-dir.ts";

export interface StageOutput {
  write(chunk: Uint8Array): Promise<{ bytesWritten: number; error?: unknown }>;
  close(): Promise<void>;
}
export interface StageDestination {
  mkdirAll(rel: string, mode: number): Promise<void>;
  createExclusive(rel: string, mode: number): Promise<StageOutput>;
  verify(): Promise<void>;
  close(): Promise<void>;
}
export interface StageRetry {
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}
export interface OwnedStage {
  verify(): Promise<void>;
  openDestination(): Promise<StageDestination>;
  removeOwnedTree(retry?: StageRetry): Promise<void>;
}
export interface StageParent {
  createDirectoryExclusive(name: string): Promise<OwnedStage>;
  close(): Promise<void>;
}
export interface StageRootOverrides {
  lstat?: (path: string) => Promise<BigIntStats>;
  readDir?: (path: string) => Promise<readonly string[]>;
  unlink?: (path: string) => Promise<void>;
  rmdir?: (path: string) => Promise<void>;
}

export async function openStageParent(
  directory: string,
  overrides: StageRootOverrides = {},
): Promise<StageParent> {
  type Directory = {
    label: string;
    physical: string;
    info?: BigIntStats;
    handle?: FileHandle;
    parent?: Directory;
    leaf?: string;
  };
  const changed = () => new Error("temporary stage identity changed");
  let closed = false;
  const stages: Directory[] = [];
  const native = async <T>(
    op: string,
    label: string,
    action: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await action();
    } catch (e) {
      throw stageFsError(op, label, e);
    }
  };
  const observe = async (label: string, physical: string) =>
    overrides.lstat
      ? overrides.lstat(label)
      : native("statat", label, () =>
          fs.lstat(nodeFsPath(physical), { bigint: true }),
        );
  const tag = async (physical: string) =>
    process.platform === "win32"
      ? (await queryWindowsFileInfoAsync([path.toNamespacedPath(physical)]))[0]!
      : undefined;
  const isDirectory = (
    info: BigIntStats,
    native?: { attributes: number; tag: number },
  ) =>
    info.isDirectory() &&
    !info.isSymbolicLink() &&
    !(native && (native.attributes & 0x400) !== 0);
  const location = async (record: Directory, leaf: string) =>
    record.handle
      ? (await posixDescriptorAlias(record.handle)) + "/" + leaf
      : path.join(record.physical, leaf);
  const operational = (record: Directory) =>
    record.parent
      ? location(record.parent, record.leaf!)
      : Promise.resolve(record.physical);
  const closeDirectory = async (record: Directory) => {
    const handle = record.handle;
    record.handle = undefined;
    if (handle) await handle.close();
  };
  const closeDirectories = async (
    records: Iterable<Directory>,
    errors: unknown[],
  ) => {
    for (const record of records) {
      try {
        await closeDirectory(record);
      } catch (error) {
        errors.push(error);
      }
    }
  };
  const verify = async (record: Directory, capture = false) => {
    if (closed) throw new Error("file already closed");
    const physical = await operational(record);
    const current = await observe(record.label, physical);
    if (
      !isDirectory(current, await tag(physical)) ||
      (record.info && !sameStageIdentity(current, record.info))
    )
      throw changed();
    if (!record.info) {
      if (!capture) throw new Error("temporary stage ownership unavailable");
      record.info = current;
    }
    if (process.platform !== "win32" && !record.handle && capture) {
      const handle = await native("openat", record.label, () =>
        fs.open(
          nodeFsPath(physical),
          constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
        ),
      );
      try {
        if (
          !sameStageIdentity(current, await handle.stat({ bigint: true })) ||
          !sameStageIdentity(current, await observe(record.label, physical))
        )
          throw changed();
        record.handle = handle;
      } catch (e) {
        const errors: unknown[] = [e];
        try {
          await handle.close();
        } catch (close) {
          errors.push(close);
        }
        throw joinStageErrors(errors);
      }
    }
    if (
      record.handle &&
      !sameStageIdentity(current, await record.handle.stat({ bigint: true }))
    )
      throw changed();
  };
  const verifyMany = async (records: Directory[], capture = false) => {
    if (process.platform !== "win32") {
      for (const record of records) await verify(record, capture);
      return;
    }
    if (closed) throw new Error("file already closed");
    // Bound native transport by batching metadata at one ownership boundary,
    // without enumerating directories or caching identity across boundaries.
    for (let start = 0; start < records.length; start += 32) {
      const group = records.slice(start, start + 32);
      const infos: BigIntStats[] = [];
      for (const record of group) {
        const info = await observe(record.label, record.physical);
        // An observed ancestor replacement wins over a later descendant ENOENT.
        if (
          !info.isDirectory() ||
          info.isSymbolicLink() ||
          (record.info && !sameStageIdentity(record.info, info))
        )
          throw changed();
        infos.push(info);
      }
      const tags = await queryWindowsFileInfoAsync(
        group.map((record) => path.toNamespacedPath(record.physical)),
      );
      for (let i = 0; i < group.length; i++) {
        const record = group[i]!;
        const info = infos[i]!;
        if (
          !isDirectory(info, tags[i]) ||
          (record.info && !sameStageIdentity(record.info, info))
        )
          throw changed();
        if (!record.info) {
          if (!capture)
            throw new Error("temporary stage ownership unavailable");
          record.info = info;
        }
      }
    }
  };
  let parent: Directory = { label: directory, physical: directory };
  try {
    const canonical = decodeByteString(
      await fs.realpath(nodeFsPath(directory), { encoding: "buffer" }),
    );
    parent = { label: directory, physical: canonical };
    await verify(parent, true);
  } catch (e) {
    const errors: unknown[] = [stageFsError("open", directory, e)];
    await closeDirectories([parent], errors);
    throw joinStageErrors(errors);
  }
  const verifyStage = async (stage: Directory) => {
    try {
      await verifyMany([parent, stage], true);
    } catch (e) {
      if (!stage.info)
        throw new Error("temporary stage identity unavailable", { cause: e });
      throw e;
    }
  };
  const readNames = async (label: string, physical: string) => {
    if (overrides.readDir) return overrides.readDir(label);
    if (process.platform === "win32") {
      const result = await queryWindowsReadDirAsync(
        path.toNamespacedPath(physical),
        {
          unboundedResponse: true,
        },
      );
      return result.entries.map((e) => e.name);
    }
    return (
      await native("readdir", label, () =>
        fs.readdir(nodeFsPath(physical), { encoding: "buffer" }),
      )
    ).map(decodeByteString);
  };
  const removeFile = (label: string, physical: string) =>
    overrides.unlink
      ? overrides.unlink(label)
      : native("removeat", label, () => fs.unlink(nodeFsPath(physical)));
  const removeDirectory = (label: string, physical: string) =>
    overrides.rmdir
      ? overrides.rmdir(label)
      : native("removeat", label, () => fs.rmdir(nodeFsPath(physical)));
  return {
    async createDirectoryExclusive(name) {
      if (!/^(?:agentics-evals-stage|workdir)-[A-Z2-7]{26}$/.test(name))
        throw new Error("invalid stage name");
      await verify(parent);
      const physical = path.join(parent.physical, name);
      const label = stageSpelling(directory, name);
      try {
        await fs.mkdir(nodeFsPath(await location(parent, name)), {
          mode: 0o700,
        });
      } catch (e) {
        throw stageFsError("mkdirat", name, e);
      }
      // The successful mkdir transfers cleanup responsibility before metadata can fail.
      const stage: Directory = { physical, label, parent, leaf: name };
      stages.push(stage);
      const directories = new Map<string, Directory>([["", stage]]);
      const relative = (rel: string) => {
        const parts = rel.split(process.platform === "win32" ? /[\\/]/ : "/");
        if (
          !parts.length ||
          parts.some(
            (p) =>
              !p ||
              p === "." ||
              p === ".." ||
              p.includes("\0") ||
              (process.platform === "win32" && p.includes(":")),
          )
        )
          throw new Error("path escapes from parent");
        return parts;
      };
      const withAncestors = async <T>(
        rel: string,
        action: (parts: string[]) => Promise<T>,
      ): Promise<T> => {
        const parts = relative(rel);
        const records = [parent, stage];
        for (let i = 1; i < parts.length; i++) {
          const record = directories.get(parts.slice(0, i).join("/"));
          if (!record)
            throw new Error("temporary directory ownership unavailable");
          records.push(record);
        }
        const errors: unknown[] = [];
        let value!: T;
        try {
          await verifyMany(records, true);
          value = await action(parts);
        } catch (error) {
          errors.push(error);
        }
        await closeDirectories(records.slice(2).reverse(), errors);
        if (errors.length) throw joinStageErrors(errors);
        return value;
      };
      const token: OwnedStage = {
        verify: () => verifyStage(stage),
        async openDestination() {
          await verifyStage(stage);
          let destinationClosed = false;
          const files = new Set<StageOutput>();
          const checkDestination = () => {
            if (destinationClosed) throw new Error("file already closed");
          };
          const dest: StageDestination = {
            async verify() {
              checkDestination();
              if (process.platform === "win32")
                await verifyMany([parent, ...directories.values()]);
              else
                for (const key of directories.keys())
                  await withAncestors(
                    key ? key + "/__stage_verify__" : "__stage_verify__",
                    async () => {},
                  );
            },
            async mkdirAll(rel, mode) {
              checkDestination();
              if (mode !== 0o700)
                throw new Error("unsupported staging directory mode");
              const parts = relative(rel);
              await verifyStage(stage);
              const borrowed: Directory[] = [];
              const errors: unknown[] = [];
              try {
                for (let i = 1; i <= parts.length; i++) {
                  const key = parts.slice(0, i).join("/");
                  const existing = directories.get(key);
                  if (existing) {
                    borrowed.push(existing);
                    await verify(existing, true);
                    continue;
                  }
                  const owner = directories.get(
                    parts.slice(0, i - 1).join("/"),
                  )!;
                  await verify(owner);
                  const leaf = parts[i - 1]!;
                  const record: Directory = {
                    physical: path.join(stage.physical, ...parts.slice(0, i)),
                    label: stageSpelling(
                      stage.label,
                      parts.slice(0, i).join(path.sep),
                    ),
                    parent: owner,
                    leaf,
                  };
                  try {
                    await fs.mkdir(nodeFsPath(await location(owner, leaf)), {
                      mode,
                    });
                  } catch (e) {
                    throw stageFsError("mkdirat", key, e);
                  }
                  directories.set(key, record);
                  stages.push(record);
                  borrowed.push(record);
                  await verify(record, true);
                  await verify(owner);
                }
              } catch (error) {
                errors.push(error);
              }
              await closeDirectories(borrowed.reverse(), errors);
              if (errors.length) throw joinStageErrors(errors);
            },
            async createExclusive(rel, mode) {
              checkDestination();
              if (mode !== 0o600)
                throw new Error("unsupported staging file mode");
              const parts = relative(rel);
              const label = stageSpelling(stage.label, parts.join(path.sep));
              let acquired: FileHandle | undefined;
              let handle: FileHandle;
              try {
                handle = await withAncestors(rel, async (parts) => {
                  const owner = directories.get(parts.slice(0, -1).join("/"))!;
                  const physical = await location(owner, parts.at(-1)!);
                  acquired = await native("openat", rel, () =>
                    fs.open(
                      nodeFsPath(physical),
                      constants.O_WRONLY |
                        constants.O_CREAT |
                        constants.O_EXCL |
                        (process.platform === "win32"
                          ? 0
                          : constants.O_NOFOLLOW),
                      mode,
                    ),
                  );
                  return acquired;
                });
              } catch (error) {
                const errors: unknown[] = [error];
                if (acquired) {
                  try {
                    await acquired.close();
                  } catch (close) {
                    errors.push(close);
                  }
                }
                throw joinStageErrors(errors);
              }
              let identity: BigIntStats;
              const verifyFile = () =>
                withAncestors(rel, async (parts) => {
                  const owner = directories.get(parts.slice(0, -1).join("/"))!;
                  const physical = await location(owner, parts.at(-1)!);
                  const observed = await observe(label, physical);
                  const native = await tag(physical);
                  if (
                    !observed.isFile() ||
                    observed.isSymbolicLink() ||
                    (native && (native.attributes & 0x400) !== 0) ||
                    !sameStageIdentity(identity, observed) ||
                    !sameStageIdentity(
                      identity,
                      await handle.stat({ bigint: true }),
                    )
                  )
                    throw changed();
                });
              try {
                identity = await handle.stat({ bigint: true });
                if (!identity.isFile()) throw new Error("not a regular file");
                await verifyFile();
              } catch (e) {
                const errors: unknown[] = [e];
                try {
                  await handle.close();
                } catch (close) {
                  errors.push(close);
                }
                throw joinStageErrors(errors);
              }
              let fileClosed = false;
              let started = false;
              const output: StageOutput = {
                async write(chunk) {
                  if (fileClosed) throw new Error("file already closed");
                  // Check pathname ownership once before the first write; retained
                  // descriptor authority serves subsequent chunks, then close rechecks.
                  if (!started) {
                    await verifyFile();
                    started = true;
                  }
                  return {
                    bytesWritten: (await handle.write(chunk)).bytesWritten,
                  };
                },
                async close() {
                  if (fileClosed) throw new Error("file already closed");
                  fileClosed = true;
                  const errors: unknown[] = [];
                  try {
                    await verifyFile();
                  } catch (e) {
                    errors.push(e);
                  }
                  try {
                    await handle.close();
                  } catch (e) {
                    errors.push(e);
                  }
                  files.delete(output);
                  if (errors.length) throw joinStageErrors(errors);
                },
              };
              files.add(output);
              return output;
            },
            async close() {
              if (destinationClosed) return;
              destinationClosed = true;
              const errors: unknown[] = [];
              for (const file of files)
                try {
                  await file.close();
                } catch (e) {
                  errors.push(e);
                }
              await closeDirectories(
                [...directories.values()].filter((record) => record !== stage),
                errors,
              );
              if (errors.length) throw joinStageErrors(errors);
            },
          };
          return dest;
        },
        async removeOwnedTree(retry = {}) {
          if (closed) throw new Error(`RemoveAll ${name}: file already closed`);
          const now = retry.now ?? (() => performance.now());
          const sleep =
            retry.sleep ??
            (async (ms: number) => {
              await setTimeout(ms);
            });
          const deadline = now() + 250;
          const delays = process.platform === "win32" ? [10, 20, 40, 80] : [];
          const missing = (error: unknown) =>
            (error as NodeJS.ErrnoException)?.code === "ENOENT";
          const walk = async (
            record: Directory,
            key: string,
          ): Promise<void> => {
            await verify(record, true);
            const entries = await readNames(
              record.label,
              record.handle
                ? await posixDescriptorAlias(record.handle)
                : record.physical,
            );
            await verify(record);
            for (const leaf of entries) {
              if (
                !leaf ||
                leaf === "." ||
                leaf === ".." ||
                leaf.includes("/") ||
                leaf.includes("\0") ||
                (process.platform === "win32" && /[\\:]/.test(leaf))
              )
                throw new Error("invalid staging entry name");
              await verify(record);
              const label = stageSpelling(record.label, leaf);
              const physical = await location(record, leaf);
              let info: BigIntStats;
              try {
                info = await observe(label, physical);
              } catch (e) {
                if (missing(e)) continue;
                throw e;
              }
              const native = await tag(physical);
              const reparse = !!native && (native.attributes & 0x400) !== 0;
              if (reparse || info.isSymbolicLink()) {
                if (native && (native.attributes & 0x10) !== 0)
                  await removeDirectory(label, physical);
                else await removeFile(label, physical);
              } else if (info.isDirectory()) {
                const childKey = key ? key + "/" + leaf : leaf;
                let child = directories.get(childKey);
                if (!child) {
                  child = {
                    label,
                    physical: path.join(stage.physical, ...childKey.split("/")),
                    info,
                    parent: record,
                    leaf,
                  };
                  directories.set(childKey, child);
                  stages.push(child);
                }
                await walk(child, childKey);
              } else await removeFile(label, physical);
              await verify(record);
            }
            await verify(record);
            const physical = await operational(record);
            await closeDirectory(record);
            await removeDirectory(record.label, physical);
          };
          for (let attempt = 0; ; attempt++) {
            try {
              await verify(parent);
              try {
                await verifyStage(stage);
              } catch (e) {
                if (stage.info && missing(e)) return;
                throw e;
              }
              await walk(stage, "");
              await verify(parent);
              return;
            } catch (e) {
              const code = (e as NodeJS.ErrnoException)?.code;
              const delay = delays[attempt];
              if (
                !["EBUSY", "EPERM"].includes(code ?? "") ||
                delay === undefined ||
                now() + delay > deadline
              )
                throw e;
              await sleep(delay);
              if (now() >= deadline) throw e;
            }
          }
        },
      };
      return token;
    },
    async close() {
      if (closed) return;
      closed = true;
      const errors: unknown[] = [];
      await closeDirectories([...stages, parent], errors);
      if (errors.length) throw joinStageErrors(errors);
    },
  };
}

export const sameStageIdentity = sameFileIdentity;
// Rooted file names append components without cleaning the supplied root spelling.
export function stageSpelling(directory: string, rel: string): string {
  const native = process.platform === "win32" ? rel.replaceAll("/", "\\") : rel;
  const separated =
    directory.endsWith("/") ||
    (process.platform === "win32" && directory.endsWith("\\"));
  return directory + (separated ? "" : path.sep) + native;
}

export function joinStageErrors(errors: readonly unknown[]): unknown {
  return errors.length === 1
    ? errors[0]
    : new AggregateError(
        errors,
        errors
          .map((e) => (e instanceof Error ? e.message : String(e)))
          .join("\n"),
      );
}
export function stageFsError(op: string, name: string, cause: unknown): Error {
  if (cause instanceof FilesystemError) return cause;
  if (cause instanceof Error && "code" in cause) {
    const code = String(cause.code);
    const detail =
      process.platform === "win32" ? undefined : posixNodeErrorText(code);
    const original = cause as NodeJS.ErrnoException;
    const lookup =
      original.path === undefined
        ? name
        : Buffer.isBuffer(original.path)
          ? decodeByteString(original.path)
          : String(original.path);
    const translated =
      detail === undefined
        ? fromNodeError(op, name, original, process.platform, lookup)
        : new FilesystemError(
            op,
            name,
            code === "ENOENT"
              ? "not-exist"
              : ["EACCES", "EPERM"].includes(code)
                ? "permission"
                : "other",
            detail,
            { cause },
          );
    // Unknown Node diagnostics can contain operational paths. Retain the native
    // cause, but expose only the caller's spelling in the rendered error.
    const raw = original.path;
    const privateName =
      raw === undefined
        ? undefined
        : Buffer.isBuffer(raw)
          ? decodeByteString(raw)
          : String(raw);
    const safe =
      privateName && translated.detail.includes(privateName)
        ? new FilesystemError(
            op,
            name,
            translated.kind,
            translated.detail.replaceAll(privateName, name),
            { cause },
          )
        : translated;
    return Object.assign(safe, { code });
  }
  return new FilesystemError(
    op,
    name,
    "other",
    cause instanceof Error ? cause.message : String(cause),
    { cause },
  );
}
