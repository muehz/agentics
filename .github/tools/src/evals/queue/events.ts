import { message } from "../platform/error-message.ts";
import { encodeLine, fields, int64 } from "../encoding/json-write.ts";
import {
  queueLogFile,
  Status,
  type Event,
  type EventHead,
  type FailureRecord,
  type LoggedEvent,
  type LoggedKind,
  type NotifiedEvent,
  type QueueLog,
  type QueueSink,
} from "./types.ts";

/**
 * Formats UTC RFC 3339 timestamps to whole seconds for years 0000 to 9999.
 */
export function rfc3339Seconds(date: Date): string {
  return `${date.toISOString().slice(0, 19)}Z`;
}

/** Stamps an event when its value is built. */
export function queueHead<K extends LoggedKind>(
  event: K,
  now: () => Date = () => new Date(),
): EventHead<K> {
  return { time: rfc3339Seconds(now()), event };
}

function failureFields(failure: FailureRecord) {
  return fields([
    ["scenario", failure.scenario],
    ["configuration", failure.configuration],
    ["provider", failure.provider],
    ["kind", failure.kind],
    ...(failure.message !== "" ? [["message", failure.message] as const] : []),
  ]);
}

/**
 * Renders one `queue.jsonl` line. Use `fields` to keep the event's declared
 * field order.
 */
export function encodeQueueEvent(event: LoggedEvent): string {
  const head = [
    ["time", event.time],
    ["event", event.event],
  ] as const;
  switch (event.event) {
    case "start":
      return encodeLine(
        fields([
          ...head,
          ["entry", event.entry],
          ["attempt", int64(event.attempt)],
          ["asset", event.asset],
          ["line", event.line],
        ]),
      );
    case "end":
      return encodeLine(
        fields([
          ...head,
          ["entry", event.entry],
          ["attempt", int64(event.attempt)],
          ["asset", event.asset],
          ["commit", event.commit],
          ["digest", event.digest],
          ["classification", event.classification],
          ["comparison", event.comparison],
          ["failures", event.failures.map(failureFields)],
          ["exit", event.exit],
          ["retry", event.retry],
        ]),
      );
    case "skip":
      return encodeLine(
        fields([
          ...head,
          ["entry", event.entry],
          ["attempt", int64(event.attempt)],
        ]),
      );
    case "probe":
      return encodeLine(
        fields([
          ...head,
          ["provider", event.provider],
          ["model", event.model],
          ...(event.effort !== undefined
            ? ([["effort", event.effort]] as const)
            : []),
          ["ok", event.ok],
        ]),
      );
  }
}

/** Options of a queue sink. */
export interface QueueSinkOptions {
  log: QueueLog;
  observe?: (event: Event) => void;
  /** The clock `head` stamps with. */
  now?: () => Date;
}

/**
 * Creates the sink that appends retained evidence and notifies the observer.
 * The append is synchronous, so each event is written whole and observed
 * before another event can begin.
 */
export function createQueueSink(
  options: QueueSinkOptions,
): QueueSink & { head<K extends LoggedKind>(event: K): EventHead<K> } {
  const { log, observe, now } = options;
  let logError: unknown = null;
  let failed = false;
  const notify = (event: Event) => observe?.(event);
  const diagnostic = (text: string) =>
    notify({ event: "diagnostic", error: new Error(text) });
  return {
    emit(event: LoggedEvent) {
      try {
        log.write(Buffer.from(encodeQueueEvent(event), "utf8"));
      } catch (error) {
        if (!failed) {
          failed = true;
          logError = error;
        }
        diagnostic(`write ${queueLogFile}: ${message(error)}`);
      }
      notify(event);
    },
    notify(event: NotifiedEvent) {
      notify(event);
    },
    warn(text: string) {
      diagnostic(text);
    },
    logExit(status: Status): Status {
      if (!failed) return status;
      diagnostic(
        `${queueLogFile} is missing events after a write failure: ${message(logError)}`,
      );
      return status === Status.Complete ? Status.Incomplete : status;
    },
    head<K extends LoggedKind>(event: K) {
      return queueHead(event, now);
    },
  };
}
