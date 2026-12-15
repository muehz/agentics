import { dirname, join } from "node:path";
import { toUpper } from "../encoding/text.ts";
import { childEnvironment } from "../platform/child-environment.ts";
import { requireHookLaunch, type HookCapability } from "./hook-policy.ts";

const overriddenHomes = new Set([
  "HOME",
  "CODEX_HOME",
  "USERPROFILE",
  "XDG_CONFIG_HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
]);

/** Bind the provider alone to the discovered home. The bridge constructs
 * its own guard environment and reads the turn context out of band. */
export function hookEnvironment(
  hooks: true | HookCapability,
  args: readonly string[],
  allowed: Readonly<Record<string, string>>,
  extra: Readonly<Record<string, string>> | undefined,
  platform: NodeJS.Platform,
) {
  const home = requireHookLaunch(hooks, args);
  const temp = join(dirname(home), "tmp");
  const canonical = (key: string) =>
    platform === "win32" ? toUpper(key) : key;
  const env: Record<string, string> = { ...allowed };
  for (const key of Object.keys(env))
    if (overriddenHomes.has(canonical(key))) delete env[key];
  // Only the provider allowlist supplies credentials. Workspace overrides
  // contribute Git isolation and Agentics coordination, never login settings.
  for (const [key, value] of Object.entries(extra ?? {})) {
    const name = canonical(key);
    if (name.startsWith("GIT_") || name.startsWith("AGENTICS_EVAL")) {
      for (const existing of Object.keys(env))
        if (canonical(existing) === name) delete env[existing];
      env[key] = value;
    }
  }
  return childEnvironment(
    {
      ...env,
      HOME: home,
      CODEX_HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: home,
      TMPDIR: temp,
      TMP: temp,
      TEMP: temp,
    },
    platform,
  ) as Record<string, string>;
}
