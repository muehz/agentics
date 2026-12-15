import { message } from "../platform/error-message.ts";
import { compareBytes, quoteDiagnostic, sortBytes } from "../encoding/text.ts";
import { MaxNormalizedScorecardBytes } from "../results/kind.ts";
import { parseStoredScorecardForAsset } from "../results/scorecard-parse.ts";
import {
  readInputBounded,
  validateAggregateSelection,
  type Reader,
} from "../runs/reader.ts";
import type { Root } from "../storage/root.ts";

/** Bounds the directory entries one discovery reads across the whole run root. */
export const discoveryLimit = 4096;

const cardSuffix = ".scorecard.json";

/** The scenarios, providers and refusals one discovery found. */
export interface DiscoveredCards {
  scenarios: string[];
  providers: string[];
  diagnostics: string[];
}

/**
 * Infers the scenario and provider names of a run without a manifest from the
 * `<scenario>/<provider>.scorecard.json` files under `root`. A name the caller
 * selected explicitly must match; otherwise every name counts. A card that
 * cannot be read or parsed adds a `<path>: <cause>` diagnostic but still
 * contributes its names, so the report can show it as missing evidence instead
 * of dropping it. Scenario directories that are links or have unsafe names add
 * a diagnostic and contribute nothing.
 *
 * Both name lists come back sorted bytewise and without duplicates. Entries
 * are visited in bytewise name order, so the diagnostics are deterministic.
 * The whole discovery may list at most `discoveryLimit` entries; a larger
 * root, or a scenario directory that crosses the limit, adds the
 * `discovery exceeds 4096 entries` refusal. Each listing asks the root for at
 * most one entry past the remaining budget, so a directory that crosses the
 * limit is refused after reading that many entries, not after listing all of
 * them.
 */
export async function discoverReportCards(
  reader: Pick<Reader, "kindForAsset">,
  root: Root,
  scenarios: readonly string[],
  providers: readonly string[],
  explicitScenarios: boolean,
  explicitProviders: boolean,
): Promise<DiscoveredCards> {
  const diagnostics: string[] = [];
  const foundScenarios = new Set<string>();
  const foundProviders = new Set<string>();
  const selected = (
    name: string,
    names: readonly string[],
    explicit: boolean,
  ) => !explicit || names.includes(name);
  let budget = discoveryLimit;
  const readDir = async (rel: string) => {
    // One entry past the remaining budget is enough to refuse, so the listing
    // stops after that entry.
    const entries = await root.readDir(rel, { limit: budget + 1 });
    if (entries.length > budget)
      throw new Error(`discovery exceeds ${discoveryLimit} entries`);
    budget -= entries.length;
    return [...entries].sort((a, b) => compareBytes(a.name, b.name));
  };
  // The root lists a link as a non-directory. A link that vanishes before it
  // is inspected is treated as the plain entry it would have become.
  const isLink = async (name: string) => {
    try {
      return (await root.lstat(name)).isSymbolicLink();
    } catch {
      return false;
    }
  };
  let entries;
  try {
    entries = await readDir(".");
  } catch (cause) {
    return { scenarios: [], providers: [], diagnostics: [message(cause)] };
  }
  for (const dir of entries) {
    const s = dir.name;
    if (!selected(s, scenarios, explicitScenarios)) continue;
    if (!dir.isDirectory) {
      if (await isLink(s))
        diagnostics.push(`unsafe discovery directory ${quoteDiagnostic(s)}`);
      continue;
    }
    try {
      validateAggregateSelection([s], null);
    } catch (cause) {
      diagnostics.push(message(cause));
      continue;
    }
    let files;
    try {
      files = await readDir(s);
    } catch (cause) {
      diagnostics.push(`${s}: ${message(cause)}`);
      continue;
    }
    for (const file of files) {
      if (!file.name.endsWith(cardSuffix)) continue;
      const p = file.name.slice(0, -cardSuffix.length);
      if (!selected(p, providers, explicitProviders)) continue;
      try {
        validateAggregateSelection([p], null);
      } catch (cause) {
        diagnostics.push(message(cause));
        continue;
      }
      foundScenarios.add(s);
      foundProviders.add(p);
      const rel = `${s}/${p}${cardSuffix}`;
      try {
        const data = await readInputBounded(
          root,
          rel,
          MaxNormalizedScorecardBytes,
        );
        parseStoredScorecardForAsset(data, p, s, "", (asset) =>
          reader.kindForAsset(asset),
        );
      } catch (cause) {
        diagnostics.push(`${rel}: ${message(cause)}`);
      }
    }
  }
  return {
    scenarios: sortBytes([...foundScenarios]),
    providers: sortBytes([...foundProviders]),
    diagnostics,
  };
}
