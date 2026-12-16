import { isNotExist } from "../platform/fs-error.ts";
import { readRecord, recordPath } from "../record/evalrecord.ts";

/**
 * Returns the Copilot model for one run: the flag, then EVAL_MODEL, then
 * settings.copilot-model in root's evals/skills.yaml. The record is read only
 * when neither override is set, so a one-off run with an explicit model needs
 * no record. An empty override counts as unset.
 */
export function resolveCopilotModel(
  flagValue: string,
  root: string,
  env: NodeJS.ProcessEnv,
): string {
  if (flagValue !== "") return flagValue;
  const value = env.EVAL_MODEL ?? "";
  if (value !== "") return value;
  try {
    return readRecord(root).settings.copilotModel;
  } catch (error) {
    throw new Error(
      `no Copilot model: pass --model, set EVAL_MODEL, or record settings.copilot-model in ${recordPath} (${error instanceof Error ? error.message : String(error)})`,
      { cause: error },
    );
  }
}

/**
 * Returns the Copilot CLI version a dispatch run requires:
 * EVAL_COPILOT_VERSION, then settings.copilot-version in root's
 * evals/skills.yaml. A checkout without the record runs unpinned (empty). A
 * pin can only refuse a mismatched CLI; it never chooses what is installed,
 * so reading it from the candidate checkout is safe.
 */
export function resolveCopilotVersion(
  root: string,
  env: NodeJS.ProcessEnv,
): string {
  const value = env.EVAL_COPILOT_VERSION ?? "";
  if (value !== "") return value;
  try {
    return readRecord(root).settings.copilotVersion;
  } catch (error) {
    if (isNotExist(error)) return "";
    throw error;
  }
}
