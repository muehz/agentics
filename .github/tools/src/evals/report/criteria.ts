/** Reviewed public obligations for the skill evaluation campaign. */
import { isDeepStrictEqual } from "node:util";

interface DecisionSource {
  commentId: number;
  approvalCommentId?: number;
  bank?: number;
  skill?: number;
  unchanged?: true;
}

// The issue comments establish the decisions and scope of approval. The
// separate change records establish which PR implemented each part.
const issue165 = { commentId: 7796993642, approvalCommentId: 7851988083 };
const issue185 = { commentId: 7799219450, approvalCommentId: 7851988570 };
const recordedComments = new Set(
  [issue165, issue185].flatMap(({ commentId, approvalCommentId }) => [
    commentId,
    approvalCommentId,
  ]),
);
const disputes = new Map<string, DecisionSource | null>([
  ["#165/EX-R4", { ...issue165, bank: 181 }],
  ["#165/GT-H6b", { ...issue165, skill: 180 }],
  ["#165/DC-H6b", { ...issue165, bank: 181 }],
  ["#165/SP-E8b", { ...issue165, bank: 181 }],
  ["#165/RV-E16a", { ...issue165, bank: 181 }],
  ["#185/RV-E21", { ...issue185, skill: 186 }],
  ["#185/EX-A5b", { ...issue185, bank: 200 }],
  ["#185/DC-H2b", { ...issue185, bank: 197 }],
  ["#185/EX-E8a", { ...issue185, skill: 187, bank: 199 }],
  ["#185/EX-R9b", { ...issue185, skill: 187, bank: 199 }],
  ["#185/F14-R01b", { ...issue185, unchanged: true }],
  ["#185/GT-E11b", { ...issue185, bank: 198 }],
  ["#203/TR-A1d", null],
  ["#203/HC-A4b", null],
]);

/** Settled only by the selected evidence of all fixed skills together. */
export const cycleEvidence = "#193/cycle-evidence";

// These conclusions require the complete cycle and attribution joins. A
// standalone observation of either claim cannot discharge it.
const pending = new Set([cycleEvidence, "#155/separate-change-attribution"]);

/**
 * Fixed independently of campaign.json, inventory.json and registry stamps.
 * Each identifier names one condition, even when several share a test or pilot.
 */
