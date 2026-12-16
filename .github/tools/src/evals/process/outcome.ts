import { constants } from "node:os";
import type { ManagedExit, ManagedResult } from "./types.ts";

const managedFlags = [
  "cancelled",
  "timedOut",
  "stopped",
  "outputLimit",
  "pipeTimeout",
  "cleanupTimedOut",
] as const;

export type ManagedFlag = (typeof managedFlags)[number];

export interface ManagedOutcomeFacts {
  readonly terminal: boolean;
  readonly clean: boolean;
  readonly flags: readonly ManagedFlag[];
  readonly cancellationIndex: number;
  readonly residualCauses: readonly unknown[] | undefined;
  readonly residualErrors: readonly string[];
}

export function managedOutcomeFacts(
  result: ManagedResult,
  cancellation?: { readonly reason: unknown },
): ManagedOutcomeFacts {
  const { signal, exitCode, errors, errorCauses } = result;
  const flags = managedFlags.filter((flag) => result[flag]);
  const cancellationIndex = cancellation
    ? (errorCauses?.findIndex((cause) =>
        Object.is(cause, cancellation.reason),
      ) ?? -1)
    : -1;
  return {
    terminal: signal !== null || (exitCode !== null && exitCode !== 0),
    clean:
      exitCode === 0 &&
      signal === null &&
      errors.length === 0 &&
      flags.length === 0,
    flags,
    cancellationIndex,
    residualCauses: errorCauses?.filter(
      (_, index) => index !== cancellationIndex,
    ),
    residualErrors: errors.filter((_, index) => index !== cancellationIndex),
  };
}

export function asError(value: unknown): Error {
  let message: string;
  try {
    if (value instanceof Error) return value;
    message = String(value);
  } catch {
    message = "provider operation failed";
  }
  return new Error(message, { cause: value });
}

export function errorMessage(error: unknown): string {
  try {
    const message = asError(error).message;
    if (typeof message === "string") return message;
  } catch {
    // Diagnostic access must not replace the retained cause or interrupt cleanup.
  }
  return "provider operation failed";
}

// Render signal descriptions. Off Linux, use the two descriptions shared
// across the supported POSIX kernels.
const sharedSignalText: Partial<Record<NodeJS.Signals, string>> = {
  SIGKILL: "killed",
  SIGTERM: "terminated",
};
// Keep a description for every named Linux signal from 1 to 31.
// SIGIOT and SIGPOLL are aliases of SIGABRT and SIGIO.
const linuxSignalText: Partial<Record<NodeJS.Signals, string>> = {
  ...sharedSignalText,
  SIGHUP: "hangup",
  SIGINT: "interrupt",
  SIGQUIT: "quit",
  SIGILL: "illegal instruction",
  SIGTRAP: "trace/breakpoint trap",
  SIGABRT: "aborted",
  SIGIOT: "aborted",
  SIGBUS: "bus error",
  SIGFPE: "floating point exception",
  SIGUSR1: "user defined signal 1",
  SIGSEGV: "segmentation fault",
  SIGUSR2: "user defined signal 2",
  SIGPIPE: "broken pipe",
  SIGALRM: "alarm clock",
  SIGSTKFLT: "stack fault",
  SIGCHLD: "child exited",
  SIGCONT: "continued",
  SIGSTOP: "stopped (signal)",
  SIGTSTP: "stopped",
  SIGTTIN: "stopped (tty input)",
  SIGTTOU: "stopped (tty output)",
  SIGURG: "urgent I/O condition",
  SIGXCPU: "CPU time limit exceeded",
  SIGXFSZ: "file size limit exceeded",
  SIGVTALRM: "virtual timer expired",
  SIGPROF: "profiling timer expired",
  SIGWINCH: "window changed",
  SIGIO: "I/O possible",
  SIGPOLL: "I/O possible",
  SIGPWR: "power failure",
  SIGSYS: "bad system call",
};

// Use `signal N` when a numbered signal has no description. Keep the symbol
// for a name with no number on this host.
function undescribedSignalText(signal: NodeJS.Signals): string {
  const signals: Partial<Record<string, number>> = constants.signals;
  return `signal ${signals[signal] ?? signal}`;
}

/**
 * Renders a nonzero exit or terminal signal as a wait-failure line followed
 * by the process state. On Windows, a signal in the launcher observation
 * denotes an ended Job and is rendered as `exit status 1`.
 */
export function waitFailureText(
  observed: Pick<ManagedExit, "exitCode" | "signal">,
  platform: NodeJS.Platform,
): string {
  return `managed command wait failed\n${processStateText(observed, platform)}`;
}

/**
 * Renders the process state in an exit diagnostic using the same Windows
 * rule as waitFailureText.
 */
export function processStateText(
  observed: Pick<ManagedExit, "exitCode" | "signal">,
  platform: NodeJS.Platform,
): string {
  if (platform === "win32") {
    const code = observed.signal !== null ? 1 : (observed.exitCode ?? 0);
    // Render the large codes used for Windows exceptions in hexadecimal.
    return `exit status ${code >= 0x10000 ? `0x${code.toString(16)}` : code}`;
  }
  if (observed.signal !== null) {
    const names = platform === "linux" ? linuxSignalText : sharedSignalText;
    return `signal: ${names[observed.signal] ?? undescribedSignalText(observed.signal)}`;
  }
  return `exit status ${observed.exitCode}`;
}

/**
 * Renders the context error followed by its cancellation cause, when present.
 * An abort without a reason is a plain cancellation. `TimeoutError` reports
 * a deadline.
 */
export function contextText(reason: unknown): string {
  let name: unknown;
  try {
    name = (reason as { name?: unknown } | null | undefined)?.name;
  } catch {
    // A hostile reason still ended the context.
  }
  if (name === "TimeoutError") return "context deadline exceeded";
  if (name === "AbortError") return "context canceled";
  return `context canceled\n${errorMessage(reason)}`;
}
