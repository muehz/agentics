import { closeSync, constants as fsFlags, fstatSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { constants as osConstants } from "node:os";
import { getSystemErrorMessage } from "node:util";
import { encodeByteString } from "../encoding/byte-string.ts";
import { KOFFI_VERSION } from "../process/koffi-pin.ts";

type NativeCall = (...args: unknown[]) => number;
interface PosixKoffi {
  load(name: string | null): { func(signature: string): NativeCall };
  errno(): number;
}

interface Options {
  platform?: NodeJS.Platform;
  load?: () => PosixKoffi;
}

/** An owned POSIX descriptor and its diagnostic-only path. */
export interface PosixViewDescriptor {
  readonly fd: number;
  readonly path: string;
}

const require = createRequire(import.meta.url);
const nativeErrnos = Object.entries(osConstants.errno);

/** The host cannot provide a required rooted publication operation. */
export class RootedPublicationCapabilityError extends Error {
  constructor(reason: string) {
    super(`POSIX rooted publication unavailable: ${reason}`);
    this.name = "RootedPublicationCapabilityError";
  }
}

function loadKoffi(): PosixKoffi {
  const koffi: typeof import("koffi") = require("koffi");
  if (koffi.version !== KOFFI_VERSION)
    throw new Error("unexpected koffi version");
  return koffi;
}

function errnoError(errno: number, syscall: string, path: string) {
  const code =
    nativeErrnos.find(([, value]) => value === errno)?.[0] ?? `ERRNO_${errno}`;
  return Object.assign(
    new Error(errno > 0 ? getSystemErrorMessage(-errno) : code),
    { code, errno: -errno, syscall, path },
  );
}

function pathname(name: string, syscall: string): Buffer {
  if (name.includes("\0"))
    throw errnoError(osConstants.errno.EINVAL, syscall, name);
  return Buffer.concat([encodeByteString(name), Buffer.from([0])]);
}

function basename(name: string, syscall: string): Buffer {
  if (!name || name === "." || name === ".." || name.includes("/"))
    throw errnoError(osConstants.errno.EINVAL, syscall, name);
  return pathname(name, syscall);
}

function descriptorError(
  cause: unknown,
  syscall: string,
  path: string,
): NodeJS.ErrnoException {
  return Object.assign(
    cause instanceof Error ? cause : new Error(String(cause)),
    { syscall, path },
  );
}

function writeDescriptor(file: PosixViewDescriptor, data: Uint8Array): number {
  let written = 0;
  try {
    while (written < data.byteLength) {
      const count = writeSync(file.fd, data, written);
      if (count === 0) break;
      written += count;
    }
    return written;
  } catch (cause) {
    throw descriptorError(cause, "write", file.path);
  }
}

function closeDescriptor(file: PosixViewDescriptor): void {
  try {
    closeSync(file.fd);
  } catch (cause) {
    throw descriptorError(cause, "close", file.path);
  }
}

function validateRoot(root: PosixViewDescriptor): PosixViewDescriptor {
  try {
    if (!fstatSync(root.fd).isDirectory())
      throw errnoError(osConstants.errno.ENOTDIR, "open", root.path);
    return root;
  } catch (cause) {
    const error = descriptorError(cause, "open", root.path);
    try {
      closeDescriptor(root);
    } catch (closeError) {
      throw Object.assign(
        new AggregateError(
          [error, closeError],
          `${error.message}\n${(closeError as Error).message}`,
        ),
        {
          code: error.code,
          errno: error.errno,
          syscall: error.syscall,
          path: error.path,
        },
      );
    }
    throw error;
  }
}

/** Bind the four operations together before any descriptor may be opened. */
export function loadRootedPosix({
  platform = process.platform,
  load = loadKoffi,
}: Options = {}) {
  if (platform !== "linux" && platform !== "darwin")
    throw new RootedPublicationCapabilityError(`unsupported ${platform}`);
  let koffi: PosixKoffi;
  let libc: ReturnType<PosixKoffi["load"]>;
  try {
    koffi = load();
    libc = koffi.load(
      platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : null,
    );
  } catch {
    throw new RootedPublicationCapabilityError(
      `koffi ${KOFFI_VERSION} or the platform C library could not load`,
    );
  }

  function bind(name: string, parameters: string): NativeCall {
    try {
      return libc.func(`int ${name}(${parameters})`);
    } catch {
      throw new RootedPublicationCapabilityError(`missing ${name} symbol`);
    }
  }

  const open = bind("open", "const void *path, int flags, ...");
  const openat = bind("openat", "int dir, const void *path, int flags, ...");
  const linkat = bind(
    "linkat",
    "int src, const void *from, int dst, const void *to, int flags",
  );
  const unlinkat = bind("unlinkat", "int dir, const void *path, int flags");

  // Node does not expose O_CLOEXEC. The other flags come from the host ABI.
  const closeOnExec = platform === "darwin" ? 0x1000000 : 0x80000;
  const rootFlags = fsFlags.O_RDONLY | fsFlags.O_DIRECTORY | closeOnExec;
  const candidateFlags =
    fsFlags.O_WRONLY |
    fsFlags.O_CREAT |
    fsFlags.O_EXCL |
    fsFlags.O_NOFOLLOW |
    closeOnExec;

  return {
    openRootDir(path: string): PosixViewDescriptor {
      const fd = open(pathname(path, "open"), rootFlags);
      if (fd === -1) throw errnoError(koffi.errno(), "open", path);
      return validateRoot({ fd, path });
    },
    createCandidate(
      root: PosixViewDescriptor,
      name: string,
    ): PosixViewDescriptor {
      const path = basename(name, "openat");
      // Darwin arm64 places variadic arguments differently from fixed arguments.
      const fd = openat(root.fd, path, candidateFlags, "unsigned int", 0o600);
      if (fd === -1) throw errnoError(koffi.errno(), "openat", name);
      const separator = root.path.endsWith("/") ? "" : "/";
      return { fd, path: root.path + separator + name };
    },
    writeAll: writeDescriptor,
    closeFile: closeDescriptor,
    linkCandidate(
      root: PosixViewDescriptor,
      candidate: string,
      destination: string,
    ): void {
      const from = basename(candidate, "linkat");
      const to = basename(destination, "linkat");
      if (linkat(root.fd, from, root.fd, to, 0) === -1)
        throw Object.assign(errnoError(koffi.errno(), "linkat", candidate), {
          dest: destination,
        });
    },
    removeAt(root: PosixViewDescriptor, name: string): void {
      if (unlinkat(root.fd, basename(name, "unlinkat"), 0) === -1)
        throw errnoError(koffi.errno(), "unlinkat", name);
    },
    closeRoot: closeDescriptor,
  };
}

let operations: ReturnType<typeof loadRootedPosix> | undefined;
const native = () => (operations ??= loadRootedPosix());

export function openRootDir(path: string): PosixViewDescriptor {
  return native().openRootDir(path);
}

export function createCandidate(
  root: PosixViewDescriptor,
  name: string,
): PosixViewDescriptor {
  return native().createCandidate(root, name);
}

export const writeAll = writeDescriptor;
export const closeFile = closeDescriptor;

export function linkCandidate(
  root: PosixViewDescriptor,
  candidate: string,
  destination: string,
): void {
  native().linkCandidate(root, candidate, destination);
}

export function removeAt(root: PosixViewDescriptor, name: string): void {
  native().removeAt(root, name);
}

export const closeRoot = closeDescriptor;
