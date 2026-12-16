import { dirname, join } from "node:path";
import { message } from "../../platform/error-message.ts";
import { encodeByteString } from "../../encoding/byte-string.ts";
import { lookPath } from "../../process/resolve.ts";
import {
  classFromKind,
  executionOutcome,
  laneEnd,
  laneStart,
  type ProgressEvent,
  type ProgressLane,
} from "../../progress/events.ts";
import { addProgressFlag } from "../../progress/flag.ts";
import {
  startProgressSession,
  type ProgressSession,
} from "../../progress/session.ts";
import { openProgress as openSink } from "../../progress/sink.ts";
import { formatTtyStatusLine } from "../../progress/tty.ts";
import { runProvider } from "../../provider/index.ts";
import type { ProviderResult } from "../../provider/types.ts";
import { request, type Transport } from "../../run/run.ts";
import { runAttempt, type AttemptFunc } from "../../trigger/attempt.ts";
import {
  execute,
  formatSummary,
  type Attempt,
  type AttemptInfo,
  type AttemptProgress,
} from "../../trigger/execute.ts";
import { executeFleet } from "../../trigger/fleet-execute.ts";
import { formatFleetSummaries } from "../../trigger/fleet-report.ts";
import {
  preflight,
  preflightFleet,
  type FleetPlan,
  type Plan,
} from "../../trigger/preflight.ts";
import {
  isHelpRequest,
  parseCycleFlags,
  type TriggerConfig,
} from "../cycle-flags.ts";
import { reserveCycleOutput } from "../cycle-run.ts";
import type { Io } from "../io.ts";

// The process cleanup budget of each provider, one second in nanoseconds.
const cleanupTimeout = 1_000_000_000n;

/** What a test replaces in the verb; production supplies the real ones. */
export interface TriggerDependencies {
  /** Finds a vendor executable by name. */
  lookup(name: string): string;
  /** Runs one provider request. */
  transport: Transport;
  /** Opens the progress stream; defaults to the real sink. */
  openProgress?: typeof openSink;
  /** Writes and closes the reserved fleet reports. */
  fleetWriter?: Parameters<typeof executeFleet>[4];
}

/**
 * Measures how often a skill is routed to by each provider and prints one
 * summary line per provider and split. Exits 0 when every attempt ran, even
 * if queries missed or false-positived, 1 when an attempt failed, the run was
 * cancelled or the results could not be written, 2 for a flag refusal, and 3
 * for a preflight refusal, a missing executable or a default directory that
 * cannot be reserved.
 */
export function run(argv: string[], io: Io): Promise<number> {
  return runTrigger(argv, io, {
    lookup: (name) =>
      lookPath(name, {
        env: io.env,
        platform: process.platform,
        cwd: io.cwd,
      }),
    transport: runProvider,
  });
}

// The failure kind of an attempt that did not complete. The attempt rejects
// with a plain error, so the kind comes from what the provider reported.
function kindOf(ran: ProviderResult | undefined, error: unknown): string {
  if (ran?.cancelled) return "cancelled";
  if (ran?.failure !== undefined) return ran.failure;
  if ((error as { failure?: unknown } | null)?.failure === "transport")
    return "transport";
  return "process";
}

