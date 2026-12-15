import {
  marshalNormalizedScorecard,
  type Scorecard,
} from "../results/scorecard.ts";
import {
  publishNoReplace,
  publishNoReplaceWithReceipt,
  type PublicationReceipt,
} from "../storage/publication.ts";

/**
 * Writes a validated card to `path` in its retained byte format. The card is
 * serialized first, so an oversized card leaves nothing behind, and an
 * existing file at `path` is never replaced.
 */
export async function publishScorecard(
  path: string,
  card: Scorecard,
): Promise<void> {
  await publishNoReplace(path, marshalNormalizedScorecard(card), "scorecard");
}

/** Publishes a graded card and retains cleanup diagnostics after commit. */
export async function publishGradedScorecard(
  path: string,
  card: Scorecard,
): Promise<PublicationReceipt> {
  return publishNoReplaceWithReceipt(
    path,
    marshalNormalizedScorecard(card),
    "scorecard",
  );
}
