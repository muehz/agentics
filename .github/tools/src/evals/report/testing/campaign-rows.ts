// The campaign, origin and row fixtures that the coverage-index.ts tests share.
import { createHash } from "node:crypto";
import { marshalNormalizedScorecard } from "../../results/scorecard.ts";
import { testScorecard } from "../../results/testing.ts";

export const skills =
  "challenge decompose deepen diagnose docs execute explain forge gate gh git handoff hillclimb intent ops principles prototype recall review routing scaffold spec tdd threat-model triage zealot".split(
    " ",
  );
export const revision = "a".repeat(40);
export const criterion = "#193/recorded-grade";
export function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export const normalized = testScorecard({
  asset: "skills/forge/SKILL.md",
  configuration: "with_skill",
  provider: "claude",
  requestedModel: "subject",
  graderModel: "grader",
  scenario: "happy",
  assertions: [
    {
      id: "F-1",
      text: "Writes the file",
      passed: false,
      evidence: '"No file written"',
    },
  ],
});
export const card: {
  assertions: { id: string; text: string; passed: boolean; evidence: string }[];
} & Record<string, unknown> = JSON.parse(
  marshalNormalizedScorecard(normalized).toString("utf8"),
);
export const identity = {
  bankKind: "canonical",
  bankPath: ".github/evals/skills/forge.md",
  bankVersion: 7,
  inputDigest: "b".repeat(64),
  skill: "forge",
  scenario: "happy",
  caseId: "s1",
  turn: 2,
  assertionId: "F-1",
  configuration: "with_skill",
  lane: "claude",
  run: "run-1",
  attempt: "attempt-1",
  servedDigest: "c".repeat(64),
  prerequisite: "file-visible",
  scorecard: "first.scorecard.json",
  scorecardDigest: hash(card),
};
export function originFor(
  item: Partial<typeof identity>,
  sourceRevision = revision,
) {
  return {
    sourceRevision,
    case: item,
    receipt: { status: "confirmed", digest: item.servedDigest },
    prerequisite: { id: item.prerequisite, met: true },
  };
}
export const origin = originFor(identity);
export const expected = {
  origin: { path: "origin.json", digest: hash(origin) },
  criterion,
  ref: "first",
  sourceRevision: revision,
  check: "record-assertion",
  outcome: "fail",
  classification: "skill-failure",
  case: identity,
};
export const link = { criterion, ref: expected.ref, path: "proof.json" };
export const campaign = {
  version: 1,
  targetRevision: revision,
  skills,
  criteria: [criterion],
  mappings: [],
  runs: [identity.scorecard],
  corrections: [],
  evidence: [link],
};

export const testCheck = {
  criterion,
  ref: "recording-test",
  sourceRevision: revision,
  kind: "test",
  check: "records-failure.test.ts",
  outcome: "pass",
  classification: "regression",
};
export function regressionRow(criterion: string) {
  const check = criterion.slice(1).replace("/", "-");
  const fields = {
    ...testCheck,
    criterion,
    ref: "test-" + check,
    check: "check-" + check,
  };
  return { fields, observation: { test: fields.check, exitCode: 0 } };
}
