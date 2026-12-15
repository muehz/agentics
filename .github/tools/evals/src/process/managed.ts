import { performance } from "node:perf_hooks";
import { captureOutput, type CapturedOutput } from "./capture.ts";
import type {
  ManagedChild,
  ManagedCleanupContext,
  ManagedCommand,
  ManagedResult,
  ManagedSpec,
  PlatformAdapter,
} from "./types.ts";

const unprintableError = "unprintable managed process error";

function renderError(
  error: unknown,
  visiting = new Set<AggregateError>(),
): string | undefined {
  try {
    if (!(error instanceof Error)) return String(error);
    const message = error.message;
    if (typeof message !== "string") return unprintableError;
    if (!(error instanceof AggregateError)) return message;
    if (visiting.has(error)) return;
    visiting.add(error);
    try {
      const diagnostics: string[] = [];
      for (const cause of error.errors) {
        const rendered = renderError(cause, visiting);
        if (rendered !== undefined) diagnostics.push(rendered);
      }
      return diagnostics.length
        ? `${message}: ${diagnostics.join("; ")}`
        : message;
    } finally {
      visiting.delete(error);
    }
  } catch {
    return unprintableError;
  }
}

function readErrorProperty(owner: object, key: PropertyKey): unknown {
  try {
    return Reflect.get(owner, key);
  } catch {
    return undefined;
  }
}

function hasCleanupDeadlineError(root: unknown): boolean {
  const pending = [root];
  const seen = new Set<Error>();
  while (pending.length) {
    const error = pending.pop();
    try {
      if (!(error instanceof Error) || seen.has(error)) continue;
      seen.add(error);
      if (readErrorProperty(error, "name") === "ManagedCleanupDeadlineError")
        return true;
      pending.push(readErrorProperty(error, "cause"));
      if (error instanceof AggregateError) {
        const children = readErrorProperty(error, "errors");
        if (Array.isArray(children)) {
          const length = readErrorProperty(children, "length");
          if (typeof length !== "number" || !Number.isSafeInteger(length))
            continue;
          for (let index = 0; index < length; index++)
            pending.push(readErrorProperty(children, index));
        }
      }
    } catch {
      // A revoked proxy can fail even the type checks. Other branches still count.
    }
  }
  return false;
}

function scheduleDeadline(deadline: number, callback: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  const schedule = () => {
    if (cancelled) return;
    const remaining = deadline - performance.now();
    if (remaining <= 0) callback();
    else {
      // Node converts timer delays above its signed 32-bit limit to one millisecond.
      timer = setTimeout(schedule, Math.min(Math.ceil(remaining), 0x7fffffff));
    }
  };
  schedule();
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}

