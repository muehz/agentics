/**
 * Parses the flags shared by the cycle family of verbs (`evals cycle`, `evals trigger`) into the cycle operation's
 * typed configuration. Parsing reads the filesystem only to find the checkout and creates nothing.
 */
import {
  defaultScenarioConcurrency,
  defaultSubScenarioChunkSize,
  distinctGraderModel,
  effectiveScenarioConcurrency,
  effectiveSubScenarioChunkSize,
  graderModelEnv,
  parseScenarioConcurrency,
  parseScenarioSelection,
  parseSubScenarioChunkSize,
  resolveGraderModel,
  resolveLaneEffort,
  scenarioConcurrencyEnv,
  subScenarioChunkSizeEnv,
  type Config,
  type Provider,
} from "../cycle/config.ts";
import { graderProviderFlags } from "./grader-flags.ts";
import { FlagSet, repeatRejecting } from "../flags/flagset.ts";
import { printDefaults } from "../flags/usage.ts";
import { message } from "../platform/error-message.ts";
import { trimSpace } from "../encoding/text.ts";
import { parseDuration } from "../encoding/time.ts";
import {
  EFFORT_LEVELS,
  validateEffort,
  type EffortLevel,
} from "../provider/types.ts";
import { runDir, type EvalEnv } from "../repo/evalroot.ts";
import { resolveRepoPath } from "../repo/paths.ts";
import { marker, repoRoot } from "../repo/root.ts";
import { validateCycleSkill } from "./verbs/stamp.ts";

/** Bounds each provider attempt when --timeout is omitted: 15 minutes, in nanoseconds. */
export const defaultCycleTimeout = 900_000_000_000n;

/** Only trigger can select a fleet split. In that mode skill is empty. */
export interface TriggerConfig extends Config {
  readonly fleetSplit?: "development" | "holdout";
}

/** A command-line refusal whose message is the user-facing text. */
export class ArgumentError extends Error {
  constructor(text: string, options?: ErrorOptions) {
    super(text, options);
    this.name = "ArgumentError";
  }
}

/**
 * A help request the parser does not print, because it holds no writer. The caller writes `usage` to stdout unchanged
 * and exits successfully.
 */
export interface HelpRequest {
  readonly status: "help";
  /** `Usage of <verb>:` followed by the flag defaults. */
  readonly usage: string;
}

/** Distinguishes a help request from a parsed configuration. */
export function isHelpRequest(
  value: Config | HelpRequest,
): value is HelpRequest {
  return "status" in value && value.status === "help";
}

/**
 * Parses flags for `evals cycle`. `extra` registers verb-only flags; see
 * parseCycleFlags.
 */
export function parseCycleArgs(
  argv: string[],
  env: EvalEnv,
  cwd: string,
  extra?: (set: FlagSet) => void,
): Config | HelpRequest {
  return parseCycleFlags("evals cycle", argv, env, cwd, extra);
}

function refuse(cause: unknown): ArgumentError {
  return new ArgumentError(message(cause), { cause });
}

function triggerFlags(set: FlagSet) {
  const fleet = set.bool(
    "fleet",
    false,
    "evaluate all available roster banks on one split, mutually exclusive with --skill",
  );
  const split = set.value(
    "split",
    repeatRejecting("development"),
    "with --fleet, run 36 attempts for development or 24 for holdout per bank per provider",
  );
  return (skillSet: boolean): TriggerConfig["fleetSplit"] => {
    if (!fleet.value) {
      if (split.wasSet) throw new ArgumentError("--split requires --fleet");
      return undefined;
    }
    if (skillSet)
      throw new ArgumentError("--fleet and --skill are mutually exclusive");
    if (split.value !== "development" && split.value !== "holdout")
      throw new ArgumentError("--split must be development or holdout");
    return split.value;
  };
}

/**
 * Parses a cycle-family flag set, naming the invoked verb in help output. The default output directory derives from
 * `env`, and the checkout is searched for from `cwd`. Every refusal throws an ArgumentError.
 *
 * `extra` is called with the flag set before parsing so one verb can register
 * flags of its own. Callers that omit it, such as queue line parsing, keep
 * rejecting flags outside this set.
 */
