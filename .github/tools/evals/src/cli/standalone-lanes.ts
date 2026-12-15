import {
  distinctGraderModel,
  graderModelEnv,
  resolveGraderModel,
  resolveLaneEffort,
} from "../cycle/config.ts";
import { trimSpace } from "../encoding/text.ts";
import { type FlagSet, repeatRejecting } from "../flags/flagset.ts";
import { message } from "../platform/error-message.ts";
import {
  ClaudeBatchShimError,
  providerResolver,
} from "../provider/executable.ts";
import {
  EFFORT_LEVELS,
  providerLanes,
  validateEffort,
  type Lane,
} from "../provider/types.ts";
import { standaloneTimeout } from "../run/outputs.ts";
import type { Selection } from "../run/run.ts";
import { graderProviderFlags } from "./grader-flags.ts";
import type { Io } from "./io.ts";
import {
  publishGradedScorecard,
  publishScorecard,
} from "./publish-scorecard.ts";

export interface StandaloneSelection extends Selection {
  name: Lane;
  executable: string;
}

const labels = {
  claude: "Claude",
  codex: "Codex",
  copilot: "Copilot",
  agy: "Antigravity",
};
const graderDefaults = {
  claude: "claude-sonnet-5-5 for claude-haiku-5-5, ",
  codex: "gpt-6.1-terra for gpt-6-luna, ",
  copilot: "",
  agy: "gemini-4-neon for gemini-4-hydrogen, ",
};

/** Resolve timeout separately so run can validate its packet before any CLI lookup. */
export function standaloneLaneFlags(flags: FlagSet, verb: "workspace" | "run") {
  const graderFor = graderProviderFlags(flags);
  const levels = EFFORT_LEVELS.join("|");
  const effort = flags.value(
    "effort",
    repeatRejecting(),
    `default reasoning/effort level for subject and grader on selected lanes (${levels})`,
  );
  const lanes = providerLanes.map((name) => {
    const label = labels[name];
    const usage = name === "agy" ? "Antigravity (agy) model" : `${label} model`;
    return {
      name,
      model:
        verb === "run"
          ? flags.string(name, "", usage)
          : flags.value(name, repeatRejecting(), usage),
      grader: flags.value(
        `${name}-grader`,
        repeatRejecting(),
        `${label} grader model (default: ${graderModelEnv[name]}, ${graderDefaults[name]}else --${name})`,
      ),
      subjectEffort: flags.value(
        `${name}-effort`,
        repeatRejecting(),
        `${label} subject effort level, also default for ${label} grader (${levels})`,
      ),
      graderEffort: flags.value(
        `${name}-grader-effort`,
        repeatRejecting(),
        `${label} grader effort level (${levels})`,
      ),
    };
  });
  const timeout = flags.value(
    "timeout",
    repeatRejecting(),
    "positive per-provider duration (default 15m)",
  );

  function selections(
    io: Pick<Io, "cwd" | "env">,
    resolve: (name: Lane) => string = providerResolver({
      env: io.env,
      platform: process.platform,
      cwd: io.cwd,
    }),
  ): StandaloneSelection[] {
    function executable(name: Lane): string {
      try {
        return resolve(name);
      } catch (cause) {
        if (cause instanceof ClaudeBatchShimError) throw cause;
        throw new Error(`find ${name}: ${message(cause)}`, { cause });
      }
    }

    const globalEffort = effort.wasSet
      ? validateEffort(effort.value, "--effort")
      : undefined;
    // Keep run's flag diagnostics ahead of any executable lookup.
    for (const { name, model, grader, subjectEffort, graderEffort } of lanes) {
      if (
        verb === "workspace" &&
        flags.isSet(name) &&
        trimSpace(model.value) === ""
      )
        throw new Error(`--${name} must name a model`);
      if (grader.wasSet) {
        if (trimSpace(grader.value) === "")
          throw new Error(`--${name}-grader must name a model`);
        if (model.value === "")
          throw new Error(`--${name}-grader requires --${name}`);
      }
      for (const [suffix, flag] of [
        ["effort", subjectEffort],
        ["grader-effort", graderEffort],
      ] as const) {
        if (!flag.wasSet) continue;
        const option = `--${name}-${suffix}`;
        validateEffort(flag.value, option);
        if (model.value === "") throw new Error(`${option} requires --${name}`);
      }
    }
    const selected: StandaloneSelection[] = [];
    for (const { name, model, grader, subjectEffort, graderEffort } of lanes) {
      const graderProvider = graderFor(name, model.value, grader.wasSet);
      if (model.value === "") continue;
      const graderModel = distinctGraderModel(
        model.value,
        resolveGraderModel(name, model.value, grader, io.env),
      );
      selected.push({
        name,
        model: model.value,
        ...(graderModel !== undefined && { graderModel }),
        ...resolveLaneEffort(name, globalEffort, subjectEffort, graderEffort),
        executable: executable(name),
        ...(graderProvider && {
          graderProvider,
          graderExecutable: executable(graderProvider),
        }),
        env: io.env,
        configuration: "",
        inventory: null,
        publishCard: publishScorecard,
        publishGradedCard: publishGradedScorecard,
      });
    }
    if (selected.length === 0) throw new Error("select at least one provider");
    return selected;
  }

  return { timeout: () => standaloneTimeout(timeout), selections };
}