/** Starts one single-use command and exposes its terminal observation. */
export function startManaged(
  spec: ManagedSpec,
  adapter: PlatformAdapter,
): ManagedCommand {
  type Cause =
    "natural" | "timeout" | "cancel" | "stop" | "outputLimit" | "error";
  let cause: Cause | undefined;
  let finished = false;
  let timedOut = false;
  let cancelled = false;
  let cancellationReason: unknown;
  let stopped = false;
  let outputLimit = false;
  let pipeTimeout = false;
  let cleanupTimedOut = false;
  let successfullyObserved = false;
  const launchController = new AbortController();
  const launchAbortReason = new Error("managed process startup interrupted");
  let launcherPid: number | null = null;
  let targetPid: number | null = null;
  let observation: { exitCode: number | null; signal: NodeJS.Signals | null } =
    {
      exitCode: null,
      signal: null,
    };
  const errors: string[] = [];
  const errorCauses: unknown[] = [];
  const earlyCleanupFailures: unknown[] = [];
  let adapterPending = false;
  const captures: {
    output: CapturedOutput;
    drained: boolean;
  }[] = [];
  const capturedOutputs: Partial<Record<"stdout" | "stderr", CapturedOutput>> =
    {};
  let resolveCause!: () => void;
  const caused = new Promise<void>((resolve) => {
    resolveCause = resolve;
  });
  let cancelExecution: (() => void) | undefined;
  let cancelCleanup: (() => void) | undefined;
  let cleanupDeadlineMs: number | undefined;

  function request(next: Cause) {
    if (finished) return;
    const firstCancellation = next === "cancel" && !cancelled;
    if (firstCancellation) {
      cancelled = true;
      cancellationReason = spec.signal?.reason;
    }
    if (next === "stop") stopped = true;
    if (next === "outputLimit") outputLimit = true;
    if (cause === undefined) {
      cause = next;
      timedOut = next === "timeout";
      cleanupDeadlineMs = performance.now() + spec.cleanupTimeoutMs;
      cancelExecution?.();
      resolveCause();
    }
    if (firstCancellation) record(cancellationReason);
    if (next !== "natural") launchController.abort(launchAbortReason);
  }

  const abort = () => request("cancel");
  const record = (error: unknown) => {
    if (finished) return;
    if (
      cancelled &&
      Object.is(error, cancellationReason) &&
      errorCauses.some((cause) => Object.is(cause, cancellationReason))
    )
      return;
    const index = errorCauses.push(error) - 1;
    // Conversion can synchronously trigger cancellation and record another cause.
    errors.push(unprintableError);
    errors[index] = renderError(error) ?? unprintableError;
  };
  const reportEarlyFailure = (error: unknown) => {
    if (adapterPending && !finished) earlyCleanupFailures.push(error);
  };
  const adapterSettled = () => {
    adapterPending = false;
    earlyCleanupFailures.length = 0;
  };
  const recordCleanupTimeout = () => {
    cleanupTimedOut = true;
    adapterPending = false;
    for (const error of earlyCleanupFailures) record(error);
    earlyCleanupFailures.length = 0;
    record(new Error("managed process cleanup timed out"));
  };
  const cleanupContext = (): ManagedCleanupContext | undefined => {
    if (cleanupDeadlineMs === undefined) return;
    return {
      naturalExit:
        successfullyObserved &&
        !cancelled &&
        !stopped &&
        !timedOut &&
        !outputLimit,
      deadlineMs: cleanupDeadlineMs,
      reportEarlyFailure,
    };
  };
  const recordCleanupFailure = (error: unknown) => {
    if (finished) return;
    if (hasCleanupDeadlineError(error)) cleanupTimedOut = true;
    record(error);
  };
  const finish = (): ManagedResult => {
    if (!cancelled && spec.signal?.aborted) request("cancel");
    finished = true;
    adapterSettled();
    cancelExecution?.();
    cancelCleanup?.();
    spec.signal?.removeEventListener("abort", abort);
    if (cancelled) {
      const first = errorCauses.findIndex((error) =>
        Object.is(error, cancellationReason),
      );
      for (let index = errorCauses.length - 1; index > first; index--) {
        if (!Object.is(errorCauses[index], cancellationReason)) continue;
        errorCauses.splice(index, 1);
        errors.splice(index, 1);
      }
    }
    const captured: { stdout?: Buffer; stderr?: Buffer } = {};
    for (const name of ["stdout", "stderr"] as const) {
      const output = capturedOutputs[name];
      if (output) captured[name] = output.bytes();
    }
    return Object.freeze({
      ...observation,
      timedOut,
      cancelled,
      stopped,
      outputLimit,
      pipeTimeout,
      cleanupTimedOut,
      errors: Object.freeze([...errors]),
      errorCauses: Object.freeze([...errorCauses]),
      captured: Object.freeze(captured),
      launcherPid,
      targetPid,
    });
  };

  function cleanLateChild(child: ManagedChild | undefined) {
    if (!child) return;
    void Promise.resolve()
      .then(() => child.killTree(cleanupContext()))
      .catch(() => {});
    void child.exit.catch(() => {});
    // The capture deadline already elapsed before these streams became available.
    for (const name of ["stdout", "stderr"] as const) {
      if ("capture" in spec[name]) child[name]?.on("error", () => {}).destroy();
    }
  }

  async function run(): Promise<ManagedResult> {
    if (spec.signal?.aborted) {
      request("cancel");
      return finish();
    }
    if (spec.timeoutMs !== undefined && !Number.isFinite(spec.timeoutMs)) {
      record(new Error("execution deadline must be finite"));
      return finish();
    }
    if (!Number.isFinite(spec.cleanupTimeoutMs) || spec.cleanupTimeoutMs <= 0) {
      record(new Error("cleanup deadline must be positive and finite"));
      return finish();
    }
    for (const output of [spec.stdout, spec.stderr]) {
      if (
        "capture" in output &&
        (!Number.isFinite(output.capture) ||
          !Number.isInteger(output.capture) ||
          output.capture <= 0)
      ) {
        record(new Error("capture limit must be positive"));
        return finish();
      }
    }
    spec.signal?.addEventListener("abort", abort, { once: true });
    if (spec.timeoutMs !== undefined)
      cancelExecution = scheduleDeadline(
        performance.now() + spec.timeoutMs,
        () => {
          request(spec.signal?.aborted ? "cancel" : "timeout");
        },
      );

    const deadline = caused.then(
      () =>
        new Promise<true>((resolve) => {
          if (cleanupDeadlineMs !== undefined && !finished)
            cancelCleanup = scheduleDeadline(cleanupDeadlineMs, () =>
              resolve(true),
            );
        }),
    );
    adapterPending = true;
    const launched = (async () => {
      try {
        return await adapter.launch(
          spec,
          {
            stdout: "file" in spec.stdout ? spec.stdout.file : "pipe",
            stderr: "file" in spec.stderr ? spec.stderr.file : "pipe",
          },
          launchController.signal,
          cleanupContext,
        );
      } catch (error) {
        if (error !== launchAbortReason) recordCleanupFailure(error);
      }
    })();
    const child = await Promise.race([launched, deadline]);
    if (child === true) {
      recordCleanupTimeout();
      void launched.then(cleanLateChild).catch(() => {});
      return finish();
    }
    adapterSettled();
    if (!child) return finish();
    launcherPid = child.launcherPid;
    targetPid = child.targetPid;
    const exited = child.exit.then(
      (result) => {
        if (finished) return;
        successfullyObserved = true;
        observation = result;
        request("natural");
      },
      (error: unknown) => {
        record(error);
        request("natural");
      },
    );
    const drains: Promise<void>[] = [];
    for (const name of ["stdout", "stderr"] as const) {
      const specOutput = spec[name];
      if (!("capture" in specOutput)) continue;
      const stream = child[name];
      if (!stream) {
        record(new Error(`adapter did not provide ${name} capture stream`));
        request("error");
        continue;
      }
      const output = captureOutput(
        stream,
        specOutput.capture,
        () => request("outputLimit"),
        record,
      );
      capturedOutputs[name] = output;
      const capture = { output, drained: false };
      captures.push(capture);
      drains.push(
        output.done.then(() => {
          capture.drained = true;
        }),
      );
    }
    await caused;
    const killed = Promise.resolve()
      .then(() => {
        adapterPending = true;
        return child.killTree(cleanupContext());
      })
      .then(adapterSettled, (error: unknown) => {
        adapterSettled();
        recordCleanupFailure(error);
      });
    let treeDone = false;
    const tree = Promise.all([killed, exited]).then(() => {
      treeDone = true;
    });
    const expired = await Promise.race([
      Promise.all([tree, ...drains]).then(() => false),
      deadline,
    ]);
    if (expired && !treeDone) recordCleanupTimeout();
    if (expired) {
      for (const capture of captures) {
        if (capture.drained) continue;
        pipeTimeout = true;
        capture.output.destroy();
      }
      if (pipeTimeout)
        record(new Error("managed process capture pipe timed out"));
    }
    return finish();
  }

  const completion = run();
  return {
    wait: () => completion,
    stop: () => {
      request("stop");
      return completion;
    },
  };
}
