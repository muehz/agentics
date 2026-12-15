import {
  runEnd,
  runStart,
  type Outcome,
  type ProgressEvent,
} from "./events.ts";
import { openProgressOutside } from "./outside.ts";
import { openProgress, type ProgressContext } from "./sink.ts";

export interface ProgressSessionOptions {
  target: string;
  context: ProgressContext;
  directories: readonly string[];
  start: Parameters<typeof runStart>[0];
  open?: typeof openProgress;
  now?: () => number;
  /** A start reading taken before the session opens, such as before preflight. */
  startedAt?: number;
}

export interface ProgressSession {
  /** True for every non-empty target, even one that overlaps a directory. */
  readonly streaming: boolean;
  /**
   * Emits one mid-run event; never throws. A bound function, so a verb can pass
   * it as a callback. After `end` it still passes events to the closed sink,
   * which drops them.
   */
  readonly emit: (event: ProgressEvent) => void;
  /** Emits `run.end`, then closes the sink, once; later calls do nothing. */
  end(final: { outcome: Outcome; exit: number; failureKind?: string }): void;
}

// The stream must not change the run it describes, so a sink failure is
// dropped here. The clock is never read inside this guard: a throwing clock
// propagates to the verb.
function guarded(action: () => void): void {
  try {
    action();
  } catch {
    // Observational only.
  }
}

/**
 * Opens a verb's progress session: the sink, then the start reading (unless
 * `startedAt` is given), then one `run.start`. The session returns facts only;
 * the verb keeps its own diagnostics and chooses its own exit.
 */
export function startProgressSession(
  options: ProgressSessionOptions,
): ProgressSession {
  const sink = openProgressOutside(
    options.target,
    options.context,
    options.directories,
    options.open ?? openProgress,
  );
  const clock = options.now ?? (() => performance.now());
  const started = options.startedAt ?? clock();
  guarded(() => sink.emit(runStart(options.start)));

  let ended = false;
  return {
    streaming: options.target !== "",
    emit: (event) => guarded(() => sink.emit(event)),
    end(final) {
      if (ended) return;
      // Marked before the end reading, so a throwing clock still ends the session.
      ended = true;
      const durationMs = clock() - started;
      guarded(() =>
        sink.emit(
          runEnd({
            outcome: final.outcome,
            durationMs,
            ...(final.failureKind === undefined
              ? {}
              : { failureKind: final.failureKind }),
            exit: final.exit,
          }),
        ),
      );
      guarded(() => sink.close());
    },
  };
}
