import {
  baselineSkills,
  capture,
  compare,
  type Config,
  type CycleRunner,
} from "../../baseline/baseline.ts";
import { BASELINE_PROVIDER } from "../../baseline/card.ts";
import { defaultScenarios } from "../../cycle/config.ts";
import {
  fieldsFunc,
  isWhitespaceCodePoint,
} from "../../encoding/text-fields.ts";
import { run as runCycle } from "../../cycle/run.ts";
import { digestProtectedPaths } from "../../digest/digest.ts";
import { resolveCopilotModel } from "../../dispatch/settings.ts";
import { campaignGraderFlags } from "../grader-flags.ts";
import { FlagSet } from "../../flags/flagset.ts";
import { message } from "../../platform/error-message.ts";
import { encodeByteString } from "../../encoding/byte-string.ts";
import {
  type ProgressEvent,
  classFromKind,
  executionOutcome,
} from "../../progress/events.ts";
import { addProgressFlag } from "../../progress/flag.ts";
import { digestDirectories } from "../../progress/outside.ts";
import { startProgressSession } from "../../progress/session.ts";
import { openProgress as openSink } from "../../progress/sink.ts";
import { recordPath } from "../../record/evalrecord.ts";
import { resolveRepoPath } from "../../repo/paths.ts";
import { marker, repoRoot } from "../../repo/root.ts";
import { cycleDependencies, presentCycleReport } from "../cycle-run.ts";
import type { Io, Writer } from "../io.ts";
import { isHelpArg } from "../usage.ts";
import { writeAll } from "../report-run.ts";

/** The help text for the baseline capture and comparison modes. */
export const baselineUsage = `usage: evals baseline --capture DIR   capture a baseline for the chain skills
       evals baseline --compare DIR   re-run and check against a captured baseline
       both accept [--model MODEL] and [--rebanked "NAMES"]`;

const defaultRebanked = "decompose spec";
const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
// The process cleanup budget of each provider, one second in nanoseconds.
const cleanupTimeout = 1_000_000_000n;

/** The baseline operations the verb drives; tests replace them. */
export interface BaselineVerbDependencies {
  capture: typeof capture;
  compare: typeof compare;
  /**
   * Replaces how each cycle is built and run. Production leaves it unset; a
   * test uses it to see every per-cycle dependency construction.
   */
  cycle?: {
    dependencies: typeof cycleDependencies;
    run: typeof runCycle;
  };
  /** Opens the progress stream; defaults to the real sink. */
  openProgress?: typeof openSink;
}

// What the parse returns when a flag asked for help.
const help = Symbol("help");

function parse(
  mode: string,
  argv: string[],
  io: Io,
): { config: Config; dir: string; progress: string } | typeof help {
  if (argv.length === 0 || argv[0]!.startsWith("-"))
    throw new Error(`${mode} requires a directory`);
  const flags = new FlagSet("evals baseline");
  const model = flags.string(
    "model",
    "",
    `Copilot model (default: EVAL_MODEL, then settings.copilot-model in ${recordPath})`,
  );
  const grader = campaignGraderFlags(flags);
  const rebanked = flags.string(
    "rebanked",
    defaultRebanked,
    "skills whose bank was re-authored after the baseline",
  );
  const progress = addProgressFlag(flags);
  const parsed = flags.parse(argv.slice(1));
  if (parsed.status === "help") return help;
  if (parsed.status === "error") throw new Error(parsed.message);
  if (flags.args().length !== 0)
    throw new Error("one directory only; put the flags after it");
  const root = repoRoot(io.cwd);
  if (root === "")
    throw new Error(
      `no agentics checkout found above the working directory (missing ${marker})`,
    );
  const resolved = resolveCopilotModel(model.value, root, io.env);
  if (!modelPattern.test(resolved)) throw new Error("invalid model identifier");
  const judge = grader(resolved, io.env);
  const names = fieldsFunc(
    rebanked.value,
    (r) => r === 0x2c || isWhitespaceCodePoint(r),
  );
  // A relative directory joins the repository root, not the working directory.
  const dir = resolveRepoPath(mode.slice(2), argv[0]!, root, io.cwd);
  return {
    config: {
      repoRoot: root,
      model: resolved,
      ...judge,
      rebanked: new Set(names),
    },
    dir,
    progress: progress(),
  };
}

/**
 * Captures a baseline of the chain skills, or re-runs them and compares the
 * run against a captured baseline. Exits 0 on success, 2 for a usage or
 * argument refusal, and 1 for a failed run or a regression.
 */
export async function run(argv: string[], io: Io): Promise<number> {
  return runBaseline(argv, io, { capture, compare });
}

