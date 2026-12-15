import { lstatSync, readdirSync } from "node:fs";
import { trimSpace } from "../encoding/text.ts";
import { fromNodeError, isNotExist } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { skillTarget, validateName } from "../packet/target.ts";
import { ExecutableLookupError } from "../process/resolve.ts";
import {
  ClaudeBatchShimError,
  providerResolver,
} from "../provider/executable.ts";
import { isProviderLane, validateEffort } from "../provider/types.ts";
import { checkBank } from "../rules/banks.ts";
import { defaultScenarios, type Config, type Provider } from "./config.ts";

/** Reports a source selection or export refusal; the message is the whole refusal. */
export class PreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreflightError";
  }
}

/** Identifies a resolved provider executable. */
export interface Selection extends Provider {
  executable: string;
  graderExecutable?: string;
}

/** Holds executable selections after every refusal check passes. */
export interface PreflightPlan {
  config: Config;
  runners: Selection[];
}

/**
 * Performs structural and executable checks before creating output. `env`
 * supplies the PATH the provider executables are resolved against.
 */
export function preflight(
  config: Config,
  env: Readonly<Record<string, string | undefined>>,
): PreflightPlan {
  if (
    config.skill === "" ||
    config.providers.length === 0 ||
    config.outputDir === ""
  )
    throw new PreflightError("cycle configuration is incomplete");
  for (const provider of config.providers) {
    if (provider.name === "" || provider.model === "")
      throw new PreflightError("cycle provider configuration is incomplete");
    if (
      provider.graderProvider !== undefined &&
      !isProviderLane(provider.graderProvider)
    )
      throw new PreflightError("unsupported grader provider");
    if (
      provider.graderModel !== undefined &&
      trimSpace(provider.graderModel) === ""
    )
      throw new PreflightError("cycle provider grader model must not be blank");
    if (provider.effort !== undefined) {
      try {
        validateEffort(provider.effort, `${provider.name} effort`);
      } catch (error) {
        throw new PreflightError((error as Error).message);
      }
    }
    if (provider.graderEffort !== undefined) {
      try {
        validateEffort(provider.graderEffort, `${provider.name} grader effort`);
      } catch (error) {
        throw new PreflightError((error as Error).message);
      }
    }
  }
  try {
    validateName(config.skill);
    skillTarget(config.skill);
  } catch (error) {
    throw new PreflightError((error as Error).message);
  }
  if (config.repoRoot === "")
    throw new PreflightError("repository root is required");
  if (config.timeout <= 0n)
    throw new PreflightError("timeout must be positive");
  if (
    config.scenarioConcurrency !== undefined &&
    (!Number.isSafeInteger(config.scenarioConcurrency) ||
      config.scenarioConcurrency < 1)
  )
    throw new PreflightError("scenario concurrency must be a positive integer");
  if (
    config.subScenarioChunkSize !== undefined &&
    (!Number.isSafeInteger(config.subScenarioChunkSize) ||
      config.subScenarioChunkSize < 0)
  )
    throw new PreflightError(
      "sub-scenario chunk size must be a non-negative integer",
    );
  if (config.scenarios !== undefined) {
    if (config.scenarios.length === 0)
      throw new PreflightError("scenario selection must not be empty");
    const seen = new Set<string>();
    for (const scenario of config.scenarios) {
      if (!defaultScenarios.includes(scenario))
        throw new PreflightError(`unknown scenario ${scenario}`);
      if (seen.has(scenario))
        throw new PreflightError(`duplicate scenario ${scenario}`);
      seen.add(scenario);
    }
  }

  let failures;
  try {
    failures = checkBank(config.repoRoot, config.skill);
  } catch (error) {
    throw new PreflightError(
      "scenario bank could not be checked: " + (error as Error).message,
    );
  }
  if (failures.length !== 0)
    throw new PreflightError(
      "scenario bank failed structural conformance: " +
        failures
          .map((failure) => failure.rule + ": " + failure.message)
          .join("; "),
    );

  try {
    validateOutput(config.outputDir);
  } catch (error) {
    throw new PreflightError((error as Error).message);
  }

  // Resolve every provider before the caller may create output: a missing
  // CLI must not leave a partially created packet or result tree. Native
  // capability failures are not lookup results and propagate unchanged.
  const runners: Selection[] = [];
  const lookup = providerResolver({
    env,
    platform: process.platform,
    cwd: process.cwd(),
  });
  const resolve = (name: string) => {
    try {
      return lookup(name);
    } catch (error) {
      if (error instanceof ClaudeBatchShimError)
        throw new PreflightError(error.message);
      if (!(error instanceof ExecutableLookupError)) throw error;
      throw new PreflightError(
        "find " + name + " executable: " + error.message,
      );
    }
  };
  for (const provider of config.providers) {
    runners.push({
      ...provider,
      executable: resolve(provider.name),
      ...(provider.graderProvider && {
        graderExecutable: resolve(provider.graderProvider),
      }),
    });
  }
  return { config, runners };
}

/** Requires an absent or empty directory that is not a symbolic link. */
export function validateOutput(output: string): void {
  let info;
  try {
    info = lstatSync(nodeFsPath(output));
  } catch (cause) {
    const error = fromNodeError(
      "lstat",
      output,
      cause as NodeJS.ErrnoException,
    );
    if (isNotExist(error)) return;
    throw new Error(`inspect cycle output: ${error.message}`, { cause: error });
  }
  if (info.isSymbolicLink())
    throw new Error(`cycle output must not be a symlink: ${output}`);
  if (!info.isDirectory())
    throw new Error(`cycle output is not a directory: ${output}`);
  let entries;
  try {
    entries = readdirSync(nodeFsPath(output));
  } catch (cause) {
    const error = fromNodeError("open", output, cause as NodeJS.ErrnoException);
    throw new Error(`read cycle output: ${error.message}`, { cause: error });
  }
  if (entries.length !== 0)
    throw new Error(`cycle output must be absent or empty: ${output}`);
}