export const requiredCriteria: readonly string[] = Object.freeze(
  [
    ...pending,
    ...disputes.keys(),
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

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function nonblank(value: unknown) {
  return typeof value === "string" && value.trim() !== "";
}

function maintainerResolution(
  criterion: string,
  resolution: unknown,
): resolution is Record<string, unknown> {
  return (
    disputes.has(criterion) &&
    object(resolution) &&
    resolution.criterion === criterion &&
    resolution.role === "maintainer"
  );
}

/**
 * A PR can cover several assertions but cannot change both banks and skills.
 * Keep recorded roles even if their rows were omitted or superseded. A mixed
 * PR also invalidates the separation check for each issue that cites it.
 */
export function conflictingChangeCriteria(inventory: readonly unknown[]) {
  const banks = new Map<number, Set<string>>();
  const skills = new Map<number, Set<string>>();
  function add(criterion: string, role: unknown, pullRequest: unknown) {
    if (!positive(pullRequest) || (role !== "bank" && role !== "skill")) return;
    const changes = role === "bank" ? banks : skills;
    const criteria = changes.get(pullRequest) ?? new Set<string>();
    criteria.add(criterion);
    changes.set(pullRequest, criteria);
  }
  for (const [criterion, source] of disputes) {
    add(criterion, "bank", source?.bank);
    add(criterion, "skill", source?.skill);
  }
  for (const row of inventory) {
    if (
      !object(row) ||
      row.kind !== "decision" ||
      typeof row.criterion !== "string"
    )
      continue;
    const { criterion, resolution } = row;
    if (maintainerResolution(criterion, resolution))
      add(criterion, resolution.value, resolution.pullRequest);
  }
  const conflicts = new Set<string>();
  for (const [pullRequest, bank] of banks) {
    const skill = skills.get(pullRequest);
    if (!skill) continue;
    for (const criterion of [...bank, ...skill]) {
      conflicts.add(criterion);
      conflicts.add(
        criterion.slice(0, criterion.indexOf("/")) + "/separate-pull-requests",
      );
    }
  }
  return conflicts;
}

/**
 * A frozen maintainer resolution associates each comment with one issue.
 * A comment can cover multiple assertions there. Decision and approval
 * references share the same identity space, even after supersession.
 */
export function decisionCommentBindings(
  criterion: string,
  resolution: unknown,
) {
  if (!maintainerResolution(criterion, resolution)) return [];
  const issue = criterion.slice(0, criterion.indexOf("/"));
  const ids = [resolution.commentId];
  if (resolution.value === "bank") ids.push(resolution.approvalCommentId);
  return ids
    .filter(positive)
    .map((id) => [JSON.stringify(["comment", id]), issue] as const);
}

// Only the independently frozen inventory may establish a new maintainer
// resolution. Changing one requires both a correction edge and a new issue
// comment that explicitly replaces the preceding decision. A recheck of
// the same resolution keeps its original authority.
function matchesResolution(
  criterion: string,
  source: DecisionSource | null,
  observation: Record<string, unknown>,
  resolution: unknown,
  history: readonly Record<string, unknown>[],
) {
  const { commentId, value, support, approval } = observation;
  const prior = history.at(-1);
  if (!object(support)) return false;
  if (resolution === undefined) {
    if (
      !source ||
      prior?.resolution !== undefined ||
      commentId !== source.commentId
    )
      return false;
    if (value === "no-change") return source.unchanged === true;
    if (value === "skill") return source.skill === support.pullRequest;
    return (
      value === "bank" &&
      source.bank === support.pullRequest &&
      object(approval) &&
      approval.commentId === source.approvalCommentId
    );
  }
  if (
    !maintainerResolution(criterion, resolution) ||
    resolution.value !== value ||
    resolution.commentId !== commentId ||
    resolution.pullRequest !== support.pullRequest ||
    (value === "bank" &&
      (!object(approval) ||
        approval.commentId !== resolution.approvalCommentId))
  )
    return false;
  // Recorded comments can cover several assertions, but cannot be
  // reassigned to a new resolution, even on a different issue.
  const reused = (id: unknown) =>
    (typeof id === "number" && recordedComments.has(id)) ||
    history.some(
      ({ resolution: earlier }) =>
        object(earlier) &&
        (id === earlier.commentId || id === earlier.approvalCommentId),
    );
  if (prior && isDeepStrictEqual(prior.resolution, resolution)) return true;
  if (
    reused(commentId) ||
    (value === "bank" && reused(resolution.approvalCommentId))
  )
    return false;
  if (!prior) return !source && resolution.supersedesCommentId === undefined;
  const preceding = object(prior.resolution)
    ? prior.resolution.commentId
    : source?.commentId;
  return (
    typeof preceding === "number" &&
    typeof commentId === "number" &&
    commentId > preceding &&
    resolution.supersedesCommentId === preceding
  );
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
  resolution: unknown,
  history: readonly Record<string, unknown>[] = [],
): boolean {
  const { criterion, sourceRevision, kind, observation } = actual;
  if (!requiredCriteria.includes(criterion)) return true;
  const source = disputes.get(criterion);
  if (source === undefined && kind !== "decision")
    return (
      criterion !== "#159/fixture-decision" &&
      criterion !== "#159/check-decision"
    );
  if (/^#(156|163|164|168)\//.test(criterion)) return false;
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
  if (!nonblank(reason)) return false;
  if (source === undefined)
    return value === "adopt" || value === "revise" || value === "reject";
  if (
    !positive(issue) ||
    typeof assertionId !== "string" ||
    criterion !== `#${issue}/${assertionId}` ||
    !positive(commentId) ||
    !object(support) ||
    support.criterion !== criterion ||
    support.decision !== value ||
    support.sourceRevision !== sourceRevision ||
    !matchesResolution(criterion, source, observation, resolution, history)
  )
    return false;
  if (value === "no-change")
    return support.pullRequest === undefined && nonblank(support.finding);
  if (!positive(support.pullRequest)) return false;
  if (value === "skill") return true;
  return (
    value === "bank" &&
    object(approval) &&
    approval.issue === issue &&
    approval.assertionId === assertionId &&
    approval.decisionCommentId === commentId &&
    positive(approval.commentId) &&
    approval.commentId !== commentId &&
    approval.role === "maintainer" &&
    approval.approved === true &&
    (issue === 165 || approval.beforeMerge === true)
  );
}

/**
 * Both original execute decisions must be accounted for. A pinned
 * supersession can retire a change, but cannot stand in for the other role.
 */
export function coversCriterion(
  criterion: string,
  checks: readonly (
    | {
        originalRole: string | undefined;
        outcome: string | undefined;
        pullRequest: number | undefined;
      }
    | undefined
  )[],
) {
  if (pending.has(criterion)) return false;
  const source = disputes.get(criterion);
  if (source === undefined) return true;
  if (source?.bank && source.skill) {
    if (
      checks.length !== 2 ||
      !checks.some((check) => check?.originalRole === "skill") ||
      !checks.some((check) => check?.originalRole === "bank")
    )
      return false;
    const changes = new Set<number>();
    for (const check of checks) {
      if (check?.outcome === "no-change") continue;
      if (!check?.pullRequest || changes.has(check.pullRequest)) return false;
      changes.add(check.pullRequest);
    }
    return true;
  }
  return checks.length === 1;
}
