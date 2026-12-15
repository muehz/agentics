// Linux access fallback adapted from Go 1.27.3 syscall.Faccessat (Go BSD license;
// see THIRD_PARTY_NOTICES.md). The exec.LookPath outer fallback belongs to resolve.
import fs from "node:fs";
import { createRequire } from "node:module";
import { constants, endianness } from "node:os";
import { getSystemErrorName } from "node:util";
import { KOFFI_VERSION } from "./koffi-pin.ts";

const E = constants.errno;
const require = createRequire(import.meta.url);

/** A required native binding or platform operation is unavailable on this host. */
export class PosixAccessCapabilityError extends Error {
  readonly code = "ERR_POSIX_ACCESS_CAPABILITY";

  constructor(message: string, options?: ErrorOptions) {
    super(`POSIX executable access capability: ${message}`, options);
    this.name = "PosixAccessCapabilityError";
  }
}

function requirePlatform(): void {
  if (
    !(
      process.platform === "linux" &&
      (process.arch === "x64" || process.arch === "arm64")
    ) &&
    !(
      process.platform === "darwin" &&
      (process.arch === "x64" || process.arch === "arm64")
    )
  ) {
    throw new PosixAccessCapabilityError(
      `unsupported ${process.platform}/${process.arch}`,
    );
  }
}

type NativeAccess = {
  syscall: (...args: unknown[]) => number;
  stat?: (...args: unknown[]) => number;
  errno: () => number;
  platform: NodeJS.Platform;
  arch: string;
};
let native: NativeAccess | undefined;

function binding(): NativeAccess {
  requirePlatform();
  if (native?.platform === process.platform && native.arch === process.arch) {
    return native;
  }
  try {
    const koffi: typeof import("koffi") = require("koffi");
    const libc = koffi.load(
      process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : null,
    );
    native = {
      syscall:
        process.platform === "darwin"
          ? libc.func(
              "int faccessat(int dirfd, const void *path, int mode, int flags)",
            )
          : libc.func("long syscall(long number, ...)"),
      errno: () => koffi.errno(),
      stat:
        process.platform === "darwin"
          ? libc.func(
              `int ${process.arch === "x64" ? "fstatat64" : "fstatat"}(int dirfd, const void *path, void *stat, int flags)`,
            )
          : undefined,
      platform: process.platform,
      arch: process.arch,
    };
    return native;
  } catch (cause) {
    throw new PosixAccessCapabilityError(
      `koffi ${KOFFI_VERSION} and its platform optional prebuild must be installed and loadable`,
      { cause },
    );
  }
}

// Selected Go 1.27.3: internal/syscall/unix/at_sysnum_linux.go and syscall's
// syscall_linux_*, zerrors_linux_* and zsysnum_linux_* for amd64 and arm64.
const AT_FDCWD = -100;
const AT_EACCESS = 0x200;
const SYS_FACCESSAT2 = 439;
const SYS_CAPGET = { x64: 125, arm64: 90 };
const STAT_ABI = {
  x64: { syscall: 262, mode: 24, uid: 28, gid: 32 },
  arm64: { syscall: 79, mode: 16, uid: 24, gid: 28 },
};
const O_PATH = 0x200000;
const O_DIRECTORY = { x64: 0x10000, arm64: 0x4000 };
const O_CLOEXEC = 0x80000;
// Apple XNU bsd/sys/fcntl.h: O_SEARCH = O_EXEC | O_DIRECTORY; no read access.
const DARWIN_O_SEARCH = 0x40100000;
const DARWIN_O_CLOEXEC = 0x01000000;
// Selected Go zerrors_darwin_{amd64,arm64}.go, common errno 1..105. Prefer
// EAGAIN over EWOULDBLOCK; ELAST is a range marker, not an error name.
const DARWIN_COMMON_ERRNO_NAMES =
  "EPERM ENOENT ESRCH EINTR EIO ENXIO E2BIG ENOEXEC EBADF ECHILD EDEADLK ENOMEM EACCES EFAULT ENOTBLK EBUSY EEXIST EXDEV ENODEV ENOTDIR EISDIR EINVAL ENFILE EMFILE ENOTTY ETXTBSY EFBIG ENOSPC ESPIPE EROFS EMLINK EPIPE EDOM ERANGE EAGAIN EINPROGRESS EALREADY ENOTSOCK EDESTADDRREQ EMSGSIZE EPROTOTYPE ENOPROTOOPT EPROTONOSUPPORT ESOCKTNOSUPPORT ENOTSUP EPFNOSUPPORT EAFNOSUPPORT EADDRINUSE EADDRNOTAVAIL ENETDOWN ENETUNREACH ENETRESET ECONNABORTED ECONNRESET ENOBUFS EISCONN ENOTCONN ESHUTDOWN ETOOMANYREFS ETIMEDOUT ECONNREFUSED ELOOP ENAMETOOLONG EHOSTDOWN EHOSTUNREACH ENOTEMPTY EPROCLIM EUSERS EDQUOT ESTALE EREMOTE EBADRPC ERPCMISMATCH EPROGUNAVAIL EPROGMISMATCH EPROCUNAVAIL ENOLCK ENOSYS EFTYPE EAUTH ENEEDAUTH EPWROFF EDEVERR EOVERFLOW EBADEXEC EBADARCH ESHLIBVERS EBADMACHO ECANCELED EIDRM ENOMSG EILSEQ ENOATTR EBADMSG EMULTIHOP ENODATA ENOLINK ENOSR ENOSTR EPROTO ETIME EOPNOTSUPP ENOPOLICY ENOTRECOVERABLE EOWNERDEAD".split(
    " ",
  );
