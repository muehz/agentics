import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { scenarioBankAssertions } from "../evidence/validate.ts";
import { fromNodeError, isNotExist } from "../platform/fs-error.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import type { PacketTarget } from "../packet/target.ts";
import { readRetainedStdout } from "../provider/response.ts";
import { AssetKind, MaxNormalizedScorecardBytes } from "../results/kind.ts";
import { parseStoredScorecardForAsset } from "../results/scorecard-parse.ts";
import { readOpenedFileBounded } from "../storage/read.ts";
import { defaultScenarios } from "./config.ts";

/**
 * Reads the captured bank using the artifact layout (`_eval/bank.md`) and,
 * when that is absent, the legacy repository-relative layout. Returns null
 * when the scenario has no Assertions section, which differs from an empty one.
 */
export async function packetBankInventory(
  packet: string,
  subject: PacketTarget,
  scenario: string,
): Promise<Map<string, string> | null> {
  let candidate = join(packet, "_eval", "bank.md");
  try {
    await lstat(nodeFsPath(candidate));
  } catch (cause) {
    const error = fromNodeError(
      "lstat",
      candidate,
      cause as NodeJS.ErrnoException,
    );
    if (!isNotExist(error)) throw error;
    candidate = join(packet, subject.bank);
  }
  // The retained-output reader opens with the same `open <path>: <cause>`
  // wrapping and 16 MiB limit as the bank reader.
  return bankInventory(await readRetainedStdout(candidate), scenario);
}

/** Preserves bank diagnostics around the evidence-owned assertion parser. */
export function bankInventory(
  bank: Uint8Array,
  scenario: string,
): Map<string, string> | null {
  try {
    return scenarioBankAssertions(bank, scenario, true);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`bank scenario ${scenario}: ${message}`, { cause });
  }
}

/**
 * Best-effort count after aggregation hits an I/O failure. It counts only
 * cards that parse for the asset and whose requested model matches the first
 * accepted card of the same provider; unreadable, oversized, malformed, or
 * missing cards stay absent, so every read and parse error is discarded.
 */
export async function cardCount(
  output: string,
  expectedAsset: string,
  providers: readonly string[],
  kindForAsset: (asset: string) => AssetKind,
  scenarios: readonly string[] = defaultScenarios,
): Promise<number> {
  let count = 0;
  const models = new Map<string, string>();
  for (const scenario of scenarios) {
    for (const provider of providers) {
      const path = join(output, scenario, provider + ".scorecard.json");
      let data: Buffer;
      try {
        // The Windows native reader supports only the 16 MiB bound, and no
        // error text survives here, so a plain handle is enough.
        data = await readOpenedFileBounded(
          await open(nodeFsPath(path), "r"),
          path,
          MaxNormalizedScorecardBytes,
        );
      } catch {
        continue;
      }
      let requestedModel: string;
      try {
        requestedModel = parseStoredScorecardForAsset(
          data,
          provider,
          scenario,
          expectedAsset,
          kindForAsset,
        ).requestedModel;
      } catch {
        continue;
      }
      const pinned = models.get(provider) ?? "";
      if (pinned === "" || pinned === requestedModel) {
        models.set(provider, requestedModel);
        count++;
      }
    }
  }
  return count;
}
