---
derived-from: [intent.md]
---

# Spec: Consistent workflow decisions across phases

- **Change:** Ask once to start a reviewed plan and carry that decision through verified adjustments within scope.
- **Why now:** A task reorder can stop execution while the guides promise automatic approval for other edits.
- **Out of scope:** Broader permissions, blanket audit exemptions, and changes to unrelated workflows.
- **Ask:** Approve this elevated specification separately so Decompose can plan the work.
- **Risk:** An unchecked edit could drop a required outcome or give an earlier decision wider effect.

## Problem Statement

A user who approved a scope should be able to resume after an agent rearranges the work. A reviewer should still be
able to tell exactly what the user approved, which tasks passed, and who accepted a change. Today the helper can
detect changed text, yet its plan advice always asks for approval again. Meanwhile Challenge, Execute, Gate and the
guides disagree about unanswered questions and unexplained commits. The [approved intent](intent.md) covers #46 and
all seven children. The contract below applies at initial entry, after a handoff and on resume.

## Solution

**At a glance**

- **Behavior:** Check changes against approved scope and ask only about unresolved decisions.
- **Interfaces:** Flow status reports the original approval separately from the next readiness check.
- **Files and modules:** The Go flow helper, workflow skills, shared references and consumer guides use the same rules.
- **Unchanged:** Exact approval evidence, separate consent for external actions and verification of completed work.

### Decide once what may start (#12)

Decompose runs one initial plan review, applies findings and checks their resolution against the final plan and
coverage requirements. Record the actual review and corrections. Resume reuses that result for the same proposal.
Corrections do not trigger a second whole-plan review. An unresolved blocking finding, incomplete coverage without
an authorized waiver or a missing required review keeps the plan in draft. A genuinely different proposal before
readiness replaces the draft and receives its own review. Keep task, integration and completion reviews distinct.

Keep a reviewer's `REVISE` as `review plan failed`. Decompose lists each blocking finding, the correction and its
check in plan provenance, then rechecks each finding and final coverage. Record the result as `note coverage`
with the review revision, round and corrected plan text hash in the reason and a pointer to that record.
Only a later successful check matching the latest review and covering every blocker clears the failed-review
hold. Before approval, it must match the current draft. After approval, it must match the plan version that
received readiness, before applying the comparison rules below. A later approved reconciliation can retain that
closure only for unchanged findings and coverage, rechecked and recorded against the reconciled version.
Decompose, routing, Execute and Gate apply this same test. Missing or inconsistent proof returns to Decompose
for the correction check. A later failure supersedes a success. Never count a correction check as a second
review or turn the original verdict into a pass.

Show the delivery outline, remaining risks, verification and normal commit cadence. Ask once whether to begin.
Only an explicit yes to the version shown creates the guarded plan approval. An edit request or silence leaves it
unapproved. For a routine combined question, distinguish the specification decision from permission to start.
Record only what the answer covers. For elevated work, approve the specification separately first. Check the
content again at each write. A change between display and approval invalidates that offer.

### Readiness after an edit (#12, Q1 and Q2)

The approved plan records the initial go-ahead. Intent and specification define the permitted result. Retain the
exact approval rules in `skills/execute/references/flow-approval-and-audit.md` and the hash rules in
`hooks/go/internal/flow/hash.go`. A changed plan remains visibly different from the version approved. Never
manufacture a current approval, edit past rows or accept a hash pasted into a record as proof of consent.

In `hooks/go/internal/flow/status.go`, keep the existing approval states, hashes, pointers, exit codes and diagnostic
prefixes. Add one `readiness: plan.md <state>` line after the approval diagnostics when a plan or plan approval
history exists. The first matching row wins. This is a read-only report about evidence, separate from task readiness.

| Condition | State and next action |
| --- | --- |
| Plan missing or unreadable, missing or revoked approval, missing proof in this clone, or invalid provenance | `blocked`. Identify the missing evidence and return to its owner. |
| A required source is missing, unapproved, stale, revoked or unconfirmed here | `blocked`. Resolve the affected source first, even if the plan text is unchanged. |
| Plan is current, with no governing source revision since readiness | `current`. Continue ordinary preflight. |
| Plan text or governing source approval changed and the full chain is verifiable | `compare`. Check against the approved scope before proceeding. |
| Otherwise | `blocked`. Use the existing exact approval route. |

