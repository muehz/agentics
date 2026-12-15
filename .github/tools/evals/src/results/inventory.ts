import type { AssertionTier } from "../bank/structure.ts";
import { sortBytes } from "../encoding/text.ts";
import type { Scorecard } from "./scorecard.ts";

/**
 * Requires exactly the bank's assertion ids. An id the bank does not declare is
 * unexpected. A declared id that appears more than once is repeated, with its
 * count; a card that pads itself with repeats then shows what it left out and
 * what it repeated instead of looking like it invented ids.
 */
export function checkCardInventory(
  card: Pick<Scorecard, "assertions">,
  inventory: ReadonlyMap<string, string>,
): void {
  const counts = new Map<string, number>();
  const unexpected = new Set<string>();
  for (const { id } of card.assertions) {
    if (!inventory.has(id)) unexpected.add(id);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const missingIds = [...inventory.keys()].filter((id) => !counts.has(id));
  const repeated = sortBytes(
    [...counts.keys()].filter((id) => inventory.has(id) && counts.get(id)! > 1),
  ).map((id) => `${id} x${counts.get(id)}`);
  if (missingIds.length === 0 && unexpected.size === 0 && repeated.length === 0)
    return;
  throw new Error(
    `scorecard assertion ids do not match the bank: missing [${sortBytes(missingIds).join(", ")}], unexpected [${sortBytes([...unexpected]).join(", ")}]${repeated.length === 0 ? "" : `, repeated [${repeated.join(", ")}]`}`,
  );
}

/**
 * Returns the assertions carrying the bank's text when their ids match the
 * inventory exactly (same count, every id known, none repeated). Otherwise
 * returns a shallow copy of the input. Never throws and never mutates.
 */
export function withInventoryText<A extends { id: string; text: string }>(
  assertions: readonly A[],
  inventory: ReadonlyMap<string, string>,
): A[] {
  if (assertions.length !== inventory.size) return [...assertions];
  const seen = new Set<string>();
  for (const { id } of assertions) {
    if (!inventory.has(id) || seen.has(id)) return [...assertions];
    seen.add(id);
  }
  return assertions.map((a) => ({ ...a, text: inventory.get(a.id) as string }));
}

/**
 * Stamps engine-owned bank assertion tiers onto validated assertions when
 * `tiers` is provided, or strips any grader-authored `tier` when `tiers` is
 * null (an untagged bank) so legacy scorecards stay byte-identical and graders
 * cannot alter assertion tiers. Never mutates its input.
 */
export function withInventoryTiers<
  A extends { id: string; tier?: AssertionTier },
>(
  assertions: readonly A[],
  tiers: ReadonlyMap<string, AssertionTier> | null,
): A[] {
  if (tiers === null) {
    return assertions.map((a) => {
      if (a.tier === undefined) return { ...a };
      const copy = { ...a };
      delete copy.tier;
      return copy;
    });
  }
  return assertions.map((a) => {
    const tier = tiers.get(a.id);
    return tier === undefined ? { ...a } : { ...a, tier };
  });
}
