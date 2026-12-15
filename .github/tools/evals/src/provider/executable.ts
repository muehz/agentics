import { ExecutableLookupError, lookPath } from "../process/resolve.ts";
import { batchShim } from "./schema.ts";

export type LookPathContext = Parameters<typeof lookPath>[1];

/** Formats the actionable error when Claude resolves to a Windows batch shim. */
export function claudeBatchShimError(executable: string): string {
  return `claude executable "${executable}" is a Windows batch shim and cannot pass --json-schema; install native claude.exe and put it ahead of the npm shim on PATH`;
}

/** Raised when Claude resolves only to a Windows `.cmd`/`.bat` batch shim. */
export class ClaudeBatchShimError extends Error {
  readonly executable: string;

  constructor(executable: string) {
    super(claudeBatchShimError(executable));
    this.name = "ClaudeBatchShimError";
    this.executable = executable;
  }
}

export type ExecutableLookup = (
  name: string,
  context: LookPathContext,
) => string;

/**
 * Resolves a provider CLI executable on PATH.
 *
 * On Windows, when `claude` resolves to an npm `.cmd` or `.bat` batch shim
 * (which cannot safely carry `--json-schema` quotes through `cmd.exe`), this
 * probes `PATH` for a native `claude.exe` fallback and otherwise throws
 * `ClaudeBatchShimError` instead of letting the lane silently grade free-form.
 */
export function resolveProviderExecutable(
  name: string,
  context: LookPathContext,
  lookup: ExecutableLookup = lookPath,
): string {
  const executable = lookup(name, context);
  const platform = context.platform ?? process.platform;
  if (name !== "claude" || !batchShim(executable, platform)) {
    return executable;
  }
  try {
    const nativeExe = lookup("claude.exe", context);
    if (!batchShim(nativeExe, platform)) return nativeExe;
  } catch (error) {
    if (!(error instanceof ExecutableLookupError)) throw error;
  }
  throw new ClaudeBatchShimError(executable);
}

/** Pin each CLI once per invocation, including a judge shared by several lanes. */
export function providerResolver(context: LookPathContext) {
  const paths = new Map<string, string>();
  return (name: string) => {
    const cached = paths.get(name);
    if (cached !== undefined) return cached;
    const path = resolveProviderExecutable(name, context);
    paths.set(name, path);
    return path;
  };
}
