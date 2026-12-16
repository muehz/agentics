import { closeSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { message } from "../platform/error-message.ts";
import { formatFixed } from "../encoding/format.ts";
import { fromNodeError } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { encodeLine, fields, int64 } from "../encoding/json-write.ts";
import { contextError } from "../observation/stage.ts";
import { mkdirAll } from "../storage/directories.ts";
import {
  effectiveScenarioConcurrency,
  type Provider,
} from "../cycle/config.ts";
import type { AttemptFunc } from "./attempt.ts";
import type { FleetPlan, Plan } from "./preflight.ts";
import type { Query } from "./queries.ts";

/** One classified routing decision and where its raw streams were kept. */
export interface Attempt {
  queryId: string;
  split: string;
  provider: string;
  requestedModel: string;
  attempt: number;
  /** Empty for a failed attempt. */
  observedSelection: string;
  outcome: "hit" | "miss" | "false_positive" | "correct_negative" | "failed";
  /** Empty unless the attempt failed; an empty error is left out of the document. */
  error: string;
  /** Relative to the output directory, with `/` separators on every platform. */
  stdoutPath: string;
  stderrPath: string;
}

export interface FleetAttempt extends Attempt {
  skill: string;
  shouldTrigger: boolean;
}

export interface FleetRun {
  attempts: FleetAttempt[];
  /** True even if the signal arrived during the final planned attempt. */
  cancelled: boolean;
  error: Error | null;
}

/** A misclassified query and the selection it received. */
interface Detail {
  queryId: string;
  observedSelection: string;
}

/** The classifications of one provider and split. */
export interface Summary {
  provider: string;
  split: string;
  attempts: number;
  hits: number;
  misses: number;
  falsePositives: number;
  correctNegatives: number;
  failures: number;
  /** hits / (hits + misses), zero when nothing should have triggered. */
  triggerRate: number;
  /** false positives / (false positives + correct negatives), zero likewise. */
  falsePositiveRate: number;
  missDetails: Detail[];
  falsePositiveDetails: Detail[];
}

/** The version-one trigger evidence document. */
export interface Results {
  version: number;
  querySetVersion: bigint;
  skill: string;
  complete: boolean;
  expectedAttempts: number;
  attempts: Attempt[];
  summaries: Summary[];
}

const resultsFile = "trigger-results.json";
const reservationFile = ".trigger-reserved";
export const attemptsPerQuery = 3;
const splits = ["development", "holdout"] as const;

// Skip absent errors, preserve a single error, and join multiple messages
// one per line.
export function joinErrors(errors: readonly (Error | null)[]): Error | null {
  const present = errors.filter((e): e is Error => e !== null);
  if (present.length === 0) return null;
  if (present.length === 1) return present[0]!;
  return new AggregateError(present, present.map(message).join("\n"));
}

function emptyReport(): Results {
  return {
    version: 0,
    querySetVersion: 0n,
    skill: "",
    complete: false,
    expectedAttempts: 0,
    attempts: [],
    summaries: [],
  };
}

export function openExclusive(path: string): number {
  try {
    return openSync(nodeFsPath(path), "wx", 0o600);
  } catch (cause) {
    throw fromNodeError("open", path, cause as NodeJS.ErrnoException);
  }
}

// The marker closes the race with preflight's emptiness check, including
// an output root that already existed empty.
export async function reserveTriggerOutput(output: string): Promise<void> {
  await mkdirAll(output, 0o700);
  const reservationPath = join(output, reservationFile);
  const reservation = openExclusive(reservationPath);
  try {
    closeSync(reservation);
  } catch (cause) {
    throw fromNodeError(
      "close",
      reservationPath,
      cause as NodeJS.ErrnoException,
    );
  }
}

const detailFields = (detail: Detail) =>
  fields([
    ["query_id", detail.queryId],
    ["observed_selection", detail.observedSelection],
  ]);

// Use `fields` to preserve declared field order instead of sorting keys.
function document(report: Results) {
  return fields([
    ["version", report.version],
    ["query_set_version", int64(report.querySetVersion)],
    ["skill", report.skill],
    ["complete", report.complete],
    ["expected_attempts", report.expectedAttempts],
    [
      "attempts",
      report.attempts.map((a) =>
        fields([
          ["query_id", a.queryId],
          ["split", a.split],
          ["provider", a.provider],
          ["requested_model", a.requestedModel],
          ["attempt", a.attempt],
          ["observed_selection", a.observedSelection],
          ["outcome", a.outcome],
          ...(a.error === "" ? [] : [["error", a.error] as const]),
          ["stdout_path", a.stdoutPath],
          ["stderr_path", a.stderrPath],
        ]),
      ),
    ],
    [
      "summaries",
      report.summaries.map((s) =>
        fields([
          ["provider", s.provider],
          ["split", s.split],
          ["attempts", s.attempts],
          ["hits", s.hits],
          ["misses", s.misses],
          ["false_positives", s.falsePositives],
          ["correct_negatives", s.correctNegatives],
          ["failures", s.failures],
          ["trigger_rate", s.triggerRate],
          ["false_positive_rate", s.falsePositiveRate],
          ["misses_detail", s.missDetails.map(detailFields)],
          ["false_positive_details", s.falsePositiveDetails.map(detailFields)],
        ]),
      ),
    ],
  ]);
}

function summarize(provider: string, split: string, attempts: Attempt[]) {
  const summary: Summary = {
    provider,
    split,
    attempts: 0,
    hits: 0,
    misses: 0,
    falsePositives: 0,
    correctNegatives: 0,
    failures: 0,
    triggerRate: 0,
    falsePositiveRate: 0,
    missDetails: [],
    falsePositiveDetails: [],
  };
  for (const a of attempts) {
    if (a.provider !== provider || a.split !== split) continue;
    summary.attempts++;
    const detail = {
      queryId: a.queryId,
      observedSelection: a.observedSelection,
    };
    switch (a.outcome) {
      case "hit":
        summary.hits++;
        break;
      case "miss":
        summary.misses++;
        summary.missDetails.push(detail);
        break;
      case "false_positive":
        summary.falsePositives++;
        summary.falsePositiveDetails.push(detail);
        break;
      case "correct_negative":
        summary.correctNegatives++;
        break;
      case "failed":
        summary.failures++;
        break;
    }
  }
  const triggered = summary.hits + summary.misses;
  if (triggered > 0) summary.triggerRate = summary.hits / triggered;
  const classified = summary.falsePositives + summary.correctNegatives;
  if (classified > 0)
    summary.falsePositiveRate = summary.falsePositives / classified;
  return summary;
}

/** The attempt an observer is told about. */
export interface AttemptInfo {
  queryId: string;
  /** Bank-qualified for fleet runs, otherwise the original query ID. */
  scenario: string;
  evidenceDir: string;
  provider: Provider;
  /** One-based, within its query and provider. */
  attempt: number;
}

/**
 * Observes each attempt without taking part in it. `error` is null when the
 * attempt completed, a miss included. A hook that throws is ignored, so an
 * observer can never change the report.
 */
export interface AttemptProgress {
  start(info: AttemptInfo): void;
  end(info: AttemptInfo, error: unknown): void;
}

/**
 * Reserves the output directory, runs three attempts per query and provider
 * (provider, then query, then attempt order) and writes
 * `trigger-results.json`. It never rejects: the report is returned with
 * every failed attempt, the cancellation and any write failure joined into
 * `error`. A failure to create or reserve the output returns an empty report
 * and launches nothing. The results file is opened before the first attempt
 * so an existing one refuses the run, and it is written even after
 * cancellation.
 */
export async function execute(
  signal: AbortSignal,
  plan: Plan,
  attemptFn: AttemptFunc,
  progress?: AttemptProgress,
): Promise<{ report: Results; error: Error | null }> {
  const output = plan.config.outputDir;
  let fd: number;
  const resultsPath = join(output, resultsFile);
  try {
    await reserveTriggerOutput(output);
    fd = openExclusive(resultsPath);
  } catch (cause) {
    return {
      report: emptyReport(),
      error: cause instanceof Error ? cause : new Error(message(cause)),
    };
  }

  const { attempts, errors: failures } = await runQueue(
    signal,
    plan,
    attemptFn,
    progress,
  );
  const expectedAttempts =
    attemptsPerQuery * plan.queries.queries.length * plan.providers.length;
  const report: Results = {
    version: 1,
    querySetVersion: plan.queries.version,
    skill: plan.config.skill,
    complete: attempts.length === expectedAttempts,
    expectedAttempts,
    attempts: attempts.map(
      ({ skill: _skill, shouldTrigger: _shouldTrigger, ...attempt }) => attempt,
    ),
    summaries: [],
  };

  for (const provider of plan.providers)
    for (const split of splits)
      report.summaries.push(summarize(provider.name, split, report.attempts));

  try {
    writeFileSync(fd, Buffer.from(encodeLine(document(report)), "utf8"));
  } catch (cause) {
    failures.push(
      fromNodeError("write", resultsPath, cause as NodeJS.ErrnoException),
    );
  }
  try {
    closeSync(fd);
  } catch (cause) {
    failures.push(
      fromNodeError("close", resultsPath, cause as NodeJS.ErrnoException),
    );
  }
  return { report, error: joinErrors(failures) };
}

/** Run the selected banks after the caller has reserved the fleet outputs. */
export async function runFleetAttempts(
  signal: AbortSignal,
  plan: FleetPlan,
  attemptFn: AttemptFunc,
  progress?: AttemptProgress,
): Promise<FleetRun> {
  const { attempts, errors, cancelled } = await runQueue(
    signal,
    plan,
    attemptFn,
    progress,
  );
  return { attempts, cancelled, error: joinErrors(errors) };
}

interface ScheduledQuery {
  skill: string;
  query: Query;
  scenario: string;
  directories: string[];
}

function scheduledQueries(plan: Plan | FleetPlan): ScheduledQuery[] {
  if ("banks" in plan)
    return plan.banks.flatMap(({ skill, queries }, index) =>
      queries.map((query) => ({
        skill,
        query,
        scenario: `${skill}/${query.id}`,
        directories: [`bank-${index + 1}`, `query-${query.position}`],
      })),
    );
  return plan.queries.queries.map((query, index) => ({
    skill: plan.config.skill,
    query,
    scenario: query.id,
    directories: [`query-${String(index + 1).padStart(2, "0")}`],
  }));
}

async function runQueue(
  signal: AbortSignal,
  plan: Plan | FleetPlan,
  attemptFn: AttemptFunc,
  progress?: AttemptProgress,
) {
  const queries = scheduledQueries(plan);
  interface AttemptTask {
    index: number;
    provider: Provider;
    target: ScheduledQuery;
    attempt: number;
  }
  const byProvider: AttemptTask[][] = [];
  let totalTasks = 0;
  for (const provider of plan.providers) {
    const providerTasks: AttemptTask[] = [];
    for (const target of queries) {
      for (let attempt = 1; attempt <= attemptsPerQuery; attempt++) {
        providerTasks.push({
          index: totalTasks++,
          provider,
          target,
          attempt,
        });
      }
    }
    byProvider.push(providerTasks);
  }

  const attemptRecords: Array<FleetAttempt | undefined> = Array.from({
    length: totalTasks,
  });
  const attemptErrors: Array<Error | null> = Array.from(
    { length: totalTasks },
    () => null,
  );

  const runTask = async (task: AttemptTask): Promise<void> => {
    const { provider, target, attempt, index } = task;
    const { skill, query: q, directories } = target;
    const rel = [provider.name, ...directories, `attempt-${attempt}`];
    const record: FleetAttempt = {
      skill,
      shouldTrigger: q.shouldTrigger === true,
      queryId: q.id,
      split: q.split,
      provider: provider.name,
      requestedModel: provider.model,
      attempt,
      observedSelection: "",
      outcome: "failed",
      error: "",
      stdoutPath: [...rel, "stdout.txt"].join("/"),
      stderrPath: [...rel, "stderr.txt"].join("/"),
    };
    let failed: unknown = null;
    const evidenceDir = join(plan.config.outputDir, ...rel);
    const info: AttemptInfo = {
      queryId: q.id,
      scenario: target.scenario,
      evidenceDir,
      provider,
      attempt,
    };
    try {
      progress?.start(info);
    } catch {
      // An observer failure must not change the attempt.
    }
    try {
      const { selection } = await attemptFn(signal, {
        roster: plan.roster,
        query: q.query,
        provider,
        timeout: plan.config.timeout,
        evidenceDir,
      });
      record.observedSelection = selection;
      const selected = selection === skill;
      if (record.shouldTrigger) record.outcome = selected ? "hit" : "miss";
      else record.outcome = selected ? "false_positive" : "correct_negative";
    } catch (cause) {
      record.error = message(cause);
      failed = cause ?? new Error(record.error);
      attemptErrors[index] = new Error(
        `${provider.name}/${target.scenario}/${attempt}: ${record.error}`,
        { cause },
      );
    }
    try {
      progress?.end(info, failed);
    } catch {
      // An observer failure must not change the attempt.
    }
    attemptRecords[index] = record;
  };

  const concurrency = Math.max(1, effectiveScenarioConcurrency(plan.config));
  if (concurrency === 1) {
    run: for (const providerTasks of byProvider) {
      for (const task of providerTasks) {
        if (signal.aborted) break run;
        await runTask(task);
      }
    }
  } else {
    const runProviderQueue = async (tasks: readonly AttemptTask[]) => {
      let next = 0;
      const limit = Math.min(concurrency, tasks.length);
      const worker = async () => {
        while (next < tasks.length) {
          if (signal.aborted) return;
          const task = tasks[next++]!;
          await runTask(task);
        }
      };
      await Promise.all(Array.from({ length: limit }, () => worker()));
    };
    await Promise.all(byProvider.map((tasks) => runProviderQueue(tasks)));
  }

  // Checked after the loop, so an abort during the last attempt still counts.
  attemptErrors.push(contextError(signal));
  return {
    attempts: attemptRecords.filter((record) => record !== undefined),
    errors: attemptErrors,
    cancelled: signal.aborted,
  };
}

const formatDetails = (details: readonly Detail[]): string =>
  `[${details.map((d) => `{${d.queryId} ${d.observedSelection}}`).join(" ")}]`;

/** The stdout line the trigger verb prints for one summary, without its newline. */
export function formatSummary(summary: Summary): string {
  return (
    `${summary.provider}/${summary.split}: attempts=${summary.attempts}` +
    ` hits=${summary.hits} misses=${summary.misses}` +
    ` false_positives=${summary.falsePositives}` +
    ` correct_negatives=${summary.correctNegatives}` +
    ` failures=${summary.failures}` +
    ` trigger_rate=${formatFixed(summary.triggerRate, 4)}` +
    ` false_positive_rate=${formatFixed(summary.falsePositiveRate, 4)}` +
    ` misses_detail=${formatDetails(summary.missDetails)}` +
    ` false_positive_details=${formatDetails(summary.falsePositiveDetails)}`
  );
}
