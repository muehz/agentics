import { padRight } from "../encoding/format.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { own } from "../encoding/record.ts";
import { bankAssertionSubScenarios } from "../packet/bank.ts";
import { join } from "../packet/slash-path.ts";
import { subScenarioCoverageCells } from "../results/aggregate.ts";
import { MaxNormalizedScorecardBytes } from "../results/kind.ts";
import type { Scorecard } from "../results/scorecard.ts";
import type { Root } from "../storage/root.ts";
import { readInputBounded } from "./reader.ts";

const subScenarioListHeader = "Sub-scenarios under this heading:";

const subScenarioLine = /^- (s\d+): /;

/**
 * Extracts the distinct ids from the contiguous list under the prompt's
 * `Sub-scenarios under this heading:` line, in first-listed order. The list
 * ends at the first line that is not `- s<N>: `. Lines are split on `\n` with
 * trailing `\r` removed, and only the first header line opens a block.
 *
 * Bytes are read one to one (Latin-1) rather than decoded as UTF-8: the header
 * and the id prefix are ASCII, so invalid or multi-byte sequences elsewhere on a
 * line can neither create nor hide a match, and a leading byte order mark stays
 * part of the first line instead of being stripped.
 */
export function subScenarioIds(prompt: Uint8Array | string): string[] {
  const text =
    typeof prompt === "string"
      ? prompt
      : Buffer.from(
          prompt.buffer,
          prompt.byteOffset,
          prompt.byteLength,
        ).toString("latin1");
  const ids: string[] = [];
  const seen = new Set<string>();
  let inBlock = false;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r+$/, "");
    if (!inBlock) {
      if (line === subScenarioListHeader) inBlock = true;
      continue;
    }
    const match = subScenarioLine.exec(line);
    if (match === null) break;
    const id = match[1]!;
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

const pinnedBankPrefix = "Pinned scenario bank: ";

/** A packet's listed sub-scenario ids and its bank-declared assertion ids. */
export interface PacketSubScenarios {
  ids: string[];
  /** Assertion id to the sub-scenario ids whose `Assertions:` list declares it. */
  declared: Map<string, string[]>;
}

/**
 * Turns a captured prompt and its packet's bank into the coverage inputs: the
 * prompt's sub-scenario ids and the bank's assertion-id map for `scenario`.
 * The bank is the one the prompt's first `Pinned scenario bank:` line names,
 * read through `readPacketFile` relative to the packet folder. A missing
 * prompt lists no ids; a bank that is unnamed, unreadable or declares nothing
 * leaves the map empty, so coverage counts id prefixes only. It never throws.
 */
export async function packetSubScenarios(
  scenario: string,
  prompt: Uint8Array | string | null,
  readPacketFile: (rel: string) => Promise<Uint8Array | string | null>,
): Promise<PacketSubScenarios> {
  const declared = new Map<string, string[]>();
  if (prompt === null) return { ids: [], declared };
  const ids = subScenarioIds(prompt);
  if (ids.length === 0) return { ids, declared };
  const text = typeof prompt === "string" ? prompt : decodeByteString(prompt);
  let bankPath = "";
  for (const raw of text.split("\n")) {
    if (!raw.startsWith(pinnedBankPrefix)) continue;
    bankPath = raw.slice(pinnedBankPrefix.length).replace(/\r+$/, "");
    break;
  }
  if (bankPath === "") return { ids, declared };
  try {
    const bank = await readPacketFile(bankPath);
    if (bank === null) return { ids, declared };
    return {
      ids,
      declared: bankAssertionSubScenarios(
        typeof bank === "string" ? encodeByteString(bank) : bank,
        scenario,
      ),
    };
  } catch {
    return { ids, declared };
  }
}

/** Reads a file relative to a scenario's packet folder, or null when it is absent. */
export type PacketRead = (
  scenario: string,
  rel: string,
) => Promise<Uint8Array | string | null>;

/**
 * Assembles each provider's coverage cell from the scenarios' captured prompts
 * and the banks they pin. `readPrompt` returns a scenario's prompt, or null when
 * none is retained; a rejection counts as no prompt, so that scenario has no
 * ids and no cell and its bank is not read. `readPacketFile` reads the pinned
 * bank; without it, or when it returns null or rejects, coverage counts id
 * prefixes only. Providers keep the caller's order, a provider with no cell is
 * omitted, and the result is that of `subScenarioCoverageCells`: null when no
 * provider has a cell, and `{}` when the only providers with cells are named
 * `__proto__`, whose row is dropped as it always was. Nothing rejects.
 */
