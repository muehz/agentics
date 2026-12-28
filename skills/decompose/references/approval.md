# Approval questions

Step 6 of `skills/decompose/SKILL.md` applies this file after the offer gate passes and the tier is known. What counts
as an approval, an edit request, and asking again is in [approval.md](../../routing/references/contracts/approval.md).
How a row is written, hashed, and guarded is in [flow-state.md](../../execute/references/flow-state.md).

## Which question

Apply [Asking again](#asking-again) to each artifact before using the first matching row and before any follow-up. If
the required spec decision must wait, hold the plan too. If the plan alone was deferred or declined and only the spec is
due, use the spec question alone. Never include an unchanged deferral or decline in a new offer.

| #   | Case                                                                                                    | Questions                                               |
| --- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 1   | An earlier guarded start remains valid after [re-entry](step-procedures.md#step-0-preflight-edge-cases) | None. Keep the original decision                        |
| 2   | The plan derives from a spec with no current approval, and the final tier is routine                    | The combined question                                   |
| 3   | The plan derives from a spec with no current approval, and the final tier is elevated                   | The spec question, then, after a yes, the plan question |
| 4   | Otherwise: the spec has a current approval, or the plan derives from no spec                            | The plan question                                       |

An upfront handoff request cannot approve a plan that has yet to be shown. Ask each question through exactly one
mechanism, once per version of the content. On Copilot CLI and the Copilot app, when the plan load succeeded, ask it
through the session's plan-approval tool if it exposes one, else through `ask_user`. On every other host ask it in chat.
When the load or the tool failed, say so in one line and ask in chat.
[native-plan-projection.md](../../routing/references/native-plan-projection.md) names the tool for each host. Every
mechanism writes the same rows.

## Before a question

Recheck [solution questions](../../spec/references/draft.md#solution-questions) for a source spec and
[plan gaps](step-procedures.md#step-4b-challenge-resolutions-blockers-and-unattended) for the plan. Ending a round
leaves unanswered choices open. Report blockers and their effects. A scope blocker still prevents both separate and
combined approval. Keep any active [decision round](../../routing/references/contracts/question-format.md) apart from
the fixed approval questions.

Follow [Decisions and evidence](../../routing/references/contracts/output-discipline.md#decisions-and-evidence). A
[session plan](session-plan.md) has no work folder. Skip steps 2 and 3 for it. Retain its absolute path and offered
content without a hash. A yes writes no `approve plan.md` or `order <n>` row here and nothing is staged or committed.
`execute` materializes the plan into a work folder and records the approval there. A spec covered by the same question
still takes every step and its own rows.

1. Format the artifact with the repository's own formatter when one covers its path, so a commit-time formatter finds
   nothing to change.
2. Confirm the artifact is staged, or in the work folder under the `local` storage setting.
3. Run `agx flow status --folder <work-folder>` and use each artifact's `hashes:` line, `text=<hash>`. A hash the
   conversation already reports for this version is that value: use it literally. Check
   [review corrections](coverage-check.md#review-corrections) before offering the plan. If a required hash is missing,
   hold the affected offer and decision rows. When nothing else is open, give the commands and quote the question that
   follows once the hash is reported. Never substitute a placeholder or a later hash.
4. Summarize each artifact in at most five lines. Include goal, size, delivery order, tier and its
   [plain meaning](../../routing/references/contracts/vocabulary.md), what to inspect, remaining risks, verification and
   normal cadence. Explain it once. Use one local task commit per task, with separate failing-test, correction and
   revert commits when needed. In committed storage save plan and trail separately from code at wave and run boundaries
   and before handoff. Local storage never stages them. Give full artifact text on request. **Plan offer.** For a saved
   work-folder plan, preview every standing order for confirmation with the plan. Run
   `agx flow status --orders --folder '<work-folder>'`. Show the full canonical text including continuations and retain
   each displayed number and `entry=<hash>` before asking. Show the number and hash beside the text. On preview failure
   stop the offer. For a session plan show all orders and confirm them at intake after materialization.
5. Show each presented plan review finding and coverage warning. For a spec show each `Spec review finding (presented)`
   in **Further Notes** and the **Spec review** counts. A review verdict never grants approval.
6. On each offer, including on resume, read each artifact's review line and the corresponding review row when present.
   For each [self-read](../../routing/references/surface-dispatch.md#any-other-surface-generic-fallback), preface the
   fixed question with the artifact, `self-read (not independent)` and its recorded reason. For a plan self-read, say
   that `execute` will review every task at Stage 1.

On Copilot, when the combined question goes through the question tool, show the summary and the findings in a chat
message first. The load writes the first lines of the Copilot plan file, so it runs after the tier check, and those
lines state that a yes also approves `spec.md` at `<spec-path>`.

## The questions

**The plan question:**

"The plan is ready. Begin the work (via `/agentics:execute`)?"

When the Plan Validation Checklist was waived or the plan challenge was declined, give the actual status instead of
claiming readiness. For example, "The plan is saved. You waived the checklist and declined the challenge. Begin the work
(via `/agentics:execute`)?"

**The spec question:**

"Approve the specification? We need that decision before asking whether to start the plan."

Explain the reason for the separate decision with the tier above.

**The combined question.** It covers two artifacts, so it offers an answer for each:

"You can approve both, just the specification, or neither. The plan waits unless you approve both. Approve the
specification and begin the plan (via `/agentics:execute`)?"

## The rows each answer writes

Before each approval write, reread the displayed artifacts, their sources, the trail and standing orders. Confirm the
review evidence and offer still hold. For a combined yes guard the spec first, then confirm that approval is current
before guarding the plan. Each successful approval requires `auto` and its own original `text=` hash from the offer as
`--expect-blob` through the [approval guard](../../execute/references/flow-approval-and-audit.md#the-approval-guard). If
anything changed unexpectedly or the guard refuses, stop. Preserve completed rows, recheck, and present the changed
version for its own decision. Never substitute a new hash into the old answer.

The `why` names the tier, the signals that fired, and what the approval rested on, as
`<tier>: <signals or no signal fired>; <basis>`, for example
`elevated: Deep task; approved after the plan challenge and one plan review`. When approving an existing plan, derive
the tier directly from the plan's Proportionality line and the spec's approval row and write
`routine: no signal fired; <basis>` yourself—never ask the user for the tier. A plan with no spec reads
`n/a: no spec; <basis>`.

Record only decisions the user made. Apply declines and edits only to the artifact named. Never infer a decline from
silence. If the answer is ambiguous, hold and clarify only the unresolved choice.

| Answer                                  | Rows, in order                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Yes to the plan                         | `approve plan.md` ok, then one `order <n>` row per standing order, as [save-and-stage.md](save-and-stage.md) shows |
| Yes to the spec question                | `approve spec.md` ok, then ask the plan question only if due                                                       |
| Yes to both on the combined question    | `approve spec.md` ok, then `approve plan.md` ok, then the `order <n>` rows                                         |
| The spec alone on the combined question | `approve spec.md` ok, then `pause plan.md` with readiness pending                                                  |
| Start without required spec approval    | Hold the plan. Record any explicit spec decline and pause for the missing decision                                 |
| Explicit no to one or both              | `approve <artifact>` declined (evidence `none`) for each declined artifact, then `pause plan.md`                   |
| "Not yet", or no answer                 | No `approve` row for that artifact. In `pause plan.md` distinguish deferred from unanswered decisions              |
| An edit request ("yes, but change X")   | No `approve` row. Revise it, rerun what Step 5 says a revision needs, show it and ask again in the same reply      |

An edit to the specification goes to `spec`. An edit to the plan goes there only when it contradicts a decision in the
specification.

The commands follow. When the work root is not `docs/specs`, put `FLOW_WORK_ROOT=<directory>` in front of each. When you
cannot run them, show them filled in and labelled proposed, not run.

    agx flow log decompose approve plan.md ok "<tier>: <signals>; <basis>" auto "execute run the plan" --folder <work-folder> --expect-blob <plan-hash>
    agx flow log decompose approve spec.md ok "<tier>: <signals>; <basis>" auto "<next>" --folder <work-folder> --expect-blob <spec-hash>
    agx flow log decompose approve plan.md declined "plan.md declined text=<plan-hash> <what the user said>" none "decompose revise the plan" --folder <work-folder>
    agx flow log decompose approve spec.md declined "spec.md declined text=<spec-hash> <what the user said>" none "spec revise the spec" --folder <work-folder>

The `<next>` of an `approve spec.md` **ok** row is `execute run the plan` when the plan row follows in the same answer,
and `decompose ask for approval` when the separate plan question is due. Otherwise use
`decompose await the plan decision`. For a no, quote or summarize only what the user said alongside the artifact and its
original offered hash.

End a turn without plan approval with one `pause plan.md` row naming what remains. The first example defers only the
plan. The second follows a spec decline row when the combined reply also explicitly defers the plan.

    agx flow log decompose pause plan.md pending "plan.md deferred text=<plan-hash>" none "decompose await the user's decision" --folder <work-folder>
    agx flow log decompose pause plan.md pending "spec.md declined text=<spec-hash>, plan.md deferred text=<plan-hash>" none "decompose await the user's decision" --folder <work-folder>

Include each deferred or declined artifact with its own offered `text=<hash>` in the pause reason. Use the same waiting
`next` for either outcome. Label an unanswered offer `unanswered` with its target. A spec-only yes leaves plan readiness
pending without inferring a plan decision. Session plans keep their absolute path and content without plan rows or
hashes. A spec keeps its own rows. After the rows, Step 6 stages `state.tsv` and, on a yes to the plan, commits.

## Asking again

Apply [the shared rule](../../routing/references/contracts/approval.md#asking-again) on resume, including after a
spec-only answer. An evidence request keeps the offer open. When the user withdraws an approval in this skill's turn,
write `revoke <artifact>`:

    agx flow log decompose revoke plan.md ok "<one line: what the user said>" none "decompose revise the plan" --folder <work-folder>

Check [re-entry](step-procedures.md#step-0-preflight-edge-cases) before asking again. When exact reapproval is required,
follow
[Stale approvals and reapproval](../../execute/references/flow-approval-and-audit.md#stale-approvals-and-reapproval).
