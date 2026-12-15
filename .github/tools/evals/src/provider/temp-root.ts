export interface PromptFile {
  readonly fd: number;
  write(
    data: Uint8Array,
    position: number,
  ): Promise<{ bytesWritten: number; error?: unknown }>;
  close(): Promise<void>;
}

export interface PromptTempRoot {
  verifyRoot(): Promise<void>;
  createExclusive(name: string): Promise<PromptFile>;
  verifyLeaf(name: string, file: PromptFile): Promise<void>;
  removeOwned(name: string, file: PromptFile): Promise<void>;
  close(): Promise<void>;
}

function failure(op: string, name: string, cause: unknown): Error {
  if (cause instanceof Error && "code" in cause) {
    const code = String(cause.code);
    const detail =
      process.platform === "win32" ? undefined : posixNodeErrorText(code);
    if (detail !== undefined)
      return new FilesystemError(
        op,
        name,
        code === "ENOENT"
          ? "not-exist"
          : code === "EACCES" || code === "EPERM"
            ? "permission"
            : "other",
        detail,
        { cause },
      );
    return fromNodeError(op, name, cause as NodeJS.ErrnoException);
  }
  return new FilesystemError(
    op,
    name,
    "other",
    cause instanceof Error ? cause.message : String(cause),
    { cause },
  );
}

function joined(errors: unknown[]): unknown {
  return errors.length === 1
    ? errors[0]
    : new AggregateError(
        errors,
        errors
          .map((error) =>
            error instanceof Error ? error.message : String(error),
          )
          .join("\n"),
      );
}

const validName = (name: string) =>
  /^agentics-evals-stdin-[A-Z2-7]{26}$/.test(name);
const joinName = (directory: string, name: string) =>
  directory +
  (/[/\\]$/.test(directory) &&
  (process.platform === "win32" || directory.endsWith("/"))
    ? ""
    : process.platform === "win32"
      ? "\\"
      : "/") +
  name;

/**
 * Owns checked root/file identities. Stable aliases are resolved at open; observed
 * replacements fail closed. Namespace changes can race these checks, and renamed
 * roots are not followed. Windows retains checked identity without a directory fd.
 */
export async function openTempRoot(directory: string): Promise<PromptTempRoot> {
  let handle: FileHandle | undefined;
  let canonical: string;
  let identity: BigIntStats;
  try {
    canonical = decodeByteString(
      await fs.realpath(nodeFsPath(directory), { encoding: "buffer" }),
    );
    identity = await fs.lstat(nodeFsPath(canonical), { bigint: true });
    if (!identity.isDirectory() || identity.isSymbolicLink())
      throw new Error("not a directory");
    if (process.platform !== "win32") {
      handle = await fs.open(
        nodeFsPath(canonical),
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      const opened = await handle.stat({ bigint: true });
      const after = await fs.lstat(nodeFsPath(canonical), { bigint: true });
      if (
        !sameFileIdentity(opened, identity) ||
        !sameFileIdentity(after, identity) ||
        after.isSymbolicLink()
      )
        throw new Error("temporary root identity changed");
    }
  } catch (cause) {
    const failures: unknown[] = [failure("open", directory, cause)];
    if (handle) {
      try {
        await handle.close();
      } catch (close) {
        failures.push(close);
      }
    }
    throw joined(failures);
  }
  let closed = false;
  const files = new Map<
    PromptFile,
    { handle: FileHandle; identity?: BigIntStats; closed: boolean }
  >();
  const verifyRoot = async () => {
    if (closed) throw new Error("file already closed");
    const current = await fs.lstat(nodeFsPath(canonical), { bigint: true });
    if (
      !current.isDirectory() ||
      current.isSymbolicLink() ||
      !sameFileIdentity(current, identity) ||
      (handle &&
        !sameFileIdentity(await handle.stat({ bigint: true }), identity))
    )
      throw new Error("temporary root identity changed");
  };
  const operationalPath = async (name: string) =>
    handle
      ? (await posixDescriptorAlias(handle)) + "/" + name
      : joinName(canonical, name);
  return {
    verifyRoot,
    async createExclusive(name) {
      if (!validName(name)) throw new Error("invalid prompt input name");
      let native: FileHandle;
      try {
        await verifyRoot();
        native = await fs.open(
          nodeFsPath(await operationalPath(name)),
          constants.O_CREAT |
            constants.O_EXCL |
            constants.O_RDWR |
            (process.platform === "win32" ? 0 : constants.O_NOFOLLOW),
          0o600,
        );
      } catch (cause) {
        throw failure("openat", name, cause);
      }
      // Return ownership before any post-create metadata query can fail.
      const state: {
        handle: FileHandle;
        identity?: BigIntStats;
        closed: boolean;
      } = { handle: native, closed: false };
      const label = joinName(directory, name);
      const file: PromptFile = {
        get fd() {
          return native.fd;
        },
        async write(data, position) {
          if (state.closed)
            throw failure("write", label, new Error("file already closed"));
          try {
            const result = await native.write(
              data,
              0,
              data.byteLength,
              position,
            );
            return { bytesWritten: result.bytesWritten };
          } catch (cause) {
            throw failure("write", label, cause);
          }
        },
        async close() {
          if (state.closed)
            throw failure("close", label, new Error("file already closed"));
          state.closed = true;
          const failures: unknown[] = [];
          if (!state.identity) {
            try {
              state.identity = await native.stat({ bigint: true });
            } catch (cause) {
              failures.push(failure("stat", label, cause));
            }
          }
          try {
            await native.close();
          } catch (cause) {
            failures.push(failure("close", label, cause));
          }
          if (failures.length) throw joined(failures);
        },
      };
      files.set(file, state);
      return file;
    },
    async verifyLeaf(name, file) {
      const state = files.get(file);
      if (!state || state.closed)
        throw new Error("temporary file ownership unavailable");
      await verifyRoot();
      state.identity ??= await state.handle.stat({ bigint: true });
      const observed = await fs.lstat(nodeFsPath(await operationalPath(name)), {
        bigint: true,
      });
      if (
        !observed.isFile() ||
        observed.isSymbolicLink() ||
        !sameFileIdentity(observed, state.identity)
      )
        throw new Error("temporary file identity changed");
    },
    async removeOwned(name, file) {
      try {
        await verifyRoot();
        const state = files.get(file);
        if (!state?.identity)
          throw new Error("temporary file ownership unavailable");
        const location = await operationalPath(name);
        const observed = await fs.lstat(nodeFsPath(location), { bigint: true });
        if (
          !observed.isFile() ||
          observed.isSymbolicLink() ||
          !sameFileIdentity(observed, state.identity)
        )
          throw new Error("temporary file identity changed");
        await fs.unlink(nodeFsPath(location));
      } catch (cause) {
        throw failure("removeat", name, cause);
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      // Releasing the directory handle is best effort.
      if (handle) await handle.close().catch(() => {});
    },
  };
}
import { constants, type BigIntStats } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import { posixNodeErrorText } from "../platform/errno.ts";
import { fromNodeError, FilesystemError } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { posixDescriptorAlias } from "../storage/posix-root.ts";
import { sameFileIdentity } from "../storage/root-identity.ts";
