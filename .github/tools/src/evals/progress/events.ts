/** How a unit of work ended: `ok`, or one of the four failure classes. */
export type Outcome = "ok" | "process" | "timeout" | "transport" | "grader";

/** A failure class: every outcome except `ok`. */
export type FailureClass = Exclude<Outcome, "ok">;

/**
 * Provider lanes as written on the stream. The union is local because this
 * file and `validate.ts` import nothing at all, so the stream's vocabulary
 * stays independent of the provider code; the provider's own lane type is
 * structurally identical. The flag, sink, and outside-path modules import the
 * flag parser and Node built-ins as their jobs require.
 */
export type ProgressLane = "claude" | "codex" | "copilot" | "agy";

export interface RunStartEvent {
  event: "run.start";
  skill?: string;
  scenarios: string[];
  configurations: string[];
  lanes: { lane: ProgressLane; model: string }[];
}

export interface RunEndEvent {
  event: "run.end";
  outcome: Outcome;
  durationMs: number;
  failureKind?: string;
  exit: number;
}

export interface QueueEntryStartEvent {
  event: "queue.entry.start";
  entry: string;
  attempt: bigint;
}

export interface QueueEntryEndEvent {
  event: "queue.entry.end";
  entry: string;
  attempt: bigint;
  outcome: Outcome;
  failureKind?: string;
}

export interface LaneStartEvent {
  event: "lane.start";
  scenario: string;
  configuration: string;
  lane: ProgressLane;
  model: string;
  attempt?: number;
}

export interface LaneEndEvent {
  event: "lane.end";
  scenario: string;
  configuration: string;
  lane: ProgressLane;
  model: string;
  resolvedModel?: string;
  outcome: Outcome;
  durationMs: number;
  failureKind?: string;
  attempt?: number;
}

export interface RetryEvent {
  event: "retry";
  entry: string;
  attempt: bigint;
  reason: FailureClass;
}

/** A problem found before or during a run that does not stop it. */
export interface WarningEvent {
  event: "warning";
  message: string;
}

/** One event body; the encoder adds `v`, `ts`, and `run`. */
export type ProgressEvent =
  | WarningEvent
  | RunStartEvent
  | RunEndEvent
  | QueueEntryStartEvent
  | QueueEntryEndEvent
  | LaneStartEvent
  | LaneEndEvent
  | RetryEvent;

type Without<T> = Omit<T, "event">;

/** Whole milliseconds, never negative, so the stream holds integers only. */
function wholeMs(value: number): number {
  // A non-finite value would serialize as null, which the stream never allows.
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

/**
 * The persisted failure kind written beside a non-ok outcome. An `ok` outcome
 * carries none, and a missing or empty kind reads `unknown`.
 */
function kindFields(
  outcome: Outcome,
  failureKind: string | undefined,
): { failureKind?: string } {
  if (outcome === "ok") return {};
  return { failureKind: failureKind ? failureKind : "unknown" };
}

export function runStart(options: Without<RunStartEvent>): RunStartEvent {
  return {
    event: "run.start",
    ...(options.skill === undefined ? {} : { skill: options.skill }),
    scenarios: options.scenarios,
    configurations: options.configurations,
    lanes: options.lanes.map(({ lane, model }) => ({ lane, model })),
  };
}

export function runEnd(options: Without<RunEndEvent>): RunEndEvent {
  return {
    event: "run.end",
    outcome: options.outcome,
    durationMs: wholeMs(options.durationMs),
    ...kindFields(options.outcome, options.failureKind),
    exit: options.exit,
  };
}

export function queueEntryStart(
  options: Without<QueueEntryStartEvent>,
): QueueEntryStartEvent {
  return {
    event: "queue.entry.start",
    entry: options.entry,
    attempt: options.attempt,
  };
}

export function queueEntryEnd(
  options: Without<QueueEntryEndEvent>,
): QueueEntryEndEvent {
  return {
    event: "queue.entry.end",
    entry: options.entry,
    attempt: options.attempt,
    outcome: options.outcome,
    ...kindFields(options.outcome, options.failureKind),
  };
}

export function laneStart(options: Without<LaneStartEvent>): LaneStartEvent {
  return {
    event: "lane.start",
    scenario: options.scenario,
    configuration: options.configuration,
    lane: options.lane,
    model: options.model,
    ...(options.attempt === undefined ? {} : { attempt: options.attempt }),
  };
}

export function laneEnd(options: Without<LaneEndEvent>): LaneEndEvent {
  return {
    event: "lane.end",
    scenario: options.scenario,
    configuration: options.configuration,
    lane: options.lane,
    model: options.model,
    ...(options.resolvedModel === undefined
      ? {}
      : { resolvedModel: options.resolvedModel }),
    outcome: options.outcome,
    durationMs: wholeMs(options.durationMs),
    ...kindFields(options.outcome, options.failureKind),
    ...(options.attempt === undefined ? {} : { attempt: options.attempt }),
  };
}

export function warning(options: Without<WarningEvent>): WarningEvent {
  return { event: "warning", message: options.message };
}

export function retry(options: Without<RetryEvent>): RetryEvent {
  return {
    event: "retry",
    entry: options.entry,
    attempt: options.attempt,
    reason: options.reason,
  };
}

/**
 * Serializes one event as a stream line without the trailing newline. The
 * header comes first so every line starts the same way whatever the event.
 * A bigint, the queue's attempt number, is written as its exact decimal, the
 * same representation used for the attempt in queue.jsonl.
 */
export function encodeProgressLine(
  run: string,
  event: ProgressEvent,
  now: () => Date,
): string {
  const { event: name, ...rest } = event;
  const ts = `${now().toISOString().slice(0, 19)}Z`;
  return JSON.stringify({ v: 1, ts, event: name, run, ...rest }, exactBigint);
}

// The ES2023 lib this package compiles against does not declare JSON.rawJSON;
// every Node the package supports provides it.
const { rawJSON } = JSON as unknown as { rawJSON(text: string): unknown };

function exactBigint(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? rawJSON(value.toString()) : value;
}

/**
 * Maps a persisted failure kind to the stream's failure class. Scorecard,
 * truncated and incomplete_read failures read as grader failures;
 * cancellation, I/O, empty, and
 * unrecognized kinds read as process failures.
 */
export function classFromKind(kind: string): FailureClass {
  switch (kind) {
    case "process":
    case "timeout":
    case "transport":
    case "grader":
      return kind;
    case "scorecard":
    case "truncated":
    case "incomplete_read":
      return "grader";
    default:
      return "process";
  }
}

/**
 * The `run.end` outcome shared by every verb: the class of the first failure
 * when there is one, else `process` for a rejected cycle status or an exit
 * other than 0 and 1, else `ok`. Exit 1 with no failure stays `ok` because a
 * regression is a result, not an execution failure.
 */
export function executionOutcome(
  failures: readonly string[],
  status: string,
  exit?: number,
): Outcome {
  if (failures.length > 0) return classFromKind(failures[0] ?? "");
  if (status === "argument-rejected" || status === "preflight-rejected") {
    return "process";
  }
  if (exit !== undefined && exit !== 0 && exit !== 1) return "process";
  return "ok";
}