/** Correlate provider results with attempt events and failures in report order. */
export function createTriggerProgress(
  outputDir: string,
  inner: Transport,
  emit: (event: ProgressEvent) => void,
) {
  // Query IDs may repeat across banks. The queue gives each attempt its own directory.
  const inFlight = new Map<string, { started: number; ran?: ProviderResult }>();
  const failureKinds = new Map<string, string>();
  const laneOf = ({ provider, scenario, attempt }: AttemptInfo) => ({
    scenario,
    configuration: "trigger",
    lane: provider.name as ProgressLane,
    model: provider.model,
    attempt,
  });
  const progress: AttemptProgress = {
    start(info) {
      inFlight.set(info.evidenceDir, { started: performance.now() });
      emit(laneStart(laneOf(info)));
    },
    end(info, error) {
      const state = inFlight.get(info.evidenceDir);
      inFlight.delete(info.evidenceDir);
      const durationMs =
        state !== undefined ? performance.now() - state.started : 0;
      const resolved = state?.ran?.resolvedModel;
      const resolvedModel =
        resolved !== undefined && resolved !== ""
          ? { resolvedModel: resolved }
          : {};
      if (error === null) {
        emit(
          laneEnd({
            ...laneOf(info),
            ...resolvedModel,
            outcome: "ok",
            durationMs,
          }),
        );
        return;
      }
      const kind = kindOf(state?.ran, error);
      failureKinds.set(info.evidenceDir, kind);
      emit(
        laneEnd({
          ...laneOf(info),
          ...resolvedModel,
          outcome: classFromKind(kind),
          durationMs,
          failureKind: kind,
        }),
      );
    },
  };
  return {
    progress,
    transportFor(evidenceDir: string): Transport {
      const state = inFlight.get(evidenceDir);
      if (!state) return inner;
      return async (given) => {
        const result = await inner(given);
        state.ran = result;
        return result;
      };
    },
    firstFailureKind(attempts: readonly Attempt[]): string | undefined {
      const firstFailed = attempts.find(
        (attempt) => attempt.outcome === "failed",
      );
      if (firstFailed)
        return failureKinds.get(
          dirname(join(outputDir, firstFailed.stderrPath)),
        );
    },
  };
}

