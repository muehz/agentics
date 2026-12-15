import { lstatSync } from "node:fs";
import { join } from "node:path";
import { message } from "../platform/error-message.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { attemptComplete, runEntry } from "./attempt.ts";
import { wrapAttemptNumber, latestAttempt } from "./attempts.ts";
import { queueHead } from "./events.ts";
import { probe } from "./probe.ts";
import { Status, type Entry, type QueueRun } from "./types.ts";

/**
 * Skips entries whose latest attempt is complete, then starts the rest in
 * file order, at most `q.jobs` at once. It reports complete only when every
 * entry is complete or skipped.
 */
export async function execute(
  signal: AbortSignal,
  q: QueueRun,
  entries: readonly Entry[],
): Promise<Status> {
  const first = entries.map(() => 0n);
  const skipped = entries.map(() => false);
  const rejected = entries.map(() => false);
  const probeEntries: Entry[] = [];
  for (const [i, entry] of entries.entries()) {
    if (isSymlink(join(q.root, entry.id))) {
      // The attempt runner refuses the same path with this text; the entry is
      // refused here so a link to a complete run is never judged or probed.
      q.sink.warn(
        `${entry.id} attempt-1: entry directory ${entry.id} is a symlink; queue will not follow it`,
      );
      rejected[i] = true;
      continue;
    }
    probeEntries.push(entry);
  }
  if (
    q.probeFirst &&
    !(await probe(signal, probeEntries, {
      probe: q.deps.probe,
      emit: (event) => q.sink.emit(event),
      notify: (event) => q.sink.notify(event),
    }))
  ) {
    if (!signal.aborted) return Status.ProbeRejected;
    q.sink.warn("probe interrupted; no cycle started");
  }
  for (const [i, entry] of entries.entries()) {
    if (rejected[i]) continue;
    const dir = join(q.root, entry.id);
    let latest: bigint;
    try {
      latest = latestAttempt(dir);
    } catch (error) {
      q.sink.warn(`${entry.id}: ${message(error)}`);
      continue;
    }
    if (
      latest > 0n &&
      (await attemptComplete(q.deps, join(dir, `attempt-${latest}`)))
    ) {
      skipped[i] = true;
      q.sink.emit({ ...queueHead("skip"), entry: entry.id, attempt: latest });
      continue;
    }
    first[i] = wrapAttemptNumber(latest + 1n);
  }

  const complete = entries.map(() => false);
  const slots = new Slots(q.jobs);
  const running: Promise<void>[] = [];
  for (const [i, entry] of entries.entries()) {
    if (first[i] === 0n) continue;
    const acquired = await slots.acquire(signal);
    if (signal.aborted) {
      if (acquired) slots.release();
      break;
    }
    // The next entry is released only once this one has logged its start or
    // returned without one, so starts follow file order under any job count.
    // After its start the entry runs concurrently.
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => (signalStarted = resolve));
    running.push(
      (async () => {
        try {
          complete[i] = await runEntry(
            signal,
            q,
            entry,
            first[i]!,
            signalStarted,
          );
        } finally {
          signalStarted();
          slots.release();
        }
      })(),
    );
    await awaitStart(q, i, started);
  }
  await Promise.allSettled(running);

  let done = 0;
  let skips = 0;
  for (const [i] of entries.entries()) {
    if (skipped[i]) skips++;
    else if (complete[i]) done++;
  }
  const incomplete = entries.length - done - skips;
  q.sink.notify({
    event: "summary",
    complete: done,
    incomplete,
    skipped: skips,
  });
  return q.sink.logExit(incomplete !== 0 ? Status.Incomplete : Status.Complete);
}

/** Blocks the dispatcher until entry `index` has started or ended. */
async function awaitStart(
  q: QueueRun,
  index: number,
  started: Promise<void>,
): Promise<void> {
  await q.hooks?.awaitStart?.(index);
  await started;
}

// Only an lstat that succeeds and reports a link refuses the entry; any error,
// a missing path included, is left for the listing and the attempt to report.
function isSymlink(path: string): boolean {
  try {
    return lstatSync(nodeFsPath(path)).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Counts job slots; a released slot passes straight to the oldest waiter. */
class Slots {
  #free: number;
  readonly #waiters: (() => void)[] = [];

  constructor(jobs: number) {
    this.#free = jobs;
  }

  /** Resolves true with a slot, or false once the signal aborts first. */
  acquire(signal: AbortSignal): Promise<boolean> {
    if (this.#free > 0) {
      this.#free--;
      return Promise.resolve(true);
    }
    if (signal.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const grant = () => {
        signal.removeEventListener("abort", abandon);
        resolve(true);
      };
      const abandon = () => {
        const at = this.#waiters.indexOf(grant);
        if (at !== -1) this.#waiters.splice(at, 1);
        resolve(false);
      };
      this.#waiters.push(grant);
      signal.addEventListener("abort", abandon, { once: true });
    });
  }

  release(): void {
    const next = this.#waiters.shift();
    if (next !== undefined) next();
    else this.#free++;
  }
}
