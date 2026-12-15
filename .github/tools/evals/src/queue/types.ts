import type { Writer } from "../cli/io.ts";
import type { Config, Outcome, Provider } from "../cycle/config.ts";
import type { EffortLevel } from "../provider/types.ts";
import type { EvalRunEnvironment, EvalRunHooks } from "../runs/evalrun.ts";

/** The retained event log under the queue root. */
export const queueLogFile = "queue.jsonl";

/** A parsed queue line with stable identity. */
export interface Entry {
  id: string;
  line: number;
  config: Config;
}

/** Controls queue execution after command argument validation. */
export interface Options {
  root: string;
  jobs: number;
  retries: number;
  probe: boolean;
}

/** Describes the queue operation independently of a command exit code. */
export const Status = {
  /** Every selected entry completed or was skipped as already complete. */
  Complete: "complete",
  /** At least one selected entry did not complete. */
  Incomplete: "incomplete",
  /** The queue input could not be parsed or validated. */
  InvalidEntries: "invalid-entries",
  /** The queue root could not be safely claimed. */
  RootRejected: "root-rejected",
  /** A required resume probe did not pass. */
  ProbeRejected: "probe-rejected",
} as const;
export type Status = (typeof Status)[keyof typeof Status];

/** The queue disposition and any refusal before execution. */
export interface Result {
  status: Status;
  error: Error | null;
}

/**
 * The append-only destination of queue.jsonl. `write` is synchronous and
 * throws on an incomplete write using the stable diagnostic, so
 * each event is whole on disk before the next one is built.
 */
export interface QueueLog {
  write(data: Uint8Array): void;
}

/** The answer and evidence of one login probe. */
export interface ProbeResult {
  answer: string;
  tail: string;
  error: Error | null;
}

/**
 * Asks one provider the probe prompt. `timeout` is in nanoseconds. Provider trouble resolves with `error` set; it never rejects
 * for it.
 */
export type ProbeFunction = (
  signal: AbortSignal,
  target: Provider,
  timeout: bigint,
) => Promise<ProbeResult>;

/** Supplies execution and typed event notification adapters. */
export interface Dependencies {
  /** Reader hooks a retained run is judged by; production passes `retainedRunReader`. */
  reader: EvalRunHooks;
  /** Host operations of a run load; tests serve runs from memory through it. */
  environment?: EvalRunEnvironment;
  run(
    signal: AbortSignal,
    config: Config,
    stdout: Writer,
    stderr: Writer,
  ): Promise<Outcome>;
  probe: ProbeFunction;
  observe?(event: Event): void;
}

/** One cycle failure as queue.jsonl retains it. */
export interface FailureRecord {
  scenario: string;
  configuration: string;
  provider: string;
  /** The failure kind. Empty when unclassified. */
  kind: string;
  /** Omitted from the log when empty. */
  message: string;
}

/** The `event` names written to queue.jsonl. */
export type LoggedKind = "start" | "end" | "skip" | "probe";

/** The leading fields of every logged event. */
export interface EventHead<K extends LoggedKind> {
  /** UTC RFC 3339 at second precision. */
  time: string;
  event: K;
}

/** Records the beginning of an attempt. */
export interface StartEvent extends EventHead<"start"> {
  entry: string;
  attempt: bigint;
  asset: string;
  line: number;
}

/**
 * Records the completion of an attempt. The nullable fields are null when the
 * cycle never wrote cycle.json, stopped before aggregation, or ran
 * current-only.
 */
export interface EndEvent extends EventHead<"end"> {
  entry: string;
  attempt: bigint;
  asset: string;
  commit: string | null;
  digest: string | null;
  classification: string | null;
  comparison: string | null;
  failures: FailureRecord[];
  exit: number;
  retry: boolean;
}

/** Records a previously completed entry. */
export interface SkipEvent extends EventHead<"skip"> {
  entry: string;
  attempt: bigint;
}

/** Records one login probe disposition. */
export interface ProbeEvent extends EventHead<"probe"> {
  provider: string;
  model: string;
  effort?: EffortLevel;
  ok: boolean;
}

/**
 * Reports aggregate completion counts. This and the other notified-only
 * events never reach queue.jsonl; their `event` names only discriminate the
 * observer union.
 */
export interface SummaryEvent {
  event: "summary";
  complete: number;
  incomplete: number;
  skipped: number;
}

/** Reports an evidence or filesystem diagnostic. Never logged. */
export interface DiagnosticEvent {
  event: "diagnostic";
  error: Error;
}

/** Reports a recovered attempt failure that escaped the cycle. Never logged. */
export interface PanicEvent {
  event: "panic";
  entry: string;
  attempt: bigint;
  message: string;
}

/** Retains the raw probe diagnostic for presentation. Never logged. */
export interface ProbeFailureEvent {
  event: "probe-failure";
  target: Provider;
  answer: string;
  tail: string;
  error: Error | null;
}

/** The events written to queue.jsonl before they are observed. */
export type LoggedEvent = StartEvent | EndEvent | SkipEvent | ProbeEvent;

/** The events only the observer sees. */
export type NotifiedEvent =
  SummaryEvent | DiagnosticEvent | PanicEvent | ProbeFailureEvent;

/** A queue progress, summary, or diagnostic notification. */
export type Event = LoggedEvent | NotifiedEvent;

/** Serializes retained evidence and notifications for one queue run. */
export interface QueueSink {
  /** Appends the event to queue.jsonl, then notifies the observer. */
  emit(event: LoggedEvent): void;
  /** Notifies the observer of an event that is never logged. */
  notify(event: NotifiedEvent): void;
  /** Sends a diagnostic with this text. */
  warn(text: string): void;
  /** Makes a complete status incomplete when queue.jsonl lost an event. */
  logExit(status: Status): Status;
}

/**
 * Test seams; production leaves them unset. They let a test hold one entry
 * before its start event and see the dispatcher wait for it, so start order
 * is checked by construction rather than by timing.
 */
export interface QueueHooks {
  beforeStart?(entry: Entry): void | Promise<void>;
  beforeCycle?(entry: Entry): void | Promise<void>;
  awaitStart?(index: number): void | Promise<void>;
}

/** The state one queue run shares across its entries. */
export interface QueueRun {
  root: string;
  jobs: number;
  retries: number;
  probeFirst: boolean;
  deps: Dependencies;
  sink: QueueSink;
  hooks?: QueueHooks;
}
