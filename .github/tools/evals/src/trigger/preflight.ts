import type { Config, Provider } from "../cycle/config.ts";
import { trimSpace } from "../encoding/text-fields.ts";
import { validateOutput } from "../cycle/preflight.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { quoteDiagnostic } from "../encoding/text.ts";
import { validateName } from "../packet/target.ts";
import { message } from "../platform/error-message.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { EVALS_SKILLS_DIR } from "../repo/eval-paths.ts";
import { openRoot, type Root } from "../storage/root.ts";
import {
  parseQueries,
  readFile,
  type Query,
  type QuerySet,
} from "./queries.ts";
import { readRoster, type RosterEntry } from "./roster.ts";

/** The validated inputs of one trigger operation. */
export interface Plan {
  config: Config;
  providers: Provider[];
  queries: QuerySet;
  roster: RosterEntry[];
}

export type FleetSplit = "development" | "holdout";

export interface FleetQuery extends Query {
  /** One-based position in the complete bank, before split selection. */
  position: number;
  shouldTrigger: boolean;
  split: FleetSplit;
}

export interface FleetBank {
  skill: string;
  version: bigint;
  queries: FleetQuery[];
}

export interface FleetPlan {
  config: Config;
  providers: Provider[];
  roster: RosterEntry[];
  split: FleetSplit;
  banks: FleetBank[];
  missingBanks: string[];
}

const providerNames: ReadonlySet<string> = new Set([
  "claude",
  "codex",
  "copilot",
  "agy",
]);

function validateConfig(config: Config): void {
  if (
    config.repoRoot === "" ||
    config.outputDir === "" ||
    config.timeout <= 0n ||
    config.providers.length === 0
  )
    throw new Error("trigger configuration is incomplete");
  validateOutput(config.outputDir);
}

function validateProviders(providers: Provider[]): void {
  const seen = new Set<string>();
  for (const selection of providers) {
    if (
      !providerNames.has(selection.name) ||
      trimSpace(selection.model) === "" ||
      seen.has(selection.name)
    )
      throw new Error("invalid trigger provider configuration");
    seen.add(selection.name);
  }
}

/**
 * Snapshots the inputs of a trigger operation without creating the output or
 * starting a provider. Rejections are plain errors carrying the text the
 * caller prints, in the order the checks run.
 */
export async function preflight(config: Config): Promise<Plan> {
  validateName(config.skill);
  validateConfig(config);
  const root = await openRoot(config.repoRoot);
  let queries: QuerySet;
  let roster: RosterEntry[];
  try {
    queries = parseQueries(
      await readFile(root, `${EVALS_SKILLS_DIR}/${config.skill}.trigger.json`),
    );
    roster = await readRoster(root);
  } finally {
    // A close failure cannot change what was already read.
    await root.close().catch(() => {});
  }
  if (!roster.some((skill) => skill.name === config.skill))
    throw new Error("target skill is absent from roster");
  validateProviders(config.providers);
  return { config, providers: config.providers, queries, roster };
}

// Match directory entries exactly even on a case-insensitive filesystem.
// Once an entry matches, any failure reading that bank must abort the run.
async function bankEntries(root: Root): Promise<Set<string>> {
  try {
    // Windows directory enumeration can report a regular file as missing.
    const info = await root.stat(EVALS_SKILLS_DIR).catch((cause: unknown) => {
      if (isNotExist(cause)) return undefined;
      throw cause;
    });
    if (!info) return new Set();
    if (!info.isDirectory()) throw new Error("not a directory");
    const entries = await root.readDir(EVALS_SKILLS_DIR);
    return new Set(entries.map((entry) => entry.name));
  } catch (cause) {
    throw new Error(`cannot read ${EVALS_SKILLS_DIR}: ${message(cause)}`, {
      cause,
    });
  }
}

async function readFleetBank(
  root: Root,
  skill: string,
  split: FleetSplit,
): Promise<FleetBank> {
  validateName(skill);
  const rel = `${EVALS_SKILLS_DIR}/${skill}.trigger.json`;
  const bytes = await readFile(root, rel);
  let set: QuerySet;
  try {
    set = parseQueries(bytes);
  } catch (cause) {
    throw new Error(`${rel}: ${message(cause)}`, { cause });
  }
  const queries: FleetQuery[] = [];
  for (const [index, query] of set.queries.entries()) {
    // parseQueries has validated both splits and every explicit boolean.
    if (query.split === split)
      queries.push({
        ...query,
        split,
        shouldTrigger: query.shouldTrigger!,
        position: index + 1,
      });
  }
  return { skill, version: set.version, queries };
}

/** Keep the full selectable roster but only the requested split of matched banks. */
export async function preflightFleet(
  config: Config,
  split: FleetSplit,
): Promise<FleetPlan> {
  validateConfig(config);
  validateProviders(config.providers);
  const root = await openRoot(config.repoRoot);
  try {
    const roster = await readRoster(root);
    const entries = await bankEntries(root);
    const banks: FleetBank[] = [];
    const missingBanks: string[] = [];
    for (const { name } of roster) {
      if (name === "NONE" || trimSpace(name) !== name)
        throw new Error(`ambiguous roster name ${quoteDiagnostic(name)}`);
      if (entries.has(`${name}.trigger.json`))
        banks.push(await readFleetBank(root, name, split));
      else missingBanks.push(name);
    }
    if (banks.length === 0)
      throw new Error(`no matching trigger banks in ${EVALS_SKILLS_DIR}`);
    return {
      config,
      providers: config.providers,
      roster,
      split,
      banks,
      missingBanks,
    };
  } finally {
    await root.close().catch(() => {});
  }
}

/**
 * Accepts exactly one roster skill name or NONE after trimming whitespace. The bytes are decoded without replacement so an
 * invalid byte cannot match a roster name containing U+FFFD.
 */
export function parseSelection(
  data: Uint8Array,
  roster: readonly RosterEntry[],
): string {
  const selection = trimSpace(decodeByteString(data));
  if (selection === "NONE" || roster.some((skill) => skill.name === selection))
    return selection;
  throw new Error("expected exactly one roster skill name or NONE");
}