const DARWIN_ERRNO_NAMES = {
  x64: DARWIN_COMMON_ERRNO_NAMES,
  arm64: [...DARWIN_COMMON_ERRNO_NAMES, "EQFULL"],
};

function bytes(path: Uint8Array): Buffer {
  return Buffer.from(path.buffer, path.byteOffset, path.byteLength);
}

function nativeErrno(error: unknown): number {
  if (
    error instanceof Error &&
    "errno" in error &&
    typeof error.errno === "number"
  ) {
    return Math.abs(error.errno);
  }
  throw error;
}

function pathError(errno: number, path: Uint8Array, syscall: string) {
  const code =
    process.platform === "darwin"
      ? (DARWIN_ERRNO_NAMES[process.arch === "arm64" ? "arm64" : "x64"][
          errno - 1
        ] ?? `ERRNO_${errno}`)
      : getSystemErrorName(-errno);
  return Object.assign(new Error(`${syscall}: ${code}`), {
    code,
    errno: -errno,
    syscall,
    path: Buffer.from(path),
  });
}

/** Follow original path bytes relative to a borrowed cwd fd without opening a file. */
export function statExecutablePath(
  path: Uint8Array,
  directoryFd?: number,
): { mode: number; uid: number; gid: number; isDirectory: boolean } {
  requirePlatform();
  const original = bytes(path);
  if (original.includes(0)) throw pathError(E.EINVAL, original, "stat");
  if (endianness() !== "LE") {
    throw new PosixAccessCapabilityError(
      "POSIX stat ABI requires little endian",
    );
  }
  if (process.platform === "darwin") {
    // Selected Go zsyscall/ztypes_darwin_{amd64,arm64}.go: x64 uses the
    // fstatat64 symbol; arm64 uses fstatat. Both Stat_t layouts are 144 bytes.
    const stat = Buffer.alloc(256);
    const access = binding();
    const result = access.stat!(
      directoryFd ?? -2,
      Buffer.concat([original, Buffer.from([0])]),
      stat,
      0,
    );
    const errno = access.errno();
    if (result !== 0) throw pathError(errno, original, "stat");
    const mode = stat.readUInt16LE(4);
    return {
      mode,
      uid: stat.readUInt32LE(16),
      gid: stat.readUInt32LE(20),
      isDirectory: (mode & 0o170000) === 0o040000,
    };
  }
  // Go 1.27.3 ztypes_linux_{amd64,arm64}.go defines the native Stat_t layouts.
  // The larger buffer covers both structures without adding a candidate fd or
  // pathname prefix that changes kernel resource, symlink or length limits.
  const abi = process.arch === "arm64" ? STAT_ABI.arm64 : STAT_ABI.x64;
  const stat = Buffer.alloc(256);
  const access = binding();
  const result = access.syscall(
    abi.syscall,
    "long",
    directoryFd ?? AT_FDCWD,
    "void *",
    Buffer.concat([original, Buffer.from([0])]),
    "void *",
    stat,
    "long",
    0,
  );
  const errno = access.errno();
  if (result !== 0) throw pathError(errno, original, "stat");
  const mode = stat.readUInt32LE(abi.mode);
  return {
    mode,
    uid: stat.readUInt32LE(abi.uid),
    gid: stat.readUInt32LE(abi.gid),
    isDirectory: (mode & 0o170000) === 0o040000,
  };
}

