import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { constants, endianness } from "node:os";
import { encodeByteString } from "../encoding/byte-string.ts";
import { loadDarwinNative } from "./darwin-libc.ts";
import {
  PosixProcessCapabilityError,
  PosixProcessError,
  PosixProcessIdentityError,
  type PosixNative,
} from "./posix-errors.ts";
import { lookPath } from "./resolve.ts";
import type { ManagedExit, ManagedSpec, ManagedStdio } from "./types.ts";
import { pinnedKoffiVersion } from "./koffi-pin.ts";

export {
  PosixProcessCapabilityError,
  PosixProcessError,
  PosixProcessIdentityError,
  type PosixNative,
};

type LayoutName =
  | "pointer"
  | "int"
  | "pid_t"
  | "sigset_t"
  | "spawnAttributes"
  | "spawnFileActions"
  | "siginfo_t"
  | "sigaction";
type ConstantName =
  | "spawnSetpgroup"
  | "spawnSetsigdef"
  | "spawnSetsigmask"
  | "pidIdType"
  | "waitExited"
  | "waitNoHang"
  | "waitNoWait"
  | "childExited"
  | "childKilled"
  | "childDumped"
  | "sigchld"
  | "sigkill"
  | "sigIgnore"
  | "saNoChildWait"
  | "openCloseOnExec"
  | "openReadOnly"
  | "dupCloseOnExec"
  | "errnoInterrupted"
  | "errnoNoChild"
  | "errnoNoProcess";
interface Abi {
  profile: string;
  layouts: Record<LayoutName, { size: number; alignment: number }>;
  offsets: {
    siginfoCode: number;
    siginfoPid: number;
    siginfoStatus: number;
    sigactionHandler: number;
    sigactionFlags: number;
  };
  constants: Record<ConstantName, number>;
}

const require = createRequire(import.meta.url);
let cached: PosixNative | undefined;

/**
 * The glibc releases this owner may load. For each one the ABI generator was
 * compiled against that release and printed the manifest unchanged, libc
 * exports every called function under the same default symbol version, and
 * the lifecycle suites ran on it. Agreement between two releases says nothing
 * about a third, so a release joins the list only after the same three checks.
 */
export const qualifiedGlibcVersions: readonly string[] = ["2.41", "2.43"];

/** Refuses a glibc release that is not in the qualified list. */
export function requireQualifiedGlibc(version: string): void {
  if (!qualifiedGlibcVersions.includes(version))
    throw new PosixProcessCapabilityError(
      `glibc ${version} is unqualified; qualified releases: ${qualifiedGlibcVersions.join(", ")}`,
    );
}

function validateBorrowed(spec: ManagedSpec, stdio: ManagedStdio): void {
  for (const fd of [
    ...(typeof spec.stdin === "object" ? [spec.stdin.file] : []),
    stdio.stdout,
    stdio.stderr,
  ]) {
    if (fd === "pipe") continue;
    if (!Number.isInteger(fd) || fd < 0 || fd > 0x7fffffff)
      throw new Error("invalid native-int file descriptor");
    fstatSync(fd);
  }
}

function cString(value: string): Buffer {
  const bytes = Buffer.from(encodeByteString(value));
  if (bytes.includes(0)) throw new Error("process string contains a NUL byte");
  return Buffer.concat([bytes, Buffer.from([0])]);
}

function signalName(value: number): NodeJS.Signals {
  for (const [name, number] of Object.entries(constants.signals))
    if (number === value) return name as NodeJS.Signals;
  throw new PosixProcessCapabilityError(`unqualified exit signal ${value}`);
}

function decodeStatus(status: number): ManagedExit {
  const signal = status & 0x7f;
  if (signal === 0) return { exitCode: (status >>> 8) & 0xff, signal: null };
  if (signal === 0x7f) throw new Error("waitpid returned a nonterminal status");
  return { exitCode: null, signal: signalName(signal) };
}

