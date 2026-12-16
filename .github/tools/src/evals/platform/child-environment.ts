import { toUpper } from "../encoding/text.ts";

const operatorInputs = new Set([
  "AGENTICS_EVAL_WORKSPACE_HOOK_ROOT",
  "AGENTICS_EVAL_WORKSPACE_HOOK_SHA256",
  "AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT",
]);

/** Keep Workspace registration inputs in the engine, preserving the caller's launch policy. */
export function childEnvironment(
  env: Readonly<Record<string, string | undefined>>,
  platform: string = process.platform,
): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key]) => !operatorInputs.has(platform === "win32" ? toUpper(key) : key),
    ),
  );
}