For the comparison path, require the same work folder, a plan derived from the sibling specification and that
specification derived from the sibling intent. Check the latest successful, unrevoked plan approval against the
clone ledger **even when the plan text differs**, using its original hash rule and the existing post-revocation
time check. Require current, locally confirmed approvals of both sources. Check source approval order against the
plan in trail order, including ties. A later approval of either source always requires comparison. A changed intent
also requires checking that the specification still covers it before relying on that specification. Return any
inconsistency to the affected owner. A missing declared source is an error, never a shortcut to a source-free plan.

**Prove the original link.** The current header alone cannot prove the approved plan's origin. When a guarded
plan approval succeeds with the full source chain and current source approvals, also record that fact in the
existing clone ledger. Use the existing five fields with kind `plan-source`, the same folder, target `plan.md`
and approved plan text hash. Derive the link from the same plan bytes checked by the guard. Write this evidence
only after recording the approval locally. It proves provenance alone and expires on revocation under the same
timestamp rule. Readers still require the separate approval and current governing sources. No new state row,
permission or copy of the document is needed.

For an earlier approval or an interrupted ledger write, an original plan copy verified under that approval's
hash rule can instead prove the link to the sibling spec. Use the bounded Git lookup for committed history.
In either case require evidence that the sibling spec derived from the intent at readiness, from the ledger
link or the corresponding approved spec version verified against its approval at that point in the trail.
If proof is missing, including an older local plan without a verifiable copy, keep the exact approval route.
Never infer the original link from new headers or backfill it during a read.

Valid legacy or standalone plans lacking the full chain retain their
existing exact approval requirements for edits. Honor their original provenance requirements for unchanged text.
Brief-only and small-fix flows keep their own checks and gain no plan line. On a changed plan, replace the unconditional
reapproval instruction in the stale diagnostic with the applicable next action. Preserve all other stale diagnostics.

Routing, Decompose, Execute and Gate use this same decision at intake, before releasing dependent work, on resume
and at completion. A generic stale-plan shortcut must not bypass the comparison. A helper without the new line
retains the old approval rules. `compare` alone never permits dispatch.

1. **Establish the difference.** Use a verified earlier copy when available, including the existing bounded history
   lookup in `hooks/go/internal/flow/pointer.go`. Check the copy against the recorded hash. If history is absent
   but the original link is proven, examine the whole current outline against the approved sources and task trail. Say when a
   historical diff is unavailable. Never infer that no difference exists.
2. **Check both directions.** Map every task, path, dependency and check to permitted work. Map every required
   outcome and constraint back to a task and proof. Preserve standing orders, slice ownership, review duties and
   permission boundaries. Trace changes to completed or pending work to the original task evidence. Never reuse
   an identifier to claim a new task passed. A changed obligation needs fresh verification of affected work.
   Recheck the same boundaries for recorded divergences and orders outside the text hash. Ignore unrecorded
   instructions and report them.
3. **Continue or ask.** Reordering independent tasks, splitting unfinished work or correcting a file location
   qualifies when all checks hold. Record the adjustment and reason through the existing divergence trail once,
   preserving task identities and existing records. Mark an already-applied adjustment reconciled in its entry so
   Gate has no further body edit to propose. When only the full outline is available, record what was verified
   and the missing comparison baseline without inventing a historical change.
   Recompute affected dependencies and packet checks. Continue without another readiness prompt or approval row.
   If evidence is insufficient, show the specific uncertainty and ask for clarification or correction. Hold affected
   work until resolved. A dropped requirement must be restored or explicitly changed through its governing
   document. A new outcome, weakened acceptance condition or expanded permission goes to its owner for review
   and fresh approval before use. Recheck the resulting scope and plan before resuming.
4. **Check for drift.** Read the plan, sources, approval records and applicable orders again before acting on a
   comparison. If they changed, discard the result and repeat the check. Resume recomputes from evidence.
   No durable flag can turn an earlier comparison into permission for a later edit.

