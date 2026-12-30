import { rejectDuplicateProperties } from "../encoding/json-read.ts";
import { digest } from "../evidence/validate.ts";
import { workspaceBankSource } from "../packet/workspace-bank.ts";
import { EVALS_SKILLS_DIR } from "../repo/eval-paths.ts";
import { message } from "../platform/error-message.ts";
import { isNotExist } from "../platform/fs-error.ts";
import {
  validateAssertionAdjudication,
  type AssertionAdjudication,
} from "../results/adjudication.ts";
import { MaxNormalizedScorecardBytes } from "../results/kind.ts";
import type { Scorecard } from "../results/scorecard.ts";
import type { CardValidity } from "../results/validity.ts";
import type { SessionAccess } from "../run/subject-session.ts";
import {
  assessRetainedValidity,
  companionInputs,
  noSubjectInput,
  type ValidityEvidence,
  type ValiditySource,
} from "./assessment.ts";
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

/** Private identity shared by all chunks of one subject lane. */
export interface DeliveryAttempt {
  run: string;
  attempt: string;
  lane: string;
}

/** The message UUID is scoped to this exact attempt, conversation and turn. */
export interface TurnBinding extends DeliveryAttempt {
  caseId: string;
  turn: number;
  servedDigest: string;
  messageId?: string;
}

/** File-reader logs and process success cannot establish message delivery. */
export interface TurnDelivery extends TurnBinding {
  receipt: { status: "unconfirmed" } | { status: "confirmed"; digest: string };
  stdoutDigest: string;
}

/** Retain the opening's runtime parameters and successful file additions
 * so review can reconstruct each turn without storing user text twice. */
export interface RecordedTurn extends TurnDelivery {
  opening?: {
    access: SessionAccess;
    reader: boolean;
    dispatch: boolean;
    chunk?: string;
    artifactSources?: { path: string; digest: string }[];
  };
  fixtures: { path: string; digest: string }[];
}

/** Facts a reviewer must pin independently before collecting campaign submissions.
 * The prerequisite comes from a separate check of this assertion on this attempt. */
export interface DeliveryPin {
  sourceRevision: string;
  /** Digest of the committed grade binding, which pins the pre-grade record. */
  deliveryDigest: string;
  bankDigest: string;
  case: DeliveryAttempt & {
    bankKind: "canonical" | "workspace";
    bankPath: string;
    bankVersion: number;
    /** `none` for a workspace bank, whose subject reads the bank itself. */
    inputDigest: string;
    skill: string;
    scenario: string;
    configuration: string;
    caseId: string;
    turn: number;
    servedDigest: string;
    assertionId: string;
    prerequisite: string;
    scorecard: string;
    scorecardDigest: string;
  };
  prerequisite?: { id: string; met: boolean };
}

/** Whether a case names its own kind of bank and that kind's subject input. */
function knownBank({
  bankKind,
  bankPath,
  inputDigest,
  skill,
}: DeliveryPin["case"]): boolean {
  if (bankKind === "canonical")
    return (
      bankPath === EVALS_SKILLS_DIR + "/" + skill + ".md" &&
      inputDigest !== noSubjectInput
    );
  return (
    bankKind === "workspace" &&
    /^[a-z][a-z-]*$/.test(skill) &&
    bankPath === workspaceBankSource(skill)
  );
}

/** Build a private campaign origin from a pinned lane record. Without a
 * matching receipt and independent prerequisite proof, leave the check open.
 * The root is the original lane directory. The campaign auditor also checks
 * the grade at its campaign-relative scorecard path against the same digest.
 * A workspace delivery also needs `packets`, the output root that holds its
 * packet, because only the pinned bank shows that the run was graded. */