/** `run` with its collaborators supplied by the caller. */
export async function runTrigger(
  argv: string[],
  io: Io,
  deps: TriggerDependencies,
): Promise<number> {
  const stderr = (text: string) => void io.stderr.write(encodeByteString(text));
  let config: TriggerConfig;
  let target = (): string => "";
  try {
    const parsed = parseCycleFlags(
      "evals trigger",
      argv,
      io.env,
      io.cwd,
      (set) => {
        target = addProgressFlag(set);
      },
    );
    if (isHelpRequest(parsed)) {
      io.stdout.write(encodeByteString(parsed.usage));
      return 0;
    }
    config = parsed;
  } catch (cause) {
    stderr(`evals trigger: ${message(cause)}\n`);
    return 2;
  }
  if (config.ref !== "") {
    stderr("evals trigger: --ref is unsupported by trigger\n");
    return 2;
  }
  if (config.baselineSet) {
    stderr("evals trigger: --baseline is unsupported by trigger\n");
    return 2;
  }
  if (config.skipControls) {
    stderr("evals trigger: --skip-controls is unsupported by trigger\n");
    return 2;
  }
  if (config.scenarios !== undefined) {
    stderr("evals trigger: --scenarios is unsupported by trigger\n");
    return 2;
  }
  if (config.subScenarioChunkSizeSet) {
    stderr(
      "evals trigger: --sub-scenario-chunk-size is unsupported by trigger\n",
    );
    return 2;
  }
  if (config.graderFlagsSet !== undefined && config.graderFlagsSet.length > 0) {
    stderr(
      `evals trigger: --${config.graderFlagsSet[0]}-grader is unsupported by trigger\n`,
    );
    return 2;
  }
  if (
    config.graderEffortFlagsSet !== undefined &&
    config.graderEffortFlagsSet.length > 0
  ) {
    stderr(
      `evals trigger: --${config.graderEffortFlagsSet[0]}-grader-effort is unsupported by trigger\n`,
    );
    return 2;
  }
  let release: () => void;
  try {
    release = reserveCycleOutput(config, io.stdout);
  } catch (cause) {
    stderr(`evals trigger: ${message(cause)}\n`);
    return 3;
  }
  const streaming = target() !== "";
  let firstFailureKind: string | undefined;
  const started = performance.now();
  let session: ProgressSession | undefined;
  let exit = 1;
  try {
    let plan: Plan | FleetPlan;
    try {
      plan =
        config.fleetSplit === undefined
          ? await preflight(config)
          : await preflightFleet(config, config.fleetSplit);
    } catch (cause) {
      stderr(`evals trigger: ${message(cause)}\n`);
      return 3;
    }
    // The bank's query ids exist only now, so the stream opens after
    // preflight: a refusal before this point leaves no sink file behind. The
    // run then creates --out and its files exclusively, so a target that
    // shares its path is never opened.
    const stream = startProgressSession({
      target: target(),
      context: { verb: "trigger", cwd: io.cwd, stderr: io.stderr },
      directories: [config.outputDir],
      start: {
        ...("banks" in plan
          ? {
              scenarios: plan.banks.flatMap(({ skill, queries }) =>
                queries.map(({ id }) => `${skill}/${id}`),
              ),
            }
          : {
              skill: plan.config.skill,
              scenarios: plan.queries.queries.map((q) => q.id),
            }),
        configurations: ["trigger"],
        lanes: plan.providers.map(({ name, model }) => ({
          lane: name as ProgressLane,
          model,
        })),
      },
      open: deps.openProgress ?? openSink,
      startedAt: started,
    });
    session = stream;
    exit = 3;
    const executables = new Map<string, string>();
    for (const { name } of plan.providers) {
      try {
        executables.set(name, deps.lookup(name));
      } catch (cause) {
        stderr(`evals trigger: find ${name} executable: ${message(cause)}\n`);
        return 3;
      }
    }
    exit = 1;
    const showTty = io.stderr.isTTY === true && target() !== "-";
    const observing = streaming || showTty;
    const emit = (event: ProgressEvent): void => {
      if (streaming) stream.emit(event);
      if (showTty) {
        const line = formatTtyStatusLine(event, false);
        if (line !== null) {
          try {
            io.stderr.write(encodeByteString(line));
          } catch {
            // Status output is observational only.
          }
        }
      }
    };
    const adapter = observing
      ? createTriggerProgress(config.outputDir, deps.transport, emit)
      : undefined;
    const attemptFn: AttemptFunc = (signal, attempt) => {
      const transport =
        adapter?.transportFor(attempt.evidenceDir) ?? deps.transport;
      return runAttempt(
        signal,
        attempt,
        request({
          name: attempt.provider.name,
          model: attempt.provider.model,
          ...(attempt.provider.effort !== undefined && {
            effort: attempt.provider.effort,
          }),
          executable: executables.get(attempt.provider.name),
          cleanupTimeout,
          env: io.env,
        }),
        { transport },
      );
    };
    const { report, error } =
      "banks" in plan
        ? await executeFleet(
            io.signal,
            plan,
            attemptFn,
            adapter?.progress,
            deps.fleetWriter,
          )
        : await execute(io.signal, plan, attemptFn, adapter?.progress);
    if (report !== null) {
      firstFailureKind = adapter?.firstFailureKind(report.attempts);
      const summaries =
        "lanes" in report
          ? formatFleetSummaries(report)
          : report.summaries.map(formatSummary);
      for (const line of summaries)
        io.stdout.write(encodeByteString(`${line}\n`));
    }
    if (error !== null) {
      stderr(`evals trigger: ${message(error)}\n`);
      return 1;
    }
    exit = 0;
    return 0;
  } finally {
    if (session !== undefined) {
      // Exit 1 always means a failure here, even when no attempt reported one.
      if (exit === 1 && firstFailureKind === undefined)
        firstFailureKind = io.signal.aborted ? "cancelled" : "io";
      session.end({
        outcome: executionOutcome(
          firstFailureKind === undefined ? [] : [firstFailureKind],
          "",
          exit,
        ),
        ...(firstFailureKind !== undefined && {
          failureKind: firstFailureKind,
        }),
        exit,
      });
    }
    release();
  }
}
