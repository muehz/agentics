import assert from "node:assert/strict";
import {
  detectionBootstrapViolations,
  releaseWorkflowContractViolations,
  replaceFirst,
  workflowJobSection,
  workflowStepContaining,
  workflowStepBody,
} from "./workflow.ts";

// One entry of the mutation table. The mutation edits the workflow text in memory, and the checker must report at least
// one violation of the edited text. When `want` is set, one reported violation must contain it, so the case fails for
// the check it targets and not for a side effect.
export interface MutationCase {
  readonly name: string;
  readonly base: "md" | "lock";
  readonly mutate: (source: string) => string;
  readonly check: (source: string) => string[];
  readonly want?: string;
}

// A case over release.md, checked by the contract checker.
export function contractCase(
  name: string,
  mutate: (source: string) => string,
  want?: string,
): MutationCase {
  return {
    name,
    base: "md",
    mutate,
    check: releaseWorkflowContractViolations,
    want,
  };
}

// A case over release.lock.yml, checked by the detection bootstrap checker.
export function detectionCase(
  name: string,
  mutate: (source: string) => string,
  want?: string,
): MutationCase {
  return {
    name,
    base: "lock",
    mutate,
    check: detectionBootstrapViolations,
    want,
  };
}

// Throws when the mutation changed nothing, when the checker found nothing, or when no violation names the targeted check.
export function assertMutationCaught(
  tc: MutationCase,
  sources: { readonly md: string; readonly lock: string },
): void {
  const base = sources[tc.base];
  const mutated = tc.mutate(base);
  const want = tc.want;
  if (want !== undefined)
    assert.ok(
      !tc.check(base).some((v) => v.includes(want)),
      `unmodified workflow already violates the targeted check: ${tc.want}`,
    );
  assert.notEqual(
    mutated,
    base,
    "mutation had no effect; the fixture it targets has drifted",
  );
  const violations = tc.check(mutated);
  assert.ok(
    violations.length > 0,
    "mutated text should have produced at least one contract violation",
  );
  if (want === undefined) return;
  assert.ok(
    violations.some((violation) => violation.includes(want)),
    `violations ${JSON.stringify(violations)} lack the targeted one ${JSON.stringify(want)}`,
  );
}

// Rewrites old to replacement inside one release.md job, so a mutation cannot land on an identical
// line in a neighbouring job.
export function replaceIn(
  job: string,
  nextJob: string,
  old: string,
  replacement: string,
): (source: string) => string {
  return (source) => {
    const section = workflowJobSection(source, job, nextJob);
    return replaceFirst(
      source,
      section,
      replaceFirst(section, old, replacement),
    );
  };
}

// The release commit check and the baseline wiring sit beside identical sha, tag, and path lines in other steps, so
// each mutation rewrites its own step's text and cannot land on a neighbour.
export const commitCheckStep =
  "            - name: Verify the release commit\n" +
  "              uses: ./.github/actions/release\n" +
  "              with:\n" +
  "                  command: check-commit\n" +
  "                  sha: ${{ steps.target.outputs.sha }}\n" +
  "                  tag: ${{ needs.release.outputs.tag }}\n" +
  "                  parent: ${{ steps.target.outputs.parent }}\n" +
  "                  author: ${{ needs.release.outputs.author }}\n";

export const targetCheckoutStep =
  "            - name: Checkout immutable target\n" +
  "              uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n" +
  "              with:\n" +
  "                  ref: ${{ steps.shape.outputs.sha }}\n" +
  "                  path: release-target\n" +
  "                  fetch-depth: 0\n" +
  "                  persist-credentials: false\n";

/** Remove the whole conditional verifier step, including its ancestry checks. */
export function dropParentStep(source: string): string {
  const job = workflowJobSection(source, "prepare", "stage");
  const step = workflowStepContaining(job, "git checkout --detach");
  return replaceIn("prepare", "stage", step, "")(source);
}

export const baselineDownloadStep =
  "            - name: Download the baseline notes\n" +
  "              uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2\n" +
  "              with:\n" +
  "                  name: release-baseline\n" +
  "                  path: release-baseline-in\n";

// Edits the check-commit step's own text; a source without that step is returned unchanged.
export function editCommitCheck(
  old: string,
  replacement: string,
): (source: string) => string {
  return (source) => {
    if (!source.includes(commitCheckStep) || !commitCheckStep.includes(old)) {
      return source;
    }
    return replaceFirst(
      source,
      commitCheckStep,
      replaceFirst(commitCheckStep, old, replacement),
    );
  };
}

// Moves the whole check-commit step before or after a line that occurs exactly once.
export function moveCommitCheck(
  anchor: string,
  after: boolean,
): (source: string) => string {
  return (source) => {
    if (
      !source.includes(commitCheckStep) ||
      source.split(anchor).length - 1 !== 1
    ) {
      return source;
    }
    const removed = replaceFirst(source, commitCheckStep, "");
    return after
      ? replaceFirst(removed, anchor, anchor + commitCheckStep)
      : replaceFirst(removed, anchor, commitCheckStep + anchor);
  };
}

/** Delete or relocate one recorder past the producer's next dependent step. */
export function displaceRecorder(
  job: "prepare" | "stage",
  step: string,
  after?: string,
) {
  return (source: string): string => {
    const next = job === "prepare" ? "stage" : "agent";
    const section = workflowJobSection(source, job, next);
    const record = workflowStepContaining(section, "id: record_" + step + "\n");
    if (!record) return source;
    if (!after)
      return replaceFirst(source, section, replaceFirst(section, record, ""));
    // Keep the upload beside the recorder. Only their placement should be wrong.
    const upload = workflowStepBody(section, "Upload " + step + " mismatch");
    const pair = record + "\n" + upload;
    if (!upload || !section.includes(pair)) return source;
    const removed = replaceFirst(section, pair, "");
    const downstream = workflowStepBody(removed, after);
    if (!downstream) return source;
    return replaceFirst(
      source,
      section,
      replaceFirst(removed, downstream, downstream + "\n" + pair),
    );
  };
}

/** Change a single named decision step, even when both jobs use the same token. */
export function editDecisionStep(
  job: "level" | "release",
  name: string,
  old: string,
  replacement: string,
) {
  return (source: string) => {
    const next = job === "level" ? "release" : "prepare";
    const step = workflowStepBody(workflowJobSection(source, job, next), name);
    if (!step) return source;
    return replaceIn(
      job,
      next,
      step,
      replaceFirst(step, old, replacement),
    )(source);
  };
}
