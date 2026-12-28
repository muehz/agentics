import { formatDuration } from "../encoding/time.ts";
import { FailureKind } from "../runs/failure.ts";

type BudgetFailure = typeof FailureKind.Cancelled | typeof FailureKind.Timeout;

export class LaneBudgetError extends Error {
  readonly kind: BudgetFailure;

  constructor(kind: BudgetFailure, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "LaneBudgetError";
    this.kind = kind;
  }
}

/** Take the lane's monotonic start time before preparing either stage. */
export function startLaneBudget(
  parent: AbortSignal,
  timeout: bigint,
  now = () => performance.now(),
) {
  const startedAtMs = now();
  let deadlineMs = timeout > 0n ? startedAtMs + Number(timeout) / 1e6 : null;
  /** Throws on cancellation or expiry; zero means parent cancellation only. */
  const remainingMs = (): number => {
    if (parent.aborted)
      throw new LaneBudgetError(FailureKind.Cancelled, "context canceled", {
        cause: parent.reason,
      });
    if (deadlineMs === null) return 0;
    const remaining = deadlineMs - now();
    if (remaining <= 0)
      throw new LaneBudgetError(
        FailureKind.Timeout,
        `timed out after ${formatDuration(timeout)}: context deadline exceeded`,
      );
    return remaining;
  };
  return {
    startedAtMs,
    /** Exclude sibling work and slot queueing between subject and grader. */
    pause() {
      remainingMs();
      const paused = now();
      return () => {
        if (deadlineMs !== null) deadlineMs += now() - paused;
      };
    },
    remainingMs,
    /** Check immediately before invoking the publisher and let it finish. */
    handoff<T>(publish: () => T): T {
      remainingMs();
      return publish();
    },
  };
}
