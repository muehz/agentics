import { createRequire } from "node:module";
import { win32 as path } from "node:path";
import type { WindowsJobNativeOps } from "./windows-job-ledger.ts";
import { pinnedKoffiVersion } from "./koffi-pin.ts";

type NativeCall = (...args: unknown[]) => number | bigint;
type NativeLibrary = {
  func(name: string, result: string, parameters: string[]): NativeCall;
};

interface NativeLayout {
  size: number;
}

interface WindowsKoffi {
  version: string;
  struct(fields: Record<string, string>): NativeLayout;
  sizeof(type: string): number;
  alignof(type: string): number;
  load(path: string): NativeLibrary;
}

interface Options {
  platform?: NodeJS.Platform;
  arch?: NodeJS.Architecture;
  env?: NodeJS.ProcessEnv;
  load?: () => WindowsKoffi;
}

/** Job operations and the adapter's native adoption surface. */
export interface WindowsNative extends WindowsJobNativeOps {
  readonly layouts: Readonly<{
    pidListHeader: number;
    basicAccounting: number;
    completionPortAssociation: number;
  }>;
  openLauncher(pid: bigint): bigint;
  duplicateFrom(sourceProcess: bigint, handle: bigint): bigint;
  createCompletionPort(): bigint;
  associateCompletionPort(job: bigint, port: bigint, key: bigint): void;
  isInheritable(handle: bigint): boolean;
}

const require = createRequire(import.meta.url);
const PID_HEADER_BYTES = 8;
const POINTER_BYTES = 8;
const ACCOUNTING_BYTES = 48;
const PORT_ASSOCIATION_BYTES = 16;
const INVALID_HANDLE = 0xffffffffffffffffn;
const MEMBER_ACCESS = 0x00101000;
const PROCESS_DUP_HANDLE = 0x40;
const DUPLICATE_SAME_ACCESS = 0x2;
const HANDLE_FLAG_INHERIT = 0x1;
const WAIT_OBJECT_0 = 0;
const WAIT_TIMEOUT = 258;
const ERROR_INSUFFICIENT_BUFFER = 122;
const ERROR_MORE_DATA = 234;
const ERROR_NOT_SAME_OBJECT = 1656;
const JOB_BASIC_ACCOUNTING = 1;
const JOB_BASIC_PROCESS_IDS = 3;
const JOB_ASSOCIATE_COMPLETION_PORT = 7;

/** The host cannot supply a required Windows Job capability. */
class WindowsNativeCapabilityError extends Error {
  constructor(capability: string) {
    super(`Windows Job native operations unavailable: ${capability}`);
    this.name = "WindowsNativeCapabilityError";
  }
}

/** A failed Windows operation with its original last-error code. */
export class WindowsNativeError extends Error {
  readonly code: number;

  constructor(operation: string, code: number) {
    super(`${operation} failed (Windows error ${code})`);
    this.name = "WindowsNativeError";
    this.code = code;
  }
}

function systemDirectory(env: NodeJS.ProcessEnv): string {
  const root = Object.entries(env).find(
    ([name]) => name.toUpperCase() === "SYSTEMROOT",
  )?.[1];
  if (
    !root ||
    root.includes("\0") ||
    !path.isAbsolute(root) ||
    !/^(?:\\\\\?\\)?[a-z]:[\\/]$/i.test(path.parse(root).root)
  ) {
    throw new WindowsNativeCapabilityError("absolute SYSTEMROOT");
  }
  return path.join(root, "System32");
}

function defaultLoad(): WindowsKoffi {
  const koffi: typeof import("koffi") = require("koffi");
  return koffi;
}

function loadKoffi(load: () => WindowsKoffi) {
  let koffi: WindowsKoffi;
  try {
    koffi = load();
  } catch {
    throw new WindowsNativeCapabilityError("koffi");
  }
  if (koffi.version !== pinnedKoffiVersion())
    throw new WindowsNativeCapabilityError(
      `pinned koffi ${pinnedKoffiVersion()}`,
    );
  return koffi;
}

function nativeLayouts(koffi: WindowsKoffi): WindowsNative["layouts"] {
  try {
    const header = koffi.struct({ assigned: "uint32_t", listed: "uint32_t" });
    const accounting = koffi.struct({
      totalUserTime: "int64_t",
      totalKernelTime: "int64_t",
      periodUserTime: "int64_t",
      periodKernelTime: "int64_t",
      totalPageFaults: "uint32_t",
      totalProcesses: "uint32_t",
      activeProcesses: "uint32_t",
      totalTerminatedProcesses: "uint32_t",
    });
    const association = koffi.struct({ key: "uintptr_t", port: "uintptr_t" });
    if (
      koffi.sizeof("uintptr_t") === POINTER_BYTES &&
      koffi.alignof("uintptr_t") === POINTER_BYTES &&
      header.size === PID_HEADER_BYTES &&
      accounting.size === ACCOUNTING_BYTES &&
      association.size === PORT_ASSOCIATION_BYTES
    ) {
      return Object.freeze({
        pidListHeader: header.size,
        basicAccounting: accounting.size,
        completionPortAssociation: association.size,
      });
    }
  } catch {
    // Capability diagnostics omit native loader details, which may contain paths.
  }
  throw new WindowsNativeCapabilityError("native ABI");
}

