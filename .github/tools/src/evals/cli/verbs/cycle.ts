import {
  cyclePaired,
  cycleScenarios,
  Status,
  type Config,
} from "../../cycle/config.ts";
import type { run as runEngine } from "../../cycle/run.ts";
import { message } from "../../platform/error-message.ts";
import { encodeByteString } from "../../encoding/byte-string.ts";
import {
  executionOutcome,
  warning as warningEvent,
  type ProgressEvent,
  type ProgressLane,
} from "../../progress/events.ts";
import { addProgressFlag } from "../../progress/flag.ts";
import { startProgressSession } from "../../progress/session.ts";
import type { openProgress as openSink } from "../../progress/sink.ts";
import {
  formatCycleMilestone,
  formatTtyStatusLine,
} from "../../progress/tty.ts";
import { isHelpRequest, parseCycleArgs } from "../cycle-flags.ts";
import {
  cycleDependencies,
  cycleDirectories,
  cycleExitCode,
  reserveCycleOutput,
  runPresentedCycle,
  type CycleRunDependencies,
} from "../cycle-run.ts";
import type { Io } from "../io.ts";

// The process cleanup budget of each provider, one second in nanoseconds.
const cleanupTimeout = 1_000_000_000n;

/**
 * What a test replaces in the verb: the wiring's own seams, the cycle engine,
 * and the progress sink opener. Production leaves all of them unset.
 */
export interface CycleVerbDependencies {
  cycle?: Pick<CycleRunDependencies, "packetBuilders" | "preflight" | "launch">;
  runCycle?: typeof runEngine;
  openProgress?: typeof openSink;
}

/**
 * Runs one evaluation cycle of a skill and prints its report. Exits 0 for a
 * complete cycle, 1 for an incomplete one, 2 for a flag or argument refusal,
 * and 3 for a preflight refusal or a default directory that cannot be
 * reserved.
 */
export function run(argv: string[], io: Io): Promise<number> {
  return runCycleVerb(argv, io);
}

/** The configurations a cycle of `config` runs, in execution order. */
function configurationsOf(config: Config): string[] {
  if (!cyclePaired(config)) return ["with_skill"];
  return [
    "with_skill",
    config.baseline === "none" ? "without_skill" : "old_skill",
  ];
}

/** `run` with its seams injected. */
export async function runCycleVerb(
  argv: string[],
  io: Io,
  deps: CycleVerbDependencies = {},
): Promise<number> {
  const stderr = (text: string) => void io.stderr.write(encodeByteString(text));
  let config: Config;
  let target = (): string => "";
  try {
    const parsed = parseCycleArgs(argv, io.env, io.cwd, (set) => {
      target = addProgressFlag(set);
    });
    if (isHelpRequest(parsed)) {
      io.stdout.write(encodeByteString(parsed.usage));
      return 0;
    }
    config = parsed;
  } catch (cause) {
    stderr(`evals cycle: ${message(cause)}\n`);
    return 2;
  }
  // The stream opens before the output reservation and preflight check --out,
  // so a target that shares its path is never opened: those checks would see
  // it. Nor is one in a directory the cycle's digest walks.
  const session = startProgressSession({
    target: target(),
    context: { verb: "cycle", cwd: io.cwd, stderr: io.stderr },
    directories: cycleDirectories(config),
    start: {
      skill: config.skill,
      scenarios: [...cycleScenarios(config)],
      configurations: configurationsOf(config),
      lanes: config.providers.map(({ name, model }) => ({
        lane: name as ProgressLane,
        model,
      })),
    },
    ...(deps.openProgress === undefined ? {} : { open: deps.openProgress }),
  });
  let exit = 1;
  let status = "";
  let failures: string[] = [];
  let rejected = true;
  try {
    let release: () => void;
    try {
      release = reserveCycleOutput(config, io.stdout);
    } catch (cause) {
      stderr(`evals cycle: ${message(cause)}\n`);
      exit = 3;
      rejected = false;
      return 3;
    }
    try {
      const showTty = io.stderr.isTTY === true && target() !== "-";
      const emitMilestones = target() !== "-";
      const multiConfig = cyclePaired(config);
      const emitProgress =
        session.streaming || showTty
          ? (event: ProgressEvent) => {
              if (session.streaming) session.emit(event);
              if (showTty) {
                const line = formatTtyStatusLine(event, multiConfig);
                if (line !== null) {
                  try {
                    io.stderr.write(encodeByteString(line));
                  } catch {
                    // Status output is observational only.
                  }
                }
              }
            }
          : undefined;
      const onMilestone = (
        milestone: Parameters<typeof formatCycleMilestone>[0],
      ) => {
        if (!emitMilestones) {
          // `--progress -` makes stderr a JSONL stream, so a warning goes
          // out as an event and the other milestones are left out.
          if (milestone.kind === "unsupplied-reads")
            for (const text of milestone.warnings)
              session.emit(warningEvent({ message: text }));
          return;
        }
        try {
          io.stderr.write(
            encodeByteString(formatCycleMilestone(milestone, multiConfig)),
          );
        } catch {
          // Status output is observational only.
        }
      };
      const outcome = await runPresentedCycle(
        io.signal,
        config,
        io.stdout,
        io.stderr,
        cycleDependencies({
          ...deps.cycle,
          cleanupTimeout,
          env: io.env,
          ...(emitProgress !== undefined && { progress: emitProgress }),
          onMilestone,
        }),
        io.env,
        deps.runCycle,
      );
      status = outcome.status;
      failures = (outcome.failures ?? []).map((failure) => failure.kind);
      if (status === Status.Incomplete && outcome.err && failures.length === 0)
        failures.push("process");
      exit = cycleExitCode(outcome.status);
      rejected = false;
      return exit;
    } finally {
      release();
    }
  } finally {
    session.end({
      outcome: rejected ? "process" : executionOutcome(failures, status, exit),
      ...(failures[0] !== undefined && { failureKind: failures[0] }),
      exit,
    });
  }
}
