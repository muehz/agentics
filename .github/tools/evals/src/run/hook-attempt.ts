import { join } from "node:path";
import type { Lane } from "../provider/types.ts";
import { FailureKind } from "../runs/failure.ts";
import { publishNoReplaceWithReceipt } from "../storage/publication.ts";
import {
  hookJournalFaulted,
  readHookJournal,
} from "../workspace/hook-journal.ts";
import type { HookStage } from "../workspace/hook-stage.ts";

export class HookAttemptFailure extends Error {
  readonly kind: FailureKind;
  constructor(kind: FailureKind, message: string) {
    super(message);
    this.name = "HookAttemptFailure";
    this.kind = kind;
  }
}

interface Options {
  stage: Pick<HookStage, "journal" | "release">;
  directory: string;
  lane: Lane;
  publish?: typeof publishNoReplaceWithReceipt;
}

function terminalFailure(
  primary: Error | undefined,
  published: boolean,
  faulted: boolean,
) {
  // Both provider failures and lane-budget errors carry the same wire kind.
  if (
    primary &&
    "kind" in primary &&
    (primary.kind === FailureKind.Cancelled ||
      primary.kind === FailureKind.Timeout)
  )
    return primary;
  if (!published)
    return new HookAttemptFailure(
      FailureKind.IO,
      "workspace hook publication failed",
    );
  if (faulted)
    return new HookAttemptFailure(FailureKind.Process, "workspace hook failed");
  return primary;
}

/** Own one private stage from setup through the last managed subject exit. */
export function createHookAttempt({
  stage,
  directory,
  lane,
  publish = publishNoReplaceWithReceipt,
}: Options) {
  let lastTurn = 0;
  let settlement: Promise<string[]> | undefined;
  let faulted = false;
  const cleanupWarnings: string[] = [];

  // Safe to poll during a turn. Let the caller abort its managed child and
  // join it before reconciliation, without cancelling the parent lane.
  function check() {
    faulted ||= hookJournalFaulted(stage.journal);
    return !faulted;
  }

  async function capture(failed: boolean) {
    const summary = readHookJournal(stage.journal, lastTurn);
    faulted ||= summary.status === "error";
    const status = failed || faulted ? "error" : summary.status;
    const receipt = await publish(
      join(directory, lane + ".workspace.hooks.json"),
      Buffer.from(JSON.stringify({ ...summary, status }) + "\n"),
      "workspace hook evidence",
    );
    if (receipt?.committed !== true)
      throw new Error("missing hook evidence receipt");
    if (receipt.cleanupError)
      cleanupWarnings.push("workspace hook publication cleanup failed");
    return status;
  }

  async function finish(primary?: Error) {
    let failure = primary;
    const warnings: string[] = [];
    if (lastTurn) {
      // Do not expose filesystem diagnostics or retry a committed link.
      const status = await capture(!!primary).catch(() => undefined);
      failure = terminalFailure(primary, status !== undefined, faulted);
      if (status === "unobserved")
        warnings.push("No PreToolUse invocation observed");
    }
    try {
      await stage.release();
    } catch {
      if (failure) cleanupWarnings.push("workspace hook cleanup failed");
      failure ??= new HookAttemptFailure(
        FailureKind.IO,
        "workspace hook cleanup failed",
      );
    }
    if (failure) throw failure;
    return [...warnings, ...cleanupWarnings];
  }
  return {
    /** Available even if settle rejects. On success these are already in its result. */
    cleanupWarnings,
    check,
    /** Call immediately before transport, after binding and budget checks. */
    start(turn: number) {
      if (settlement || turn !== lastTurn + 1 || !check())
        throw new HookAttemptFailure(
          FailureKind.Process,
          "workspace hook failed",
        );
      lastTurn = turn;
    },
    /** After subject exit, before workspace release or grading. Also releases
     * a never-started stage without publishing. */
    settle: (primary?: Error) => (settlement ??= finish(primary)),
  };
}
