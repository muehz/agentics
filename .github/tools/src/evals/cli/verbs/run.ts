import { stat } from "node:fs/promises";
import { basename } from "node:path";
import {
  defaultSubScenarioChunkSize,
  effectiveSubScenarioChunkSize,
  parseSubScenarioChunkSize,
  subScenarioChunkSizeEnv,
} from "../../cycle/config.ts";
import { FlagSet, repeatRejecting } from "../../flags/flagset.ts";
import { parseVerbFlags } from "../../flags/usage.ts";
import { message } from "../../platform/error-message.ts";
import { nodeFsPath } from "../../platform/fs-path.ts";
import { encodeByteString } from "../../encoding/byte-string.ts";
import { terminalLiteral } from "../../encoding/text.ts";
import { unsuppliedReadWarnings } from "../../run/unsupplied-read-warnings.ts";
import {
  executionOutcome,
  warning as warningEvent,
  type ProgressLane,
} from "../../progress/events.ts";
import { addProgressFlag } from "../../progress/flag.ts";
import { startProgressSession } from "../../progress/session.ts";
import type { openProgress as openSink } from "../../progress/sink.ts";
import { resolveRepoPaths } from "../../repo/paths.ts";
import { openOutputs } from "../../run/outputs.ts";
import {
  Failure,
  launch,
  type Dependencies,
  type LaneProgress,
  type Selection,
} from "../../run/run.ts";
import { mkdirAll } from "../../storage/directories.ts";
import type { Io } from "../io.ts";
import { standaloneLaneFlags } from "../standalone-lanes.ts";
import { usageText } from "../usage.ts";

/** The seams a test may replace; the verb uses the real ones. */
export interface RunLaunchDependencies extends Pick<
  Dependencies,
  "transport" | "hookAdapter"
> {
  /** Offline transports may resolve disposable executables without a PATH lookup. */
  lookup?: (name: string) => string;
  openProgress?: typeof openSink;
}

/**
 * Runs the packet once on every provider given a model and prints one result
 * line per provider in claude, codex, copilot order. Every refusal before the
 * launch exits 2; a failed provider exits 1.
 */
export function run(argv: string[], io: Io): Promise<number> {
  return runLaunch(argv, io, {});
}

