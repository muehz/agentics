import { message } from "../platform/error-message.ts";
import { isNotExist } from "../platform/fs-error.ts";
import {
  validateAssertionAdjudication,
  type AssertionAdjudication,
} from "../results/adjudication.ts";
import { MaxNormalizedScorecardBytes } from "../results/kind.ts";
import type { Scorecard } from "../results/scorecard.ts";
import {
  decodeSemanticReview,
  validateSemanticReviewContents,
  validateSemanticReviewSource,
  type SemanticReview,
} from "../results/semantic-review.ts";
import type { Root } from "../storage/root.ts";
import { withStoredRoot } from "./artifacts.ts";
import {
  captureStoredObservation,
  checkObservationCard,
  type ObservationCapture,
  type ObservationHooks,
} from "./observation.ts";
import { MaxEvidenceBytes, readInputBounded } from "./reader.ts";

const wrap = (prefix: string, cause: unknown) =>
  new Error(`${prefix}: ${(cause as Error).message}`, { cause });

/** Requires an accepted, independently retained review for observed cards. */
export async function validateSemanticReviewRoot(
  root: Root | string,
  cardBytes: Uint8Array,
  card: Scorecard,
): Promise<void> {
  if (card.observation === null) return;
  const capture = await withStoredRoot(root, (r) =>
    captureSemanticReview(r, cardBytes, card),
  );
  if (!capture.ok) throw capture.error;
  if (capture.review.decision !== "accepted")
    throw new Error(`semantic review ${capture.review.decision}`);
}

/**
 * Verifies a review receipt and its retained source bindings. `data` is the
 * exact receipt text, which an adjudication binds by digest.
 */
export async function loadSemanticReviewRoot(
  root: Root | string,
  cardBytes: Uint8Array,
  card: Scorecard,
): Promise<{ review: SemanticReview; data: Buffer }> {
  const capture = await withStoredRoot(root, (r) =>
    captureSemanticReview(r, cardBytes, card),
  );
  if (!capture.ok) throw capture.error;
  return { review: capture.review, data: capture.data };
}

export type ReviewCapture =
  | { ok: true; review: SemanticReview; data: Buffer }
  | { ok: false; error: Error };

/**
 * Reads a review receipt and the grader inputs it binds once, in order, and
 * returns the verified review with its exact receipt text or the first
 * failure as a value.
 */
export async function captureSemanticReview(
  root: Root,
  cardBytes: Uint8Array,
  card: Scorecard,
): Promise<ReviewCapture> {
  try {
    let data: Buffer;
    try {
      data = await readInputBounded(
        root,
        `${card.provider}.review.json`,
        MaxNormalizedScorecardBytes,
      );
    } catch (cause) {
      if (isNotExist(cause)) throw new Error("semantic review missing");
      throw wrap("semantic review read", cause);
    }
    const review = decodeSemanticReview(data, cardBytes);
    for (const [name, label] of [
      [`${card.provider}.prompt.txt`, "grader prompt"],
      [`${card.provider}.stdout`, "grader stdout"],
    ] as const) {
      let retained: Buffer;
      try {
        retained = await readInputBounded(root, name, MaxEvidenceBytes);
      } catch (cause) {
        throw wrap(`semantic review ${label}`, cause);
      }
      validateSemanticReviewSource(review, label, retained);
    }
    validateSemanticReviewContents(review, card);
    return { ok: true, review, data };
  } catch (error) {
    return { ok: false, error: error as Error };
  }
}

/**
 * What one card's review and adjudication say. A non-null `adjudication`
 * always comes with an empty `adjudicationDiagnostic`; the diagnostics are
 * message text and the caller keeps its own line format.
 */
export type CardReviewOutcome =
  | { accepted: true }
  | {
      accepted: false;
      diagnostic: string;
      adjudication: AssertionAdjudication | null;
      adjudicationDiagnostic: string;
    };

