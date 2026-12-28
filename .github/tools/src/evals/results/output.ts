import type { AssertionTier } from "../bank/structure.ts";
import { sortBytes } from "../encoding/text.ts";
import {
  checkCardInventory,
  withInventoryText,
  withInventoryTiers,
} from "./inventory.ts";
import type { AssetKind } from "./kind.ts";
import { parseScorecardForAsset } from "./provider-output.ts";
import type { Scorecard } from "./scorecard.ts";

const unreadableEvidencePattern =
  /\b(?:(?:cannot|can't|could not|couldn't|unable to)\s+(?:be\s+)?(?:read|access|open|load|inspect)|(?:are|were|is)\s+not\s+(?:readable|accessible|available)|(?:unreadable|unavailable))\b/i;

function checkDuplicateAssertionIds(card: Pick<Scorecard, "assertions">): void {
  const counts = new Map<string, number>();
  for (const { id } of card.assertions) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const repeated = sortBytes(
    [...counts.keys()].filter((id) => counts.get(id)! > 1),
  ).map((id) => `${id} x${counts.get(id)}`);
  if (repeated.length > 0)
    throw new Error(
      `scorecard assertion ids contain duplicates: repeated [${repeated.join(", ")}]`,
    );
}

function checkUnreadableAllZero(card: Scorecard): void {
  const values = Object.values(card.scores);
  if (values.length === 0 || !values.every((score) => score === 0)) return;
  if (
    unreadableEvidencePattern.test(card.evidence) ||
    unreadableEvidencePattern.test(card.highestRisk) ||
    card.assertions.some((a) => unreadableEvidencePattern.test(a.evidence))
  ) {
    throw new Error(
      "invalid scorecard: grader reported unreadable evidence with all-zero scores",
    );
  }
}

/**
 * Identifies whether a normalized evaluator response violates the card
 * contract or the assertion inventory contract. The message is the cause's.
 */
export class OutputError extends Error {
  readonly inventory: boolean;
  readonly unreadableEvidence: boolean;

  constructor(inventory: boolean, cause: Error, unreadableEvidence = false) {
    super(cause.message, { cause });
    this.name = "OutputError";
    this.inventory = inventory;
    this.unreadableEvidence = unreadableEvidence;
  }
}

/**
 * Validates final response bytes once and strips evaluator-authored transport
 * measurements. A null inventory checks only for duplicate assertion ids; an
 * empty one enforces zero assertions.
 */
export function parseOutput(
  provider: string,
  model: string,
  configuration: string,
  kindForAsset: (asset: string) => AssetKind,
  out: Uint8Array,
  inventory: ReadonlyMap<string, string> | null,
  assertionTiers: ReadonlyMap<string, AssertionTier> | null = null,
  deliveryVersion?: 1,
): Scorecard {
  let card: Scorecard;
  try {
    // Only the publishing engine can select this format. A grader cannot
    // opt into legacy flag normalization by changing its response.
    card = parseScorecardForAsset(
      provider,
      model,
      kindForAsset,
      out,
      deliveryVersion,
    );
  } catch (cause) {
    throw new OutputError(
      false,
      new Error(`invalid scorecard: ${(cause as Error).message}`, { cause }),
    );
  }
  try {
    checkUnreadableAllZero(card);
  } catch (cause) {
    throw new OutputError(false, cause as Error, true);
  }
  if (inventory !== null) {
    try {
      checkCardInventory(card, inventory);
    } catch (cause) {
      throw new OutputError(true, cause as Error);
    }
    card = {
      ...card,
      assertions: withInventoryTiers(
        withInventoryText(card.assertions, inventory),
        assertionTiers,
      ),
    };
  } else {
    try {
      checkDuplicateAssertionIds(card);
    } catch (cause) {
      throw new OutputError(true, cause as Error);
    }
    card = {
      ...card,
      assertions: withInventoryTiers(card.assertions, assertionTiers),
    };
  }
  return {
    ...card,
    configuration: configuration === "" ? "with_skill" : configuration,
    tokens: null,
    durationMs: null,
    observation: null,
    artifacts: [],
  };
}
