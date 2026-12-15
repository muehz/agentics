import assert from "node:assert/strict";
import type { ScenarioService } from "../scenario.ts";
import { readShimRecords, type RawShimRecord } from "../shims/records.ts";
import type { C4Observation } from "../shims/survivors.ts";

type DeadlineResult<T> =
  | { kind: "ok"; value: T }
  | { kind: "expired" }
  | { kind: "error"; cause: unknown };

export interface LifecycleClock {
  readonly now: () => number;
  readonly setTimeout: (
    run: () => void,
    delay: number,
  ) => ReturnType<typeof setTimeout>;
  readonly clearTimeout: (id: ReturnType<typeof setTimeout>) => void;
}

const defaultClock: LifecycleClock = {
  now: () => performance.now(),
  setTimeout: (run, delay) => setTimeout(run, delay),
  clearTimeout: (id) => clearTimeout(id),
};

/** Awaits `pending` up to an absolute clock cutoff. */
export async function beforeDeadline<T>(
  pending: Promise<T>,
  deadline: number,
  clock: LifecycleClock = defaultClock,
): Promise<DeadlineResult<T>> {
  // Attach both handlers even when the cutoff already passed: late rejections
  // remain consumed without extending ownership or accepting late evidence.
  const settled = pending.then<DeadlineResult<T>, DeadlineResult<T>>(
    (value) =>
      clock.now() < deadline ? { kind: "ok", value } : { kind: "expired" },
    (cause) => ({ kind: "error", cause }),
  );
  if (clock.now() >= deadline) return { kind: "expired" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      settled,
      new Promise<DeadlineResult<T>>((resolve) => {
        timer = clock.setTimeout(
          () => resolve({ kind: "expired" }),
          Math.max(0, deadline - clock.now()),
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clock.clearTimeout(timer);
  }
}

/** Copies and freezes a C4 observation report, recording malformed sections as errors. */
export function copyC4(value: unknown): C4Observation {
  const survivors: C4Observation["survivors"][number][] = [],
    problems: string[] = [],
    observationErrors: string[] = [];
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return Object.freeze({
      survivors: Object.freeze(survivors),
      problems: Object.freeze(problems),
      observationErrors: Object.freeze(["invalid C4 observation report"]),
    });
  const raw = value as Record<string, unknown>;
  for (const section of [
    "survivors",
    "problems",
    "observationErrors",
  ] as const) {
    try {
      const entries = raw[section];
      if (!Array.isArray(entries)) {
        observationErrors.push("invalid C4 " + section);
        continue;
      }
      for (let index = 0; index < entries.length; index++) {
        try {
          const entry = entries[index];
          if (section === "survivors") {
            if (
              entry === null ||
              typeof entry !== "object" ||
              Array.isArray(entry)
            ) {
              observationErrors.push("invalid C4 survivor entry");
              continue;
            }
            const { lane, role, pid } = entry;
            if (
              ["claude", "codex", "copilot"].includes(lane) &&
              ["shim", "descendant"].includes(role) &&
              Number.isSafeInteger(pid) &&
              pid > 0
            )
              survivors.push(Object.freeze({ lane, role, pid }));
            else observationErrors.push("invalid C4 survivor entry");
          } else if (typeof entry === "string")
            (section === "problems" ? problems : observationErrors).push(entry);
          else observationErrors.push("invalid C4 " + section + " entry");
        } catch {
          observationErrors.push("invalid C4 " + section + " entry");
        }
      }
    } catch {
      observationErrors.push("invalid C4 " + section);
    }
  }
  return Object.freeze({
    survivors: Object.freeze(survivors),
    problems: Object.freeze(problems),
    observationErrors: Object.freeze(observationErrors),
  });
}

/** Result of completing a captured service lifecycle (observe, optional pre-release hook, finish). */
export interface CompletedServiceLifecycle {
  readonly observedService: boolean;
  readonly c4?: C4Observation;
  readonly observationErrors: readonly string[];
  readonly records: Map<string, Buffer>;
  readonly exactRecords: Map<string, Buffer>;
  readonly finishError?: unknown;
}

export interface ServiceLifecycleHandle {
  readonly observedService: boolean;
  complete(options?: {
    beforeFinish?: (
      observed: C4Observation | undefined,
    ) => Promise<void> | void;
  }): Promise<CompletedServiceLifecycle>;
}

/**
 * Captures a `ScenarioService`'s observer and absolute deadlines at acquisition
 * time (before later setup/args steps can mutate the service) and owns the
 * ordered teardown: observe survivors -> optional pre-release hook -> finish.
 */
export function captureServiceLifecycle(
  service: ScenarioService,
  clock: LifecycleClock = defaultClock,
): ServiceLifecycleHandle {
  const observedService = service.observeSurvivors !== undefined;
  const observer =
    observedService && typeof service.observeSurvivors === "function"
      ? service.observeSurvivors.bind(service)
      : undefined;
  const observationDeadline = observedService
    ? (service.observationDeadlineMs ?? NaN)
    : NaN;
  const ownershipDeadline = observedService
    ? (service.ownershipDeadlineMs ?? NaN)
    : NaN;
  const validDeadlines =
    observedService &&
    Number.isFinite(observationDeadline) &&
    Number.isFinite(ownershipDeadline) &&
    observationDeadline < ownershipDeadline;

  return {
    observedService,
    async complete(options = {}): Promise<CompletedServiceLifecycle> {
      let c4: C4Observation | undefined;
      const observationErrors: string[] = [];
      const records = new Map<string, Buffer>();
      const exactRecords = new Map<string, Buffer>();
      let finishError: unknown;

      if (observedService) {
        if (!validDeadlines || !observer)
          observationErrors.push("invalid C4 observation/cleanup metadata");
        else if (clock.now() >= observationDeadline)
          observationErrors.push("C4 observation deadline expired");
        else {
          try {
            const observed = await beforeDeadline(
              Promise.resolve(observer(observationDeadline)).then((value) =>
                clock.now() < observationDeadline ? copyC4(value) : undefined,
              ),
              observationDeadline,
              clock,
            );
            if (observed.kind === "ok") c4 = observed.value;
            else
              observationErrors.push(
                observed.kind === "expired"
                  ? "C4 observation deadline expired"
                  : "C4 observation failed",
              );
          } catch {
            observationErrors.push("C4 observation failed");
          }
        }
      }

      if (options.beforeFinish) {
        await options.beforeFinish(c4);
      }

      try {
        // Invoking finish is unconditional, including invalid/expired metadata.
        const pending = Promise.resolve(service.finish());
        let completed:
          Awaited<ReturnType<ScenarioService["finish"]>> | undefined;
        if (!observedService) completed = await pending;
        else if (!validDeadlines) {
          void pending.catch(() => {});
          observationErrors.push("invalid C4 cleanup deadline");
        } else {
          const finished = await beforeDeadline(
            pending,
            ownershipDeadline,
            clock,
          );
          if (finished.kind === "ok") completed = finished.value;
          else {
            if (finished.kind === "error") throw finished.cause;
            observationErrors.push("C4 cleanup deadline expired");
          }
        }
        if (completed) {
          for (const [name, bytes] of Object.entries(completed.records))
            records.set(name, Buffer.from(bytes));
          for (const [name, bytes] of Object.entries(
            completed.exactRecords ?? {},
          )) {
            if (records.has(name)) throw new Error("exact record collision");
            exactRecords.set(name, Buffer.from(bytes));
          }
        }
      } catch (error) {
        finishError = error;
        if (observedService) observationErrors.push("C4 cleanup failed");
      }

      return {
        observedService,
        ...(c4 !== undefined && { c4 }),
        observationErrors,
        records,
        exactRecords,
        ...(finishError !== undefined && { finishError }),
      };
    },
  };
}

export interface RunWithShimLifecycleOptions {
  /** Whether reading `AGENTICS_EVAL_SHIM_DIR` may fail when no shim ran (default false). */
  allowMissingRecords?: boolean;
  /** Runs after survivor observation and record capture, before `service.finish()` releases shims. */
  beforeFinish?: (records: RawShimRecord[]) => Promise<void> | void;
  /** Runs after `service.finish()` completes (even if earlier phases failed). */
  afterFinish?: () => Promise<void> | void;
}

export interface ShimLifecycleResult {
  readonly records: RawShimRecord[];
  readonly finishRecords: Map<string, Buffer>;
  readonly c4: C4Observation;
}

/**
 * Runs `body` under an acquired shim service, enforces observe-before-finish
 * with absolute deadlines, captures raw shim records before `finish()` deletes
 * the record directory, and preserves strict first-failure ordering:
 * body -> observation/records/beforeFinish -> finish -> afterFinish.
 */
export async function runWithShimLifecycle(
  service: ScenarioService,
  body: (service: ScenarioService, recordDir: string) => Promise<void>,
  options: RunWithShimLifecycleOptions = {},
): Promise<ShimLifecycleResult> {
  const lifecycle = captureServiceLifecycle(service);
  const recordDir = service.env?.AGENTICS_EVAL_SHIM_DIR ?? "";
  const failures: unknown[] = [];
  let rawRecords: RawShimRecord[] = [];

  try {
    await body(service, recordDir);
  } catch (cause) {
    failures.push(cause);
  }

  let beforeFinishError: unknown;
  const completed = await lifecycle.complete({
    beforeFinish: async () => {
      try {
        if (recordDir !== "") {
          if (options.allowMissingRecords) {
            try {
              rawRecords = readShimRecords(recordDir).map(({ value }) => value);
            } catch {
              rawRecords = [];
            }
          } else {
            rawRecords = readShimRecords(recordDir).map(({ value }) => value);
          }
        }
        await options.beforeFinish?.(rawRecords);
      } catch (cause) {
        beforeFinishError = cause;
      }
    },
  });

  const c4 = copyC4({
    survivors: completed.c4?.survivors ?? [],
    problems: completed.c4?.problems ?? [],
    observationErrors: [
      ...(completed.c4?.observationErrors ?? []),
      ...completed.observationErrors,
    ],
  });

  try {
    assert.deepEqual(c4.survivors, [], "a recorded process survived");
    assert.deepEqual(c4.problems, []);
    assert.deepEqual(c4.observationErrors, []);
  } catch (cause) {
    failures.push(cause);
  }
  if (beforeFinishError !== undefined) failures.push(beforeFinishError);
  if (completed.finishError !== undefined) failures.push(completed.finishError);

  if (options.afterFinish) {
    try {
      await options.afterFinish();
    } catch (cause) {
      failures.push(cause);
    }
  }

  if (failures.length > 0) throw failures[0];
  return {
    records: rawRecords,
    finishRecords: completed.records,
    c4,
  };
}
