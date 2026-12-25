import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, fstatSync, openSync, renameSync } from "node:fs";
import { mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  compareBytes,
  simpleFoldKey,
  toLower,
  toUpper,
} from "../encoding/text.ts";
import { powershellChildEnvironment } from "./powershell-environment.ts";
import { buildInvocation } from "./resolve.ts";
import type {
  ManagedCleanupContext,
  ManagedExit,
  PlatformAdapter,
} from "./types.ts";
import { WindowsJobLedger } from "./windows-job-ledger.ts";
import { loadWindowsNative, type WindowsNative } from "./windows-native.ts";
import {
  createDirectoryChangeNotifier,
  invalidateWindowsManagedLauncher,
  isDefaultWindowsLauncherScript,
  resolveWindowsManagedLauncher,
  type WindowsManagedLauncherOptions,
} from "./windows-native-launcher.ts";

const launcher = fileURLToPath(
  new URL("./windows-launcher.ps1", import.meta.url),
);
const cleanupHelper = fileURLToPath(
  new URL("./windows-cleanup.ps1", import.meta.url),
);
// Unconfirmed cleanup keeps native process ownership until its actual exit.
const retainedProcesses = new Set<ChildProcess>();
const READY_LIMIT = 1024;
const PID_LIMIT = "4294967295";
const NATIVE_LIMIT = "18446744073709551615";
const NATURAL_SETTLE_MS = 250;
const SETTLE_POLL_MS = 20;
const defaultClock = () => performance.now();
// A deferrable release stops being awaited this long before the deadline, so
// its last poll expires strictly before the controller's own deadline timer.
const DEFERRABLE_RESERVE_MS = 2 * SETTLE_POLL_MS;
// Reserve enough of the startup budget for PowerShell fallback if a cold
// native-launcher compilation times out or is skipped.
const POWERSHELL_FALLBACK_RESERVE_MS = 6_000;
const failed = (reason: string, cause?: unknown) =>
  new Error(
    `windows job launcher failed: ${reason}`,
    cause === undefined ? undefined : { cause },
  );

function cleanupDeadlineFailure(reason: string, cause?: unknown): Error {
  const error = failed(reason, cause);
  error.name = "ManagedCleanupDeadlineError";
  return error;
}

/**
 * Names where a status release waited and what it was still waiting on, so a
 * cleanup deadline that discards a finished turn says which step held it.
 */
type StatusReleaseSite = {
  /** The call site: after Job completion, or after a terminal launcher exit. */
  after: string;
  /** The release step still pending when the deadline passed. */
  pending: () => string;
  /** True when the pending step may finish after the deadline without failing. */
  deferrable?: () => boolean;
};

function nextPollInterval(currentMs: number, maxMs: number): number {
  if (currentMs >= maxMs) return maxMs;
  if (currentMs <= 1) return Math.min(2, maxMs);
  if (currentMs <= 2) return Math.min(5, maxMs);
  if (currentMs <= 5) return Math.min(10, maxMs);
  return maxMs;
}

async function waitForStatusRelease(
  release: Promise<void>,
  deadlineMs: number,
  reportFailure: (error: unknown) => void,
  site: StatusReleaseSite,
  clock = () => performance.now(),
  sleep: (milliseconds: number) => Promise<void> = delay,
): Promise<void> {
  const budget = Math.max(0, Math.round(deadlineMs - clock()));
  let outcome: { failed: false } | { failed: true; error: unknown } | undefined;
  let detached = false;
  let wakeSleep: (() => void) | undefined;
  void release.then(
    () => {
      if (!detached && clock() < deadlineMs) {
        outcome = { failed: false };
        wakeSleep?.();
      }
    },
    (error) => {
      if (detached || clock() >= deadlineMs) return;
      outcome = { failed: true, error };
      reportFailure(error);
      wakeSleep?.();
    },
  );
  const directWake = sleep === delay;
  while (!outcome) {
    const remaining = deadlineMs - clock();
    // The release continues on its own; its late outcome is not reported.
    if (remaining <= DEFERRABLE_RESERVE_MS && site.deferrable?.()) {
      detached = true;
      return;
    }
    if (remaining <= 0)
      throw failed(
        `launcher resource cleanup deadline exceeded after ${site.after}; ` +
          `pending: ${site.pending()}; ${budget} ms of the cleanup budget remained when the release wait began`,
      );
    const waitMs = directWake
      ? site.deferrable
        ? remaining > DEFERRABLE_RESERVE_MS
          ? remaining - DEFERRABLE_RESERVE_MS
          : Math.min(SETTLE_POLL_MS, remaining)
        : remaining
      : site.deferrable && remaining > DEFERRABLE_RESERVE_MS
        ? Math.min(SETTLE_POLL_MS, remaining - DEFERRABLE_RESERVE_MS)
        : Math.min(SETTLE_POLL_MS, remaining);
    if (directWake) {
      const controller = new AbortController();
      wakeSleep = () => controller.abort();
      try {
        await delay(waitMs, undefined, { signal: controller.signal });
      } catch {
        // Woken early by release completion.
      } finally {
        wakeSleep = undefined;
      }
    } else {
      await sleep(waitMs);
    }
  }
  if (outcome.failed) throw outcome.error;
}