export async function captureDeliveryOrigin(
  root: Root | string,
  pin: DeliveryPin,
  packets?: Pick<ValiditySource, "root" | "prefix">,
) {
  const { case: item, prerequisite, sourceRevision } = pin;
  if (
    !prerequisite ||
    prerequisite.met !== true ||
    prerequisite.id !== item.prerequisite ||
    !knownBank(item) ||
    !/^[a-z]+$/.test(item.lane) ||
    !/^attempt-[a-f0-9-]{36}$/.test(item.attempt) ||
    !Number.isSafeInteger(item.turn) ||
    item.turn < 1
  )
    return;
  const stem = item.lane + "." + item.attempt;
  const asset = "skills/" + item.skill + "/SKILL.md";
  const raw = await withStoredRoot(root, async (r) => {
    const bytes = await readInputBounded(
      r,
      stem + ".delivery-grade.json",
      MaxEvidenceBytes,
    );
    if (
      digest(bytes) !== pin.deliveryDigest ||
      rejectDuplicateProperties(bytes) !== null
    )
      return;
    const binding = JSON.parse(bytes.toString("utf8"));
    if (
      binding?.lane !== item.lane ||
      binding.attempt !== item.attempt ||
      binding.run !== item.run ||
      binding.scorecardDigest !== item.scorecardDigest ||
      !Array.isArray(binding.assertionIds) ||
      !binding.assertionIds.includes(item.assertionId)
    )
      return;
    const record = await readInputBounded(
      r,
      stem + ".delivery.json",
      MaxEvidenceBytes,
    );
    if (
      digest(record) !== binding.deliveryDigest ||
      rejectDuplicateProperties(record) !== null
    )
      return;
    const card = await readInputBounded(
      r,
      item.lane + ".scorecard.json",
      MaxNormalizedScorecardBytes,
    );
    if (digest(card) !== item.scorecardDigest) return;
    if (item.bankKind === "workspace") {
      const inputs =
        packets &&
        (await companionInputs(
          r,
          JSON.parse(record.toString("utf8")),
          packets,
          { provider: item.lane, scenario: item.scenario, asset },
        ));
      if (!inputs || digest(inputs.bank) !== pin.bankDigest) return;
    }
    return record;
  }).catch(() => undefined);
  if (!raw) return;
  const record = JSON.parse(raw.toString("utf8"));
  const assertions = record?.assertionsByCase?.[item.caseId];
  if (
    record?.kind !== "subject" ||
    record.bankDigest !== pin.bankDigest ||
    (record.inputDigest ?? noSubjectInput) !== item.inputDigest ||
    record.asset !== asset ||
    record.scenario !== item.scenario ||
    record.configuration !== item.configuration ||
    record.lane !== item.lane ||
    record.run !== item.run ||
    record.attempt !== item.attempt ||
    !Array.isArray(record.turns) ||
    !Array.isArray(assertions) ||
    !assertions.includes(item.assertionId)
  )
    return;
  const matching = record.turns.filter(
    (turn: TurnDelivery) =>
      turn?.caseId === item.caseId && turn.turn === item.turn,
  );
  if (matching.length !== 1) return;
  const [turn] = matching;
  if (
    turn.servedDigest !== item.servedDigest ||
    turn.receipt?.status !== "confirmed" ||
    turn.receipt.digest !== item.servedDigest
  )
    return;
  return {
    sourceRevision,
    case: item,
    gradeDigest: pin.deliveryDigest,
    receipt: turn.receipt,
    prerequisite,
  };
}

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
  | { accepted: true; validity?: CardValidity }
  | {
      accepted: false;
      diagnostic: string;
      adjudication: AssertionAdjudication | null;
      adjudicationDiagnostic: string;
    };

type ReviewInputs = [
  hooks: ObservationHooks,
  root: Root,
  cardBytes: Uint8Array,
  card: Scorecard,
  observation: ObservationCapture,
];
type ReviewSource = ValidityEvidence | ValiditySource;

/**
 * Judges one card's review, and when the review excluded it, its adjudication
 * against that same review, from one review capture and the observation
 * capture handed in. For model grades, optional delivery evidence supplies
 * a separate validity assessment without changing the review decision.
 */
export function assessCardReview(
  ...inputs: [...ReviewInputs, source: ReviewSource]
): Promise<
  | Extract<CardReviewOutcome, { accepted: false }>
  | { accepted: true; validity: CardValidity }
>;
export function assessCardReview(
  ...inputs: [...ReviewInputs, source?: ReviewSource]
): Promise<CardReviewOutcome>;
export async function assessCardReview(
  hooks: ObservationHooks,
  root: Root,
  cardBytes: Uint8Array,
  card: Scorecard,
  observation: ObservationCapture,
  source?: ReviewSource,
): Promise<CardReviewOutcome> {
  const accepted = async (): Promise<CardReviewOutcome> =>
    source
      ? {
          accepted: true,
          validity: await assessRetainedValidity(root, cardBytes, card, source),
        }
      : { accepted: true };
  if (card.observation === null) return accepted();
  const review = await captureSemanticReview(root, cardBytes, card);
  if (review.ok && review.review.decision === "accepted") return accepted();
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