export async function subScenarioCoverageFrom(
  scenarios: readonly string[],
  providers: readonly string[],
  cards: Record<string, Record<string, Scorecard | null>>,
  readPrompt: (scenario: string) => Promise<Uint8Array | string | null>,
  readPacketFile?: PacketRead,
): Promise<Record<string, string> | null> {
  // A null prototype keeps a scenario named like an Object member an ordinary key.
  const idsByScenario: Record<string, readonly string[]> = Object.create(null);
  const declaredByScenario: Record<
    string,
    ReadonlyMap<string, readonly string[]>
  > = Object.create(null);
  for (const scenario of scenarios) {
    let prompt: Uint8Array | string | null;
    try {
      prompt = await readPrompt(scenario);
    } catch {
      prompt = null;
    }
    const packet = await packetSubScenarios(scenario, prompt, async (rel) =>
      readPacketFile === undefined ? null : readPacketFile(scenario, rel),
    );
    idsByScenario[scenario] = packet.ids;
    declaredByScenario[scenario] = packet.declared;
  }
  return subScenarioCoverageCells(
    idsByScenario,
    scenarios,
    providers,
    cards,
    declaredByScenario,
  );
}

/** The two bounded reads of one scenario's retained packet under a root. */
interface RootReaders {
  prompt: () => Promise<Uint8Array | null>;
  bank: (rel: string) => Promise<Uint8Array>;
}

// The packet folder is cleaned once, so a scenario name is bounded by the root
// rather than by the packets folder; a pinned bank path is appended as given, so
// the bounded reader refuses one that would leave the packet folder.
function rootReaders(
  root: Root,
  configurationRoot: string,
  scenario: string,
): RootReaders {
  const packet = join(configurationRoot, "packets", scenario);
  return {
    prompt: async () => {
      try {
        return await readInputBounded(
          root,
          join(packet, "prompt.md"),
          MaxNormalizedScorecardBytes,
        );
      } catch {
        return null;
      }
    },
    bank: (rel) =>
      readInputBounded(root, `${packet}/${rel}`, MaxNormalizedScorecardBytes),
  };
}

/**
 * Reads one scenario's retained prompt and pinned bank under
 * `configurationRoot`, each bounded to `MaxNormalizedScorecardBytes`, and
 * returns its coverage inputs. A null root, or a prompt that is absent or
 * unreadable, gives no ids and an empty map; it never rejects. The root is the
 * caller's: this neither opens nor closes it.
 */
export async function readPacketSubScenarios(
  root: Root | null,
  configurationRoot: string,
  scenario: string,
): Promise<PacketSubScenarios> {
  if (root === null)
    return packetSubScenarios(scenario, null, async () => null);
  const readers = rootReaders(root, configurationRoot, scenario);
  return packetSubScenarios(scenario, await readers.prompt(), readers.bank);
}

/** What `retainedSubScenarioCoverage` reads and assembles, under one root. */
export interface CoverageRequest {
  root: Root | null;
  configurationRoot: string;
  scenarios: readonly string[];
  providers: readonly string[];
  cards: Record<string, Record<string, Scorecard | null>>;
}

/**
 * Builds each provider's coverage cell from the retained packets under
 * `request.root`, through `subScenarioCoverageFrom` with readers over the same
 * bounded reads as `readPacketSubScenarios`. A null root gives null. Opening
 * and closing the root, and choosing the scenarios and where the block is
 * written, stay with the caller. Nothing rejects.
 */
export async function retainedSubScenarioCoverage(
  request: CoverageRequest,
): Promise<Record<string, string> | null> {
  const { root, configurationRoot, scenarios, providers, cards } = request;
  if (root === null) return null;
  return subScenarioCoverageFrom(
    scenarios,
    providers,
    cards,
    (scenario) => rootReaders(root, configurationRoot, scenario).prompt(),
    (scenario, rel) => rootReaders(root, configurationRoot, scenario).bank(rel),
  );
}

/**
 * Formats coverage cells as the block the verbs print: a blank line, the
 * heading, then one row per listed provider that has a cell, in the order of
 * `providers`, with the name padded to 26 code points. It is the empty string
 * when no listed provider has a cell.
 */
export function formatSubScenarioCoverage(
  cells: Record<string, string> | null,
  providers: readonly string[],
): string {
  if (cells === null) return "";
  const rows: string[] = [];
  for (const provider of providers) {
    const cell = own(cells, provider);
    if (cell !== undefined) rows.push(`${padRight(provider, 26)} ${cell}\n`);
  }
  return rows.length === 0 ? "" : `\nsub-scenario coverage\n${rows.join("")}`;
}