/** Load only a compiler-checked and qualified POSIX profile. Children remain outside libuv. */
export function posixNative(
  spec?: ManagedSpec,
  stdio?: ManagedStdio,
): PosixNative {
  if (
    spec &&
    (!Number.isFinite(spec.cleanupTimeoutMs) || spec.cleanupTimeoutMs <= 0)
  )
    throw new Error("cleanup deadline must be positive and finite");
  if (spec && stdio) validateBorrowed(spec, stdio);
  if (cached) return cached;
  if (process.platform === "darwin") {
    cached = loadDarwinNative();
    return cached;
  }
  if (
    process.platform !== "linux" ||
    process.arch !== "x64" ||
    endianness() !== "LE"
  )
    throw new PosixProcessCapabilityError(
      "requires Linux/glibc x64 little endian",
    );

  try {
    const koffi: typeof import("koffi") = require("koffi");
    if (koffi.version !== pinnedKoffiVersion())
      throw new PosixProcessCapabilityError(
        `requires pinned koffi ${pinnedKoffiVersion()}`,
      );
    const libc = koffi.load("libc.so.6");
    const version = libc.func("const char *gnu_get_libc_version()");
    requireQualifiedGlibc(String(version()));
    const abi: Abi = JSON.parse(
      readFileSync(
        new URL("./vectors/linux-glibc-x64.json", import.meta.url),
        "utf8",
      ),
    );
    if (
      abi.profile !== "linux-glibc-x64-le" ||
      koffi.sizeof("void *") !== abi.layouts.pointer.size ||
      koffi.alignof("void *") !== abi.layouts.pointer.alignment ||
      koffi.sizeof("int") !== abi.layouts.int.size ||
      koffi.alignof("int") !== abi.layouts.int.alignment ||
      abi.layouts.pid_t.size !== abi.layouts.int.size
    )
      throw new PosixProcessCapabilityError(
        "manifest and native primitive ABI differ",
      );

    const fn = {
      spawn: libc.func(
        "int posix_spawn(void *pid, const void *path, const void *actions, const void *attributes, const void **argv, const void **envp)",
      ),
      attributesInit: libc.func("int posix_spawnattr_init(void *attributes)"),
      attributesDestroy: libc.func(
        "int posix_spawnattr_destroy(void *attributes)",
      ),
      setFlags: libc.func(
        "int posix_spawnattr_setflags(void *attributes, short flags)",
      ),
      setGroup: libc.func(
        "int posix_spawnattr_setpgroup(void *attributes, int pgroup)",
      ),
      setSignalMask: libc.func(
        "int posix_spawnattr_setsigmask(void *attributes, const void *mask)",
      ),
      setSignalDefaults: libc.func(
        "int posix_spawnattr_setsigdefault(void *attributes, const void *defaults)",
      ),
      actionsInit: libc.func(
        "int posix_spawn_file_actions_init(void *actions)",
      ),
      actionsDestroy: libc.func(
        "int posix_spawn_file_actions_destroy(void *actions)",
      ),
      changeDirectory: libc.func(
        "int posix_spawn_file_actions_addchdir_np(void *actions, const void *path)",
      ),
      duplicate: libc.func(
        "int posix_spawn_file_actions_adddup2(void *actions, int source, int destination)",
      ),
      closeFrom: libc.func(
        "int posix_spawn_file_actions_addclosefrom_np(void *actions, int from)",
      ),
      emptySignals: libc.func("int sigemptyset(void *set)"),
      fillSignals: libc.func("int sigfillset(void *set)"),
      signalAction: libc.func(
        "int sigaction(int signal, const void *action, void *previous)",
      ),
      fcntl: libc.func("int fcntl(int fd, int command, int argument)"),
      pipe: libc.func("int pipe2(void *fds, int flags)"),
      waitid: libc.func(
        "int waitid(int type, int id, void *info, int options)",
      ),
      waitpid: libc.func("int waitpid(int pid, void *status, int options)"),
      kill: libc.func("int kill(int pid, int signal)"),
    };
    const c = abi.constants;

    function allocate(name: LayoutName, count = 1): Buffer {
      const layout = abi.layouts[name];
      if (
        !Number.isSafeInteger(layout.size) ||
        layout.size <= 0 ||
        !Number.isSafeInteger(layout.alignment) ||
        layout.alignment <= 0 ||
        layout.size % layout.alignment !== 0
      )
        throw new PosixProcessCapabilityError(`invalid ${name} layout`);
      const buffer = Buffer.alloc(layout.size * count);
      if (koffi.address(buffer) % BigInt(layout.alignment) !== 0n)
        throw new PosixProcessCapabilityError(`unaligned ${name} storage`);
      return buffer;
    }

    function check(operation: string, code: number): number {
      if (code !== 0) throw new PosixProcessError(operation, code);
      return code;
    }

    function system(operation: string, call: () => number): number {
      const result = call();
      const errno = result === -1 ? koffi.errno() : 0;
      if (result === -1) throw new PosixProcessError(operation, errno);
      return result;
    }

    function vector(values: string[]): (Buffer | null)[] {
      return [...values.map(cString), null];
    }

    cached = {
      aggregateCleanupFailures: true,
      interrupted: c.errnoInterrupted,
      spawnFiles(spec, stdio) {
        validateBorrowed(spec, stdio);
        if (
          !Number.isFinite(spec.cleanupTimeoutMs) ||
          spec.cleanupTimeoutMs <= 0
        )
          throw new Error("cleanup deadline must be positive and finite");
        for (const fd of [stdio.stdout, stdio.stderr])
          if (fd !== "pipe" && (!Number.isSafeInteger(fd) || fd < 0))
            throw new Error("output descriptor must be a nonnegative integer");
        const command = spec.command.includes("/")
          ? spec.command
          : lookPath(spec.command, {
              env: process.env,
              cwd: process.cwd(),
              platform: "linux",
            });
        const executable = cString(command);
        const cwd = cString(spec.cwd);
        const argv = vector([spec.command, ...spec.args]);
        const envp = vector(
          Object.entries(spec.env).map(([name, value]) => {
            if (!name || name.includes("="))
              throw new Error("invalid process environment name");
            return `${name}=${value}`;
          }),
        );
        const borrowedInput =
          typeof spec.stdin === "object" ? spec.stdin.file : undefined;
        const input =
          borrowedInput === undefined
            ? cString((spec.stdin as string | undefined) ?? "/dev/null")
            : undefined;
        const prior = allocate("sigaction");
        system("sigaction", () => fn.signalAction(c.sigchld, null, prior));
        if (
          prior.readBigUInt64LE(abi.offsets.sigactionHandler) ===
            BigInt(c.sigIgnore) ||
          (prior.readInt32LE(abi.offsets.sigactionFlags) & c.saNoChildWait) !==
            0
        )
          throw new PosixProcessCapabilityError(
            "SIGCHLD disposition permits automatic reaping",
          );

        const attributes = allocate("spawnAttributes");
        const actions = allocate("spawnFileActions");
        const mask = allocate("sigset_t");
        const defaults = allocate("sigset_t");
        const pid = allocate("pid_t");
        const owned: number[] = [];
        const readFds: Partial<Record<"stdout" | "stderr", number>> = {};
        const errors: Error[] = [];
        let attributesReady = false;
        let actionsReady = false;
        let spawned = false;
        let primary: unknown;
        const cleanup = (action: () => void) => {
          try {
            action();
          } catch (error) {
            errors.push(
              error instanceof Error ? error : new Error(String(error)),
            );
          }
        };
        try {
          const copy = (fd: number) => {
            const duplicate = system("fcntl", () =>
              fn.fcntl(fd, c.dupCloseOnExec, 3),
            );
            owned.push(duplicate);
            return duplicate;
          };
          // Input must be secured before any output duplicates or pipes reuse fd numbers.
          let stdin =
            borrowedInput === undefined ? undefined : copy(borrowedInput);
          const fileOut =
            typeof stdio.stdout === "number" ? copy(stdio.stdout) : undefined;
          const fileErr =
            typeof stdio.stderr === "number" ? copy(stdio.stderr) : undefined;
          const pipeOutput = (name: "stdout" | "stderr") => {
            const pair = allocate("int", 2);
            // Only the parent read endpoint is later made nonblocking by Socket.
            system("pipe2", () => fn.pipe(pair, c.openCloseOnExec));
            const read = pair.readInt32LE(0);
            const write = pair.readInt32LE(abi.layouts.int.size);
            readFds[name] = read;
            owned.push(write);
            return copy(write);
          };
          const out = fileOut ?? pipeOutput("stdout");
          const err = fileErr ?? pipeOutput("stderr");
          if (input !== undefined) {
            const source = openSync(
              input.subarray(0, input.length - 1),
              c.openReadOnly | c.openCloseOnExec,
            );
            owned.push(source);
            stdin = copy(source);
          }
          check("posix_spawnattr_init", fn.attributesInit(attributes));
          attributesReady = true;
          check("posix_spawn_file_actions_init", fn.actionsInit(actions));
          actionsReady = true;
          system("sigemptyset", () => fn.emptySignals(mask));
          system("sigfillset", () => fn.fillSignals(defaults));
          check(
            "posix_spawnattr_setsigmask",
            fn.setSignalMask(attributes, mask),
          );
          check(
            "posix_spawnattr_setsigdefault",
            fn.setSignalDefaults(attributes, defaults),
          );
          check("posix_spawnattr_setpgroup", fn.setGroup(attributes, 0));
          check(
            "posix_spawnattr_setflags",
            fn.setFlags(
              attributes,
              c.spawnSetpgroup | c.spawnSetsigdef | c.spawnSetsigmask,
            ),
          );
          if (spec.cwd)
            check(
              "posix_spawn_file_actions_addchdir_np",
              fn.changeDirectory(actions, cwd),
            );
          [stdin, out, err].forEach((fd, destination) =>
            check(
              "posix_spawn_file_actions_adddup2",
              fn.duplicate(actions, fd, destination),
            ),
          );
          check(
            "posix_spawn_file_actions_addclosefrom_np",
            fn.closeFrom(actions, 3),
          );
          check(
            "posix_spawn",
            fn.spawn(pid, executable, actions, attributes, argv, envp),
          );
          spawned = true;
        } catch (error) {
          primary = error;
        } finally {
          if (actionsReady)
            cleanup(() => {
              check(
                "posix_spawn_file_actions_destroy",
                fn.actionsDestroy(actions),
              );
            });
          if (attributesReady)
            cleanup(() => {
              check(
                "posix_spawnattr_destroy",
                fn.attributesDestroy(attributes),
              );
            });
          for (const fd of owned.reverse()) cleanup(() => closeSync(fd));
          if (!spawned)
            for (const fd of Object.values(readFds))
              cleanup(() => closeSync(fd));
        }
        // POSIX leaves the output pid unspecified when spawn returns an error.
        const value = spawned ? pid.readInt32LE() : 0;
        if (primary !== undefined)
          errors.unshift(
            primary instanceof Error ? primary : new Error(String(primary)),
          );
        if (value <= 0) {
          if (errors.length === 1) throw errors[0];
          throw new AggregateError(errors, "native process launch failed");
        }
        return { pid: value, setupErrors: errors, readFds };
      },
      observe(pid) {
        const info = allocate("siginfo_t");
        try {
          system("waitid", () =>
            fn.waitid(
              c.pidIdType,
              pid,
              info,
              c.waitExited | c.waitNoHang | c.waitNoWait,
            ),
          );
        } catch (cause) {
          if (
            cause instanceof PosixProcessError &&
            cause.errno === c.errnoNoChild
          )
            throw new PosixProcessIdentityError(
              "waitid: owned child is no longer waitable",
              { cause },
            );
          throw cause;
        }
        const observed = info.readInt32LE(abi.offsets.siginfoPid);
        if (observed === 0) return;
        if (observed !== pid)
          throw new PosixProcessIdentityError(
            "waitid returned an unexpected child identity",
          );
        const code = info.readInt32LE(abi.offsets.siginfoCode);
        const status = info.readInt32LE(abi.offsets.siginfoStatus);
        if (code === c.childExited) return { exitCode: status, signal: null };
        if (code === c.childKilled || code === c.childDumped)
          return { exitCode: null, signal: signalName(status) };
        throw new Error("waitid returned a nonterminal observation");
      },
      signalGroup(pid) {
        try {
          system("group signal", () => fn.kill(-pid, c.sigkill));
        } catch (error) {
          if (!(
            error instanceof PosixProcessError &&
            error.errno === c.errnoNoProcess
          ))
            throw error;
        }
      },
      reap(pid) {
        const status = allocate("int");
        let observed: number;
        try {
          observed = system("waitpid", () =>
            fn.waitpid(pid, status, c.waitNoHang),
          );
        } catch (cause) {
          if (
            cause instanceof PosixProcessError &&
            cause.errno === c.errnoNoChild
          )
            throw new PosixProcessIdentityError(
              "waitpid: owned child is no longer waitable",
              { cause },
            );
          throw cause;
        }
        if (observed === 0) return;
        if (observed !== pid)
          throw new PosixProcessIdentityError(
            "waitpid returned an unexpected child identity",
          );
        return decodeStatus(status.readInt32LE());
      },
    };
    return cached;
  } catch (cause) {
    if (cause instanceof PosixProcessCapabilityError) throw cause;
    throw new PosixProcessCapabilityError(
      "required pinned binding or libc symbols unavailable",
      { cause },
    );
  }
}
