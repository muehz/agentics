import { digest } from "../evidence/validate.ts";
import { quoteDiagnostic, trimSpace } from "../encoding/text.ts";
import { citationEvidenceShape } from "./scorecard-parse.ts";
import type { Scorecard, ScorecardAssertion } from "./scorecard.ts";
import {
  decodeReceipt,
  type ReceiptStruct,
  type SemanticReview,
} from "./semantic-review.ts";

/** Records an attributed correction to one assertion. */
export interface AdjudicatedAssertion {
  id: string;
  passed: boolean | null;
  reason: string;
  /** Raw JSON text exactly as written. */
  evidence: string;
}

/** Binds attributed corrections to the original card and rejected source review. */
export interface AssertionAdjudication {
  version: number | bigint;
  scorecardSha256: string;
  graderPromptSha256: string;
  graderStdoutSha256: string;
  sourceReviewSha256: string;
  reviewer: string;
  reviewerKind: string;
  independent: boolean | null;
  summary: string;
  assertions: AdjudicatedAssertion[] | null;
}

const assertionStruct: ReceiptStruct = {
  type: "results.AdjudicatedAssertion",
  fields: [
    ["id", "id", "string"],
    ["passed", "passed", "bool"],
    ["reason", "reason", "string"],
    ["evidence", "evidence", "raw"],
  ],
};

const adjudicationStruct: ReceiptStruct = {
  type: "results.AssertionAdjudication",
  fields: [
    ["version", "version", "int"],
    ["scorecard_sha256", "scorecardSha256", "string"],
    ["grader_prompt_sha256", "graderPromptSha256", "string"],
    ["grader_stdout_sha256", "graderStdoutSha256", "string"],
    ["source_review_sha256", "sourceReviewSha256", "string"],
    ["reviewer", "reviewer", "string"],
    ["reviewer_kind", "reviewerKind", "string"],
    ["independent", "independent", "bool"],
    ["summary", "summary", "string"],
    ["assertions", "assertions", { list: assertionStruct }],
  ],
};

/**
 * Validates attribution and corrections. The returned corrected card is a copy
 * with only the named assertions replaced; callers validate retained evidence
 * for it.
 */
export function validateAssertionAdjudication(
  data: Uint8Array,
  cardBytes: Uint8Array,
  sourceBytes: Uint8Array,
  original: Scorecard,
  sourceReview: SemanticReview,
): { adjudication: AssertionAdjudication; corrected: Scorecard } {
  let adjudication: AssertionAdjudication;
  try {
    adjudication = decodeReceipt<AssertionAdjudication>(
      data,
      adjudicationStruct,
    );
  } catch (cause) {
    throw new Error(
      `assertion adjudication JSON: ${(cause as Error).message}`,
      {
        cause,
      },
    );
  }
  if (adjudication.version !== 1)
    throw new Error("assertion adjudication version must be 1");
  if (adjudication.scorecardSha256 !== digest(cardBytes))
    throw new Error("assertion adjudication scorecard digest mismatch");
  if (adjudication.graderPromptSha256 !== sourceReview.graderPromptSha256)
    throw new Error("assertion adjudication grader prompt digest mismatch");
  if (adjudication.graderStdoutSha256 !== sourceReview.graderStdoutSha256)
    throw new Error("assertion adjudication grader stdout digest mismatch");
  if (adjudication.sourceReviewSha256 !== digest(sourceBytes))
    throw new Error("assertion adjudication source review digest mismatch");
  if (
    trimSpace(adjudication.reviewer) === "" ||
    (adjudication.reviewerKind !== "human" &&
      adjudication.reviewerKind !== "model")
  )
    throw new Error("assertion adjudication reviewer attribution invalid");
  if (adjudication.independent !== true)
    throw new Error("assertion adjudication independent attestation required");
  if (trimSpace(adjudication.summary) === "")
    throw new Error("assertion adjudication summary required");
  const assertions = adjudication.assertions ?? [];
  if (assertions.length !== original.assertions.length)
    throw new Error("assertion adjudication assertion inventory mismatch");
  const expected = new Map<string, number>();
  const seen = new Set<string>();
  original.assertions.forEach((a, i) => expected.set(a.id, i));
  const corrected: Scorecard = {
    ...original,
    assertions: original.assertions.map((a): ScorecardAssertion => ({ ...a })),
  };
  for (const a of assertions) {
    const index = expected.get(a.id);
    if (index === undefined || seen.has(a.id))
      throw new Error(
        `assertion adjudication assertion ID invalid or duplicate: ${quoteDiagnostic(a.id)}`,
      );
    seen.add(a.id);
    if (
      a.passed === null ||
      trimSpace(a.reason) === "" ||
      citationEvidenceShape(a.evidence) !== null
    )
      throw new Error(
        `assertion adjudication assertion ${quoteDiagnostic(a.id)} requires passed, reason and evidence`,
      );
    corrected.assertions[index]!.passed = a.passed;
    corrected.assertions[index]!.evidence = a.evidence;
  }
  return { adjudication, corrected };
}
