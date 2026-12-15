import type { Lane } from "./types.ts";
import { sortBytes, toUpper } from "../encoding/text.ts";
import { encodeByteString } from "../encoding/byte-string.ts";
import { childEnvironment } from "../platform/child-environment.ts";

export type ParentEnv = Readonly<Record<string, string | undefined>>;

export interface EnvSecret {
  name: string;
  value: string;
}

// Provider CLIs are foreign processes. Inheriting the parent environment would
// expose a Claude session's CLAUDE_CODE_SESSION_ACCESS_TOKEN to another vendor.
// This list mirrors tools/src/peer/env.ts; the engine cannot import tools, so
// change both lists together to keep the same credential boundary.
const baseNames = [
  "HOME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LOGNAME",
  "PATH",
  "SHELL",
  "TERM",
  "TMPDIR",
  "TZ",
  "USER",
  // CoreFoundation reads this before using the macOS login keychain credentials.
  "__CF_USER_TEXT_ENCODING",
];
const vendorNames: Record<Lane, readonly string[]> = {
  claude: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"],
  codex: ["CODEX_HOME", "OPENAI_API_KEY", "OPENAI_BASE_URL"],
  copilot: [
    "COPILOT_CACHE_HOME",
    "COPILOT_GITHUB_TOKEN",
    "COPILOT_HOME",
    // The CI wrapper selects a pinned executable through this noncredential path.
    "EVAL_COPILOT_BIN",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "XDG_CONFIG_HOME",
  ],
  agy: [
    "APPDATA",
    "GEMINI_API_KEY",
    "GEMINI_HOME",
    "GOOGLE_API_KEY",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GOOGLE_CLOUD_LOCATION",
    "GOOGLE_CLOUD_PROJECT",
    "HOMEDRIVE",
    "HOMEPATH",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
    "USERPROFILE",
  ],
};
const secretNames: Record<Lane, readonly string[]> = {
  claude: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
  codex: ["OPENAI_API_KEY"],
  copilot: ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"],
  agy: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
};
const knownSecretNames = new Set(Object.values(secretNames).flat());
const minSecretBytes = 8;

function lookup(
  parent: ParentEnv,
  name: string,
  platform: string,
): string | undefined {
  if (platform !== "win32") return parent[name];
  for (const [key, value] of Object.entries(parent))
    if (value !== undefined && toUpper(key) === name) return value;
  return undefined;
}

export function providerEnv(
  lane: Lane,
  parentEnv: ParentEnv = process.env,
  platform: string = process.platform,
): string[] {
  const insideAgyAcp =
    lane === "agy" &&
    (lookup(parentEnv, "ANTIGRAVITY_AGENT", platform) !== undefined ||
      lookup(parentEnv, "AGY_ACP_FORCE_FILE_STORAGE", platform) !== undefined);
  const env: string[] = [];
  for (const [key, value] of Object.entries(
    childEnvironment(parentEnv, platform),
  )) {
    if (value === undefined) continue;
    const name = platform === "win32" ? toUpper(key) : key;
    // An enclosing Antigravity ACP host redirects GEMINI_HOME to its own
    // session storage; withhold it so child agy runs use the user's login.
    if (insideAgyAcp && name === "GEMINI_HOME") continue;
    // After reserving operator inputs, keep future Agentics coordination names.
    if (
      baseNames.includes(name) ||
      vendorNames[lane].includes(name) ||
      name.startsWith("AGENTICS_EVAL")
    )
      env.push(`${key}=${value}`);
  }
  // Supply SYSTEMROOT explicitly to Windows child processes, even when empty.
  if (platform === "win32")
    env.push(`SYSTEMROOT=${lookup(parentEnv, "SYSTEMROOT", platform) ?? ""}`);
  return sortBytes(env);
}

export function providerSecrets(
  lane: Lane,
  parentEnv: ParentEnv = process.env,
  platform: string = process.platform,
): { secrets: EnvSecret[]; short: string[] } {
  const secrets: EnvSecret[] = [];
  const short: string[] = [];
  for (const name of secretNames[lane]) {
    const value = lookup(parentEnv, name, platform);
    if (value === undefined || value === "") continue;
    if (encodeByteString(value).byteLength < minSecretBytes) short.push(name);
    else secrets.push({ name, value });
  }
  return { secrets, short };
}

/** Returns undefined when a short credential prevents a detailed diagnostic. */
export function inventorySecrets(
  forwardedEnv: ParentEnv,
  finalParent: ParentEnv,
  platform: string = process.platform,
): EnvSecret[] | undefined {
  const secrets: EnvSecret[] = [];
  for (const env of [forwardedEnv, finalParent]) {
    for (const [key, value] of Object.entries(env)) {
      const name = platform === "win32" ? toUpper(key) : key;
      if (!value || !knownSecretNames.has(name)) continue;
      if (encodeByteString(value).byteLength < minSecretBytes) return undefined;
      secrets.push({ name, value });
    }
  }
  return secrets;
}

export function renderSecrets(
  parentEnv: ParentEnv = process.env,
  platform: string = process.platform,
): EnvSecret[] {
  return (["claude", "codex", "copilot", "agy"] as const).flatMap(
    (lane) => providerSecrets(lane, parentEnv, platform).secrets,
  );
}