type JobCompletionOptions = {
  operations: Pick<WindowsNative, "queryAccounting" | "terminateJob">;
  ownedJob: bigint;
  ledger?: WindowsJobLedger;
  deadlineMs: number;
  isNaturalExit: () => boolean;
  waitForUnreleasedLauncher: () => Promise<boolean>;
  closeNative: () => unknown[];
  releaseStatus: () => Promise<void>;
  /** Names the release step still pending; "status release" when omitted. */
  pendingRelease?: () => string;
  /** True when only best-effort cleanup is pending, which may outlive the deadline. */
  releaseDeferrable?: () => boolean;
  operationErrors: readonly unknown[];
  reportFailure: (error: unknown) => void;
  clock?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
};

/** Complete an adopted Job using the same budget for settling, waiting, and release. */
export async function completeWindowsJob({
  operations,
  ownedJob,
  ledger,
  deadlineMs,
  isNaturalExit,
  waitForUnreleasedLauncher,
  closeNative,
  releaseStatus,
  pendingRelease = () => "status release",
  releaseDeferrable,
  operationErrors,
  reportFailure,
  clock = defaultClock,
  sleep = delay,
}: JobCompletionOptions): Promise<void> {
  const failures: unknown[] = [];
  const capture = (error: unknown) => {
    failures.push(error);
    reportFailure(error);
  };
  const useBackoff = clock === defaultClock && sleep === delay;
  const settleEnd = Math.min(deadlineMs, clock() + NATURAL_SETTLE_MS);
  let active: number | undefined;
  let settlePollMs = useBackoff ? 1 : SETTLE_POLL_MS;
  while (isNaturalExit()) {
    if (clock() < deadlineMs) {
      try {
        const accounting = operations.queryAccounting(ownedJob);
        if (
          !Number.isInteger(accounting.total) ||
          accounting.total > 0xffffffff ||
          !Number.isInteger(accounting.active) ||
          accounting.active < 0 ||
          accounting.active > accounting.total
        )
          throw failed("invalid Job accounting counters");
        active = accounting.active;
      } catch (error) {
        capture(error);
        break;
      }
      if (active === 0) break;
    }
    const remaining = settleEnd - clock();
    if (remaining <= 0) {
      if (active !== undefined)
        capture(
          failed(`Job retained ${active} active members after natural exit`),
        );
      break;
    }
    await sleep(Math.min(settlePollMs, remaining));
    if (useBackoff)
      settlePollMs = nextPollInterval(settlePollMs, SETTLE_POLL_MS);
  }
  if (active !== 0) {
    // Use the adopted Job for every termination after ownership transfers.
    try {
      operations.terminateJob(ownedJob, 1);
    } catch (error) {
      capture(error);
    }
  }
  let complete = false;
  if (ledger) {
    const result = await ledger.waitComplete(deadlineMs, reportFailure);
    complete = result.complete;
    if (!result.complete) {
      // The ledger appends the deadline cause after any observer failures.
      if (result.deadline) {
        failures.push(...result.failures.slice(0, -1));
        capture(
          cleanupDeadlineFailure(
            "Job completion deadline exceeded",
            result.failures.at(-1),
          ),
        );
      } else failures.push(...result.failures);
    }
  } else {
    try {
      complete = await waitForUnreleasedLauncher();
    } catch (error) {
      capture(error);
    }
  }
  if (complete) {
    for (const failure of closeNative()) capture(failure);
    try {
      await waitForStatusRelease(
        releaseStatus(),
        deadlineMs,
        reportFailure,
        {
          after: "Job completion",
          pending: pendingRelease,
          deferrable: releaseDeferrable,
        },
        clock,
        sleep,
      );
    } catch (error) {
      failures.push(error);
    }
  } else {
    if (!failures.length)
      capture(
        clock() >= deadlineMs
          ? cleanupDeadlineFailure("Job completion deadline exceeded")
          : failed("Job completion could not be confirmed"),
      );
    // Observe quiescence once after publication. When observation cannot
    // confirm it, close is the best-effort kill-on-close backstop.
    setImmediate(() => {
      try {
        ledger?.observeRelease();
      } catch {
        // The foreground result already carries the incomplete guarantee.
      } finally {
        try {
          closeNative();
        } catch {
          // Deferred close errors cannot change the published result.
        }
      }
    });
    void releaseStatus().catch(() => {});
  }
  failures.unshift(...operationErrors);
  if (failures.length === 1) throw failures[0];
  if (failures.length)
    throw new AggregateError(
      failures,
      "windows job launcher failed: cleanup incomplete",
    );
}

