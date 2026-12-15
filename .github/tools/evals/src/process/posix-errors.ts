import { getSystemErrorName } from "node:util";
import { posixErrnoText } from "../platform/errno.ts";
import type {
  ManagedCleanupContext,
  ManagedExit,
  ManagedSpec,
  ManagedStdio,
} from "./types.ts";

/** The native lifecycle profile or a required libc facility is unqualified. */
export class PosixProcessCapabilityError extends Error {
  readonly code = "ERR_POSIX_PROCESS_CAPABILITY";

  constructor(message: string, options?: ErrorOptions) {
    super(`POSIX process capability: ${message}`, options);
    this.name = "PosixProcessCapabilityError";
  }
}

/** A libc operation failed; errno is captured before any other native call. */
export class PosixProcessError extends Error {
  readonly errno: number;
  readonly code: string;

  constructor(operation: string, errno: number) {
    const code = getSystemErrorName(-errno);
    super(`${operation}: ${code}: ${posixErrnoText(errno)}`);
    this.name = "PosixProcessError";
    this.errno = errno;
    this.code = code;
  }
}

/** The exact child is no longer waitable or its observed identity changed. */
export class PosixProcessIdentityError extends Error {
  readonly code = "ERR_POSIX_CHILD_IDENTITY";

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PosixProcessIdentityError";
  }
}

export interface NativeStart {
  pid: number;
  setupErrors: Error[];
  readFds?: Partial<Record<"stdout" | "stderr", number>>;
}

export interface PosixNative {
  readonly interrupted: number;
  /** The selected owner retains all cleanup causes under one absolute deadline. */
  readonly aggregateCleanupFailures?: true;
  spawnFiles(spec: ManagedSpec, stdio: ManagedStdio): NativeStart;
  observe(pid: number): ManagedExit | undefined;
  signalGroup(pid: number): void;
  reap(pid: number): ManagedExit | undefined;
  /** Release any observer resource still owned by the adapter. Linux waitid retains no descriptor. */
  closeObserver?(pid: number): void;
  classifyGroupSignal?(
    error: Error,
    pid: number,
    context?: ManagedCleanupContext,
  ): Promise<boolean>;
}