### Preserve the user's decision (#19, #21, Q3 and Q4)

When the user ends a round, Challenge returns actual answers with their source. List each unanswered or unasked
item separately with any recommendation, who can settle it, and its effect on approval. Never put a default taken
at the end of a round among resolved decisions. Use the remaining-questions field of the shared challenge record.
Intent and Decompose retain their own blocking rules.

Spec records a partial round with an unresolved material item as `challenge spec.md pending`. Keep the question
visible in Further Notes, name the consequence and resume only the open questions. Scope, behavior, authorization,
acceptance and uncertain classifications block both separate and combined approval. When only optional implementation
details remain, record `ok` for completion of the required discussion, list them as open follow-ups for Decompose
and keep approval separate. An explicit refusal before any answer records `declined` with what went unexamined.
That status cannot clear a material question. A pause without a reply stays pending. After resolution, retain
the earlier record, update the disposition and append the actual result. A changed solution follows normal review.

Read the current user's direction, the diagnosis report, the approved decisions and the applicable trail before
asking anything. Follow `skills/execute/references/fix-entry.md` for the report and reason (`declined` or
`no root cause`), runtime consent and the existing branch waiver lookup. Use the same check in covered-flow
routing, Spec, Decompose, Challenge, Execute and TDD. Match the work item, requested change and waived step,
including the branch or task where scoped. A waiver in the active small-fix record follows that change into its
work folder without a duplicate. A copied assertion or an unrelated older run supplies no permission.

Across sessions, accept runtime consent only from a verifiable user instruction or question and affirmative
reply in the original conversation, or an explicit decision describing the same runtime effect in a current,
locally confirmed approved intent, specification or brief. Check the action, affected scope and any subsequent
withdrawal. At handoff identify the authorized effect and source in the decision record without copying private
transcripts. A summary alone cannot substitute for that source. Without it ask only for the missing consent,
even when the diagnosis was waived. A `no root cause` outcome records no diagnosis waiver.

A user who switches from diagnosis to monitoring can continue through an existing plan when it covers the work.
Preserve the lack of a proven cause. TDD tests the requested behavior without claiming a fix for an unproven cause.
A diagnosis waiver leaves testing, review and runtime consent intact. If the user changes direction again or evidence
contradicts the earlier decision, reopen only the affected point. Route uncovered scope to its owner. Ask for
missing consent once, before the affected action. A later phase cannot turn an issue comment into user consent.

### Account for the work (#22 and #23)

Use one local task commit per task. Keep required failing-test, correction and revert commits separate. Record
verification against the actual commit. In committed storage, save the plan and trail separately from code at wave
and run boundaries and before handoff. Local storage never stages those records. Explain this cadence once.
The agent handles routine records without asking which command, row or commit schedule to use.

At intake, each review-group or wave boundary, resume and handoff, reconcile the full applicable range against the
trail. Keep stack filtering, mismatch repair, dirty-work protection, pending verification and packet path checks
from `skills/execute/references/mode-procedures.md` and `wave-execution.md`. An unavailable audit is unknown.
Do not release dependents on incomplete evidence. Reuse valid records. Fill in a missing routine record only from
direct evidence of the operation and its actual result. A missing review or verification remains outstanding.

For an unexplained commit, describe the files and concrete effect. Offer to recognize work the user made or
directed, investigate the source, or leave the affected work paused. An explicit statement of ownership or
direction for that change, or reliable prior evidence of that instruction tied to the actual change, supports
`commit user` with `auto:<sha>` and a reason. A matching author name, commit subject, silence or permission to
continue alone is insufficient. Record the disposition. For investigation or pause, retain the blocker and reason
without attributing the commit. Rerun the check after repair and before continuing. Never invent a task verdict.

For parallel lanes, use the existing `commit housekeeping` record rather than adding a path exemption. Follow
`skills/execute/references/parallel-lanes.md` for user consent, checking the effective rule and protecting dirty
files. On consent the controller may make the narrow setup commit. Verify against its parent that the only change
is adding the required `<work-root>/**/state.tsv merge=union` line to the regular root `.gitattributes`, creating it
if needed. Preserve existing content and mode. Allow only the line break needed to separate an unterminated last
line. No other edit, mode change or mixed path qualifies for automatic accounting.