function hostValue(name: string): string | undefined {
  const key = Object.keys(process.env).find((entry) => toUpper(entry) === name);
  return key === undefined ? undefined : process.env[key];
}

/** The environment of the Windows PowerShell that runs the managed Job launcher. */
export function windowsLauncherEnvironment(
  root: string,
  statusDirectory: string,
  host: (name: string) => string | undefined = hostValue,
): Record<string, string> {
  return powershellChildEnvironment(
    {
      SYSTEMROOT: root,
      TEMP: host("TEMP") ?? tmpdir(),
      TMP: host("TMP") ?? tmpdir(),
      AGENTICS_LAUNCH_STATUS: statusDirectory,
    },
    host,
  );
}

/** The environment of the Windows PowerShell that runs the cleanup helper. */
export function windowsCleanupHelperEnvironment(
  root: string,
  host: (name: string) => string | undefined = hostValue,
): Record<string, string> {
  return powershellChildEnvironment(
    {
      SYSTEMROOT: root,
      TEMP: host("TEMP") ?? tmpdir(),
      TMP: host("TMP") ?? tmpdir(),
    },
    host,
  );
}

async function diagnostic(
  directory: string,
  fallback: string,
): Promise<string> {
  try {
    const text = (
      await readFile(path.join(directory, "error.txt"), "utf8")
    ).trim();
    return /^launcher [a-z ]+ failed$/.test(text)
      ? text
      : "invalid launcher diagnostic";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return fallback;
  }
}

export type WindowsNativeLauncherResolver = (
  systemRoot: string,
  env: Readonly<Record<string, string>>,
  options?: WindowsManagedLauncherOptions,
) => Promise<string | null> | string | null;