/** The `run` verb with its provider transport injectable. */
export async function runLaunch(
  argv: string[],
  io: Io,
  deps: RunLaunchDependencies,
): Promise<number> {
  const flags = new FlagSet("evals run");
  const packet = flags.string(
    "packet",
    "",
    "directory containing prompt.md and evaluator inputs",
  );
  const output = flags.string(
    "output",
    "",
    "directory for provider stdout and stderr",
  );
  const laneFlags = standaloneLaneFlags(flags, "run");
  const chunkSizeFlag = flags.value(
    "sub-scenario-chunk-size",
    repeatRejecting(),
    `max ### sub-scenarios per chunk for large non-artifact headings (default ${defaultSubScenarioChunkSize}, or ${subScenarioChunkSizeEnv}; 0 disables chunking)`,
  );
  const progress = addProgressFlag(flags);
  const parsed = parseVerbFlags(flags, argv, io);
  if (parsed.status !== "ok") return parsed.status === "help" ? 0 : 2;
  const stdout = (text: string) => void io.stdout.write(encodeByteString(text));
  const stderr = (text: string) => void io.stderr.write(encodeByteString(text));
  const fail = (text: string) => {
    stderr(`evals: ${text}\n`);
    return 2;
  };

  let timeout: bigint;
  try {
    timeout = laneFlags.timeout();
  } catch (cause) {
    return fail(message(cause));
  }
  let subScenarioChunkSize: number;
  try {
    subScenarioChunkSize = chunkSizeFlag.wasSet
      ? parseSubScenarioChunkSize(
          chunkSizeFlag.value,
          "--sub-scenario-chunk-size",
        )
      : effectiveSubScenarioChunkSize({}, io.env);
  } catch (cause) {
    return fail(message(cause));
  }
  if (flags.args().length !== 0) {
    io.stderr.write(usageText + "\n");
    return 2;
  }
  if (packet.value === "" || output.value === "")
    return fail("--packet and --output are required");
  try {
    resolveRepoPaths(
      "",
      [
        { name: "packet", value: packet },
        { name: "output", value: output },
      ],
      io.cwd,
    );
  } catch (cause) {
    return fail(message(cause));
  }
  let directory = false;
  try {
    directory = (await stat(nodeFsPath(packet.value))).isDirectory();
  } catch {
    // Any stat failure is the same refusal as a non-directory.
  }
  if (!directory)
    return fail(`packet is not a readable directory: ${packet.value}`);
  let selections: Selection[];
  try {
    selections = laneFlags.selections(
      io,
      deps.transport && deps.lookup ? deps.lookup : undefined,
    );
  } catch (cause) {
    return fail(message(cause));
  }
  for (const selection of selections)
    selection.subScenarioChunkSize = subScenarioChunkSize;
  try {
    await mkdirAll(output.value, 0o755);
  } catch (cause) {
    return fail(`create output directory: ${message(cause)}`);
  }
  try {
    openOutputs(output.value, selections);
  } catch (cause) {
    return fail(`prepare outputs: ${message(cause)}`);
  }

  const warnings = await unsuppliedReadWarnings(packet.value);
  const target = progress();
  // `--progress -` makes stderr a JSONL stream, which carries them as events.
  if (target !== "-")
    for (const text of warnings)
      stderr(`evals run: warning: ${terminalLiteral(text)}\n`);

  // The lane reads the prompt from its frozen packet.
  const legacyPrompt = new Uint8Array();
  if (target === "") {
    const results = await launch(
      io.signal,
      selections,
      packet.value,
      legacyPrompt,
      timeout,
      deps,
    );
    return report(results, stdout).exit;
  }

  // The sink opens only now, after every refusal above, so a rejected run
  // leaves no file. The path is not resolved against the repository. The
  // providers write into --output and each launch stages the whole --packet,
  // so a target that shares either path is never opened.
  const scenario = basename(packet.value);
  const session = startProgressSession({
    target,
    context: { verb: "run", cwd: io.cwd, stderr: io.stderr },
    directories: [output.value, packet.value],
    start: {
      scenarios: [scenario],
      configurations: ["packet"],
      lanes: selections.map((s) => ({
        lane: s.name as ProgressLane,
        model: s.model,
      })),
    },
    ...(deps.openProgress === undefined ? {} : { open: deps.openProgress }),
  });
  for (const text of warnings) session.emit(warningEvent({ message: text }));
  const lanes: LaneProgress = {
    scenario,
    configuration: "packet",
    emit: session.emit,
  };
  let exit = 1;
  let failures: string[] = [];
  let rejected = true;
  try {
    const results = await launch(
      io.signal,
      selections,
      packet.value,
      legacyPrompt,
      timeout,
      deps,
      lanes,
    );
    failures = results
      .filter((r) => r.err !== null)
      .map((r) => (r.err instanceof Failure ? r.err.kind : ""));
    const reported = report(results, stdout);
    exit = reported.exit;
    rejected = false;
    return exit;
  } finally {
    session.end({
      outcome: rejected ? "process" : executionOutcome(failures, "", exit),
      ...(failures.length > 0 ? { failureKind: failures[0] } : {}),
      exit,
    });
  }
}

/** Prints one line per provider and returns the verb's exit code. */
function report(
  results: Awaited<ReturnType<typeof launch>>,
  stdout: (text: string) => void,
): { exit: number } {
  let exit = 0;
  for (const result of results) {
    if (result.err !== null) {
      stdout(`${result.name}: failed: ${message(result.err)}\n`);
      exit = 1;
    } else if (result.warnings.length > 0)
      stdout(
        `${result.name}: ok (warning: ${terminalLiteral(result.warnings.join("; "))})\n`,
      );
    else stdout(`${result.name}: ok\n`);
  }
  return { exit };
}
