# Approval questions

Step 6 of `skills/decompose/SKILL.md` applies this file after the offer gate passes and the tier is known. What counts
as an approval, an edit request, and asking again is in [approval.md](../../routing/references/contracts/approval.md).
How approvals are recorded, verified, and withdrawn is in
[flow.md](../../execute/references/flow.md#approve-and-recover).

## Which question

Every full-chain `spec.md` is approved separately in `spec` before `decompose` runs. Apply [Asking again](#asking-again)
before using the first matching row and before any follow-up. Never repeat an unchanged deferral or decline in a new
offer.

| #   | Case                                                                                                    | Question          |
| --- | ------------------------------------------------------------------------------------------------------- | ----------------- |
| 1   | An earlier plan approval remains valid after [re-entry](step-procedures.md#step-0-preflight-edge-cases) | None. Keep it.    |
| 2   | Otherwise (approved spec, legacy design read in place, or standalone plan)                              | The plan question |

An upfront handoff request cannot approve a plan that has yet to be shown. Ask the question through exactly one
mechanism, once per version of the content. On Copilot CLI and the Copilot app, when the plan load succeeded, ask it
through the session's plan-approval tool if it exposes one, else through `ask_user`. On every other host ask it in chat.
When the load or the tool failed, say so in one line and ask in chat.
[native-plan-tracking.md](../../routing/references/native-plan-tracking.md#approval) names the tool for each host.

## Before a question

Recheck [solution questions](../../spec/references/draft.md#solution-questions) for a source spec and
[plan gaps](step-procedures.md#step-4b-challenge-resolutions-blockers-and-unattended) for the plan. Ending a round
leaves unanswered choices open. Report blockers and their effects. Keep any active
[decision round](../../routing/references/contracts/question-format.md) apart from the fixed plan approval question.

Follow [Decisions and evidence](../../routing/references/contracts/output-discipline.md#decisions-and-evidence). A
[session plan](session-plan.md) has no work folder: skip staging and `agx flow` commands here, retain its absolute path
and offered content, and let `execute` materialize it and run `agx flow enter decompose <folder>` +
`agx flow approve plan` after handoff.

1. Format `plan.md` with the repository's own formatter when one covers its path, so a commit-time formatter finds
   nothing to change.
2. Confirm `plan.md` is staged under `committed` storage, or written in `<git-common-dir>/agentics/work/<work-folder>`
   under `local` storage.
3. Check [review corrections](coverage-check.md#review-corrections) before offering the plan, and load tasks into the
   native tracker with `agx flow --for <tool>` (or scope `session` directly for a session plan).
4. Summarize the plan in at most five lines. Include goal, size, delivery order, tier and its
   [plain meaning](../../routing/references/contracts/vocabulary.md), what to inspect, remaining risks, verification and
   normal commit cadence. Explain it once: one local task commit per task, with separate failing-test, correction and
   revert commits when needed, and artifact-only commits for `plan.md` checkbox or divergence updates at review-group or
   wave boundaries under `committed` storage (`local` storage never stages them). Give full artifact text on request.
   **Standing orders:** preview every entry in `## Standing orders` in full for confirmation with the plan (confirm them
   explicitly in the active session).
5. Show each presented plan review finding and coverage warning. A review verdict never grants approval.
6. On each offer, including on resume, read the plan's `**Plan review:**` line. For a
   [self-read](../../routing/references/surface-dispatch.md#any-other-surface-generic-fallback), preface the fixed
   question with `plan.md`, `self-read (not independent)` and its recorded reason, and say that `execute` will review
   every task at Stage 1.

## The questions

**The plan question:**

"The plan is ready. Begin the work (via `/agentics:execute`)?"

When the Plan Validation Checklist was waived or the plan challenge was declined, give the actual status instead of
claiming readiness. For example, "The plan is saved. You waived the checklist and declined the challenge. Begin the work
(via `/agentics:execute`)?"

## Answers and flow commands

Before running `agx flow approve plan`, reread the displayed `plan.md`, its upstream sources, and any standing orders.
Confirm the review evidence and offer still hold and that `plan.md` has not changed since it was shown. If anything
changed unexpectedly, stop, recheck, and present the changed version for its own decision.

Record only decisions the user made. Never infer a decline from silence. If the answer is ambiguous, hold and clarify
only the unresolved choice.

| Answer                                | Action                                                                                                                                                                           |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Yes to the plan                       | Confirm `plan.md` is unchanged since shown, run `agx flow approve plan`, relay the printed receipt verbatim, commit `plan.md` under `committed` storage, and route to `execute`. |
| Explicit no                           | Run no `agx flow approve plan`. Say the plan is written and unapproved. Do not repeat the question for this unchanged version.                                                   |
| "Not yet", or no answer               | Run no `agx flow approve plan`. Report the deferral or open offer. Do not repeat a deferred question for this unchanged version.                                                 |
| An edit request ("yes, but change X") | Run no `agx flow approve plan`. Revise `plan.md`, rerun what Step 5 says a revision needs, re-stage under `committed` storage, show it, and ask again in the same reply.         |

An edit to the specification goes to `spec`. An edit to the plan goes there only when it contradicts a decision in the
specification.

    agx flow approve plan

Relay the printed receipt verbatim (including line count, retained-snapshot notice if already approved, and `next:`).
Under `committed` storage, commit `plan.md` on the feature branch per
[commit.md](../../git/references/commit.md#the-commit-contract). Under `local` storage, never stage or commit it. For a
session-only plan, run no `agx flow` command here: `execute` materializes it and records the user's explicit yes via
`agx flow enter decompose <folder>` and `agx flow approve plan`.

## Asking again

Apply [the shared rule](../../routing/references/contracts/approval.md#asking-again) on resume. An evidence request
keeps the offer open. Because `plan.md` retains its first-approval snapshot across subsequent edits, withdrawing an
existing plan approval requires an explicit undo:

    agx flow approve plan --undo

Withdrawing approval leaves all task checkboxes intact. Check [re-entry](step-procedures.md#step-0-preflight-edge-cases)
before asking again.