/** Construct an adapter with a bounded handshake and lazy Windows bindings. */
export const createWindowsAdapter = ({
  readyTimeoutMs = 30_000,
  loadNative = loadWindowsNative,
  useNativeLauncher = true,
  resolveNativeLauncher = resolveWindowsManagedLauncher,
}: {
  readyTimeoutMs?: number;
  loadNative?: () => WindowsNative;
  useNativeLauncher?: boolean;
  resolveNativeLauncher?: WindowsNativeLauncherResolver;
} = {}): PlatformAdapter => ({
  async launch(spec, stdio, launchSignal, getCleanupContext) {
    const checkCancelled = () => {
      if (launchSignal?.aborted) throw launchSignal.reason;
    };
    checkCancelled();
    if (process.platform !== "win32") throw failed("Windows is required");
    for (const fd of [
      ...(typeof spec.stdin === "object" ? [spec.stdin.file] : []),
      stdio.stdout,
      stdio.stderr,
    ]) {
      if (fd === "pipe") continue;
      if (!Number.isInteger(fd) || fd < 0 || fd > 0x7fffffff)
        throw failed("invalid native-int file descriptor");
      fstatSync(fd);
    }
    if (
      (spec.timeoutMs !== undefined &&
        (!Number.isFinite(spec.timeoutMs) || spec.timeoutMs <= 0)) ||
      !Number.isFinite(spec.cleanupTimeoutMs) ||
      spec.cleanupTimeoutMs <= 0 ||
      !Number.isSafeInteger(readyTimeoutMs) ||
      readyTimeoutMs <= 0 ||
      readyTimeoutMs > 0x7fffffff
    )
      throw failed("positive finite deadlines are required");
    const hostRoot = hostValue("SYSTEMROOT");
    if (!hostRoot) throw failed("SYSTEMROOT is unavailable");
    // A relative root would resolve the helper binary against the working directory.
    if (
      !path.win32.isAbsolute(hostRoot) ||
      !path.win32.parse(hostRoot).root.includes(":")
    )
      throw failed("absolute SYSTEMROOT is required");
    const root = hostRoot;
    if (
      [
        spec.command,
        spec.cwd,
        ...spec.args,
        ...Object.entries(spec.env).flat(),
      ].some((value) => value.includes("\0")) ||
      Object.keys(spec.env).some((key) => !key || key.includes("="))
    )
      throw failed("invalid invocation");
    const invocation = buildInvocation(spec, "win32", spec.env);
    if (invocation.commandLine.length + 1 > 32767)
      throw failed("command line is too long");
    const names = new Map<string, [string, string]>();
    for (const [name, value] of Object.entries(spec.env)) {
      const key = toLower(name);
      // Keep the final occurrence's position before the stable sort.
      names.delete(key);
      names.set(key, [name, value]);
    }
    const entries = [...names.values()];
    if (
      !entries.some(
        ([name]) => simpleFoldKey(name) === simpleFoldKey("SYSTEMROOT"),
      )
    )
      entries.push(["SYSTEMROOT", root]);
    const environment = entries
      .sort(([a], [b]) => compareBytes(toUpper(a), toUpper(b)))
      .map(([key, value]) => `${key}=${value}`);
    const deadline =
      performance.now() + Math.min(spec.timeoutMs ?? Infinity, readyTimeoutMs);
    const checkStartup = () => {
      checkCancelled();
      if (getCleanupContext?.()) throw failed("startup cleanup requested");
      if (performance.now() >= deadline)
        throw failed("startup deadline exceeded");
    };
    checkCancelled();
    const directory = await mkdtemp(path.join(tmpdir(), "agentics-eval-job-"));
    let child: ChildProcess | undefined;
    // Node resumes unread pipes on child exit. Keep them in readable mode until
    // launch hands off to captureOutput, even if exit beats target.accepted.
    const holdPipe = () => {};
    let input: number | undefined;
    let ownedInput: number | undefined;
    let native: WindowsNative | undefined;
    let launcherHandle: bigint | undefined;
    let job: bigint | undefined;
    let jobVerified = false;
    let port: bigint | undefined;
    let ledger: WindowsJobLedger | undefined;
    let drain: ReturnType<typeof setInterval> | undefined;
    let fallbackDeadline: number | undefined;
    const closeInput = () => {
      const fd = ownedInput;
      ownedInput = undefined;
      if (fd !== undefined) closeSync(fd);
    };
    const operationErrors: Error[] = [];
    const helperClosures: Promise<void>[] = [];
    let terminal: (ManagedExit & { error?: Error }) | undefined;
    function reportFailure(error: unknown, context?: ManagedCleanupContext) {
      (getCleanupContext?.() ?? context)?.reportEarlyFailure?.(error);
    }
    let resolveExit!: (value: ManagedExit & { error?: Error }) => void;
    const rawExit = new Promise<ManagedExit & { error?: Error }>((resolve) => {
      resolveExit = resolve;
    });
    let cleaned: Promise<void> | undefined;
    const cleanup = () =>
      (cleaned ??= rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 10,
      }));
    let released: Promise<void> | undefined;
    // Which release step is still outstanding, for the cleanup deadline diagnostic.
    let releaseStep = "launcher raw exit";
    const pendingRelease = () => releaseStep;
    // Only the status directory removal is best effort; exits and helpers are not.
    let removing = false;
    const releaseAfterExit = () =>
      (released ??= rawExit.then(async () => {
        releaseStep = `${helperClosures.length} pre-adoption helper closure(s)`;
        await Promise.all(helperClosures);
        releaseStep = `removal of the launcher directory ${directory}`;
        removing = true;
        try {
          await cleanup();
        } finally {
          releaseStep = "none (released after the deadline)";
          if (child) retainedProcesses.delete(child);
        }
      }));
    const observe = (value: ManagedExit & { error?: Error }) => {
      if (terminal) return;
      terminal = value;
      clearInterval(drain);
      resolveExit(value);
    };
    async function waitExit(end: number): Promise<boolean> {
      if (terminal) return true;
      const remaining = end - performance.now();
      if (remaining <= 0) return false;
      const controller = new AbortController();
      const timeout = delay(remaining, false as const, {
        signal: controller.signal,
      }).catch(() => false as const);
      try {
        return await Promise.race([rawExit.then(() => true as const), timeout]);
      } finally {
        controller.abort();
      }
    }
    function decimal(value: unknown, maximum: string): value is string {
      return (
        typeof value === "string" &&
        /^(0|[1-9][0-9]*)$/.test(value) &&
        (value.length < maximum.length ||
          (value.length === maximum.length && value <= maximum))
      );
    }
    async function readBounded(name: string, limit: number): Promise<string> {
      const file = await open(path.join(directory, name), "r");
      try {
        const buffer = Buffer.alloc(limit + 1);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
        if (bytesRead > limit) throw failed("oversized startup metadata");
        return new TextDecoder("utf-8", { fatal: true }).decode(
          buffer.subarray(0, bytesRead),
        );
      } finally {
        await file.close();
      }
    }
    async function startupFile(
      name: string,
      limit: number,
      stage: string,
    ): Promise<string | undefined> {
      try {
        return await readBounded(name, limit);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          return undefined;
        throw failed(stage);
      }
    }
    function metadata(
      text: string,
      fields: string,
      stage: string,
    ): Record<string, unknown> {
      try {
        const record = JSON.parse(text);
        if (
          record &&
          typeof record === "object" &&
          !Array.isArray(record) &&
          Object.keys(record).sort().join(",") === fields &&
          record.version === 1
        )
          return record;
      } catch {
        // Raw metadata and parser diagnostics stay in the private directory.
      }
      throw failed(stage);
    }
    async function publish(name: string, record: object) {
      const pending = path.join(directory, `${name}.tmp`);
      checkStartup();
      const file = await open(pending, "wx", 0o600);
      try {
        try {
          await file.writeFile(JSON.stringify(record));
        } finally {
          await file.close();
        }
        checkStartup();
        renameSync(pending, path.join(directory, name));
      } catch (error) {
        try {
          await rm(pending, { force: true });
        } catch (releaseError) {
          throw new AggregateError(
            [error, releaseError],
            "windows acknowledgement cleanup failed",
          );
        }
        throw error;
      }
    }
    async function identity(
      end: number,
    ): Promise<Record<string, string> | undefined> {
      let pollMs = 1;
      while (!terminal) {
        try {
          const text = await readBounded("job.json", 4096);
          if (terminal) return undefined;
          const record = metadata(
            text,
            "creationTime,jobHandle,launcherPid,version",
            "invalid cleanup identity",
          );
          if (
            !decimal(record.launcherPid, PID_LIMIT) ||
            record.launcherPid === "0" ||
            !decimal(record.creationTime, NATIVE_LIMIT) ||
            !decimal(record.jobHandle, NATIVE_LIMIT) ||
            record.jobHandle === "0" ||
            record.launcherPid !== String(child?.pid)
          )
            throw failed("invalid cleanup identity");
          return {
            launcherPid: record.launcherPid,
            creationTime: record.creationTime,
            jobHandle: record.jobHandle,
          };
        } catch (error) {
          if (terminal) return undefined;
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        const remaining = end - performance.now();
        if (remaining <= 0)
          throw failed("cleanup identity unavailable within deadline");
        const controller = new AbortController();
        const timeout = delay(
          Math.min(pollMs, Math.max(1, remaining)),
          undefined,
          {
            signal: controller.signal,
          },
        ).catch(() => {});
        try {
          await Promise.race([rawExit, timeout]);
        } finally {
          controller.abort();
        }
        pollMs = nextPollInterval(pollMs, 20);
      }
      return undefined;
    }
    async function backup(end: number): Promise<void> {
      const record = await identity(end);
      if (terminal || !record) return;
      const remaining = Math.floor(end - performance.now());
      if (remaining <= 0) throw failed("cleanup helper deadline exceeded");
      const helper = spawn(
        path.join(
          root,
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe",
        ),
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          cleanupHelper,
        ],
        {
          windowsHide: true,
          detached: false,
          env: windowsCleanupHelperEnvironment(root),
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      retainedProcesses.add(helper);
      let helperExit: { exitCode: number | null; error?: Error } | undefined;
      let resolveHelper!: () => void, closeResources!: () => void;
      const exited = new Promise<void>((resolve) => {
        resolveHelper = resolve;
      });
      const resources = new Promise<void>((resolve) => {
        closeResources = resolve;
      });
      helperClosures.push(
        Promise.all([exited, resources]).then(() => {
          retainedProcesses.delete(helper);
        }),
      );
      let output = Buffer.alloc(0),
        ended = false,
        protocolFailure = false;
      let wakeHelper!: () => void;
      const helperDone = new Promise<void>((resolve) => {
        wakeHelper = resolve;
      });
      const checkHelperDone = () => {
        if (protocolFailure || (helperExit && ended)) wakeHelper();
      };
      helper.stdout!.on("data", (chunk: Buffer) => {
        if (output.length + chunk.length > 4096) {
          protocolFailure = true;
          checkHelperDone();
          return;
        }
        output = Buffer.concat([output, chunk]);
      });
      helper.stdout!.on("end", () => {
        ended = true;
        checkHelperDone();
      });
      helper.stdout!.on("error", () => {
        protocolFailure = true;
        checkHelperDone();
      });
      helper.stderr!.resume();
      helper.stderr!.on("error", () => {
        protocolFailure = true;
        checkHelperDone();
      });
      helper.stdin!.on("error", () => {
        protocolFailure = true;
        checkHelperDone();
      });
      helper.on("error", (error) => {
        if (!helper.pid) {
          helperExit = { exitCode: null, error };
          resolveHelper();
          checkHelperDone();
        } else operationErrors.push(error);
      });
      helper.once("exit", (exitCode) => {
        helperExit = { exitCode };
        resolveHelper();
        checkHelperDone();
      });
      try {
        helper.stdin!.end(
          JSON.stringify({ version: 1, ...record, timeoutMs: remaining }) +
            "\n",
        );
        while ((!helperExit || !ended) && !protocolFailure) {
          const left = end - performance.now();
          if (left <= 0) throw failed("cleanup helper deadline exceeded");
          const controller = new AbortController();
          const timeout = delay(left, undefined, {
            signal: controller.signal,
          }).catch(() => {});
          try {
            await Promise.race([helperDone, timeout]);
          } finally {
            controller.abort();
          }
        }
        if (protocolFailure || helperExit?.error || helperExit?.exitCode !== 0)
          throw failed("cleanup helper failed");
        const result = JSON.parse(output.toString("utf8")) as {
          status?: unknown;
          code?: unknown;
        };
        if (result.status === "failed") {
          const code =
            typeof result.code === "string" &&
            /^[A-Z_]{1,64}$/.test(result.code)
              ? result.code
              : "INVALID_RESULT";
          if (code === "PROCESS_UNAVAILABLE" && (await waitExit(end))) return;
          throw failed(`cleanup helper ${code}`);
        }
        if (
          result.status !== "terminated" &&
          result.status !== "already-exited"
        )
          throw failed("invalid cleanup helper result");
      } finally {
        if (!helperExit && helper.pid) {
          try {
            if (!helper.kill())
              operationErrors.push(
                failed("cleanup helper termination was not accepted"),
              );
          } catch (error) {
            operationErrors.push(
              error instanceof Error
                ? error
                : failed("cleanup helper termination failed"),
            );
          }
        }
        helper.stdin!.destroy();
        helper.stdout!.destroy();
        helper.stderr!.destroy();
        closeResources();
      }
    }
    function closeNative(): unknown[] {
      clearInterval(drain);
      const errors: unknown[] = [];
      try {
        ledger?.close();
      } catch (error) {
        errors.push(error);
      }
      ledger = undefined;
      const handles = [port, job, launcherHandle];
      port = job = launcherHandle = undefined;
      for (const handle of handles) {
        if (handle === undefined) continue;
        try {
          native?.close(handle);
        } catch (error) {
          errors.push(error);
        }
      }
      return errors;
    }

    let termination: Promise<void> | undefined;
    function terminate(context?: ManagedCleanupContext): Promise<void> {
      return (termination ??= (async () => {
        if (!child) return;
        const effective = getCleanupContext?.() ?? context;
        const end =
          effective?.deadlineMs ??
          (fallbackDeadline ??= performance.now() + spec.cleanupTimeoutMs);
        if (jobVerified && native && job !== undefined) {
          const operations = native;
          const ownedJob = job;
          clearInterval(drain);
          return completeWindowsJob({
            operations,
            ownedJob,
            ledger,
            deadlineMs: end,
            isNaturalExit: () =>
              (getCleanupContext?.() ?? context)?.naturalExit === true,
            // Setup failed before acknowledgement, so no target was released.
            waitForUnreleasedLauncher: async () =>
              (await waitExit(end)) &&
              launcherHandle !== undefined &&
              operations.waitZero(launcherHandle) &&
              operations.queryAccounting(ownedJob).active === 0,
            closeNative,
            releaseStatus: releaseAfterExit,
            pendingRelease,
            releaseDeferrable: () => removing,
            operationErrors,
            reportFailure: (error) => reportFailure(error, effective),
          });
        }
        const failures: unknown[] = [];
        // The pre-adoption helper verifies the launcher and Job metadata
        // independently. The raw ChildProcess remains the last fallback.
        if (!terminal) {
          try {
            await backup(end);
          } catch (error) {
            failures.push(error);
            reportFailure(error, effective);
          }
        }
        let accepted = false;
        if (child.pid && !terminal) {
          try {
            if (!child.kill())
              operationErrors.push(
                failed("launcher termination was not accepted"),
              );
            else accepted = true;
          } catch (error) {
            operationErrors.push(
              error instanceof Error
                ? error
                : failed("launcher termination failed"),
            );
          }
        }
        if (!terminal && accepted)
          await waitExit(
            Math.min(
              end,
              performance.now() +
                Math.min(1000, Math.max(0, (end - performance.now()) / 2)),
            ),
          );
        if (!terminal && !(await waitExit(end)))
          failures.push(
            cleanupDeadlineFailure(
              "launcher exit was not confirmed within cleanup deadline",
            ),
          );
        failures.push(...closeNative());
        if (terminal) {
          try {
            await waitForStatusRelease(
              releaseAfterExit(),
              end,
              (error) => reportFailure(error, effective),
              { after: "terminal launcher exit", pending: pendingRelease },
            );
          } catch (error) {
            failures.push(error);
          }
        } else {
          // Keep the process and its status lease until a genuine exit arrives.
          void releaseAfterExit().catch(() => {});
        }
        failures.unshift(...operationErrors);
        if (failures.length === 1) throw failures[0];
        if (failures.length)
          throw new AggregateError(
            failures,
            "windows job launcher failed: cleanup incomplete",
          );
      })());
    }
    let statusWatcher: ReturnType<typeof createDirectoryChangeNotifier>;
    let removeAbortListener: (() => void) | undefined;
    const closeWatcher = () => {
      removeAbortListener?.();
      removeAbortListener = undefined;
      statusWatcher?.close();
      statusWatcher = undefined;
    };
    const abortWakeup = launchSignal
      ? launchSignal.aborted
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            const onAbort = () => resolve();
            launchSignal.addEventListener("abort", onAbort, { once: true });
            removeAbortListener = () =>
              launchSignal.removeEventListener("abort", onAbort);
          })
      : undefined;
    const startupWakeups = abortWakeup ? [rawExit, abortWakeup] : [rawExit];
    async function waitForStartupFile(
      name: string,
      limit: number,
      stage: string,
    ) {
      let pollMs = 1;
      for (;;) {
        checkStartup();
        const seenVersion = statusWatcher?.version() ?? 0;
        let text = await startupFile(name, limit, stage);
        checkStartup();
        if (text !== undefined) return text;
        if (terminal) {
          // The launcher may publish its receipt concurrently with raw exit.
          text = await startupFile(name, limit, stage);
          checkStartup();
          if (text !== undefined) return text;
          throw failed(await diagnostic(directory, stage));
        }
        const waitMs = Math.min(
          pollMs,
          Math.max(1, deadline - performance.now()),
        );
        pollMs = nextPollInterval(pollMs, 20);
        if (statusWatcher) {
          await statusWatcher.waitAfter(seenVersion, waitMs, startupWakeups);
        } else {
          const controller = new AbortController();
          const timeout = delay(waitMs, undefined, {
            signal: controller.signal,
          }).catch(() => {});
          try {
            await Promise.race([...startupWakeups, timeout]);
          } finally {
            controller.abort();
          }
        }
      }
    }
    try {
      checkCancelled();
      await writeFile(
        path.join(directory, "launch.json"),
        JSON.stringify({
          ...invocation,
          cwd: spec.cwd,
          environment,
          readyTimeoutMs,
        }),
        { flag: "wx", mode: 0o600 },
      );
      checkCancelled();
      if (typeof spec.stdin === "string")
        input = ownedInput = openSync(spec.stdin, "r");
      else if (spec.stdin !== undefined) input = spec.stdin.file;
      checkCancelled();
      const launcherEnv = windowsLauncherEnvironment(root, directory);
      // Compile asynchronously outside any Job Object so no compiler process
      // ever joins the Job, reserving time for PowerShell startup fallback.
      const nativeExecutable =
        useNativeLauncher && isDefaultWindowsLauncherScript(launcher)
          ? await resolveNativeLauncher(root, launcherEnv, {
              compileTimeoutMs: Math.max(
                0,
                Math.floor(
                  deadline - performance.now() - POWERSHELL_FALLBACK_RESERVE_MS,
                ),
              ),
              signal: launchSignal,
            })
          : null;
      checkStartup();
      statusWatcher = createDirectoryChangeNotifier(directory);
      const spawnPowershell = () =>
        spawn(
          path.join(
            root,
            "System32",
            "WindowsPowerShell",
            "v1.0",
            "powershell.exe",
          ),
          [
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            launcher,
          ],
          {
            windowsHide: true,
            detached: false,
            env: launcherEnv,
            stdio: [input ?? "ignore", stdio.stdout, stdio.stderr],
          },
        );
      if (nativeExecutable) {
        const candidate = spawn(nativeExecutable, [], {
          windowsHide: true,
          detached: false,
          env: launcherEnv,
          stdio: [input ?? "ignore", stdio.stdout, stdio.stderr],
        });
        if (candidate.pid) {
          child = candidate;
        } else {
          candidate.on("error", () => {});
          candidate.stdout?.resume();
          candidate.stderr?.resume();
          invalidateWindowsManagedLauncher(nativeExecutable);
          child = spawnPowershell();
        }
      } else {
        child = spawnPowershell();
      }
      retainedProcesses.add(child);
      child.stdout?.on("readable", holdPipe);
      child.stderr?.on("readable", holdPipe);
      child.on("error", (error) => {
        if (!child?.pid) observe({ exitCode: null, signal: null, error });
        else operationErrors.push(error);
      });
      child.once("exit", (exitCode, signal) => observe({ exitCode, signal }));
      closeInput();
      if (!child.pid) throw failed("launcher identity is unavailable");
      const launcherPid = String(child.pid);
      const jobStage = "invalid launcher Job metadata";
      const launched = metadata(
        await waitForStartupFile("job.json", READY_LIMIT, jobStage),
        "creationTime,jobHandle,launcherPid,version",
        jobStage,
      );
      if (
        launched.launcherPid !== launcherPid ||
        !decimal(launched.creationTime, NATIVE_LIMIT) ||
        !decimal(launched.jobHandle, NATIVE_LIMIT) ||
        launched.jobHandle === "0"
      )
        throw failed(jobStage);
      native = loadNative();
      launcherHandle = native.openLauncher(BigInt(launcherPid));
      if (
        native.processId(launcherHandle) !== BigInt(launcherPid) ||
        native.creationTime(launcherHandle) !== BigInt(launched.creationTime)
      )
        throw failed("launcher identity mismatch");
      job = native.duplicateFrom(launcherHandle, BigInt(launched.jobHandle));
      if (!native.isProcessInJob(launcherHandle, job))
        throw failed("launcher Job membership mismatch");
      jobVerified = true;
      port = native.createCompletionPort();
      native.associateCompletionPort(job, port, 1n);
      ledger = new WindowsJobLedger(native, { job, port });
      ledger.registerRoot(BigInt(launcherPid), launcherHandle);
      const drainLedger = () => {
        try {
          ledger?.drain();
        } catch (error) {
          if (error instanceof Error) {
            operationErrors.push(error);
            reportFailure(error);
          }
        }
      };
      // Console hosts can be short-lived. Observe at a higher cadence
      // until the launcher has handed off the exact target object.
      drain = setInterval(drainLedger, 1);
      drain.unref();
      await publish("ready", {
        version: 1,
        launcherPid,
        creationTime: launched.creationTime,
      });

      const targetStage = "invalid target identity";
      const pid = (await waitForStartupFile("pid", 16, targetStage)).trim();
      const target = metadata(
        await waitForStartupFile("target.json", READY_LIMIT, targetStage),
        "creationTime,pid,processHandle,version",
        targetStage,
      );
      if (
        !decimal(pid, PID_LIMIT) ||
        pid === "0" ||
        target.pid !== pid ||
        !decimal(target.creationTime, NATIVE_LIMIT) ||
        !decimal(target.processHandle, NATIVE_LIMIT) ||
        target.processHandle === "0"
      )
        throw failed(targetStage);
      try {
        const targetHandle = native.duplicateFrom(
          launcherHandle,
          BigInt(target.processHandle),
        );
        // registerTarget consumes the duplicate on success and rejection alike.
        ledger.registerTarget(
          BigInt(pid),
          BigInt(target.creationTime),
          targetHandle,
        );
      } catch (cause) {
        throw failed("target handle handoff failed", cause);
      }
      await publish("target.ready", {
        version: 1,
        pid,
        creationTime: target.creationTime,
      });
      const receiptStage = "invalid target acknowledgement receipt";
      const receipt = metadata(
        await waitForStartupFile("target.accepted", READY_LIMIT, receiptStage),
        "creationTime,pid,version",
        receiptStage,
      );
      if (receipt.pid !== pid || receipt.creationTime !== target.creationTime)
        throw failed(receiptStage);
      closeWatcher();
      checkStartup();
      clearInterval(drain);
      if (!terminal) {
        drain = setInterval(drainLedger, 20);
        drain.unref();
      }
      const exit = rawExit.then(async (result): Promise<ManagedExit> => {
        if (result.error) throw failed("PowerShell did not start");
        const message = await diagnostic(directory, "");
        if (message) throw failed(message);
        return { exitCode: result.exitCode, signal: result.signal };
      });
      // A caller can begin other setup before attaching its exit handler.
      void exit.catch(() => {});
      child.stdout?.off("readable", holdPipe);
      child.stderr?.off("readable", holdPipe);
      return {
        pid: child.pid,
        launcherPid: child.pid,
        targetPid: Number(pid),
        exit,
        killTree: terminate,
        stdout: stdio.stdout === "pipe" ? child.stdout : null,
        stderr: stdio.stderr === "pipe" ? child.stderr : null,
      };
    } catch (error) {
      closeWatcher();
      child?.stdout?.off("readable", holdPipe).resume();
      child?.stderr?.off("readable", holdPipe).resume();
      const errors: unknown[] = [error];
      if (error !== launchSignal?.reason) reportFailure(error);
      if (ownedInput !== undefined) {
        try {
          closeInput();
        } catch (closeError) {
          errors.push(closeError);
        }
      }
      if (child) {
        try {
          await terminate();
        } catch (cleanupError) {
          errors.push(cleanupError);
        }
      }
      if (child) {
        // Termination already bounded this release. Keep deferred ownership
        // without waiting again for a helper that outlived that deadline.
        void releaseAfterExit().catch(() => {});
      } else {
        try {
          await cleanup();
        } catch (cleanupError) {
          errors.push(cleanupError);
        }
      }
      if (errors.length === 1) throw error;
      throw new AggregateError(
        errors,
        "windows job launcher failed: startup cleanup incomplete",
      );
    }
  },
});

/** Launch in an adopted kill-on-close Job with only the standard-handle duplicates inherited. */
export const windowsAdapter = createWindowsAdapter();