/** Runs the verb against the given baseline operations. */
export async function runBaseline(
  argv: string[],
  io: Io,
  deps: BaselineVerbDependencies,
): Promise<number> {
  // Only a rendered report write can fail this command.
  const print = (w: Writer, text: string) => {
    try {
      w.write(encodeByteString(text));
    } catch {
      // The additional output is best-effort.
    }
  };
  const stdout = (text: string) => print(io.stdout, text);
  const stderr = (text: string) => print(io.stderr, text);
  if (argv.length === 0 || isHelpArg(argv[0]!)) {
    stdout(`${baselineUsage}\n`);
    return 0;
  }
  const mode = argv[0]!;
  if (mode !== "--capture" && mode !== "--compare") {
    stdout(`${baselineUsage}\n`);
    return 2;
  }
  if (argv.length > 1 && isHelpArg(argv[1]!)) {
    stdout(`${baselineUsage}\n`);
    return 0;
  }
  let config: Config;
  let dir: string;
  let target: string;
  try {
    const parsed = parse(mode, argv.slice(1), io);
    if (parsed === help) {
      stdout(`${baselineUsage}\n`);
      return 0;
    }
    ({ config, dir } = parsed);
    target = parsed.progress;
  } catch (cause) {
    stderr(`evals baseline: ${message(cause)}\n${baselineUsage}\n`);
    return 2;
  }
  // A capture creates DIR and a cycle directory per skill that must be absent
  // or empty; a comparison reads the stored baseline in DIR; each cycle
  // digests its skill's directories. A target that shares one of those paths
  // is never opened.
  const session = startProgressSession({
    target,
    context: { verb: "baseline", cwd: io.cwd, stderr: io.stderr },
    directories: [
      dir,
      ...baselineSkills.flatMap((skill) =>
        digestDirectories(
          config.repoRoot,
          digestProtectedPaths(config.repoRoot, skill).repo,
        ),
      ),
    ],
    start: {
      scenarios: [...defaultScenarios],
      configurations: ["with_skill"],
      lanes: [{ lane: BASELINE_PROVIDER, model: config.model }],
    },
    open: deps.openProgress ?? openSink,
  });
  // The lane failures and cycle status the outcome is judged from; they stay
  // empty when the core never returns.
  const seen = { kinds: [] as string[], status: "", rejected: true };
  let exit = 1;
  try {
    exit = await execute(
      mode,
      config,
      dir,
      io,
      deps,
      session.streaming ? session.emit : undefined,
      seen,
      stdout,
      stderr,
    );
    seen.rejected = false;
    return exit;
  } finally {
    const outcome = seen.rejected
      ? classFromKind("")
      : executionOutcome(seen.kinds, seen.status, exit);
    session.end({
      outcome,
      ...(seen.kinds[0] !== undefined &&
        !seen.rejected && { failureKind: seen.kinds[0] }),
      exit,
    });
  }
}

// Runs the cycles and prints their reports, recording in `seen` what the
// progress stream's final event is judged from.
async function execute(
  mode: string,
  config: Config,
  dir: string,
  io: Io,
  deps: BaselineVerbDependencies,
  progress: ((event: ProgressEvent) => void) | undefined,
  seen: { kinds: string[]; status: string; rejected: boolean },
  stdout: (text: string) => void,
  stderr: (text: string) => void,
): Promise<number> {
  // Each cycle gets its own dependencies: they hold the last preflight plan.
  const cycle: CycleRunner = (signal, cycleConfig) =>
    (deps.cycle?.run ?? runCycle)(
      signal,
      cycleConfig,
      (deps.cycle?.dependencies ?? cycleDependencies)({
        cleanupTimeout,
        env: io.env,
        ...(progress !== undefined && { progress }),
      }),
      io.env,
    );
  const { result, error } =
    mode === "--capture"
      ? await deps.capture(io.signal, config, dir, { runCycle: cycle })
      : await deps.compare(io.signal, config, dir, { runCycle: cycle });
  seen.kinds = result.cycles.flatMap((o) =>
    (o.failures ?? []).map((f) => f.kind),
  );
  seen.status =
    result.cycles
      .map((o) => o.status as string)
      .find((s) => s === "argument-rejected" || s === "preflight-rejected") ??
    (error?.kind === "preflight" ? "preflight-rejected" : "");
  const preserved = (root: string) =>
    stderr(`evals baseline: failed run preserved: ${root}\n`);
  if (mode === "--compare" && result.root !== "")
    stdout(`current run: ${result.root}\n`);
  for (const outcome of result.cycles) {
    for (const diagnostic of outcome.diagnostics ?? [])
      stderr(`evals cycle: ${message(diagnostic)}\n`);
    const report = outcome.report;
    if (report !== null) {
      // The report reaches stdout in one write so that its failure is seen.
      const chunks: Buffer[] = [];
      await presentCycleReport(
        { write: (chunk) => void chunks.push(Buffer.from(chunk)) },
        report.config,
        report.lanes,
        outcome.classification,
        report.aggregateErr,
        outcome.failures,
        report.warnings,
        report.config.outputDir,
        report.cards,
      );
      const failure = writeAll(io.stdout, Buffer.concat(chunks));
      if (failure !== null) {
        stderr(`evals baseline: ${message(failure)}\n`);
        if (mode === "--compare" && result.root !== "") preserved(result.root);
        return 1;
      }
    }
    if (outcome.comparison !== "")
      stdout(`comparison: ${outcome.comparison}\n`);
  }
  for (const finding of result.findings) stdout(`${finding}\n`);
  if (error !== null) {
    // A preflight message carries its own prefix.
    stderr(
      error.kind === "preflight"
        ? `${error.message}\n`
        : `evals baseline: ${error.message}\n`,
    );
    if (error.preserveRoot !== "") preserved(error.preserveRoot);
    return 1;
  }
  if (mode === "--capture") {
    stdout(`baseline captured: ${result.root}\n`);
    return 0;
  }
  if (result.failed) {
    preserved(result.root);
    return 1;
  }
  stdout("no regression\n");
  return 0;
}