Record that exact setup commit immediately with `auto:<sha>` and its purpose. Require the clone's attestation.
The subsequent work-folder-only plan and trail commit needs no row. Use that last commit for packets, or the
existing HEAD when no artifact commit is due. Already-effective rules need no setup. A refusal follows the existing
union waiver path. On interruption, check the existing commit, consent and trail before retrying. Repair only a
provable missing record. Otherwise hold for attribution. Never append the rule twice or launch from unverified setup.
Both status and audit use existing commit and path accounting, including for lane branches. An unrelated later
attributes edit remains independently accountable.

### Reconcile and explain decisions (#24 and #33)

At Gate, keep the distinction between a verified adjustment already in the plan and a proposed reconciliation.
For a recorded open entry requiring a body edit, follow `skills/gate/references/branch/branch-workflow.md`.
Report ambiguous or contradictory edits and route changes to reviewed scope to their owner. Ignore unrecorded
entries. Leave proposals open when unattended. For eligible edits, show each diff, ask once with a separate
approve-or-keep choice per document, and guard each fresh approval against the version shown. Keeping restores
only Gate's edit and leaves the entry open. A concurrent change stops the write for a fresh comparison. Never
carry approval forward automatically. Approval of reconciled wording is distinct from permission to start work.

Apply `skills/gate/references/branch/propose-and-execute.md` to unresolved audit findings, including documentation.
Offer Fix, Accept or Defer. Fix returns to the responsible owner for correction and recheck. For an unexplained
commit, word Accept as explicit confirmation that the user made or directed the change. Record that acceptance
immediately as an attested user commit, without a waiver or verification claim. Other acceptances use the
finding waiver. Defer records the linked issue against the finding without claiming ownership. With no link,
explain the existing fallback to Accept and require the same evidence before applying it. Neither a waiver nor
a deferral clears an unexplained commit for execution. Missing approval and unavailable audit retain their own holds.

Across workflow skills, shared prompt contracts and all of `docs/guide/`, lead with the change, scope, available
choices and consequence. Routine progress states what can proceed. A blocked message explains what remains held.
Keep exact paths, hashes, row syntax and verification mechanics in supporting evidence, available on request.
Retain the version shown to the user for guarded writes. Continue showing any required exact diff. Keep CLI
diagnostics available to tools. For example, “I moved the independent documentation check earlier. All required
checks remain, so I can continue.” For uncertain ownership, “A commit changes how retries work. Did you make or
request that change, or should I investigate? Work on retries is paused.”

## Success Criteria

| Case | Observable result |
| --- | --- |
| A · Initial review | Correct a failed review, resume, then approve. One initial review, matching correction evidence and one readiness answer allow execution. A mismatched correction record, silence, an unresolved blocker or a changed offer does not. |
| B · Scope comparison | Reorder two independent tasks and resume twice. Status distinguishes changed text from eligibility. Execution and Gate keep readiness with no new approval or duplicate record. Removing a required test stops affected work. |
| C · Prior work | Repeat B on an older plan with verified source history and a local plan with an attested link but no copy. Copied, revoked, unreadable or incomplete evidence cannot carry readiness. A changed source blocks even with an unchanged plan until reapproved and checked. Adding a source header to a standalone plan or losing all proof of origin requires exact approval. |
| D · Ended round | Answer one question and stop. A material remainder stays pending and blocks both approval paths. An optional remainder stays visible without blocking. Neither becomes a user answer. |
| E · Handoff | Switch from diagnosis to monitoring, then resume through a covered flow. Repeat after an explicit yes to a runtime change with no proven cause. Verifiable consent survives handoff without a waiver. A summary alone, new runtime effect or conflicting evidence reopens only the affected decision. |
| F · Attribution | At intake, a wave boundary and resume, routine records need no question. Unknown work holds dependents until explained. A confirmed change is recorded once and survives resume. A misleading author name alone never clears it. |
| G · Lane start | Observe the standalone setup, its attested record, the plan commit and lane start in order. Status and audit report no unexplained commit or extra path for that sequence. A copied row, mixed commit or nearby unrelated edit still produces the applicable finding. |
| H · Gate | Exercise approve and keep in one reconciliation, change a file after display, and try Fix, Accept and Defer on separate findings. Only approved unchanged proposals get fresh approvals. Only confirmed ownership earns a user commit. |
| I · User guidance | A reader can predict A through H from the guides. Approval, resume and blocked messages explain the decision without requiring an identifier. Supporting evidence still identifies the exact version and commit. |

