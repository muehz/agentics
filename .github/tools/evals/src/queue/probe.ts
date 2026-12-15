import { open } from "node:fs/promises";
import {
  effectiveGraderEffort,
  effectiveGraderModel,
  type Provider,
} from "../cycle/config.ts";
import type { EffortLevel } from "../provider/types.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { simpleFoldKey, trimSpace } from "../encoding/text.ts";
import { MaxEvidenceBytes } from "../runs/reader.ts";
import { readOpenedFileBounded } from "../storage/read.ts";
import { queueHead } from "./events.ts";
import type {
  Entry,
  ProbeEvent,
  ProbeFailureEvent,
  ProbeFunction,
} from "./types.ts";

/** The question every login probe asks. */
export const probePrompt = "Reply with the single word ok.";

/** The two-minute per-call probe limit in nanoseconds. */
export const probeTimeout = 120_000_000_000n;

/** The probe call and the two destinations its outcome goes to. */
export interface ProbeDependencies {
  probe: ProbeFunction;
  /** Appends the event to queue.jsonl, then notifies the observer. */
  emit(event: ProbeEvent): void;
  /** Notifies the observer only; the failure detail is never logged. */
  notify(event: ProbeFailureEvent): void;
}

const tailLines = 5;

/**
 * Reports whether a provider answered the probe. One trailing period is
 * removed after trimming. The comparison uses Unicode simple case folding.
 */
export function probeAnswerOk(answer: string): boolean {
  const trimmed = trimSpace(answer);
  const stripped = trimmed.endsWith(".") ? trimmed.slice(0, -1) : trimmed;
  return simpleFoldKey(stripped) === simpleFoldKey("ok");
}

async function readStream(path: string): Promise<string | null> {
  try {
    const handle = await open(path, "r");
    const data = await readOpenedFileBounded(handle, path, MaxEvidenceBytes);
    return decodeByteString(data);
  } catch {
    // A missing or oversized stream is left out whole, never shown in part.
    return null;
  }
}

/**
 * Summarizes the last non-empty lines of each readable stream for a probe
 * failure message. Each stream keeps its own last five lines.
 */
export async function probeTail(
  literal: (line: string) => string,
  ...paths: string[]
): Promise<string> {
  const kept: string[] = [];
  for (const path of paths) {
    const text = await readStream(path);
    if (text === null) continue;
    const lines: string[] = [];
    for (const raw of text.split("\n")) {
      const line = trimSpace(raw);
      if (line !== "") lines.push(literal(line));
    }
    kept.push(...lines.slice(-tailLines));
  }
  if (kept.length === 0) return "  (no output)";
  // Replace the reserved surrogate for each malformed byte with U+FFFD.
  return `  ${kept.join("\n  ").replace(/[\udc80-\udcff]/g, "�")}`;
}

/** Lists each distinct provider, model, and effort tuple (subject and grader) in file order. */
export function probeTargets(entries: readonly Entry[]): Provider[] {
  const seen = new Set<string>();
  const targets: Provider[] = [];
  const add = (name: string, model: string, effort?: EffortLevel) => {
    const key = JSON.stringify([name, model, effort ?? ""]);
    if (seen.has(key)) return;
    seen.add(key);
    targets.push({
      name,
      model,
      ...(effort !== undefined && { effort }),
    });
  };
  for (const entry of entries) {
    for (const provider of entry.config.providers) {
      add(provider.name, provider.model, provider.effort);
      const graderModel = effectiveGraderModel(provider);
      const graderEffort = effectiveGraderEffort(provider);
      add(provider.graderProvider ?? provider.name, graderModel, graderEffort);
    }
  }
  return targets;
}

/**
 * Asks every target so one run names every dead login. It returns whether all
 * passed. A signal that is aborted by the time a call returns ends the probe
 * without an event, because that answer reflects the interruption and not the
 * login.
 */
export async function probe(
  signal: AbortSignal,
  entries: readonly Entry[],
  deps: ProbeDependencies,
  timeout: bigint = probeTimeout,
): Promise<boolean> {
  let passed = true;
  for (const target of probeTargets(entries)) {
    const { answer, tail, error } = await deps.probe(signal, target, timeout);
    if (signal.aborted) return false;
    const ok = error === null && probeAnswerOk(answer);
    deps.emit({
      ...queueHead("probe"),
      provider: target.name,
      model: target.model,
      ...(target.effort !== undefined && { effort: target.effort }),
      ok,
    });
    if (!ok) {
      passed = false;
      deps.notify({ event: "probe-failure", target, answer, tail, error });
    }
  }
  return passed;
}
