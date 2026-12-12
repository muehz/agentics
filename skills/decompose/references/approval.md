# Approval questions

Step 6 of `skills/decompose/SKILL.md` applies this file after the offer gate passes and the tier is known. What counts
as an approval, an edit request, and asking again is in [approval.md](../../routing/references/contracts/approval.md).
How a row is written, hashed, and guarded is in [flow-state.md](../../execute/references/flow-state.md).

## Which question

Read the rows in order. The first match wins.

| #   | Case                                                                                                    | Questions                                               |
| --- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 1   | An earlier guarded start remains valid after [re-entry](step-procedures.md#step-0-preflight-edge-cases) | None. Keep the original decision                        |
| 2   | The plan derives from a spec with no current approval, and the final tier is routine                    | The combined question                                   |
| 3   | The plan derives from a spec with no current approval, and the final tier is elevated                   | The spec question, then, after a yes, the plan question |
| 4   | Otherwise: the spec has a current approval, or the plan derives from no spec                            | The plan question                                       |

An upfront handoff request cannot approve a plan that has yet to be shown. Ask each question through exactly one
mechanism, once per version of the content. On Copilot CLI and the Copilot app, when the plan load succeeded, ask it
through the session's plan-approval tool if it exposes one, else through `ask_user`. On every other host, or when the
load or the tool failed, ask it in chat. [native-plan-projection.md](../../routing/references/native-plan-projection.md)
names the tool for each host. Every mechanism writes the same rows.

## Before a question

A session plan ([session-plan.md](session-plan.md)) has no work folder, so steps 2 and 3 do not apply to it. Show it by
its absolute path with no hash, and leave the plan's `(<hash>)` out of the question. A yes to it writes no
`approve plan.md` row and no `order <n>` row, and nothing is staged or committed: `execute` materializes the plan into a
work folder and records the approval there. A spec that the same question covers still takes every step and its own
rows.

1. Format the artifact with the repository's own formatter when one covers its path, so a commit-time formatter finds
   nothing to change.
2. Confirm the artifact is staged, or in the work folder under the `local` storage setting.
3. Run `agx flow status --folder <work-folder>` and use each artifact's `hashes:` line, `text=<hash>`. Check
   [review corrections](coverage-check.md#review-corrections) before offering the plan.
4. Show each path and hash with a summary of at most five lines. Include goal, size, delivery order, tier and its
   [plain meaning](../../routing/references/contracts/vocabulary.md), what to inspect, remaining risks, verification and
   normal cadence. Explain it once. Use one local task commit per task, with separate failing-test, correction and
   revert commits when needed. In committed storage save plan and trail separately from code at wave and run boundaries
   and before handoff. Local storage never stages them. Identify standing orders covered by the decision. Give full text
   on request.
5. Show what the reviews left open. For the plan: each `**Plan review finding (presented):**` line, each coverage
   warning, and `self-read (not independent)` when the plan review was a self-read. For a spec: each finding the spec
   records under **Further Notes** as `Spec review finding (presented)`, the `**Spec review:**` line's counts, and
   `self-read (not independent)` when that line records a self-read.

On Copilot, when the combined question goes through the question tool, show the summary and the findings in a chat
message first. The load writes the first lines of the Copilot plan file, so it runs after the tier check, and those
lines state that a yes also approves `spec.md` at `<spec-path>`.

## The questions

**The plan question:**

"Plan `<plan-path>` (`<hash>`) is ready. Begin this plan (via `/agentics:execute`)?"

When the Plan Validation Checklist was waived or the plan challenge was declined, replace `is ready` with the actual
status naming what was waived or declined (for example,
`Plan <plan-path> (<hash>) is saved (checklist waived; plan challenge declined). Approve it for execution (via /agentics:execute)?`).

**The spec question:**

"Approve spec `<spec-path>` (`<hash>`)? This plan raised the tier to elevated (`<signals>`), so the spec is approved on
its own before the plan."

**The combined question.** It covers two artifacts, so it offers an answer for each:

"You can approve both, the spec alone, or neither. Approve spec `<spec-path>` (`<spec-hash>`) and begin plan
`<plan-path>` (`<plan-hash>`) (via `/agentics:execute`)?"

`<plan-path>` is the destination actually written this run: the repository path, or the session plan file when the user
asked for an ephemeral plan.

## The rows each answer writes

Before each approval write, reread the displayed artifacts, their sources, the trail and standing orders. Confirm the
review evidence and offer still hold. For a combined yes guard the spec first, then confirm that approval is current
before guarding the plan. Each successful approval requires `auto` and its own displayed `text=` hash as `--expect-blob`
through the [approval guard](../../execute/references/flow-approval-and-audit.md#the-approval-guard). If anything
changed unexpectedly or the guard refuses, stop. Preserve completed rows, recheck, and present the changed version for
its own decision. Never substitute a new hash into the old answer.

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
| Yes to the spec question                | `approve spec.md` ok, with `next` `decompose ask for approval`; then ask the plan question                         |
| Yes to both on the combined question    | `approve spec.md` ok, then `approve plan.md` ok, then the `order <n>` rows                                         |
| The spec alone on the combined question | `approve spec.md` ok, then `pause plan.md` with readiness pending                                                  |
| Start without required spec approval    | Hold the plan. Record any explicit spec decline and pause for the missing decision                                 |
| Explicit no to one or both              | `approve <artifact>` declined (evidence `none`) for each declined artifact, then `pause plan.md`                   |
| "Not yet", or no answer                 | No `approve` row; write `pause plan.md` naming what remains                                                        |
| An edit request ("yes, but change X")   | No `approve` row. Make the change, rerun what Step 5 says a revision needs, show it, and ask again                 |

The commands:

    agx flow log decompose approve plan.md ok "<tier>: <signals>; <basis>" auto "execute run the plan" --folder <work-folder> --expect-blob <plan-hash>
    agx flow log decompose approve spec.md ok "<tier>: <signals>; <basis>" auto "<next>" --folder <work-folder> --expect-blob <spec-hash>
    agx flow log decompose approve plan.md declined "<one line: what the user said>" none "decompose revise the plan" --folder <work-folder>
    agx flow log decompose approve spec.md declined "<one line: what the user said>" none "spec revise the spec" --folder <work-folder>

The `<next>` of an `approve spec.md` row is `execute run the plan` when the plan row follows in the same answer, and
`decompose ask for approval` otherwise. A no records no reason the user did not give: the `why` quotes or summarizes
what they said.

After the rows, Step 6 stages `state.tsv` and, on a yes to the plan, commits. A turn that ends with no plan approval
ends with a `pause plan.md` row whose `next` names what remains.

## Asking again

After a no or a "not yet", do not ask again about the same text. Any revision reopens the question, and the user can
approve at any time by saying so. A user who later withdraws an approval they gave, in this skill's turn, writes
`revoke <artifact>`:

    agx flow log decompose revoke plan.md ok "<one line: what the user said>" none "decompose revise the plan" --folder <work-folder>

Check [re-entry](step-procedures.md#step-0-preflight-edge-cases) before asking again. When exact reapproval is required,
follow
[Stale approvals and reapproval](../../execute/references/flow-approval-and-audit.md#stale-approvals-and-reapproval).
