import { type FlagSet, repeatRejecting } from "../flags/flagset.ts";
import {
  resolveGraderModel,
  distinctGraderModel,
  graderModelEnv,
} from "../cycle/config.ts";
import {
  validateEffort,
  isProviderLane,
  providerLanes,
  type Lane,
} from "../provider/types.ts";

/** Cross-provider models must be explicit. Never send a same-lane default to a different CLI. */
export function graderProviderFlags(
  flags: FlagSet,
  lanes: readonly Lane[] = providerLanes,
) {
  const choices = new Map(
    lanes.map(
      (lane) =>
        [
          lane,
          flags.value(
            lane + "-grader-provider",
            repeatRejecting(),
            "grader CLI for " + lane + " (" + providerLanes.join("|") + ")",
          ),
        ] as const,
    ),
  );
  return (
    subject: Lane,
    model: string,
    explicitModel: boolean,
  ): Lane | undefined => {
    const flag = choices.get(subject)!;
    if (!flag.wasSet) return undefined;
    const option = "--" + subject + "-grader-provider";
    if (!model) throw new Error(option + " requires --" + subject);
    if (!isProviderLane(flag.value))
      throw new Error(option + " must be one of " + providerLanes.join(", "));
    if (flag.value === subject) return undefined;
    if (!explicitModel)
      throw new Error(
        option + " requires --" + subject + "-grader when changing provider",
      );
    return flag.value;
  };
}

/** Copilot-only campaign verbs use the same judge selection as cycle. */
export function campaignGraderFlags(flags: FlagSet) {
  const provider = graderProviderFlags(flags, ["copilot"]);
  const model = flags.value(
    "copilot-grader",
    repeatRejecting(),
    "Copilot grader model (default: " +
      graderModelEnv.copilot +
      ", else --model)",
  );
  const effort = flags.value(
    "copilot-grader-effort",
    repeatRejecting(),
    "grader effort for copilot",
  );
  return (subject: string, env: NodeJS.ProcessEnv) => {
    const graderProvider = provider("copilot", subject, model.wasSet);
    const graderModel = distinctGraderModel(
      subject,
      resolveGraderModel("copilot", subject, model, env),
    );
    if (
      graderModel !== undefined &&
      !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(graderModel)
    )
      throw new Error("invalid grader model identifier");
    return {
      ...(graderProvider && { graderProvider }),
      ...(graderModel && { graderModel }),
      ...(effort.wasSet && {
        graderEffort: validateEffort(effort.value, "--copilot-grader-effort"),
      }),
    };
  };
}
