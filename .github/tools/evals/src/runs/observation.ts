import { readObservationEvidence, type Retained } from "../evidence/reader.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { validateObservationCard } from "../results/observation.ts";
import type { Scorecard } from "../results/scorecard.ts";
import type { Root } from "../storage/root.ts";
import { withStoredRoot } from "./artifacts.ts";
import { MaxEvidenceBytes, type Reader } from "./reader.ts";

/** The reader hooks stored observation evidence consumes. */
export type ObservationHooks = Pick<Reader, "validAsset" | "extractOutput">;

/**
 * The retained observation evidence of one directory, read once. It is `null`
 * for a card that was never observed.
 */
export interface ObservationCapture {
  retained: Retained | null;
}

/**
 * Reads the retained observation evidence the card's binding names. A card
 * without a binding captures nothing when the directory holds no case file and
 * is refused when it does.
 */
export async function captureStoredObservation(
  hooks: ObservationHooks,
  root: Root,
  card: Scorecard,
): Promise<ObservationCapture> {
  if (card.observation === null) {
    try {
      await root.stat("observation.case.json");
    } catch (cause) {
      // A directory without a case file was never observed.
      if (isNotExist(cause)) return { retained: null };
      throw cause;
    }
    throw new Error("observed run missing observation binding");
  }
  const retained = await readObservationEvidence(
    root,
    card.provider,
    card.observation,
    MaxEvidenceBytes,
    hooks.validAsset,
  );
  return { retained };
}

/** Re-proves a card against evidence already captured. Reads nothing. */
export function checkObservationCard(
  hooks: ObservationHooks,
  capture: ObservationCapture,
  card: Scorecard,
): void {
  const { retained } = capture;
  if (card.observation === null) {
    if (retained !== null)
      throw new Error("observed run missing observation binding");
    return;
  }
  if (retained === null)
    throw new Error("observation evidence was not captured for a bound card");
  validateObservationCard(card, retained.case, retained.transcript, (p, raw) =>
    hooks.extractOutput(p, raw),
  );
}

/**
 * Re-proves retained observation evidence without launching a provider. A
 * directory name is opened and closed here; a root passed in stays open.
 */
export async function validateStoredObservationRoot(
  hooks: ObservationHooks,
  root: Root | string,
  card: Scorecard,
): Promise<void> {
  await withStoredRoot(root, async (r) => {
    checkObservationCard(
      hooks,
      await captureStoredObservation(hooks, r, card),
      card,
    );
  });
}
