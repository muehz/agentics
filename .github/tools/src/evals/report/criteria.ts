/** Reviewed public obligations for the skill evaluation campaign. */
const disputes = new Set([
  "#165/EX-R4",
  "#165/GT-H6b",
  "#165/DC-H6b",
  "#165/SP-E8b",
  "#165/RV-E16a",
  "#185/RV-E21",
  "#185/EX-A5b",
  "#185/DC-H2b",
  "#185/EX-E8a",
  "#185/EX-R9b",
  "#185/F14-R01b",
  "#185/GT-E11b",
  "#203/TR-A1d",
  "#203/HC-A4b",
]);

// These conclusions require the complete cycle and attribution joins. A
// standalone observation of either claim cannot discharge it.
const pending = new Set([
  "#193/cycle-evidence",
  "#155/separate-change-attribution",
]);

/**
 * Fixed independently of campaign.json, inventory.json and registry stamps.
 * Each identifier names one condition, even when several share a test or pilot.
 */
export const requiredCriteria: readonly string[] = Object.freeze(
  [
    ...pending,
    ...disputes,
    "#193/valid-grades",
    "#193/answer-key-separation",
    "#193/unframed-sessions",
    "#193/workspace-actions",
    "#155/grade-valid-groups",
    "#155/name-invalid-assertions",
    "#155/explicit-subject-material",
    "#155/grade-observed-actions",
    "#155/grading-measurement",
    "#155/subject-measurement",
    "#155/session-measurement",
    "#155/workspace-measurement",
    "#156/invalid-reasons",
    "#156/valid-siblings",
    "#156/invalid-not-passed",
    "#156/invalid-not-failed",
    "#156/block-stamp",
    "#156/block-keep",
    "#156/chunk-siblings",
    "#156/exclude-grading-sections",
    "#156/exclude-category",
    "#156/served-input-audit",
    "#156/without-skill-audit",
    "#157/declared-inputs",
    "#157/separate-keys",
    "#157/retire-extraction",
    "#157/migration-script",
    "#157/served-equivalence",
    "#157/introductory-disclosures",
    "#157/stage-named-files",
    "#157/reject-missing-files",
    "#157/blind-migration",
    "#157/blind-validation",
    "#157/rendered-preview",
    "#157/served-diff",
    "#157/repair-challenge",
    "#157/repair-diagnose",
    "#157/repair-deepen",
    "#158/session-isolation",
    "#158/turn-continuity",
    "#158/exclude-category",
    "#158/exclude-titles",
    "#158/exclude-assertion-ids",
    "#158/exclude-evaluator-instructions",
    "#158/grader-directed-endings",
    "#158/DOCS-ADV4b",
    "#158/EX-H12b",
    "#158/RV-E12b",
    "#158/cost",
    "#158/wall-clock",
    "#158/baseline-cutover",
    "#158/incomparable-history",
    "#159/diagnose-nine-cases",
    "#159/old-runner-repeats",
    "#159/workspace-repeats",
    "#159/valid-yield",
    "#159/control-separation",
    "#159/repeat-agreement",
    "#159/time",
    "#159/tokens",
    "#159/model-limits",
    "#159/host-limits",
    "#159/fixture-decision",
    "#159/check-decision",
    "#159/graded-action-coverage",
    "#159/deterministic-effects",
    "#163/staging-cause",
    "#163/windows-forge-happy",
    "#163/identical-artifacts",
    "#163/conflicting-artifacts",
    "#164/served-quote",
    "#164/reject-nonmatch",
    "#164/uncheckable-policy",
    "#164/uncheckable-noninvalidating",
    "#164/report-rejected",
    "#164/report-uncheckable",
    "#168/stacked-valid",
    "#168/stacked-invalid",
    "#168/single-valid",
    "#168/single-invalid",
    "#168/stacked-ancestry",
    "#168/single-ancestry",
    "#168/chained-merge",
    "#168/unrelated-base",
    "#168/unreadable-base",
    "#173/remaining-23-banks",
    "#173/disclosures",
    "#173/packed-cases",
    "#173/missing-turns",
    "#173/late-facts",
    "#173/exceptions",
    "#206/zealot",
    "#206/gate",
    "#206/execute",
    "#206/all-development-banks",
    "#206/shell-access",
    "#206/repository-access",
    "#206/reply-facts",
    "#206/observed-actions",
    "#206/exceptions",
    ...[165, 185, 203].flatMap((issue) => [
      `#${issue}/separate-pull-requests`,
      `#${issue}/blind-skill-changes`,
      `#${issue}/preserved-assertions`,
    ]),
    ...[173, 206].flatMap((issue) => [
      `#${issue}/preserved-assertions`,
      `#${issue}/paired-subject-commit`,
      `#${issue}/version-bump`,
      `#${issue}/changed-cases`,
      `#${issue}/scenario-runs`,
    ]),
  ].sort(),
);

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positive(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function nonblank(value: unknown) {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * A decision alone cannot demonstrate a closed regression. For a dispute
 * the auditor pins the entire private observation, including
 * the issue comment, rationale and matching change or no-change finding.
 * Approval attests to that specific decision on the same issue. The earlier
 * bank approvals on #165 were recorded after merge. #185 and #203 require
 * pre-merge approval. None of these fields belong in the public projection.
 */
export function hasCriterionProof(
  actual: Record<string, unknown> & {
    criterion: string;
    sourceRevision: string;
  },
  pinned: boolean,
): boolean {
  const { criterion, sourceRevision, kind, observation } = actual;
  if (
    kind === "decision" &&
    /^#(156|163|164|168)\//.test(criterion) &&
    requiredCriteria.includes(criterion)
  )
    return false;
  if (!disputes.has(criterion)) return true;
  if (
    !pinned ||
    actual.case !== undefined ||
    kind !== "decision" ||
    actual.classification !== "resolved" ||
    !object(observation)
  )
    return false;
  const { issue, assertionId, commentId, reason, value, support, approval } =
    observation;
  if (
    !positive(issue) ||
    typeof assertionId !== "string" ||
    criterion !== `#${issue}/${assertionId}` ||
    !positive(commentId) ||
    !nonblank(reason) ||
    !object(support) ||
    support.criterion !== criterion ||
    support.decision !== value ||
    support.sourceRevision !== sourceRevision
  )
    return false;
  if (value === "no-change") return nonblank(support.finding);
  if (!positive(support.pullRequest)) return false;
  if (value === "skill") return true;
  return (
    value === "bank" &&
    object(approval) &&
    approval.issue === issue &&
    approval.assertionId === assertionId &&
    approval.decisionCommentId === commentId &&
    positive(approval.commentId) &&
    approval.role === "maintainer" &&
    approval.approved === true &&
    (issue === 165 || approval.beforeMerge === true)
  );
}

/**
 * Only active checks count. The #185 execute decisions each cover two
 * changes. Neither the skill nor the approved bank change can stand alone.
 */
export function coversCriterion(
  criterion: string,
  outcomes: readonly (string | undefined)[],
) {
  if (pending.has(criterion)) return false;
  if (!disputes.has(criterion)) return true;
  if (criterion === "#185/EX-E8a" || criterion === "#185/EX-R9b")
    return (
      outcomes.length === 2 &&
      outcomes.includes("bank") &&
      outcomes.includes("skill")
    );
  return outcomes.length === 1;
}
