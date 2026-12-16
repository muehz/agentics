import { join } from "node:path";
import { subject, type Outcome } from "../cycle/config.ts";
import { message } from "../platform/error-message.ts";
import {
  assessCycleRun,
  evalRunFrom,
  type CycleRunAssessment,
} from "../runs/assessment-run.ts";
import { complete, readCycleRecord } from "../runs/evalrun.ts";
import type { CycleRecord } from "../runs/schema.ts";
import {
  wrapAttemptNumber,
  openAttemptStreams,
  type AttemptStreams,
} from "./attempts.ts";
import { queueHead } from "./events.ts";
import { retainedCycleExit, shouldRetry } from "./retry.ts";
import type {
  Dependencies,
  EndEvent,
  Entry,
  FailureRecord,
  QueueRun,
} from "./types.ts";

/**
 * What one look at an attempt's retained run found: whether it is done and,
 * for an attempt that produced a record in memory, the assessment the retry
 * decision reads.
 */
interface AttemptAssessment {
  done: boolean;
  /** Null unless the attempt's own record was assessed. */
  assessment: CycleRunAssessment | null;
}

/**
 * The one definition of `done`. It reads `cycle.json` from `dir` once and
 * loads the run once, from the attempt's in-memory record when it has one and
 * from the record on disk otherwise (the resume path). `done` holds only when
 * the disk record was read and validated and the run it assessed is complete,
 * so an attempt whose `cycle.json` is unreadable is not done. The assessment
 * is handed back only for an in-memory record, so an attempt without one is
 * never retried. Every failure is swallowed: a rejected read or assessment is
 * not done and has no assessment, and a run `evalRunFrom` cannot build is not
 * done but keeps its assessment.
 */
async function assessAttempt(
  deps: Pick<Dependencies, "reader" | "environment">,
  dir: string,
  inMemory: CycleRecord | null,
): Promise<AttemptAssessment> {
  let disk: CycleRecord | null = null;
  try {
    disk = await readCycleRecord(deps.reader, dir, deps.environment);
  } catch {
    disk = null;
  }
  const record = inMemory ?? disk;
  if (record === null) return { done: false, assessment: null };
  let assessment: CycleRunAssessment;
  try {
    assessment = await assessCycleRun(
      deps.reader,
      dir,
      record,
      deps.environment,
    );
  } catch {
    return { done: false, assessment: null };
  }
  let done = false;
  try {
    done = disk !== null && complete(evalRunFrom(assessment));
  } catch {
    done = false;
  }
  return { done, assessment: inMemory !== null ? assessment : null };
}

/**
 * Reports whether the retained run in `dir` is complete. It is the one
 * authority on completeness, for the retry decision and for resume alike: it
 * is the same step `runAttempt` judges `done` with, called with no in-memory
 * record. A run that cannot be read is incomplete.
 */
export async function attemptComplete(
  deps: Pick<Dependencies, "reader" | "environment">,
  dir: string,
): Promise<boolean> {
  return (await assessAttempt(deps, dir, null)).done;
}

/**
 * Runs attempts of one entry from attempt `first` until one ends without a
 * retry, and resolves whether the last attempt completed. `started` is called
 * exactly once: after the first start event is logged, or on return when none
 * was. A throw escaping an attempt is recorded as a panic and ends the entry
 * incomplete without retry; the call never rejects for it.
 */
export async function runEntry(
  signal: AbortSignal,
  q: QueueRun,
  entry: Entry,
  first: bigint,
  started: () => void,
): Promise<boolean> {
  let signalled = false;
  const once = () => {
    if (signalled) return;
    signalled = true;
    started();
  };
  let attempt = first;
  try {
    for (; ; attempt = wrapAttemptNumber(attempt + 1n)) {
      const { complete, retry } = await runAttempt(
        signal,
        q,
        entry,
        attempt,
        wrapAttemptNumber(attempt - first) < q.retries,
        once,
      );
      // An interrupt after the retry decision still starts no new attempt.
      if (!retry || signal.aborted) return complete;
    }
  } catch (caught) {
    attemptPanicked(q, entry, attempt, caught);
    return false;
  } finally {
    once();
  }
}

