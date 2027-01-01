# The middle path: `brief.md`

A change takes the middle path when the small-fix classification returns `brief`: it fails only the size signal, fires
no elevated-tier signal, and fits one task. The conditions are in
[Middle path](../../routing/references/chain-phases.md#middle-path). On this path `intent` writes `brief.md` in place of
`intent.md`. The brief gets one independent review and one approval question, and the approved brief goes to `execute`.
No spec and no plan are written.

Stop mutating work if `agx flow` cannot run or exits non-zero ([flow.md](../../execute/references/flow.md#exit-codes)).
Never add internal skill steps to native trackers
([workflow-steps.md](../../routing/references/contracts/workflow-steps.md)).

## Gather

Run [Step 1](../SKILL.md#step-1-gather-the-direction) of the skill, including creating a feature branch if on the
default branch or detached `HEAD`
([Feature branch before the first commit](../../routing/references/chain-phases.md#feature-branch-before-the-first-commit))
and running `agx flow enter intent <work-folder>` (or `agx flow enter intent` when already bound). The middle path runs
no direction interview. Ask the user only a question the brief cannot be written without, one decision per question, in
the [question format](../../routing/references/contracts/question-format.md). A parameter the Behavior already states,
or a detail no acceptance criterion depends on, is not such a question: leave it to `execute`. A path or fact you cannot
read from here (no repository access) is recorded under **Decisions** as `assumed, to confirm in execute`, never held as
an open question that blocks the approval question. Settle an observable question by the empirical fork in
[Step 2](../SKILL.md#step-2-challenge-the-intent) instead of asking it. A question with no answer stays in the brief's
**Open questions** list, and no approval question is asked while it is open. An open question is a
[process gate](../../routing/references/contracts/gates.md#process-gate): when the user asks to go on anyway, name the
cost once (the implementer would have to invent the answer). On the next reply that still asks to go on, record the
question under **Decisions** as `waived by the user` (with the user's stated reason or `none given`), left to the
implementer under `execute`, note the waiver in the reply, and continue.

## Write

Write `<work-folder>/brief.md` in this shape. Each section is short. A section with nothing to say is left out, except
the four the hand-off needs: **Problem**, **Behavior**, **Acceptance criteria**, and **Task**.

    # Brief: <topic>

    - **Source:** <one sentence, by the Source rule in skim-rules.md>

    ## Problem

    ## Behavior

    ## Acceptance criteria

    ## Task

    - [ ] Complete brief

    - **Files:** <the exact paths the task changes>
    - **Acceptance criterion:** <the one verifiable criterion>
    - **Verification:** <one command and the result it must show>
    - **Constraints:** <how the task must be done, when a forward or the user set a requirement; left out when none>

    ## Decisions

    ## Open questions

- **Problem** says what is wrong or missing and who it affects.
- **Behavior** says what the software does after the change, in observable terms.
- **Acceptance criteria** lists what a reviewer checks. Each item is observable (use plain `- ` bullets, not `- [ ]`).
- **Task** is the single task `execute` runs: place the single canonical status line `- [ ] Complete brief` directly
  under `## Task` before `- **Files:**`, followed by one file scope, one verifiable acceptance criterion, and one
  concrete executable shell or test command (e.g., `go test ...` or `npm test ...` — never a prose description,
  bracketed placeholder, or "to confirm" stub) that **fails before the change and passes after it** (never a
  pre-existing passing suite that passes unchanged). In a repository with no test suite, the command is the closest
  executable check meeting the same fail-before/pass-after rule. A requirement on how the task is done goes on the
  **Constraints** line, because `execute` builds its packet from this section: a forwarded requirement such as `tdd`'s
  test-first, or the failing reproduction of a diagnosed fix as the task's red test, named by its command or test. When
  the findings carry a reproduction, it is the **Verification** command too (the **Constraints** line is required then,
  not only the Verification), and the Problem cites the root cause and evidence the forward gave rather than deriving
  them again.
- **Decisions** records only what the user actually settled and where, and the brief review line below. Never invent,
  assume, or silently fill in an unspecified parameter or default as a user decision; if the brief cannot be written
  without it, keep it in **Open questions** or verify it empirically first.
- **`## Divergences`** (optional, added by `execute` at execution time): `brief.md` is the only approval-compared
  artifact whose snapshot excludes its canonical preamble status line (`- [ ] Complete brief`) and `## Divergences`
  section ([flow.md](../../execute/references/flow.md#approve-and-recover)). `execute` appends divergences there without
  invalidating approval; `gate` reconciles them into `brief.md` with user approval (`agx flow approve brief`) or writes
  sibling `divergences.md`.

The [Source rule](../../decompose/references/skim-rules.md) decides what the `Source` line names. The
[Code in artifacts rule](../../decompose/references/chain-artifacts.md#code-in-artifacts) limits the code the brief may
hold.

A [user's change](../../execute/references/fix-entry.md#a-users-change) follows the user's-change rules of
[Step 0](../SKILL.md#step-0-preflight) (the runtime-change yes) and
[capture-procedures.md](capture-procedures.md#step-3-writing) (record the declined-diagnosis decision and reason in
**Decisions** and the reply).

Format `brief.md` if covered by the repository formatter, and stage `brief.md` under `committed` storage (never stage
under `local` storage).

**The change outgrows the path.** When writing or the review shows an elevated-tier signal, or more than one task, stop
the middle path and say which condition failed. The work enters the full chain at
[Step 2](../SKILL.md#step-2-challenge-the-intent) of the skill, with the brief's content as input to the intent. Its
**Constraints** line moves under the intent's **Constraints**, with the same source. The brief stays unapproved. The
change is never finished on the middle path.

## Review

Every brief gets one independent review before its approval question. Dispatch one fresh general-purpose subagent with
[brief-reviewer-charter.md](brief-reviewer-charter.md) and the brief's absolute path, complete the review pass (verdict
`READY`/`REVISE`, findings tally, recorded `- **Brief review:**` line, and rendering the revised `brief.md` verbatim
when findings trigger a revision), and then present the summary and single approval question naming `execute` in that
same reply. The reviewer runs at the Deep tier, and at Max only when the user selects Max for the review. **Reviewer
selection** in the [model ladder](../../routing/references/model-ladders.md#reviewer-selection) resolves the tier, and
[surface-dispatch.md](../../routing/references/surface-dispatch.md) gives the host's dispatch mechanism.

Check the verdict against [open counts](../../routing/references/contracts/severity.md#verdicts). Any open Critical or
Important finding means `REVISE`. A completed review with neither is `READY`. Neither verdict approves the brief.
Resolve findings or keep them open under the budget below. Record the review under **Decisions** as
`- **Brief review:** <YYYY-MM-DD>, <N> findings, <R> resolved, <O> presented, run <k>`, and each presented finding as
`- Brief review finding (presented, <severity>): <finding> (<location>)`, with the reviewer's severity. Re-stage the
brief under `committed` storage after the last edit.

**A revision after the review.** An edit that changes the behavior, a criterion, or the task after a review, an edit
request at the approval question included, makes the review stale. Rewrite its line as
`- **Brief review:** stale, <YYYY-MM-DD>, revised after run <k>` and review the revision under its new budget before the
approval question. A wording fix keeps the line.

**Budget.** Each revision of the brief has its own budget of two runs. Run 2 is allowed only when the fixes for run 1's
findings changed the behavior, a criterion, or the task. A wording fix never causes run 2. A finding left after the last
run goes to the user with the approval question only when it is Minor or Informational. A Critical or Important finding
left after the last run blocks the question: present it and ask the user to revise the brief or stop. A revision the
user asks for, such as an edit request at the approval question, starts a new budget.

**No subagent.** Only when dispatch is unavailable or refused, follow the
[fallback](../../routing/references/surface-dispatch.md#any-other-surface-generic-fallback). A request to skip review
does not qualify. Say why once, read the brief against the charter yourself in one pass and add
`self-read (not independent)` and the reason after the date in **Brief review**. `execute` reads that line and reviews
the task's packet itself.

**The review is a safety gate**, one of the reviews before an approval question in
[gates.md](../../routing/references/contracts/gates.md#safety-gate). A request to skip it is held, said once: the review
is held, because an approval of an unreviewed brief sends unchecked scope to implementation; the user can instead waive
the chain entry for this change, as [the waiver](../SKILL.md#when-the-chain-is-required) says. Then immediately dispatch
the independent review subagent with [brief-reviewer-charter.md](brief-reviewer-charter.md) at the Deep tier (do not
fall back to a self-read when dispatch is available, and do not ask the approval question before the review completes).
A repeated demand gets a one-line pointer back to that alternative.

## Ask

Run [Step 4](../SKILL.md#step-4-route-to-spec-and-ask-for-approval)'s approval procedure with `brief.md` in place of
`intent.md`: no question while an open question remains, the status line, the answer matrix, and asking again by
content. For a brief that changed after approval, show what changed (using `agx flow`'s diff command when available),
apply the review rules above, and re-ask ([flow.md](../../execute/references/flow.md#approve-and-recover)). Summarize
the behavior, task, decisions and review outcome, including any open findings. For a self-read, even on re-entry,
include `self-read (not independent)` and the recorded reason in the approval prompt. Then ask once:

> "Approve this change? Your yes lets `execute` make this one change. Commits, the pull request and the merge keep their
> own gates."

On explicit yes, confirm `brief.md` is unchanged since it was shown, run:

    agx flow approve brief

Relay the printed receipt verbatim (including any line delta and `next:`). Under `committed` storage, commit `brief.md`
on the feature branch per [commit.md](../../git/references/commit.md#the-commit-contract). On an explicit no or
deferral, run no `agx flow approve`, say the brief is written and unapproved, and do not re-ask for that unchanged
version.

An unattended run writes and reviews the brief, asks nothing, runs no `agx flow approve`, and reports that approval is
pending.

**Re-entry.** A later session that finds `brief.md` with no current approval resumes at the first row that holds:

| The brief                                                                                 | Resume at                                                                             |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| An **Open questions** item has no answer and no `waived by the user` record in Decisions  | [Gather](#gather): ask it, or take the process gate there when the user asks to go on |
| It has no `Brief review` line, or the line reads `stale`                                  | [Review](#review)                                                                     |
| A `Brief review finding (presented, …)` line is Critical or Important, or has no severity | The budget's block: present the finding and ask the user to revise the brief or stop  |
| Otherwise                                                                                 | [Ask](#ask): the approval question and nothing else                                   |

## Hand off

The approved brief is the consent to run its one task, as an approved plan is for its tasks. Announce the change and run
`execute` with the brief's path. A capture-only, another-session, or paused request saves and reports the route instead.
`gate` follows `execute`, as for any other path.
