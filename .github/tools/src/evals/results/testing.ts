import { writeFile } from "node:fs/promises";
import {
  Criteria,
  marshalNormalizedScorecard,
  type Scorecard,
} from "./scorecard.ts";

/** Scores every criterion at the given grade. */
export function uniformScores(grade = 5): Record<string, number> {
  return Object.fromEntries(Criteria.map((name) => [name, grade]));
}

/**
 * Builds a card that passes validation: every score is 5, the evidence is the
 * JSON string "e", and no optional field is set. Overrides replace whole fields.
 */
export function testScorecard(overrides: Partial<Scorecard> = {}): Scorecard {
  const card: Scorecard = {
    artifacts: [],
    observation: null,
    assertions: [],
    claims: [],
    bankFeedback: null,
    durationMs: null,
    tokens: null,
    configuration: "",
    provider: "codex",
    requestedModel: "codex-model",
    reportedModel: "codex-model-reported",
    asset: "skills/x/SKILL.md",
    scenario: "happy",
    scores: uniformScores(),
    evidence: '"e"',
    highestRisk: "risk",
    topFix: "fix",
    recommendation: "revise-now",
    ...overrides,
  };
  if (
    card.observation === null &&
    Object.keys(card.scores).length > 0 &&
    !Object.hasOwn(overrides, "grading")
  ) {
    card.grading = {
      method: "separate-provider-v1",
      subject: {
        provider: card.provider,
        requested_model: card.requestedModel,
      },
      grader: {
        provider: card.provider,
        requested_model:
          card.graderModel !== undefined && card.graderModel !== ""
            ? card.graderModel
            : card.requestedModel,
      },
    };
  }
  return card;
}

/** Writes a card file with the normalized writer and returns the bytes written. */
export async function writeScorecardFile(
  file: string,
  card: Scorecard,
): Promise<Buffer> {
  const data = marshalNormalizedScorecard(card);
  await writeFile(file, data);
  return data;
}