function dacOverride(access: NativeAccess): boolean {
  // The capability v3 ABI has two 32-bit header words and two data records,
  // each containing effective/permitted/inheritable 32-bit words.
  const header = Buffer.alloc(8);
  header.writeUInt32LE(0x20080522);
  const data = Buffer.alloc(24);
  const result = access.syscall(
    process.arch === "arm64" ? SYS_CAPGET.arm64 : SYS_CAPGET.x64,
    "void *",
    header,
    "void *",
    data,
  );
  access.errno();
  return result === 0 && (data.readUInt32LE(0) & 2) !== 0;
}

function groupMember(gid: number): boolean {
  try {
    return process.getgroups!().includes(gid);
  } catch {
    // Treat a failed group lookup as absence of supplementary membership.
    return false;
  }
}

/** Check effective X_OK on original path bytes, returning zero or native errno. */
export function effectiveExecutableAccess(
  path: Uint8Array,
  directoryFd?: number,
): number {
  requirePlatform();
  const original = bytes(path);
  if (original.includes(0)) return E.EINVAL;
  const access = binding();
  const terminated = Buffer.concat([original, Buffer.from([0])]);
  if (process.platform === "darwin") {
    // Selected Go 1.27.3 internal/syscall/unix/faccessat_darwin.go and
    // at_sysnum_darwin.go. Native Darwin execution remains unqualified.
    const result = access.syscall(directoryFd ?? -2, terminated, 1, 0x10);
    const errno = access.errno();
    return result === 0 ? 0 : errno;
  }
  const fd = directoryFd ?? AT_FDCWD;
  const result = access.syscall(
    SYS_FACCESSAT2,
    "long",
    fd,
    "void *",
    terminated,
    "long",
    1,
    "long",
    AT_EACCESS,
  );
  const errno = access.errno();
  if (result === 0) return 0;
  if (errno !== E.ENOSYS && errno !== E.EPERM) return errno;

  let stat: ReturnType<typeof statExecutablePath>;
  try {
    stat = statExecutablePath(original, fd);
  } catch (error) {
    if (error instanceof PosixAccessCapabilityError) throw error;
    return nativeErrno(error);
  }
  const uid = process.geteuid!();
  if (uid === 0 || dacOverride(access)) {
    return stat.mode & 0o111 ? 0 : E.EACCES;
  }
  if (uid === stat.uid) return stat.mode & 0o100 ? 0 : E.EACCES;
  if (process.getegid!() === stat.gid || groupMember(stat.gid)) {
    return stat.mode & 0o010 ? 0 : E.EACCES;
  }
  return stat.mode & 0o001 ? 0 : E.EACCES;
}

/** Own a search-only lookup cwd without reading it or changing process cwd. */
export function openLookupDirectory(path: Uint8Array): {
  readonly fd: number;
  close(): void;
} {
  requirePlatform();
  const original = bytes(path);
  if (original.includes(0)) {
    throw pathError(E.EINVAL, original, "open");
  }
  let fd: number;
  try {
    const directoryFlag =
      process.arch === "arm64" ? O_DIRECTORY.arm64 : O_DIRECTORY.x64;
    const flags =
      process.platform === "darwin"
        ? DARWIN_O_SEARCH | DARWIN_O_CLOEXEC
        : O_PATH | directoryFlag | O_CLOEXEC;
    fd = fs.openSync(original, flags);
  } catch (error) {
    // Node's error.path replacement-decodes Buffer names. Keep original bytes
    // for the caller that renders filesystem diagnostics.
    if (error instanceof Error) {
      Object.assign(error, { path: Buffer.from(original) });
    }
    throw error;
  }
  let closed = false;
  return {
    fd,
    close() {
      if (closed) return;
      closed = true;
      fs.closeSync(fd);
    },
  };
}
