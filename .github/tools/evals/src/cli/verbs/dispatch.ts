import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { campaignGraderFlags } from "../grader-flags.ts";
import type { run as runEngine } from "../../cycle/run.ts";
import {
  cycleTimeout,
  execute,
  Status,
  type Config,
} from "../../dispatch/dispatch.ts";
import { digestProtectedPaths } from "../../digest/digest.ts";
import { checkPaths, selectSkills } from "../../dispatch/select.ts";
import {
  resolveCopilotModel,
  resolveCopilotVersion,
} from "../../dispatch/settings.ts";
import { FlagSet } from "../../flags/flagset.ts";
import { printDefaults } from "../../flags/usage.ts";
import { message } from "../../platform/error-message.ts";
import { fromNodeError } from "../../platform/fs-error.ts";
import { nodeFsPath } from "../../platform/fs-path.ts";
import {
  decodeByteString,
  encodeByteString,
} from "../../encoding/byte-string.ts";
import { encodeLine, fields } from "../../encoding/json-write.ts";

import { createWindowsFullPathResolver } from "../../platform/windows-full-path.ts";
import { recordPath } from "../../record/evalrecord.ts";
import { executionOutcome, type Outcome } from "../../progress/events.ts";
import { addProgressFlag } from "../../progress/flag.ts";
import { digestDirectories } from "../../progress/outside.ts";
import { startProgressSession } from "../../progress/session.ts";
import type { openProgress as openSink } from "../../progress/sink.ts";
import { clean, isAbsolute, resolveRepoPath } from "../../repo/paths.ts";
import { aggregateDefaultScenarios } from "./aggregate.ts";
import { defaultCycleTimeout } from "../cycle-flags.ts";
import {
  cycleDependencies,
  runPresentedCycle,
  type CycleRunDependencies,
} from "../cycle-run.ts";
import type { Io } from "../io.ts";
import { isHelpArg } from "../usage.ts";

const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
// The process cleanup budget of each provider, one second in nanoseconds.
const cleanupTimeout = 1_000_000_000n;
let windowsFullPath: ((name: string, cwd?: string) => string) | undefined;

// What the parse returns once it has printed the usage.
const help = Symbol("help");

// Windows resolves through `GetFullPathName`, which honors the working
// directory of each drive.
function absolute(name: string, cwd: string): string {
  if (process.platform === "win32") {
    windowsFullPath ??= createWindowsFullPathResolver();
    return windowsFullPath(name, cwd);
  }
  return clean(isAbsolute(name) ? name : `${cwd}/${name}`);
}

// Report the first component the path walk could not inspect.
function walkFailure(name: string, cause: unknown): Error {
  const root = path.parse(name).root;
  let prefix = root;
  for (const part of name.slice(root.length).split(path.sep)) {
    if (part === "") continue;
    prefix = prefix === root ? root + part : prefix + path.sep + part;
    try {
      lstatSync(nodeFsPath(prefix));
    } catch (error) {
      return fromNodeError("lstat", prefix, error as NodeJS.ErrnoException);
    }
  }
  return fromNodeError("lstat", name, cause as NodeJS.ErrnoException);
}

// Return Windows paths in their on-disk case and follow junctions.
function evalSymlinks(name: string): string {
  try {
    return decodeByteString(
      realpathSync.native(nodeFsPath(name), { encoding: "buffer" }),
    );
  } catch (cause) {
    throw walkFailure(name, cause);
  }
}

function parse(
  argv: string[],
  io: Io,
): { config: Config; progress: string } | typeof help {
  const flags = new FlagSet("evals dispatch");
  const repo = flags.string("repo", "", "candidate repository root");
  const out = flags.string("out", "", "new evidence directory (run only)");
  const model = flags.string(
    "model",
    "",
    `Copilot model (default: EVAL_MODEL, then settings.copilot-model in ${recordPath})`,
  );
  const grader = campaignGraderFlags(flags);
  const skills = flags.string(
    "skills",
    io.env.EVAL_SKILLS ?? "",
    "explicit comma or space separated skill names",
  );
  const parseFlags = (args: string[]): typeof help | null => {
    const result = flags.parse(args);
    if (result.status === "help") {
      io.stdout.write(
        encodeByteString(`Usage of ${flags.name}:\n${printDefaults(flags)}`),
      );
      return help;
    }
    if (result.status === "error") throw new Error(result.message);
    return null;
  };
  if (argv.length > 0 && isHelpArg(argv[0]!))
    return parseFlags(argv.slice(0, 1)) ?? help;
  if (argv.length === 0 || (argv[0] !== "select" && argv[0] !== "run"))
    throw new Error("dispatch requires select or run");
  const mode = argv[0];
  // Only run streams progress; select keeps rejecting the flag as undefined.
  const progress = mode === "run" ? addProgressFlag(flags) : () => "";
  if (parseFlags(argv.slice(1))) return help;
  if (
    flags.args().length !== 0 ||
    repo.value === "" ||
    (mode === "run" && out.value === "")
  )
    throw new Error(
      "--repo is required; run also requires --out; positional arguments are not accepted",
    );
  const repoRoot = evalSymlinks(absolute(repo.value, io.cwd));
  const resolvedModel = resolveCopilotModel(model.value, repoRoot, io.env);
  if (!modelPattern.test(resolvedModel))
    throw new Error("invalid model identifier");
  const judge = grader(resolvedModel, io.env);
  const copilotVersion =
    mode === "run" ? resolveCopilotVersion(repoRoot, io.env) : "";
  const outputDir = resolveRepoPath("out", out.value, repoRoot, io.cwd);
  checkPaths(repoRoot);
  const selection = selectSkills(skills.value, repoRoot);
  return {
    config: {
      mode,
      repoRoot,
      model: resolvedModel,
      ...judge,
      copilotVersion,
      outputDir,
      selection,
      providerTimeout: defaultCycleTimeout,
      cycleTimeout,
    },
    progress: progress(),
  };
}

