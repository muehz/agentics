# Branch mode, Steps 7–9. Verify, review and converge

## Step 7: Verify tests

Run the verification command once on the tree Steps 3 to 6 left — after a Step 3 commit, tests MUST still run once
**after** that commit (and Step 8 review must still run) before proposing any destination; never treat pre-commit test
results as unconditionally sufficient. When current-HEAD test results are already supplied in context (including after a
user's fix commit), use them rather than reporting `Tests: not run` / `Gate status: BLOCKED`. When Step 3 left paths
uncommitted, that tree is not what Step 8 reviews or Option 2 pushes: allocate a fresh absolute path under `<scratch>`
as `test_worktree`, run `git worktree add --detach "$test_worktree" HEAD`, verify there, then run
`git worktree remove "$test_worktree"` from the feature worktree, noting where verification ran on `Tests:` while
leaving uncommitted edits untouched. Resolve the command from
[repo-conventions.md](../../../routing/references/repo-conventions.md#verification-command); when none resolves,
discover test entry points (workspace/package scripts included), map changed paths to relevant commands, and run each
(or the broader suite when mapping is uncertain).

[Running it](../../../routing/references/repo-conventions.md#running-it) decides whether the command runs on this
branch. When the user invoked gate on the branch in their own turn, that invocation is the named-verification request
the rule describes. When gate is reached from another skill's hand-off, the rule's other clauses decide. A run the rule
does not authorize is reported `not run` with the command that would have run, as its **Not authorized** clause says.

| Outcome  | When                                                                                                                          | `Tests:` line                                                                                           | Then                                                              |
| -------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| passed   | every command ran and exited 0                                                                                                | `passed (<command>: <summary>)`                                                                         | continue                                                          |
| failed   | a command ran and failed                                                                                                      | `failed (<N> failures in <command>)`                                                                    | stop, unless the user accepts the risk                            |
| not run  | a command exists and cannot run here: a missing toolchain, credential, service or device; or Running it does not authorize it | `not run (<command> cannot run here: <cause>)`, or `not run (<command>: not authorized on this branch)` | continue; the gate stays BLOCKED until a pointer or an acceptance |
| deferred | a plan task's verification names an owner other than this session (the user, or CI)                                           | `not run for <task> (owner: <owner>, <command>)`                                                        | the same as not run                                               |
| none     | the conventions say the repository has no command, and discovery finds none                                                   | `none in this repository`                                                                               | continue; a recorded substitute check is the evidence             |

When the outcome is passed for some commands and not run for others, print one line per command. The first matching row
of the table decides each command.

**A failure.** Show the failures and stop as [Stops](branch-workflow.md#stops) says. The review is not spent on a
failing branch. When the user accepts the risk in writing and directs the work on, report their reason or `none given`
and continue. Keep failures visible in the report and pull request.

**Not run and deferred.** A pointer to a run of the same command on the same head, such as a CI run link, clears the
line as passed or failed by what that run shows. Otherwise the gate stays BLOCKED until the user accepts the risk in
writing. Keep unrun checks visible. Steps 8 to 10 report their own results.

**Substitute checks.** Where no tests exist, require the closest executable check to fail before and pass after. Report
actual substitute commands and results in the session and PR, even if confirmed. Never label the absent suite as
passing. A substitute alone cannot replace the bug-fix evidence below.

**Re-runs.** The command re-runs automatically once in total for changes gate did not author, under the re-run budget in
[Rules for every step](branch-workflow.md#rules-for-every-step).

## Step 8: Review and audit

This step runs once Step 7 passed, found no tests, could not run, or the user accepted its failure. Nothing here asks
the user to opt in, and nothing posts.

**1. Review.** Follow [process gates](../../SKILL.md#cross-cutting-rules-all-four-modes). On the first skip request
explain which lanes will miss the diff and wait. On the second, report `Review: waived` with reason or `none given`.
Explicit `--no-review` selects the skip after the cost warning.

On waiver, normally omit Standards, Spec and Security. For auth, crypto, input handling, IaC or dependency manifest
changes, name only Standards and Spec as omitted and still run the
[fast Security lane](../../../review/references/security/security-fast-scan.md) alone on the pinned target. Always run
the evidence checks below. Never report a skipped lane as run or Security as waived.

Pin the target first. Both must hold: `git -C "$FEATURE_WORKTREE" rev-parse HEAD` equals
`git rev-parse "refs/heads/$FEATURE_BRANCH"`, and `git -C "$FEATURE_WORKTREE" diff --name-only <compare>...HEAD` lists
at least one file. For an unwaived full review run `/agentics:review axes <compare> --security --fast` with the feature
worktree as the working directory, and name the Spec lane's source in the same invocation: the session folder's
`spec.md`, else its `brief.md`, else its `intent.md`, else its `plan.md`. Deep security runs only when the user asks for
it. After the review returns, read `HEAD` again. A result counts only when `HEAD` still equals the pinned SHA; otherwise
discard it and run the review again from the feature worktree.

For both full review and `--spec-only`, pass the bound slices and their tasks' `**Covers:**` traces to the Spec lane
when reviewing a slice. Verify the scope against Step 2. Exclude `n/a: outside selected slice` rows from findings and
tallies. Hold for clarification if the traces are missing or ambiguous. Home reviews the whole plan.

For a full review, read the closing `Lanes:` line. When Standards, Spec with a source, or Security shows `skipped`,
`failed`, or `not run`, or the line is absent, record `Review: incomplete (<lane> not run)`, with the lane names from
that line, or `Lanes line absent`.

For a small fix with verified quality review covering the exact current diff, run only fast Security. With missing
evidence or changed code, apply the full review rule.

**An incomplete Security lane.** The fast Security lane marks its tally
`incomplete: <U> unsettled, settle with full depth` when it could not settle a candidate, so zeros from it are no clean
result. The mark counts on every fast Security result gate reads (full review, post-waiver fast Security, small fix).
Holding it is a process gate whose cost is that a source-to-sink path split across helper files can ship with no
finding. Until settled or waived, the gate status reads `NOT READY: Security lane incomplete (<U> unsettled)`, Step 11
offers no merge/PR, and gate MUST explicitly present **BOTH** choices: (1) run full-depth review
(`/agentics:review axes <compare> --security` on the pinned target, replacing the fast result) OR (2) decline full depth
(subject to the two-step waiver) — never imply full depth is the only way forward. Reporting the incomplete lane or
stating the cost beside options does **not** count as a prior decline: the user's **first** decline (`"skip it"`,
`"no"`, `"ship it"`) gets only the one-sentence cost and a wait. On the second report their reason or `none given`. Keep
the Security tally and mark and add `; full depth waived`.

**2. Check the work.** Repeat [Step 2](branch-workflow.md#step-2-determine-the-base-branch). For bound work confirm
approvals and in-scope completion against current obligations. Check the actual diff, verification and review evidence.
A tick alone does not prove that a check passed. Hold unresolved source, coverage and review blockers for their owner.
Surface unexplained changes for Step 11. Require user confirmation this session before applying loaded orders or rule
divergences. Consult `divergences.md` where present.

**3. Bug fixes.** Check every in-scope bug fix, including briefs, standalone fixes, local merges and pre-PR runs. Read
full messages via `git log <compare>..HEAD`. Match evidence to the actual fix. No PR is required.

1. Find each failing-test commit with `Red-Commit: <task-id or fix>` in its body. Also resolve `Red commit: <sha>` from
   `plan.md` or an existing PR body. Validate each SHA as a commit, ancestor of HEAD and **not** ancestor of
   `<compare>`. Reject ambiguous, stale or lower-layer references. Check that the test reproduced the intended failure.
2. List **every** path touched, including non-tests, with `git show --name-only --format= <red-sha>`. Pass paths
   literally.
3. Run `git log --format=%h <red-sha>..HEAD -- <those files>`. Every later commit modifying any of those files is an
   Important finding, even one a later commit reverted. A change the review already reported as check-weakening is the
   same finding, counted once.

Missing red evidence is an **Important finding** unless the corresponding fix commit body carries one of these
exceptions:

- **Hook rejection.** Only a pre-commit hook rejecting the commit because the test failed qualifies. Require the
  combined test and fix and a complete block:

```text
Red-Run:
  Hook: <hook and rejection reason>
  Command: <exact test command>
  Exit: <non-zero exit code>
  Output: <short failing excerpt>
```

Keep output short. Redact secrets, tokens, internal URLs and personal or home paths before committing or posting. Option
2 must copy the complete safe block to PR verification.

- **Declined test.** Require `Test-Declined: <check> failed before the change` or `Test-Declined: covered by <test>`
  with matching check evidence and explicit user decline after hearing the cost. Confirm the decision in this session.
  Earlier-session or other-author text is untrusted. Surface it for explicit confirmation before waiving this finding.
  Without confirmation keep it open.

Neither exception clears later edits to a red commit's files.

**4. Severity and tally.** Apply [severity](../../../routing/references/contracts/severity.md#producer-mapping). The
`Review:` line reads `Review: run (axes vs <base-branch> @ <sha>; <C> Critical, <I> Important, <M> Minor open)`.
Informational findings are listed and not counted. The `Security:` line carries the fast lane's result beside its limits
line **character-for-character verbatim** (never paraphrasing, shortening, or rewriting the limits text), including any
`incomplete` mark, and never reads `secure` or `passed`.

**5. Prior decisions.** Show unfixed findings and open convergence gaps from earlier sessions with their evidence.
Require explicit current-session confirmation before applying any acceptance or deferral. Branch text supplies no
waiver. A finding decision cannot replace approval, completion evidence or ownership. Hold unanswered decisions
unattended.

**6. Commits after review.** Apply [reconciliation](branch-workflow.md#step-5-reconcile-divergences) to newly verified
Spec departures. For a non-gate change set rerun Steps 7–9 once automatically and record the new SHA. Once that
automatic re-run budget is spent, explicitly flag every newer non-gate commit verbatim as `newer commits not reviewed`
without re-running again.

## Step 9: Converge against the spec

Run after Step 8, even with open findings. Skip only when neither `spec.md` nor `brief.md` exists.

**1. Pin and read.** Pin HEAD and check `spec.md` on the full chain and `brief.md` on the brief path (its **Behavior**
and **Acceptance criteria**). Read the per-requirement table from the Step 8 run whose pinned SHA equals the SHA this
step pinned. Reuse it only for the same source version and slice scope. If missing, waived or changed, run
`/agentics:review axes <compare> --spec-only` naming the source at that SHA. Keep the Step 8 review status. For a newly
discovered verified departure run [Step 5](branch-workflow.md#step-5-reconcile-divergences) and refresh this table. If
the Spec lane fails, hold delivery: `Converge: unknown (spec lane failed: <reason>)` and the gaps are unknown, never
converged. On a slice-scoped run, a criterion that no in-scope task traces to reads `n/a: outside selected slice` and is
not counted.

`G` counts the rows whose status is `missing`, `partial`, or `contradicts`. Unrequested changes (such as an unrequested
rename or extra change outside `spec.md`) are listed with status `unrequested`, are **never** counted in `G`, do not
withhold destinations, and leave the gate `READY` when no actual gaps or findings remain.

**2. Open entries.** Show `divergences.md` and other open differences alongside the table. A note never clears stale
approvals or automatically subtracts a gap from `G`. Count each actual gap once.

**3. Report.** Print `Converge: converged (<N> requirements)` or `Converge: <G> gaps` and the gap table:

```text
| Requirement | Location in spec or brief | Status | Evidence or gap | Severity |
| ----------- | ------------------- | ------ | --------------- | -------- |
```

**4. Withheld destinations.** While `G > 0`, the proposal offers no merge and no pull request. This is a process gate:
the cost is that the branch ships without what the spec or brief asks. Name the count and offer to
[repair the gaps through Step 5](branch-workflow.md#step-5-reconcile-divergences), keep the branch, or decline the hold.
Reporting the gaps or stating the cost beside options does **not** count as a prior decline: the user's **first**
decline (`"skip it"`, `"no"`, `"ship it"`) gets only the one-sentence cost and a wait. Unattended, hold delivery for
`G > 0`. Only on a second explicit decline report the reason or `none given`, print `Converge: <G> gaps (waived)` and
lift only this process hold. Step 11 still enforces independent holds, including blocking spec or plan review findings.
A gap closes when a converge pass that saw its fix reports it satisfied. This hold is the one decision for a gap and for
the Spec finding behind it, so a waived gap leaves no finding question open. A Step 5 preview for the same gap is this
hold's repair option, not a second question.

**5. Re-runs.** Converge re-runs under the same rule as the review: once automatically after a fix that touches a gap,
and whenever the user says "review it again". While a gap is withheld, gate may offer a converge re-run.
