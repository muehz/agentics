/**
 * Resolves where eval tools write evidence when no output directory is given. The root is a cache: run evidence goes
 * stale once the evaluated asset changes, and the durable record is the asset's stamp plus the excerpts quoted where a
 * result is cited.
 */
import { mkdirSync } from "node:fs";
import { sep } from "node:path";
import { fromNodeError } from "../platform/fs-error.ts";
import { quoteDiagnostic, toUpper } from "../encoding/text.ts";
import { clean, isAbsolute } from "./paths.ts";

/** Overrides the default evidence root. Its value must be an absolute path. */
export const ENV_VAR = "AGENTICS_EVALS_HOME";

export type EvalEnv = Readonly<Record<string, string | undefined>>;

/**
 * Reads one variable with a case-insensitive lookup on Windows, where copied
 * environment keys keep their original case. An unset variable reads as empty.
 */
export function getenv(env: EvalEnv, name: string, platform: string): string {
  if (platform !== "win32") return env[name] ?? "";
  const wanted = toUpper(name);
  for (const [key, value] of Object.entries(env))
    if (value !== undefined && toUpper(key) === wanted) return value;
  return "";
}

// filepath.Join is host-flavored whatever platform's variables were read.
function join(...elements: string[]): string {
  return clean(elements.filter((element) => element !== "").join(sep));
}

// Mirrors os.UserCacheDir, with the platform choosing only which variables are read.
function userCacheDir(env: EvalEnv, platform: string): string {
  if (platform === "win32") {
    const dir = getenv(env, "LocalAppData", platform);
    if (dir === "") throw new Error("%LocalAppData% is not defined");
    return dir;
  }
  if (platform === "darwin" || platform === "ios") {
    const dir = getenv(env, "HOME", platform);
    if (dir === "") throw new Error("$HOME is not defined");
    return dir + "/Library/Caches";
  }
  const xdg = getenv(env, "XDG_CACHE_HOME", platform);
  if (xdg !== "") {
    if (!isAbsolute(xdg))
      throw new Error("path in $XDG_CACHE_HOME is relative");
    return xdg;
  }
  const home = getenv(env, "HOME", platform);
  if (home === "")
    throw new Error("neither $XDG_CACHE_HOME nor $HOME are defined");
  return home + "/.cache";
}

/** Returns a non-empty AGENTICS_EVALS_HOME, cleaned, else the user cache directory plus agentics/evals. It creates nothing. */
export function evalsHome(
  env: EvalEnv = process.env,
  platform: string = process.platform,
): string {
  const value = getenv(env, ENV_VAR, platform);
  if (value !== "") {
    if (!isAbsolute(value))
      throw new Error(
        `${ENV_VAR} must be an absolute path, got ${quoteDiagnostic(value)}`,
      );
    return clean(value);
  }
  let cache: string;
  try {
    cache = userCacheDir(env, platform);
  } catch (cause) {
    throw new Error(
      `no user cache directory for eval evidence (${(cause as Error).message}); set ${ENV_VAR} to an absolute path`,
      { cause },
    );
  }
  return join(cache, "agentics", "evals");
}

const pad = (value: number, width: number) =>
  String(value).padStart(width, "0");

/** Names <root>/<kind>/<name>/<UTC timestamp>-<verb> under evalsHome(env). It creates nothing; reserve claims the name. */
export function runDir(
  kind: string,
  name: string,
  verb: string,
  now: Date,
  env: EvalEnv = process.env,
  platform: string = process.platform,
): string {
  const root = evalsHome(env, platform);
  const stamp =
    pad(now.getUTCFullYear(), 4) +
    pad(now.getUTCMonth() + 1, 2) +
    pad(now.getUTCDate(), 2) +
    "T" +
    pad(now.getUTCHours(), 2) +
    pad(now.getUTCMinutes(), 2) +
    pad(now.getUTCSeconds(), 2) +
    "Z";
  return join(root, kind, name, `${stamp}-${verb}`);
}

// Bounds the suffix search; only a runaway loop starting runs of one asset and verb could exhaust it within one second.
const maxReserveAttempts = 1000;

function parent(dir: string): string {
  const separators = sep === "\\" ? /[\\/]/ : /\//;
  let i = dir.length - 1;
  while (i >= 0 && !separators.test(dir[i]!)) i--;
  return clean(dir.slice(0, i + 1));
}

/**
 * Creates dir, or the first of dir-2, dir-3, ... that does not exist yet, along with any missing parents, and returns
 * the directory it created. Run directories are named to the second, so two runs of one asset and verb can start with
 * the same name; the candidate mkdir is exclusive (never recursive), which hands each run a directory no other run
 * holds, across processes too.
 */
export function reserve(dir: string): string {
  const parentDir = parent(dir);
  // 0700: run evidence holds full provider transcripts.
  try {
    mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  } catch (cause) {
    const error = fromNodeError(
      "mkdir",
      parentDir,
      cause as NodeJS.ErrnoException,
    );
    throw new Error(`create eval evidence directory: ${error.message}`, {
      cause: error,
    });
  }
  for (let n = 1; n <= maxReserveAttempts; n++) {
    const candidate = n > 1 ? `${dir}-${n}` : dir;
    try {
      mkdirSync(candidate, { mode: 0o700 });
      return candidate;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "EEXIST") continue;
      const error = fromNodeError(
        "mkdir",
        candidate,
        cause as NodeJS.ErrnoException,
      );
      throw new Error(`reserve run directory: ${error.message}`, {
        cause: error,
      });
    }
  }
  throw new Error(
    `reserve run directory: ${dir} through -${maxReserveAttempts} all exist`,
  );
}