/**
 * Selects up to three skills of a candidate checkout, and for `run` cycles
 * each with Copilot and records the evidence under `--out`. Exits 0 when every
 * skill completed, 2 for a flag or argument refusal, 3 for a preflight
 * refusal, 124 when the version probe ran out of time, and 1 otherwise.
 */
export function run(argv: string[], io: Io): Promise<number> {
  return runDispatch(argv, io, {});
}

/** What a test replaces in the verb: the cycle wiring's own seams and the engine. */
export interface DispatchVerbDependencies {
  cycle?: Pick<CycleRunDependencies, "preflight" | "launch">;
  runCycle?: typeof runEngine;
  openProgress?: typeof openSink;
}

/** `run` with its seams injected. */
export async function runDispatch(
  argv: string[],
  io: Io,
  deps: DispatchVerbDependencies,
): Promise<number> {
  const stdout = (text: string) => void io.stdout.write(encodeByteString(text));
  const stderr = (text: string) => void io.stderr.write(encodeByteString(text));
  let config: Config;
  let target = "";
  try {
    const parsed = parse(argv, io);
    if (parsed === help) return 0;
    config = parsed.config;
    target = parsed.progress;
  } catch (cause) {
    stderr(`evals dispatch: ${message(cause)}\n`);
    return 2;
  }
  if (config.mode === "select") {
    stdout(
      encodeLine(
        fields([
          ["selected", config.selection.selected],
          ["omitted", config.selection.omitted],
        ]),
      ),
    );
    return 0;
  }
  // --out must not exist when the dispatch creates it after this point, and
  // each skill's cycle digests its directories, so a target that shares one
  // of those paths is never opened.
  const session = startProgressSession({
    target,
    context: { verb: "dispatch", cwd: io.cwd, stderr: io.stderr },
    directories: [
      config.outputDir,
      ...config.selection.selected.flatMap((skill) =>
        digestDirectories(
          config.repoRoot,
          digestProtectedPaths(config.repoRoot, skill).repo,
        ),
      ),
    ],
    start: {
      scenarios: aggregateDefaultScenarios(),
      configurations: ["with_skill"],
      lanes: [{ lane: "copilot", model: config.model }],
    },
    ...(deps.openProgress === undefined ? {} : { open: deps.openProgress }),
  });
  const progress = session.streaming ? session.emit : undefined;
  let exit = 1;
  let outcome: Outcome = "process";
  let rejected = true;
  const failures: string[] = [];
  try {
    const statuses: string[] = [];
    const result = await execute(io.signal, config, {
      // Each skill gets its own dependencies: they hold the last preflight plan.
      runCycle: async (signal, cycleConfig, out, err) => {
        const cycled = await runPresentedCycle(
          signal,
          cycleConfig,
          out,
          err,
          cycleDependencies({
            ...deps.cycle,
            cleanupTimeout,
            env: io.env,
            ...(progress !== undefined && { progress }),
          }),
          io.env,
          deps.runCycle,
        );
        statuses.push(cycled.status);
        for (const failure of cycled.failures ?? [])
          failures.push(failure.kind);
        return cycled;
      },
      env: io.env,
    });
    exit = dispatchExitCode(result.status);
    // A skill whose cycle was refused is a process failure even though the
    // dispatch itself reports a plain incomplete run.
    const refused = statuses.find(
      (status) =>
        status === "argument-rejected" || status === "preflight-rejected",
    );
    outcome = executionOutcome(failures, refused ?? result.status, exit);
    if (result.error !== null) {
      stderr(`evals dispatch: ${message(result.error)}\n`);
    } else {
      stdout(`dispatch evidence: ${config.outputDir}\n`);
    }
    // Only now is the verb's answer final: a throw from the writes above
    // must end the stream as a process failure, not as the computed outcome.
    rejected = false;
    return exit;
  } finally {
    session.end({
      outcome: rejected ? "process" : outcome,
      ...(failures[0] !== undefined && { failureKind: failures[0] }),
      exit: rejected ? 1 : exit,
    });
  }
}

/** Maps a dispatch disposition to the process exit value. */
export function dispatchExitCode(status: Status): number {
  switch (status) {
    case Status.Complete:
      return 0;
    case Status.PreflightRejected:
      return 3;
    case Status.TimedOut:
      return 124;
    default:
      return 1;
  }
}
