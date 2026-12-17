import { createHash } from "node:crypto";
import { fstatSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { endianness } from "node:os";
import { encodeByteString } from "../encoding/byte-string.ts";
import { lookPath } from "./resolve.ts";
import {
  PosixProcessCapabilityError,
  PosixProcessError,
  PosixProcessIdentityError,
} from "./posix-errors.ts";
import {
  createDarwinNative,
  darwinSignal,
  type DarwinEvent,
  type DarwinProcessOps,
} from "./posix-darwin-native.ts";
import { darwinPsDeps } from "./darwin-ps.ts";
import { pinnedKoffiVersion } from "./koffi-pin.ts";

export interface DarwinLibc {
  func(signature: string): (...args: any[]) => number;
}
export interface DarwinMemory {
  address(buffer: Buffer): bigint;
  errno(): number;
  sizeof(type: string): number;
  alignof(type: string): number;
}
interface Abi {
  profile: string;
  layouts: Record<string, { size: number; alignment: number }>;
  offsets: Record<string, number>;
  constants: Record<string, number>;
}

const hashes = {
  x64: "c8e9822e5ef06f5cfe673ae7c042cefce27a0e185615fd936cce3e4d453d2b6e",
  arm64: "1dba8427c9a47633edfd45d08873a35326e87d3a72bc42db5827f1061979ccbb",
};

function cString(text: string): Buffer {
  const bytes = Buffer.from(encodeByteString(text));
  if (bytes.includes(0)) throw new Error("process string contains a NUL byte");
  return Buffer.concat([bytes, Buffer.from([0])]);
}

/** Bind only captured Darwin profiles; libc owns the objects behind pointer slots. */
export function createDarwinLibcOps(
  libc: DarwinLibc,
  memory: DarwinMemory,
  arch: string,
): DarwinProcessOps {
  if (arch !== "x64" && arch !== "arm64")
    throw new PosixProcessCapabilityError("uncaptured Darwin ABI profile");
  const bytes = readFileSync(
    new URL(`./vectors/darwin-${arch}.json`, import.meta.url),
  );
  if (createHash("sha256").update(bytes).digest("hex") !== hashes[arch])
    throw new PosixProcessCapabilityError("Darwin ABI artifact hash mismatch");
  const abi: Abi = JSON.parse(bytes.toString());
  for (const [type, layout] of [
    ["void *", "pointer"],
    ["int", "int"],
  ] as const) {
    if (
      memory.sizeof(type) !== abi.layouts[layout]!.size ||
      memory.alignof(type) !== abi.layouts[layout]!.alignment
    )
      throw new PosixProcessCapabilityError("Darwin primitive ABI mismatch");
  }
  const c = (name: string) => abi.constants[name]!;
  const o = (name: string) => abi.offsets[name]!;
  const allocate = (name: string, count = 1) => {
    const layout = abi.layouts[name]!;
    const bytes = Buffer.alloc(layout.size * count);
    if (memory.address(bytes) % BigInt(layout.alignment) !== 0n)
      throw new PosixProcessCapabilityError(`unaligned Darwin ${name} storage`);
    return bytes;
  };
  const signatures = {
    spawn:
      "int posix_spawn(void *pid, const void *path, const void *actions, const void *attributes, const void **argv, const void **envp)",
    attributesInit: "int posix_spawnattr_init(void *attributes)",
    attributesDestroy: "int posix_spawnattr_destroy(void *attributes)",
    flags: "int posix_spawnattr_setflags(void *attributes, short flags)",
    group: "int posix_spawnattr_setpgroup(void *attributes, int group)",
    mask: "int posix_spawnattr_setsigmask(void *attributes, const void *mask)",
    defaults:
      "int posix_spawnattr_setsigdefault(void *attributes, const void *defaults)",
    actionsInit: "int posix_spawn_file_actions_init(void *actions)",
    actionsDestroy: "int posix_spawn_file_actions_destroy(void *actions)",
    chdir:
      "int posix_spawn_file_actions_addchdir_np(void *actions, const void *path)",
    dup: "int posix_spawn_file_actions_adddup2(void *actions, int source, int destination)",
    inherit:
      "int posix_spawn_file_actions_addinherit_np(void *actions, int fd)",
    actionClose: "int posix_spawn_file_actions_addclose(void *actions, int fd)",
    empty: "int sigemptyset(void *set)",
    fill: "int sigfillset(void *set)",
    disposition:
      "int sigaction(int signal, const void *action, void *previous)",
    open: "int open(const void *path, int flags)",
    close: "int close(int fd)",
    fcntl: "int fcntl(int fd, int command, ...)",
    pipe: "int pipe(void *pair)",
    kqueue: "int kqueue()",
    kevent:
      "int kevent(int kq, const void *changes, int nchanges, void *events, int nevents, const void *timeout)",
    waitid:
      "int waitid(unsigned int type, unsigned int id, void *info, int options)",
    waitpid: "int waitpid(int pid, void *status, int options)",
    kill: "int kill(int pid, int signal)",
  };
  const fn = Object.fromEntries(
    Object.entries(signatures).map(([name, signature]) => [
      name,
      libc.func(signature),
    ]),
  ) as Record<keyof typeof signatures, (...args: any[]) => number>;
  function system(name: string, call: () => number) {
    const result = call();
    const errno = result === -1 ? memory.errno() : 0;
    if (result === -1) throw new PosixProcessError(name, errno);
    return result;
  }
  function check(name: string, result: number) {
    if (result !== 0) throw new PosixProcessError(name, result);
  }
  const close = (fd: number) => {
    system("close", () => fn.close(fd));
  };
  function cloexec(fd: number) {
    const flags = system("fcntl", () =>
      fn.fcntl(fd, c("getDescriptorFlags"), "int", 0),
    );
    system("fcntl", () =>
      fn.fcntl(
        fd,
        c("setDescriptorFlags"),
        "int",
        flags | c("descriptorCloseOnExec"),
      ),
    );
  }
  function eventBuffer(event: DarwinEvent) {
    const buffer = allocate("kevent");
    buffer.writeBigUInt64LE(BigInt(event.ident), o("keventIdent"));
    buffer.writeInt16LE(event.filter, o("keventFilter"));
    buffer.writeUInt16LE(event.flags, o("keventFlags"));
    buffer.writeUInt32LE(event.fflags >>> 0, o("keventFflags"));
    buffer.writeBigInt64LE(BigInt(event.data), o("keventData"));
    return buffer;
  }
  return {
    close,
    cloexec,
    kqueue: () => system("kqueue", () => fn.kqueue()),
    register: (fd, event) =>
      system("kqueue registration", () =>
        fn.kevent(fd, eventBuffer(event), 1, null, 0, allocate("timespec")),
      ),
    poll(fd) {
      const events = allocate("kevent");
      const n = system("kevent", () =>
        fn.kevent(fd, null, 0, events, 1, allocate("timespec")),
      );
      if (n === 0) return [];
      if (n !== 1) throw new Error(`unexpected kqueue event count=${n}`);
      const ident = events.readBigUInt64LE(o("keventIdent"));
      const data = events.readBigInt64LE(o("keventData"));
      if (
        ident > BigInt(Number.MAX_SAFE_INTEGER) ||
        data > BigInt(Number.MAX_SAFE_INTEGER) ||
        data < BigInt(Number.MIN_SAFE_INTEGER)
      )
        throw new Error("invalid kqueue event integer");
      return [
        {
          ident: Number(ident),
          filter: events.readInt16LE(o("keventFilter")),
          flags: events.readUInt16LE(o("keventFlags")),
          fflags: events.readUInt32LE(o("keventFflags")),
          data: Number(data),
        },
      ];
    },
    waitid(pid, options) {
      const info = allocate("siginfo_t");
      system("waitid", () => fn.waitid(c("pidIdType"), pid, info, options));
      return {
        pid: info.readInt32LE(o("siginfoPid")),
        code: info.readInt32LE(o("siginfoCode")),
        status: info.readInt32LE(o("siginfoStatus")),
      };
    },
    waitpid(pid) {
      const status = allocate("int");
      const result = system("waitpid", () =>
        fn.waitpid(pid, status, c("waitNoHang")),
      );
      if (result === 0) return;
      if (result !== pid)
        throw new PosixProcessIdentityError(
          "waitpid returned unexpected child identity",
        );
      try {
        const value = status.readInt32LE();
        const signal = value & 0x7f;
        if (signal === 0)
          return { exitCode: (value >>> 8) & 0xff, signal: null };
        if (signal === 0x7f)
          throw new Error("waitpid returned nonterminal status");
        return { exitCode: null, signal: darwinSignal(signal) };
      } catch (cause) {
        throw new PosixProcessIdentityError(
          "waitpid consumed child with invalid status",
          { cause },
        );
      }
    },
    killGroup: (pid) => {
      system("group signal", () => fn.kill(-pid, c("sigkill")));
    },
    spawn(spec, stdio) {
      const borrowedInput =
        typeof spec.stdin === "object" ? spec.stdin.file : undefined;
      const borrowed = [
        ...(borrowedInput === undefined ? [] : [borrowedInput]),
        stdio.stdout,
        stdio.stderr,
      ].filter((fd): fd is number => fd !== "pipe");
      for (const fd of borrowed) {
        if (!Number.isInteger(fd) || fd < 0 || fd > 0x7fffffff)
          throw new Error("invalid native-int file descriptor");
        fstatSync(fd);
      }
      if (!Number.isFinite(spec.cleanupTimeoutMs) || spec.cleanupTimeoutMs <= 0)
        throw new Error("cleanup deadline must be positive and finite");
      for (const fd of [stdio.stdout, stdio.stderr])
        if (
          fd !== "pipe" &&
          (!Number.isInteger(fd) || fd < 0 || fd > 0x7fffffff)
        )
          throw new Error("invalid output descriptor");
      const command = spec.command.includes("/")
        ? spec.command
        : lookPath(spec.command, {
            env: process.env,
            cwd: process.cwd(),
            platform: "darwin",
          });
      const executable = cString(command);
      const cwd = cString(spec.cwd);
      const input =
        borrowedInput === undefined
          ? cString((spec.stdin as string | undefined) ?? "/dev/null")
          : undefined;
      const argv = [spec.command, ...spec.args].map(cString);
      const envp = Object.entries(spec.env).map(([key, value]) => {
        if (!key || key.includes("="))
          throw new Error("invalid process environment name");
        return cString(`${key}=${value}`);
      });
      const prior = allocate("sigaction");
      system("sigaction", () => fn.disposition(c("sigchld"), null, prior));
      if (
        prior.readBigUInt64LE(o("sigactionHandler")) ===
          BigInt(c("sigIgnore")) ||
        prior.readInt32LE(o("sigactionFlags")) & c("saNoChildWait")
      )
        throw new PosixProcessCapabilityError(
          "SIGCHLD disposition permits automatic reaping",
        );
      const attributes = allocate("spawnAttributes"),
        actions = allocate("spawnFileActions"),
        mask = allocate("sigset_t"),
        defaults = allocate("sigset_t"),
        pid = allocate("pid_t");
      const owned = new Set<number>();
      const readers: Partial<Record<"stdout" | "stderr", number>> = {};
      const errors: Error[] = [];
      let attrReady = false,
        actionsReady = false,
        spawned = false;
      const cleanup = (work: () => void) => {
        try {
          work();
        } catch (error) {
          errors.push(
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      };
      try {
        for (const fd of borrowed)
          system("fcntl validation", () =>
            fn.fcntl(fd, c("getDescriptorFlags"), "int", 0),
          );
        const copy = (fd: number) => {
          const result = system("fcntl", () =>
            fn.fcntl(fd, c("dupCloseOnExec"), "int", 3),
          );
          owned.add(result);
          return result;
        };
        let stdin =
          borrowedInput === undefined ? undefined : copy(borrowedInput);
        const fileOut =
          typeof stdio.stdout === "number" ? copy(stdio.stdout) : undefined;
        const fileErr =
          typeof stdio.stderr === "number" ? copy(stdio.stderr) : undefined;
        const pipe = (name: "stdout" | "stderr") => {
          const pair = allocate("int", 2);
          system("pipe", () => fn.pipe(pair));
          const read = pair.readInt32LE(0),
            write = pair.readInt32LE(4);
          owned.add(read);
          owned.add(write);
          readers[name] = read;
          cloexec(read);
          cloexec(write);
          return copy(write);
        };
        const out = fileOut ?? pipe("stdout"),
          err = fileErr ?? pipe("stderr");
        if (input !== undefined) {
          const source = system("open", () =>
            fn.open(input, c("openReadOnly") | c("openCloseOnExec")),
          );
          owned.add(source);
          stdin = copy(source);
        }
        check("posix_spawnattr_init", fn.attributesInit(attributes));
        attrReady = true;
        check("posix_spawn_file_actions_init", fn.actionsInit(actions));
        actionsReady = true;
        system("sigemptyset", () => fn.empty(mask));
        system("sigfillset", () => fn.fill(defaults));
        check("posix_spawnattr_setsigmask", fn.mask(attributes, mask));
        check(
          "posix_spawnattr_setsigdefault",
          fn.defaults(attributes, defaults),
        );
        check("posix_spawnattr_setpgroup", fn.group(attributes, 0));
        check(
          "posix_spawnattr_setflags",
          fn.flags(
            attributes,
            c("spawnSetpgroup") |
              c("spawnSetsigdef") |
              c("spawnSetsigmask") |
              c("spawnCloexecDefault"),
          ),
        );
        if (spec.cwd)
          check("posix_spawn_file_actions_addchdir_np", fn.chdir(actions, cwd));
        for (const [destination, fd] of [stdin, out, err].entries()) {
          check(
            "posix_spawn_file_actions_adddup2",
            fn.dup(actions, fd, destination),
          );
          check(
            "posix_spawn_file_actions_addinherit_np",
            fn.inherit(actions, destination),
          );
        }
        for (const fd of new Set([stdin, out, err]))
          check(
            "posix_spawn_file_actions_addclose",
            fn.actionClose(actions, fd),
          );
        check(
          "posix_spawn",
          fn.spawn(
            pid,
            executable,
            actions,
            attributes,
            [...argv, null],
            [...envp, null],
          ),
        );
        spawned = true;
      } catch (error) {
        errors.push(error instanceof Error ? error : new Error(String(error)));
      } finally {
        if (actionsReady)
          cleanup(() =>
            check(
              "posix_spawn_file_actions_destroy",
              fn.actionsDestroy(actions),
            ),
          );
        if (attrReady)
          cleanup(() =>
            check("posix_spawnattr_destroy", fn.attributesDestroy(attributes)),
          );
        for (const fd of [...owned].reverse()) {
          if (spawned && Object.values(readers).includes(fd)) continue;
          cleanup(() => close(fd));
        }
      }
      if (!spawned) {
        if (errors.length === 1) throw errors[0];
        throw new AggregateError(
          errors,
          errors.map((error) => error.message).join("; "),
        );
      }
      const value = pid.readInt32LE();
      if (value <= 0)
        throw new PosixProcessIdentityError(
          "successful posix_spawn returned invalid PID",
        );
      return { pid: value, setupErrors: errors, readFds: readers };
    },
  };
}

/** The Darwin architectures this owner may select in production. */
const qualifiedDarwinArches: readonly string[] = ["arm64"];

/** Refuses a Darwin architecture or endianness that has not passed native lifecycle qualification. */
export function requireQualifiedDarwinArch(
  arch: string,
  endian: "BE" | "LE" = endianness(),
): void {
  if (!qualifiedDarwinArches.includes(arch) || endian !== "LE")
    throw new PosixProcessCapabilityError(
      `Darwin ${arch} (${endian}) lifecycle profile is unqualified; qualified Darwin profiles: ${qualifiedDarwinArches.join(", ")} little endian`,
    );
}

/** Explicit candidate loader for captured Darwin ABI profiles. */
function loadDarwinNativeCandidate() {
  if (
    process.platform !== "darwin" ||
    endianness() !== "LE" ||
    !["x64", "arm64"].includes(process.arch)
  )
    throw new PosixProcessCapabilityError(
      "requires a captured Darwin little-endian profile",
    );
  const koffi: typeof import("koffi") = createRequire(import.meta.url)("koffi");
  if (koffi.version !== pinnedKoffiVersion())
    throw new PosixProcessCapabilityError(
      `requires pinned koffi ${pinnedKoffiVersion()}`,
    );
  return createDarwinNative(
    createDarwinLibcOps(
      koffi.load("/usr/lib/libSystem.B.dylib"),
      koffi,
      process.arch,
    ),
    darwinPsDeps(),
  );
}

/** Load only the natively qualified Darwin profile (arm64 little endian). */
export function loadDarwinNative() {
  if (process.platform !== "darwin")
    throw new PosixProcessCapabilityError(
      "requires a qualified Darwin profile",
    );
  requireQualifiedDarwinArch(process.arch, endianness());
  try {
    return loadDarwinNativeCandidate();
  } catch (cause) {
    if (cause instanceof PosixProcessCapabilityError) throw cause;
    throw new PosixProcessCapabilityError(
      "required pinned binding or libSystem symbols unavailable",
      { cause },
    );
  }
}