function attemptPanicked(
  q: QueueRun,
  entry: Entry,
  attempt: bigint,
  caught: unknown,
): void {
  const text = `panic: ${message(caught)}`;
  q.sink.notify({ event: "panic", entry: entry.id, attempt, message: text });
  q.sink.emit({
    ...queueHead("end"),
    entry: entry.id,
    attempt,
    asset: subject(entry.config).asset,
    commit: null,
    digest: null,
    classification: null,
    comparison: null,
    failures: [
      {
        scenario: "",
        configuration: "",
        provider: "",
        kind: "",
        message: text,
      },
    ],
    exit: 1,
    retry: false,
  });
}

/**
 * Runs one whole cycle as attempt `attempt` of the entry. The cycle report and
 * diagnostics go to `attempt-<k>.stdout` and `.stderr` beside the run.
 * `started` is called right after the start event is logged.
 */
export async function runAttempt(
  signal: AbortSignal,
  q: QueueRun,
  entry: Entry,
  attempt: bigint,
  retriesLeft: boolean,
  started: () => void,
): Promise<{ complete: boolean; retry: boolean }> {
  const name = `attempt-${attempt}`;
  // The entry's config is shared by every attempt, so each gets its own copy.
  const config = { ...entry.config, outputDir: join(q.root, entry.id, name) };
  let streams: AttemptStreams;
  try {
    streams = openAttemptStreams(q.root, entry.id, name);
  } catch (error) {
    q.sink.warn(`${entry.id} ${name}: ${message(error)}`);
    return { complete: false, retry: false };
  }
  let closed = false;
  const closeStreams = (): Error | null => {
    if (closed) return null;
    closed = true;
    const errors: Error[] = [];
    for (const stream of [streams.stdout, streams.stderr]) {
      try {
        stream.close();
      } catch (error) {
        errors.push(error instanceof Error ? error : new Error(String(error)));
      }
    }
    if (errors.length === 0) return null;
    // Preserve a single error and join multiple messages one per line.
    return errors.length === 1
      ? errors[0]!
      : new AggregateError(errors, errors.map((e) => e.message).join("\n"));
  };
  let outcome: Outcome;
  try {
    const asset = subject(config).asset;
    await q.hooks?.beforeStart?.(entry);
    q.sink.emit({
      ...queueHead("start"),
      entry: entry.id,
      attempt,
      asset,
      line: entry.line,
    });
    started();
    await q.hooks?.beforeCycle?.(entry);
    outcome = await q.deps.run(signal, config, streams.stdout, streams.stderr);
    const closeError = closeStreams();
    if (closeError !== null)
      q.sink.warn(`${entry.id} ${name}: close streams: ${closeError.message}`);
    const { done, assessment } = await assessAttempt(
      q.deps,
      config.outputDir,
      outcome.record,
    );
    const retry = shouldRetry(signal, assessment, outcome, done, retriesLeft);
    q.sink.emit(endEvent(entry, attempt, asset, outcome, retry));
    return { complete: done, retry };
  } finally {
    // A throwing cycle must not leak the descriptors; this close is silent.
    closeStreams();
  }
}

function endEvent(
  entry: Entry,
  attempt: bigint,
  asset: string,
  outcome: Outcome,
  retry: boolean,
): EndEvent {
  const record: CycleRecord | null = outcome.record;
  const commit = record?.source?.["commit"];
  let comparison = outcome.comparison;
  if (comparison === "" && record !== null && record.control !== null)
    // A paired cycle that stopped before aggregation never decided its
    // comparison; null is reserved for current-only runs.
    comparison = "incomplete";
  const failures: FailureRecord[] = (outcome.failures ?? []).map((f) => ({
    scenario: f.scenario,
    configuration: f.configuration,
    provider: f.provider,
    kind: f.kind,
    message: "",
  }));
  return {
    ...queueHead("end"),
    entry: entry.id,
    attempt,
    asset,
    commit: typeof commit === "string" && commit !== "" ? commit : null,
    digest: record !== null ? record.digest : null,
    classification:
      outcome.classification.Status !== ""
        ? outcome.classification.Status
        : null,
    comparison: comparison !== "" ? comparison : null,
    failures,
    exit: retainedCycleExit(outcome.status),
    retry,
  };
}
