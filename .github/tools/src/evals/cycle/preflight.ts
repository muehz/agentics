import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { caseSessions, requireSubjectText } from "../bank/sessions.ts";
import { servedScenarioTurns } from "../bank/served.ts";
import { parseSubjectInput, subjectInputPath } from "../bank/subject-input.ts";
import {
  describeUnsuppliedRead,
  unsuppliedReads,
} from "../bank/unsupplied-reads.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { simpleFoldKey, trimSpace } from "../encoding/text.ts";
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
import { bankWorkspaceDeclaration } from "../workspace/schema.ts";
import { checkArtifactGuidance } from "./artifacts.ts";
import {
  cycleScenarios,
  defaultScenarios,
  packetDir,
  subject,
  type ArtifactScenario,
  type Config,
  type ConfigurationRecord,
  type DigestSnapshot,
  type Provider,
} from "./config.ts";

/** Reports a source selection or export refusal; the message is the whole refusal. */
export class PreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreflightError";
  }
}

/** Identifies a resolved provider executable. */
interface Selection extends Provider {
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

// A path component has one spelling and one role on every supported host.
// Exact duplicate files still need a separate byte comparison.
function checkInputPaths(paths: readonly string[]): void {
  const seen = new Map<
    string,
    { name: string; part: string; directory: boolean }
  >();
  for (const name of paths) {
    const parts = name.split("/");
    let key = "";
    for (const [index, part] of parts.entries()) {
      key += "/" + simpleFoldKey(part);
      const directory = index < parts.length - 1;
      const prior = seen.get(key);
      if (prior && (prior.part !== part || prior.directory !== directory))
        throw new PreflightError(
          `input path ${name} conflicts with ${prior.name}`,
        );
      if (!prior) seen.set(key, { name, part, directory });
    }
  }
}

/**
 * All configurations share the bank and subject input. Check the selected
 * cases before any lane starts, then compare each packet's own guidance.
 */
export async function preflightSubjectFiles(
  config: Config,
  configurations: readonly ConfigurationRecord[],
  snapshot: DigestSnapshot,
  artifacts: ReadonlyMap<string, ArtifactScenario>,
): Promise<void> {
  const { bank } = subject(config);
  const bytes = snapshot.files.get(bank)!;
  const text = decodeByteString(bytes);
  const declared = snapshot.files.get(subjectInputPath(bank));
  const input = declared && parseSubjectInput(decodeByteString(declared));
  for (const scenario of cycleScenarios(config)) {
    const inputs = artifacts.get(scenario)?.inputs;
    const sources = [...(inputs?.keys() ?? [])];
    if (input) {
      const parsed = servedScenarioTurns(text, scenario, input);
      const sessions = parsed ? caseSessions(parsed) : [];
      requireSubjectText(scenario, sessions);
      if (bankWorkspaceDeclaration(bytes, scenario)) {
        if (sessions.some((session) => session.files !== undefined))
          throw new PreflightError(
            `${scenario}: %% file is not supported in a Workspace: scenario; put the file in the workspace fixture`,
          );
        continue;
      }
      const missing = unsuppliedReads(text, scenario, input, new Set(sources));
      if (missing.length)
        throw new PreflightError(
          missing
            .map((read) => describeUnsuppliedRead(scenario, read))
            .join("\n"),
        );
      for (const session of sessions) {
        if (!session.files) continue;
        checkInputPaths([
          ...sources,
          ...session.files.flatMap((files) => [...files.keys()]),
        ]);
        if (!inputs) continue;
        for (const files of session.files)
          for (const [name, content] of files) {
            if (
              simpleFoldKey(name.split("/", 1)[0]!) === simpleFoldKey("outputs")
            )
              throw new PreflightError(
                `${scenario}: artifact outputs must be absent from supplied files: ${name}`,
              );
            const fixture = inputs.get(name);
            if (
              fixture &&
              Buffer.compare(fixture, encodeByteString(content)) !== 0
            )
              throw new PreflightError(
                `${scenario}: artifact source ${name} conflicts with a supplied file`,
              );
          }
      }
    }
    if (!inputs) continue;
    for (const configuration of configurations) {
      const paths =
        configuration.legacyInputs?.get(scenario) ??
        configuration.packets?.get(scenario)?.files ??
        [];
      checkInputPaths([
        ...sources,
        ...paths.filter((name) => name.startsWith("skills/")),
      ]);
      const output = join(config.outputDir, configuration.root);
      await checkArtifactGuidance(packetDir(output, scenario), inputs);
    }
  }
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
