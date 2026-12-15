import { randomBytes } from "node:crypto";

type MaybePromise<T> = T | Promise<T>;

export interface WriteResult {
  bytesWritten: number;
  error?: unknown;
}

export interface StagedSteps {
  beforeWrite?(): MaybePromise<void>;
  write(): MaybePromise<WriteResult>;
  close(): MaybePromise<void>;
  prepare?(): MaybePromise<void>;
  commit(): MaybePromise<void | { cleanupError: unknown }>;
  remove(): MaybePromise<void>;
}

export interface StagedPolicy {
  removeAfterCommit: boolean;
  removeAfterCommitFailure: boolean;
}

export interface StagedOutcome {
  committed: boolean;
  failed?: {
    step: "write" | "inspect" | "close" | "prepare" | "commit";
    error: unknown;
  };
  lateClose?: unknown;
  commitCleanup?: unknown;
  remove?: unknown;
}

export async function runStagedPublication(
  expectedBytes: () => number,
  steps: StagedSteps,
  policy: StagedPolicy,
): Promise<StagedOutcome> {
  const outcome: StagedOutcome = { committed: false };
  let writeStep: "write" | "inspect" = "write";
  try {
    if (steps.beforeWrite) await steps.beforeWrite();
    let written: WriteResult;
    try {
      written = await steps.write();
    } catch (error) {
      written = { bytesWritten: 0, error };
    }
    writeStep = "inspect";
    const error = written.error;
    if (error != null) outcome.failed = { step: "write", error };
    else if (written.bytesWritten !== expectedBytes())
      outcome.failed = { step: "write", error: new Error("short write") };
  } catch (error) {
    outcome.failed = { step: writeStep, error };
  }

  try {
    await steps.close();
  } catch (error) {
    if (!outcome.failed) outcome.failed = { step: "close", error };
    else if (error != null) outcome.lateClose = error;
  }

  if (!outcome.failed) {
    let step: "prepare" | "commit" = "prepare";
    try {
      if (steps.prepare) await steps.prepare();
      step = "commit";
      const result = await steps.commit();
      outcome.committed = true;
      const cleanup = result?.cleanupError;
      if (cleanup != null) outcome.commitCleanup = cleanup;
    } catch (error) {
      if (outcome.committed) {
        if (error != null) outcome.commitCleanup = error;
      } else outcome.failed = { step, error };
    }
  }

  const shouldRemove = outcome.committed
    ? policy.removeAfterCommit
    : outcome.failed?.step !== "commit" || policy.removeAfterCommitFailure;
  if (shouldRemove) {
    try {
      await steps.remove();
    } catch (error) {
      if (error != null) outcome.remove = error;
    }
  }
  return outcome;
}

const message = (error: unknown): string => {
  try {
    return String(error instanceof Error ? error.message : error);
  } catch {
    return "error message unavailable";
  }
};

/** Drops nullish errors and joins the remaining messages in order. */
export function joinErrors(...values: unknown[]): unknown {
  const errors = values.filter((value) => value != null);
  if (errors.length === 0) return undefined;
  if (errors.length === 1) return errors[0];
  return new AggregateError(errors, errors.map(message).join("\n"));
}
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function candidateName(finalName: string): string {
  const suffix = Array.from(randomBytes(26), (byte) => alphabet[byte & 31]);
  return `.${finalName}.${suffix.join("")}.tmp`;
}