function loadLibrary(koffi: WindowsKoffi, directory: string, name: string) {
  try {
    return koffi.load(path.join(directory, name));
  } catch {
    throw new WindowsNativeCapabilityError(name);
  }
}

function bind(
  library: NativeLibrary,
  name: string,
  result: string,
  ...parameters: string[]
) {
  try {
    return library.func(name, result, parameters);
  } catch {
    throw new WindowsNativeCapabilityError(name);
  }
}

function windowsNative(options: Options): WindowsNative {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  if (platform !== "win32" || (arch !== "x64" && arch !== "arm64"))
    throw new WindowsNativeCapabilityError("Windows x64 or arm64");
  const directory = systemDirectory(options.env ?? process.env);
  const koffi = loadKoffi(options.load ?? defaultLoad);
  const layouts = nativeLayouts(koffi);
  const kernel32 = loadLibrary(koffi, directory, "kernel32.dll");
  const kernelbase = loadLibrary(koffi, directory, "kernelbase.dll");
  const getLastError = bind(kernel32, "GetLastError", "uint32_t");
  const getCurrentProcess = bind(kernel32, "GetCurrentProcess", "uintptr_t");
  const openProcess = bind(
    kernel32,
    "OpenProcess",
    "uintptr_t",
    "uint32_t",
    "int32_t",
    "uint32_t",
  );
  const getProcessId = bind(kernel32, "GetProcessId", "uint32_t", "uintptr_t");
  const getProcessTimes = bind(
    kernel32,
    "GetProcessTimes",
    "int32_t",
    "uintptr_t",
    "void *",
    "void *",
    "void *",
    "void *",
  );
  const duplicateHandle = bind(
    kernel32,
    "DuplicateHandle",
    "int32_t",
    "uintptr_t",
    "uintptr_t",
    "uintptr_t",
    "void *",
    "uint32_t",
    "int32_t",
    "uint32_t",
  );
  const getHandleInformation = bind(
    kernel32,
    "GetHandleInformation",
    "int32_t",
    "uintptr_t",
    "void *",
  );
  const createIoCompletionPort = bind(
    kernel32,
    "CreateIoCompletionPort",
    "uintptr_t",
    "uintptr_t",
    "uintptr_t",
    "uintptr_t",
    "uint32_t",
  );
  const getQueuedCompletionStatus = bind(
    kernel32,
    "GetQueuedCompletionStatus",
    "int32_t",
    "uintptr_t",
    "void *",
    "void *",
    "void *",
    "uint32_t",
  );
  const queryInformationJob = bind(
    kernel32,
    "QueryInformationJobObject",
    "int32_t",
    "uintptr_t",
    "int32_t",
    "void *",
    "uint32_t",
    "void *",
  );
  const setInformationJob = bind(
    kernel32,
    "SetInformationJobObject",
    "int32_t",
    "uintptr_t",
    "int32_t",
    "void *",
    "uint32_t",
  );
  const isProcessInJob = bind(
    kernel32,
    "IsProcessInJob",
    "int32_t",
    "uintptr_t",
    "uintptr_t",
    "void *",
  );
  const compareObjectHandles = bind(
    kernelbase,
    "CompareObjectHandles",
    "int32_t",
    "uintptr_t",
    "uintptr_t",
  );
  const waitForSingleObject = bind(
    kernel32,
    "WaitForSingleObject",
    "uint32_t",
    "uintptr_t",
    "uint32_t",
  );
  const terminateJobObject = bind(
    kernel32,
    "TerminateJobObject",
    "int32_t",
    "uintptr_t",
    "uint32_t",
  );
  const closeHandle = bind(kernel32, "CloseHandle", "int32_t", "uintptr_t");

  const lastError = () => Number(getLastError());
  const failure = (operation: string) =>
    new WindowsNativeError(operation, lastError());

  function open(pid: bigint, access: number): bigint {
    if (pid <= 0n || pid > 0xffffffffn)
      throw new RangeError("Invalid Windows process ID");
    const handle = openProcess(access, 0, Number(pid));
    if (!handle) throw failure("OpenProcess");
    return BigInt(handle);
  }

  return {
    layouts,
    openLauncher: (pid) => open(pid, MEMBER_ACCESS | PROCESS_DUP_HANDLE),
    openMember: (pid) => open(pid, MEMBER_ACCESS),
    processId(handle) {
      const pid = getProcessId(handle);
      if (!pid) throw failure("GetProcessId");
      return BigInt(pid);
    },
    creationTime(handle) {
      const created = Buffer.alloc(8);
      if (
        !getProcessTimes(
          handle,
          created,
          Buffer.alloc(8),
          Buffer.alloc(8),
          Buffer.alloc(8),
        )
      )
        throw failure("GetProcessTimes");
      return created.readBigUInt64LE();
    },
    duplicateFrom(sourceProcess, handle) {
      const duplicate = Buffer.alloc(POINTER_BYTES);
      if (
        !duplicateHandle(
          sourceProcess,
          handle,
          getCurrentProcess(),
          duplicate,
          0,
          0,
          DUPLICATE_SAME_ACCESS,
        )
      )
        throw failure("DuplicateHandle");
      return duplicate.readBigUInt64LE();
    },
    isInheritable(handle) {
      const flags = Buffer.alloc(4);
      if (!getHandleInformation(handle, flags))
        throw failure("GetHandleInformation");
      return (flags.readUInt32LE() & HANDLE_FLAG_INHERIT) !== 0;
    },
    createCompletionPort() {
      const port = createIoCompletionPort(INVALID_HANDLE, 0n, 0n, 0);
      if (!port) throw failure("CreateIoCompletionPort");
      return BigInt(port);
    },
    associateCompletionPort(job, port, key) {
      const association = Buffer.alloc(PORT_ASSOCIATION_BYTES);
      association.writeBigUInt64LE(key);
      association.writeBigUInt64LE(port, POINTER_BYTES);
      if (
        !setInformationJob(
          job,
          JOB_ASSOCIATE_COMPLETION_PORT,
          association,
          association.length,
        )
      )
        throw failure("SetInformationJobObject");
    },
    drainPort(port, max) {
      const events: { message: number; pid: bigint }[] = [];
      const message = Buffer.alloc(4);
      const key = Buffer.alloc(POINTER_BYTES);
      const pid = Buffer.alloc(POINTER_BYTES);
      for (let index = 0; index < max; index++) {
        if (!getQueuedCompletionStatus(port, message, key, pid, 0)) {
          const code = lastError();
          if (code === WAIT_TIMEOUT) break;
          throw new WindowsNativeError("GetQueuedCompletionStatus", code);
        }
        events.push({
          message: message.readUInt32LE(),
          pid: pid.readBigUInt64LE(),
        });
      }
      return events;
    },
    queryPidList(job, slots) {
      if (!Number.isInteger(slots) || slots < 1 || slots > 4096)
        throw new RangeError("Invalid Windows Job PID-list capacity");
      const buffer = Buffer.alloc(PID_HEADER_BYTES + slots * POINTER_BYTES);
      const written = Buffer.alloc(4);
      if (
        !queryInformationJob(
          job,
          JOB_BASIC_PROCESS_IDS,
          buffer,
          buffer.length,
          written,
        )
      ) {
        const code = lastError();
        if (code === ERROR_MORE_DATA || code === ERROR_INSUFFICIENT_BUFFER)
          return { kind: "resize" };
        throw new WindowsNativeError("QueryInformationJobObject", code);
      }
      const byteLength = written.readUInt32LE();
      const assigned = buffer.readUInt32LE();
      const listed = buffer.readUInt32LE(4);
      // Return the reported bounds unchanged so the ledger can reject a malformed list.
      const available = Math.max(
        0,
        Math.floor((byteLength - PID_HEADER_BYTES) / POINTER_BYTES),
      );
      const pids = Array.from(
        { length: Math.min(available, listed, slots) },
        (_, index) =>
          buffer.readBigUInt64LE(PID_HEADER_BYTES + index * POINTER_BYTES),
      );
      return { kind: "list", byteLength, assigned, listed, pids };
    },
    queryAccounting(job) {
      const accounting = Buffer.alloc(ACCOUNTING_BYTES);
      const written = Buffer.alloc(4);
      if (
        !queryInformationJob(
          job,
          JOB_BASIC_ACCOUNTING,
          accounting,
          accounting.length,
          written,
        )
      )
        throw failure("QueryInformationJobObject");
      if (written.readUInt32LE() !== ACCOUNTING_BYTES)
        throw new Error("Invalid Windows Job accounting size");
      return {
        total: accounting.readUInt32LE(36),
        active: accounting.readUInt32LE(40),
      };
    },
    isProcessInJob(process, job) {
      const member = Buffer.alloc(4);
      if (!isProcessInJob(process, job, member))
        throw failure("IsProcessInJob");
      return member.readUInt32LE() !== 0;
    },
    compareObjects(a, b) {
      if (compareObjectHandles(a, b)) return true;
      const code = lastError();
      if (code === ERROR_NOT_SAME_OBJECT) return false;
      throw new WindowsNativeError("CompareObjectHandles", code);
    },
    waitZero(handle) {
      const status = waitForSingleObject(handle, 0);
      if (status === WAIT_OBJECT_0) return true;
      if (status === WAIT_TIMEOUT) return false;
      throw failure("WaitForSingleObject");
    },
    terminateJob(job, code) {
      if (!terminateJobObject(job, code)) throw failure("TerminateJobObject");
    },
    close(handle) {
      if (!closeHandle(handle)) throw failure("CloseHandle");
    },
  };
}

let defaultNative: WindowsNative | undefined;

/** Load the Windows Job binding for the first native operation. */
export function loadWindowsNative(options?: Options): WindowsNative {
  if (options) return windowsNative(options);
  return (defaultNative ??= windowsNative({}));
}
