import type { Readable } from "node:stream";

/** Output destinations are borrowed descriptors or bounded captures. */
export type ManagedOutput = { file: number } | { capture: number };

/** One command and the resources supplied by its caller. */
export interface ManagedSpec {
  command: string;
  args: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
  /** Caller keeps borrowed descriptors open through settlement; duplication shares their offset. */
  stdin?: string | { readonly file: number };
  stdout: ManagedOutput;
  stderr: ManagedOutput;
  /** Undefined disables the execution timer; cleanup retains its separate deadline. */
  timeoutMs?: number;
  signal?: AbortSignal;
  cleanupTimeoutMs: number;
}

export interface ManagedExit {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
}

/** Cleanup cause and one absolute deadline on the performance.now clock. */
export interface ManagedCleanupContext {
  naturalExit: boolean;
  deadlineMs: number;
  /** Retains observed failures if the controller's deadline beats this operation. */
  reportEarlyFailure?: (error: unknown) => void;
}

/** The adapter retains cleanup ownership until its launch promise settles. */
export interface ManagedChild {
  pid: number;
  launcherPid: number;
  targetPid: number;
  exit: Promise<ManagedExit>;
  killTree(context?: ManagedCleanupContext): Promise<void>;
  stdout: Readable | null;
  stderr: Readable | null;
}

export interface ManagedStdio {
  stdout: number | "pipe";
  stderr: number | "pipe";
}

/** Rejected launch promises must leave no child or cleanup resource unowned. */
export interface PlatformAdapter {
  launch(
    spec: ManagedSpec,
    stdio: ManagedStdio,
    launchSignal?: AbortSignal,
    cleanupContext?: () => ManagedCleanupContext | undefined,
  ): Promise<ManagedChild>;
}

/** The immutable terminal observation, including incomplete cleanup. */
export interface ManagedResult extends ManagedExit {
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  readonly stopped: boolean;
  readonly outputLimit: boolean;
  readonly pipeTimeout: boolean;
  readonly cleanupTimedOut: boolean;
  readonly errors: readonly string[];
  readonly errorCauses?: readonly unknown[];
  readonly captured: Readonly<{ stdout?: Buffer; stderr?: Buffer }>;
  readonly launcherPid: number | null;
  readonly targetPid: number | null;
}

export interface ManagedCommand {
  wait(): Promise<ManagedResult>;
  stop(): Promise<ManagedResult>;
}