export function parseCycleFlags(
  name: string,
  argv: string[],
  env: EvalEnv,
  cwd: string,
  extra?: (set: FlagSet) => void,
): TriggerConfig | HelpRequest {
  const set = new FlagSet(name);
  const isTrigger = name === "evals trigger";
  const parseFleetSplit = isTrigger ? triggerFlags(set) : undefined;
  const graderFor = isTrigger ? undefined : graderProviderFlags(set);
  const outputUsage =
    "cycle output directory (default: a new run under the eval evidence root)";
  const baseline = set.value(
    "baseline",
    repeatRejecting(),
    "none, or a snapshot root holding the old skill",
  );
  const ref = set.value(
    "ref",
    repeatRejecting(),
    "commit to build packets from instead of the working tree",
  );
  const skill = set.value(
    "skill",
    repeatRejecting(),
    isTrigger
      ? "evaluate one skill on both splits"
      : "exactly one skill identifier",
  );
  const claude = set.value("claude", repeatRejecting(), "Claude model");
  const claudeGrader = set.value(
    "claude-grader",
    repeatRejecting(),
    `Claude grader model (default: ${graderModelEnv.claude}, claude-sonnet-5-5 for claude-haiku-5-5, else --claude)`,
  );
  const codex = set.value("codex", repeatRejecting(), "Codex model");
  const codexGrader = set.value(
    "codex-grader",
    repeatRejecting(),
    `Codex grader model (default: ${graderModelEnv.codex}, gpt-6.1-terra for gpt-6-luna, else --codex)`,
  );
  const copilot = set.value("copilot", repeatRejecting(), "Copilot model");
  const copilotGrader = set.value(
    "copilot-grader",
    repeatRejecting(),
    `Copilot grader model (default: ${graderModelEnv.copilot}, else --copilot)`,
  );
  const agy = set.value("agy", repeatRejecting(), "Antigravity (agy) model");
  const agyGrader = set.value(
    "agy-grader",
    repeatRejecting(),
    `Antigravity grader model (default: ${graderModelEnv.agy}, gemini-4-neon for gemini-4-hydrogen, else --agy)`,
  );
  const effortLevelsHelp = EFFORT_LEVELS.join("|");
  const effort = set.value(
    "effort",
    repeatRejecting(),
    `default reasoning/effort level for subject and grader on selected lanes (${effortLevelsHelp})`,
  );
  const claudeEffort = set.value(
    "claude-effort",
    repeatRejecting(),
    `Claude subject effort level, also default for Claude grader (${effortLevelsHelp})`,
  );
  const claudeGraderEffort = set.value(
    "claude-grader-effort",
    repeatRejecting(),
    `Claude grader effort level (${effortLevelsHelp})`,
  );
  const codexEffort = set.value(
    "codex-effort",
    repeatRejecting(),
    `Codex subject effort level, also default for Codex grader (${effortLevelsHelp})`,
  );
  const codexGraderEffort = set.value(
    "codex-grader-effort",
    repeatRejecting(),
    `Codex grader effort level (${effortLevelsHelp})`,
  );
  const copilotEffort = set.value(
    "copilot-effort",
    repeatRejecting(),
    `Copilot subject effort level, also default for Copilot grader (${effortLevelsHelp})`,
  );
  const copilotGraderEffort = set.value(
    "copilot-grader-effort",
    repeatRejecting(),
    `Copilot grader effort level (${effortLevelsHelp})`,
  );
  const agyEffort = set.value(
    "agy-effort",
    repeatRejecting(),
    `Antigravity subject effort level, also default for Antigravity grader (${effortLevelsHelp})`,
  );
  const agyGraderEffort = set.value(
    "agy-grader-effort",
    repeatRejecting(),
    `Antigravity grader effort level (${effortLevelsHelp})`,
  );
  const output = set.value("out", repeatRejecting(), outputUsage);
  const outputAlias = set.value("output", repeatRejecting(), outputUsage);
  const repo = set.value("repo", repeatRejecting(), "repository root");
  const timeout = set.value(
    "timeout",
    repeatRejecting(),
    "per-provider timeout",
  );
  const concurrency = set.value(
    "scenario-concurrency",
    repeatRejecting(),
    `scenarios to run concurrently per provider (default ${defaultScenarioConcurrency}, or ${scenarioConcurrencyEnv}; 1 for serial)`,
  );
  const chunkSize = set.value(
    "sub-scenario-chunk-size",
    repeatRejecting(),
    `max ### sub-scenarios per chunk for large non-artifact headings (default ${defaultSubScenarioChunkSize}, or ${subScenarioChunkSizeEnv}; 0 disables chunking)`,
  );
  const skipControls = set.bool(
    "skip-controls",
    false,
    "run with_skill only for fast iteration (skips control configurations; not stampable)",
  );
  const scenarios = set.value(
    "scenarios",
    repeatRejecting(),
    "comma-separated scenario subset for iteration (default: all four canonical scenarios; incomplete subsets are not stampable)",
  );

  extra?.(set);

  // Return only the parse error message.
  const parsed = set.parse(argv);
  if (parsed.status === "help")
    return {
      status: "help",
      usage: `Usage of ${set.name}:\n${printDefaults(set)}`,
    };
  if (parsed.status === "error") throw new ArgumentError(parsed.message);

  if (baseline.wasSet && trimSpace(baseline.value) === "")
    throw new ArgumentError("--baseline must be none or a snapshot path");
  if (ref.wasSet && trimSpace(ref.value) === "")
    throw new ArgumentError("--ref must name a commit");
  if (set.args().length !== 0)
    throw new ArgumentError("unexpected positional arguments");
  if (output.wasSet && outputAlias.wasSet)
    throw new ArgumentError("--out and --output are aliases; specify one");
  const outputName = outputAlias.wasSet ? "output" : "out";
  let outputValue = outputAlias.wasSet ? outputAlias.value : output.value;
  const outputDefaulted = !output.wasSet && !outputAlias.wasSet;
  if (!outputDefaulted && outputValue === "")
    throw new ArgumentError(
      `--${outputName} is empty; pass a directory or omit the flag for a run under the eval evidence root`,
    );
  const fleetSplit = parseFleetSplit?.(skill.wasSet);
  if (!fleetSplit && skill.value === "")
    throw new ArgumentError("--skill is required");
  const laneSpecs = [
    {
      name: "claude",
      model: claude.value,
      grader: claudeGrader,
      effort: claudeEffort,
      graderEffort: claudeGraderEffort,
    },
    {
      name: "codex",
      model: codex.value,
      grader: codexGrader,
      effort: codexEffort,
      graderEffort: codexGraderEffort,
    },
    {
      name: "copilot",
      model: copilot.value,
      grader: copilotGrader,
      effort: copilotEffort,
      graderEffort: copilotGraderEffort,
    },
    {
      name: "agy",
      model: agy.value,
      grader: agyGrader,
      effort: agyEffort,
      graderEffort: agyGraderEffort,
    },
  ] as const;
  const graderFlagsSet: string[] = [];
  const graderEffortFlagsSet: string[] = [];
  let globalEffort: EffortLevel | undefined;
  if (effort.wasSet) {
    try {
      globalEffort = validateEffort(effort.value, "--effort");
    } catch (cause) {
      throw refuse(cause);
    }
  }
  for (const lane of laneSpecs) {
    if (lane.grader.wasSet) {
      graderFlagsSet.push(lane.name);
      if (trimSpace(lane.grader.value) === "")
        throw new ArgumentError(`--${lane.name}-grader must name a model`);
      if (lane.model === "")
        throw new ArgumentError(
          `--${lane.name}-grader requires --${lane.name}`,
        );
    }
    if (lane.effort.wasSet) {
      try {
        validateEffort(lane.effort.value, `--${lane.name}-effort`);
      } catch (cause) {
        throw refuse(cause);
      }
      if (lane.model === "")
        throw new ArgumentError(
          `--${lane.name}-effort requires --${lane.name}`,
        );
    }
    if (lane.graderEffort.wasSet) {
      graderEffortFlagsSet.push(lane.name);
      try {
        validateEffort(lane.graderEffort.value, `--${lane.name}-grader-effort`);
      } catch (cause) {
        throw refuse(cause);
      }
      if (lane.model === "")
        throw new ArgumentError(
          `--${lane.name}-grader-effort requires --${lane.name}`,
        );
    }
  }
  const providers: Provider[] = [];
  for (const lane of laneSpecs) {
    let graderProvider;
    try {
      graderProvider = graderFor?.(lane.name, lane.model, lane.grader.wasSet);
    } catch (cause) {
      throw refuse(cause);
    }
    if (lane.model === "") continue;
    let resolvedEffort: ReturnType<typeof resolveLaneEffort>;
    try {
      resolvedEffort = resolveLaneEffort(
        lane.name,
        globalEffort,
        lane.effort,
        lane.graderEffort,
      );
    } catch (cause) {
      throw refuse(cause);
    }
    if (isTrigger) {
      providers.push({
        name: lane.name,
        model: lane.model,
        ...(resolvedEffort.effort !== undefined && {
          effort: resolvedEffort.effort,
        }),
      });
      continue;
    }
    let resolvedGrader: string;
    try {
      resolvedGrader = resolveGraderModel(
        lane.name,
        lane.model,
        lane.grader,
        env,
      );
    } catch (cause) {
      throw refuse(cause);
    }
    const distinct = distinctGraderModel(lane.model, resolvedGrader);
    providers.push({
      name: lane.name,
      model: lane.model,
      ...(graderProvider && { graderProvider }),
      ...(distinct !== undefined && { graderModel: distinct }),
      ...(resolvedEffort.effort !== undefined && {
        effort: resolvedEffort.effort,
      }),
      ...(resolvedEffort.graderEffort !== undefined && {
        graderEffort: resolvedEffort.graderEffort,
      }),
    });
  }
  if (providers.length === 0)
    throw new ArgumentError("select at least one provider");
  try {
    if (!fleetSplit) validateCycleSkill(skill.value);
  } catch (cause) {
    throw refuse(cause);
  }
  let root = repo.value;
  if (root === "") {
    root = repoRoot(cwd);
    if (root === "")
      throw new ArgumentError(
        `no agentics checkout found above the working directory (missing ${marker}); pass --repo`,
      );
  }
  try {
    outputValue = outputDefaulted
      ? runDir(
          fleetSplit ? "fleet" : "skills",
          fleetSplit ?? skill.value,
          isTrigger ? "trigger" : "cycle",
          new Date(),
          env,
        )
      : resolveRepoPath(outputName, outputValue, root, cwd);
  } catch (cause) {
    throw refuse(cause);
  }
  let baselineValue = baseline.value;
  // Only `cycle` resolves `--baseline` relative to the checkout.
  if (baselineValue !== "none" && !isTrigger) {
    try {
      baselineValue = resolveRepoPath("baseline", baselineValue, root, cwd);
    } catch (cause) {
      throw refuse(cause);
    }
  }
  let cycleTimeout = defaultCycleTimeout;
  if (timeout.wasSet) {
    try {
      cycleTimeout = parseDuration(timeout.value);
    } catch (cause) {
      throw new ArgumentError("--timeout must be a positive duration", {
        cause,
      });
    }
    if (cycleTimeout <= 0n)
      throw new ArgumentError("--timeout must be a positive duration");
  }
  let scenarioConcurrency: number;
  try {
    scenarioConcurrency = concurrency.wasSet
      ? parseScenarioConcurrency(concurrency.value, "--scenario-concurrency")
      : effectiveScenarioConcurrency({}, env);
  } catch (cause) {
    throw refuse(cause);
  }
  let subScenarioChunkSize: number | undefined;
  if (chunkSize.wasSet) {
    try {
      subScenarioChunkSize = parseSubScenarioChunkSize(
        chunkSize.value,
        "--sub-scenario-chunk-size",
      );
    } catch (cause) {
      throw refuse(cause);
    }
  } else if (!isTrigger) {
    try {
      subScenarioChunkSize = effectiveSubScenarioChunkSize({}, env);
    } catch (cause) {
      throw refuse(cause);
    }
  }
  let selectedScenarios: string[] | undefined;
  if (scenarios.wasSet) {
    try {
      selectedScenarios = parseScenarioSelection(
        scenarios.value,
        "--scenarios",
      );
    } catch (cause) {
      throw refuse(cause);
    }
  }
  return {
    repoRoot: root,
    skill: skill.value,
    ...(fleetSplit && { fleetSplit }),
    providers,
    outputDir: outputValue,
    timeout: cycleTimeout,
    baseline: baselineValue,
    baselineSet: baseline.wasSet,
    ref: ref.value,
    outputDefaulted,
    scenarioConcurrency,
    ...(subScenarioChunkSize !== undefined && { subScenarioChunkSize }),
    ...(chunkSize.wasSet && { subScenarioChunkSizeSet: true }),
    ...(skipControls.value && { skipControls: true }),
    ...(selectedScenarios !== undefined && { scenarios: selectedScenarios }),
    ...(graderFlagsSet.length > 0 && { graderFlagsSet }),
    ...(graderEffortFlagsSet.length > 0 && { graderEffortFlagsSet }),
  };
}