/**
 * Judges one card's review, and when the review excluded it, its adjudication
 * against that same review, from one review capture and the observation
 * capture handed in. A card without an observation binding is accepted
 * without a read. The adjudication file is read only for an excluded card.
 */
export async function assessCardReview(
  hooks: ObservationHooks,
  root: Root,
  cardBytes: Uint8Array,
  card: Scorecard,
  observation: ObservationCapture,
): Promise<CardReviewOutcome> {
  if (card.observation === null) return { accepted: true };
  const review = await captureSemanticReview(root, cardBytes, card);
  if (review.ok && review.review.decision === "accepted")
    return { accepted: true };
  const diagnostic = review.ok
    ? `semantic review ${review.review.decision}`
    : message(review.error);
  let adjudication: AssertionAdjudication | null = null;
  let adjudicationDiagnostic = "";
  try {
    let data: Buffer;
    try {
      data = await readInputBounded(
        root,
        `${card.provider}.adjudication.json`,
        MaxNormalizedScorecardBytes,
      );
    } catch (cause) {
      if (isNotExist(cause))
        return {
          accepted: false,
          diagnostic,
          adjudication,
          adjudicationDiagnostic,
        };
      throw wrap("assertion adjudication read", cause);
    }
    checkOriginalEvidence(hooks, observation, card);
    adjudication = judgeAdjudication(
      hooks,
      data,
      cardBytes,
      card,
      observation,
      review,
    );
  } catch (cause) {
    adjudicationDiagnostic = message(cause);
  }
  return { accepted: false, diagnostic, adjudication, adjudicationDiagnostic };
}

function checkOriginalEvidence(
  hooks: ObservationHooks,
  observation: ObservationCapture,
  card: Scorecard,
): void {
  try {
    checkObservationCard(hooks, observation, card);
  } catch (cause) {
    throw wrap("assertion adjudication original evidence", cause);
  }
}

/**
 * Verifies an adjudication against the review that excluded the card and the
 * corrected assertions against the capture the original card was checked
 * with. Captures are inputs: a failed review capture is reported here.
 */
function judgeAdjudication(
  hooks: ObservationHooks,
  data: Uint8Array,
  cardBytes: Uint8Array,
  card: Scorecard,
  observation: ObservationCapture,
  review: ReviewCapture,
): AssertionAdjudication {
  if (!review.ok)
    throw wrap("assertion adjudication source review", review.error);
  if (review.review.decision !== "rejected")
    throw new Error(
      "assertion adjudication requires explicitly rejected source review",
    );
  const { adjudication, corrected } = validateAssertionAdjudication(
    data,
    cardBytes,
    review.data,
    card,
    review.review,
  );
  try {
    checkObservationCard(hooks, observation, corrected);
  } catch (cause) {
    throw wrap("assertion adjudication corrected evidence", cause);
  }
  return adjudication;
}

/**
 * Verifies corrected assertions against the original evidence and the
 * rejected review. A directory without an adjudication file yields null.
 */
export async function loadAssertionAdjudicationRoot(
  hooks: ObservationHooks,
  root: Root | string,
  cardBytes: Uint8Array,
  card: Scorecard | null,
): Promise<AssertionAdjudication | null> {
  if (card === null)
    throw new Error("assertion adjudication original card missing");
  return withStoredRoot(root, async (r) => {
    let data: Buffer;
    try {
      data = await readInputBounded(
        r,
        `${card.provider}.adjudication.json`,
        MaxNormalizedScorecardBytes,
      );
    } catch (cause) {
      if (isNotExist(cause)) return null;
      throw wrap("assertion adjudication read", cause);
    }
    if (card.observation === null)
      throw new Error("assertion adjudication requires observed original card");
    let observation: ObservationCapture;
    try {
      observation = await captureStoredObservation(hooks, r, card);
    } catch (cause) {
      throw wrap("assertion adjudication original evidence", cause);
    }
    checkOriginalEvidence(hooks, observation, card);
    const review = await captureSemanticReview(r, cardBytes, card);
    return judgeAdjudication(hooks, data, cardBytes, card, observation, review);
  });
}
