import { Status, type Failure, type Outcome } from "../cycle/config.ts";
import type {
  CycleRunAssessment,
  RetainedCell,
} from "../runs/assessment-run.ts";
import { FailureKind } from "../runs/failure.ts";

/**
 * Holds when at least one card is missing and every missing card has a
 * failure record of a retryable kind. A missing card with no failure record,
 * such as an asset mismatch, is not provider trouble.
 */
function retryableAttempt(
  missing: readonly RetainedCell[],
  failures: readonly Failure[],
): boolean {
  if (missing.length === 0) return false;
  for (const cell of missing) {
    let found = false;
    for (const f of failures) {
      if (
        f.scenario !== cell.scenario ||
        f.configuration !== cell.configuration ||
        f.provider !== cell.provider
      )
        continue;
      if (!retryableKind(f.kind)) return false;
      found = true;
    }
    if (!found) return false;
  }
  return true;
}

/**
 * Applies the queue retry rule to a retained cycle outcome and the one
 * assessment of its run. A new whole attempt starts only when this one is
 * incomplete, attempts remain, the queue was not interrupted, the cycle got
 * past preflight and argument checks, and every missing current or control
 * card failed with process, timeout, transport, grader, or truncated. An
 * `incomplete_read` failure is never retried: the lane skipped or was cut off
 * from part of the packet, and a whole new attempt costs a full provider run
 * without changing that. A cell is missing for every disposition other than
 * `accepted`, so an excluded card counts as one. It reads failure kinds and the
 * assessment's cells, never a verdict, and never rejects: a null assessment
 * (the attempt had no record to assess) and an `unread` source (the run could
 * not be read) are not retried.
 */
export function shouldRetry(
  signal: AbortSignal,
  assessment: CycleRunAssessment | null,
  outcome: Outcome,
  complete: boolean,
  retriesLeft: boolean,
): boolean {
  if (
    complete ||
    !retriesLeft ||
    signal.aborted ||
    outcome.status === Status.PreflightRejected ||
    outcome.status === Status.ArgumentRejected
  )
    return false;
  if (assessment === null || assessment.source.kind === "unread") return false;
  const missing = assessment.cells.filter((c) => c.disposition !== "accepted");
  return retryableAttempt(missing, outcome.failures ?? []);
}

/**
 * Preserves the queue evidence field that records the cycle's outcome; it is
 * not a command exit mapping.
 */
export function retainedCycleExit(status: Status | ""): number {
  switch (status) {
    case Status.Complete:
    case "":
      return 0;
    case Status.ArgumentRejected:
      return 2;
    case Status.PreflightRejected:
      return 3;
    default:
      return 1;
  }
}

/** Reports whether a failure kind is provider trouble a new attempt can clear. */
export function retryableKind(kind: FailureKind | ""): boolean {
  switch (kind) {
    case FailureKind.Process:
    case FailureKind.Timeout:
    case FailureKind.Transport:
    case FailureKind.Grader:
    case FailureKind.Truncated:
      return true;
    default:
      return false;
  }
}