## Verification

**End to end.** In a disposable repository, run a user-directed monitoring change through diagnosis, a partially
answered challenge, specification, planning and lane setup. Resolve the material question, approve, reorder unfinished
work and resume. Introduce an unexplained commit between waves. Confirm ownership, finish and run Gate against the
original base. Compare the prompts, `agx flow status`, `agx flow audit --base <base>` and approval history with an
uninterrupted run. Expect the same scope and verdicts, one readiness decision, and no repeated ownership question.
Repeat with a removed required check and a mixed setup commit. Both must be detected before affected work proceeds.

- **Go helper (A–C, F–H).** Run `go test -C hooks/go ./internal/flow` with real Git histories and clone ledgers as
  in `status_test.go` and `audit_test.go`. Assert public lines, approval guards, exit status, path findings and
  unchanged state after reads. Include both hash rules, revoked and foreign records, missing history, slice scope
  and later edits to the same file. Remove each new check in isolation and confirm its negative case fails.
- **Workflow behavior (A–I).** Compare candidate and base through the eval engine or host runner per
  `CONTRIBUTING.md`. Cover each changed skill's development categories and the cross-phase cases above. Inspect
  actions and actual records alongside prompts. Interrupt after the setup commit, its record and the plan commit,
  then retry each case twice. Check for one rule, one effective record and the right start point. Keep development
  banks frozen and holdouts untouched.
- **Guide walkthrough (H–I).** Follow `docs/guide/04-build.md` and `docs/guide/06-ship.md` through the same cases,
  then check the remaining guide pages for contradictory approval, attribution or automatic reconciliation claims.
  Run `npm run plugin:validate` alongside the behavior checks.

## Scope Decisions

- **Written by:** `spec` v3.19.0
- **Spec review:** 2026-12-11, 0 findings, 0 resolved, 0 presented, run 2
- **Readiness.** The approved intent's Q1 and Q2 separate exact text from permission to continue. Rechecking costs
  a comparison on resume but preserves the approval history and works without a new persistent permission.
- **Discussion.** Q3 and Q4 keep unresolved material decisions with the user while leaving optional details visible.
- **Attribution.** Existing attested housekeeping evidence covers the lane setup without teaching the audit to trust
  a filename. The user still owns the initial union-rule choice and any unexplained change.
- **Compatibility.** This narrows the reapproval and review rules for plans in ADRs 0014 and 0017. Preserve the
  meaning of an exact approval and the existing trail format. Align the affected guidance with this distinction.

## Policy Conflicts

n/a: no policy skills declared

## Out of Scope

New publication rights, changes to unrelated workflows, general exemptions for attributes files and changes to
the evaluation banks are outside the approved direction.

## Further Notes

- **Review corrections.** The initial draft left three resume decisions unspecified. The revised rules bind
  corrections to the actual review and plan, require proof of the original source relationship, and identify
  acceptable evidence of earlier runtime consent. The additional local ledger entry uses the record layout in
  `hooks/go/internal/flow/ledger.go` and the guarded write in `hooks/go/internal/flow/log.go`.

- **Baseline.** Nine focused Go tests passed before implementation. They exercise stale approvals, exclusions,
  revocation, history pointers, slice scope and attested commit accounting. The existing audit test for a path
  touched by an attested commit also flags a later unexplained edit. These tests establish current behavior only.
- **Evidence.** The design uses the current approval checks in `hooks/go/internal/flow/status.go`, the ledger checks
  in `hooks/go/internal/flow/trail.go`, and commit and path checks in `hooks/go/internal/flow/audit.go`. The existing
  plan review budget in `skills/decompose/references/step-procedures.md` permits a second review after some fixes.
  The one-review rule above changes that behavior for the initial plan.
