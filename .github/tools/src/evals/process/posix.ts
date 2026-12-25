import { closeSync } from "node:fs";
import { Socket } from "node:net";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import {
  posixNative,
  PosixProcessError,
  PosixProcessIdentityError,
} from "./posix-native.ts";
import type {
  ManagedChild,
  ManagedCleanupContext,
  ManagedExit,
  PlatformAdapter,
} from "./types.ts";

const POLL_BACKOFF_MS = [1, 2, 5, 10] as const;

/** Owns a native child through non-reaping observation and group cleanup. */
export const posixAdapter: PlatformAdapter = {
  async launch(spec, stdio, launchSignal, cleanupContext) {
    launchSignal?.throwIfAborted();
    const native = posixNative(spec, stdio);
    launchSignal?.throwIfAborted();
    const started = native.spawnFiles(spec, stdio);
    const pid = started.pid;
    let phase: "observing" | "cleaning" | "reaped" | "lost" = "observing";
    let timer: ReturnType<typeof setTimeout> | undefined;
    let observed: ManagedExit | undefined;
    let observationError: unknown;
    let exitRejection: { reason: unknown } | undefined;
    let cleanup: Promise<void> | undefined;
    let observerReleased = false;
    let handedOff = false;
    let startupCleanupContext: ManagedCleanupContext | undefined;
    const reportedCleanupFailures: unknown[] = [];
    let resolveExit!: (value: ManagedExit) => void;
    let rejectExit!: (reason: unknown) => void;
    const exit = new Promise<ManagedExit>((resolve, reject) => {
      resolveExit = resolve;
      rejectExit = reject;
    });
    // Launch rejection may need to clean a child before a caller receives it.
    void exit.catch(() => {});

    function observe() {
      try {
        const value = native.observe(pid);
        if (value && !observed) {
          observed = Object.freeze(value);
          clearTimeout(timer);
          timer = undefined;
          resolveExit(observed);
        }
        return value;
      } catch (error) {
        if (
          error instanceof PosixProcessError &&
          error.errno === native.interrupted
        )
          return;
        if (error instanceof PosixProcessIdentityError) phase = "lost";
        observationError = error;
        clearTimeout(timer);
        timer = undefined;
        if (!observed) exitRejection ??= { reason: error };
        rejectExit(error);
        throw error;
      }
    }

    let pollStep = 0;
    function poll() {
      if (phase !== "observing") return;
      try {
        if (observe()) return;
        const waitMs =
          POLL_BACKOFF_MS[Math.min(pollStep++, POLL_BACKOFF_MS.length - 1)]!;
        timer = setTimeout(poll, waitMs);
      } catch {
        // Observation failure is terminal; cleanup keeps any retained authority.
      }
    }

    function nudgeObserve() {
      if (phase !== "observing") return;
      try {
        observe();
      } catch {
        // Observation failure is terminal; cleanup keeps any retained authority.
      }
    }

    function reapObserved(): boolean {
      try {
        const value = native.reap(pid);
        if (!value) return false;
        phase = "reaped";
        clearTimeout(timer);
        if (
          observed &&
          (value.exitCode !== observed?.exitCode ||
            value.signal !== observed?.signal)
        )
          throw new Error("native exit observation and reap status disagree");
        return true;
      } catch (error) {
        if (
          error instanceof PosixProcessError &&
          error.errno === native.interrupted
        )
          return false;
        phase = "lost";
        observationError = error;
        rejectExit(error);
        throw error;
      }
    }

    function reportEarlyFailure(
      context: ManagedCleanupContext | undefined,
      error: unknown,
    ) {
      const report =
        native.aggregateCleanupFailures && context?.reportEarlyFailure;
      if (
        !report ||
        reportedCleanupFailures.some((prior) => Object.is(prior, error))
      )
        return;
      reportedCleanupFailures.push(error);
      try {
        report(error);
      } catch {
        // Diagnostic reporting cannot abandon an owned child.
      }
    }

    function observeForCleanup(record?: (error: unknown) => void) {
      try {
        return observe();
      } catch (error) {
        if (phase === "lost") throw error;
        // A failed decoder cannot surrender the native child we still own.
        const visibleOnExit =
          handedOff && exitRejection && Object.is(exitRejection.reason, error);
        if (!visibleOnExit) record?.(error);
      }
    }

    function reapForCleanup(record?: (error: unknown) => void): boolean {
      const terminal = observeForCleanup(record);
      return (
        (terminal !== undefined || observationError !== undefined) &&
        reapObserved()
      );
    }

    function releaseObserver(record?: (error: unknown) => void) {
      if (observerReleased) return;
      observerReleased = true;
      try {
        native.closeObserver?.(pid);
      } catch (error) {
        record?.(error);
      }
    }

    function finishPendingReap() {
      if (phase !== "cleaning") return;
      try {
        if (!reapForCleanup()) {
          // Keep exact-child ownership after a failed budget, without any new signal.
          timer = setTimeout(finishPendingReap, 10);
          timer.unref();
          return;
        }
      } catch {
        // The already-failed cleanup never becomes a success after identity loss.
      }
      releaseObserver();
    }

    function adapterCleanupContext(): ManagedCleanupContext {
      return {
        naturalExit: false,
        deadlineMs: performance.now() + spec.cleanupTimeoutMs,
      };
    }

    async function clean(context?: ManagedCleanupContext): Promise<void> {
      clearTimeout(timer);
      const effective =
        context ?? cleanupContext?.() ?? adapterCleanupContext();
      const deadline = effective.deadlineMs;
      const errors: unknown[] = [];
      const record = (error: unknown) => {
        errors.push(error);
        reportEarlyFailure(effective, error);
      };
      const recordObservation = (error: unknown) => {
        if (
          native.aggregateCleanupFailures &&
          !errors.some((prior) => Object.is(prior, error))
        )
          record(error);
      };
      let expired = false;
      try {
        if (phase === "lost") throw observationError;
        if (native.aggregateCleanupFailures && !handedOff && exitRejection)
          record(exitRejection.reason);
        phase = "cleaning";
        // Reconfirm this is still our unreaped child immediately before signaling.
        observeForCleanup(recordObservation);
        try {
          native.signalGroup(pid);
        } catch (error) {
          try {
            if (
              !(error instanceof Error) ||
              !native.classifyGroupSignal ||
              !(await native.classifyGroupSignal(
                error,
                pid,
                native.aggregateCleanupFailures ? effective : context,
              ))
            )
              record(error);
          } catch (classificationError) {
            if (native.aggregateCleanupFailures) record(error);
            record(classificationError);
          }
        }
        while (performance.now() <= deadline) {
          if (reapForCleanup(recordObservation)) break;
          const remaining = deadline - performance.now();
          if (remaining <= 0) break;
          await delay(Math.min(10, remaining));
        }
        expired = phase === "cleaning";
      } catch (error) {
        if (!native.aggregateCleanupFailures) throw error;
        record(error);
      } finally {
        if (expired) finishPendingReap();
        else releaseObserver(record);
      }
      if (expired) {
        const failure = new AggregateError(
          errors,
          "native process cleanup timed out",
        );
        failure.name = "ManagedCleanupDeadlineError";
        throw failure;
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length)
        throw new AggregateError(errors, "native process cleanup failed");
    }

    const pendingReaders = new Set(Object.values(started.readFds ?? {}));
    const readers: { socket: Socket; closed: boolean; error?: Error }[] = [];
    const child: ManagedChild = {
      pid,
      launcherPid: pid,
      targetPid: pid,
      exit,
      killTree(context) {
        cleanup ??= clean(context);
        return cleanup;
      },
      stdout: null,
      stderr: null,
    };
    async function rejectLaunch(primary: unknown[]): Promise<never> {
      startupCleanupContext = cleanupContext?.();
      const context = startupCleanupContext ?? adapterCleanupContext();
      const deadline = context.deadlineMs;
      const errors: unknown[] = [...primary];
      for (const error of primary) reportEarlyFailure(context, error);
      for (const reader of readers)
        if (reader.error) reportEarlyFailure(context, reader.error);
      const record = (error: unknown) => {
        errors.push(error);
        reportEarlyFailure(context, error);
      };
      try {
        await child.killTree(context);
      } catch (error) {
        errors.push(error);
      }
      for (const fd of pendingReaders) {
        pendingReaders.delete(fd);
        try {
          closeSync(fd);
        } catch (error) {
          record(error);
        }
      }
      for (const reader of readers) {
        try {
          reader.socket.destroy();
        } catch (error) {
          record(error);
        }
      }
      let closeStep = 0;
      while (
        readers.some((reader) => !reader.closed) &&
        performance.now() < deadline
      ) {
        const waitMs =
          POLL_BACKOFF_MS[Math.min(closeStep++, POLL_BACKOFF_MS.length - 1)]!;
        await delay(
          Math.max(1, Math.min(waitMs, deadline - performance.now())),
        );
      }
      if (readers.some((reader) => !reader.closed))
        record(new Error("native capture reader close timed out"));
      for (const reader of readers) if (reader.error) record(reader.error);
      if (errors.length === 1) throw errors[0];
      throw new AggregateError(
        errors,
        errors
          .map((error) =>
            error instanceof Error ? error.message : String(error),
          )
          .join("; "),
      );
    }

    poll();
    if (started.setupErrors.length) return rejectLaunch(started.setupErrors);
    try {
      launchSignal?.throwIfAborted();
      for (const name of ["stdout", "stderr"] as const) {
        const fd = started.readFds?.[name];
        if (fd === undefined) continue;
        // With these plain Linux PIPE options, a constructor error precedes fd adoption.
        const socket = new Socket({ fd, readable: true, writable: false });
        pendingReaders.delete(fd);
        const reader: { socket: Socket; closed: boolean; error?: Error } = {
          socket,
          closed: false,
        };
        readers.push(reader);
        socket.once("end", nudgeObserve);
        socket.once("close", () => {
          reader.closed = true;
          nudgeObserve();
        });
        socket.on("error", (error: Error) => {
          if (!handedOff) {
            reader.error = error;
            reportEarlyFailure(startupCleanupContext, error);
          }
        });
        child[name] = socket;
      }
      launchSignal?.throwIfAborted();
    } catch (error) {
      return rejectLaunch([error]);
    }
    handedOff = true;
    return child;
  },
};
