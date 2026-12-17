# Execute mode and step procedures

Detailed mode procedures, preflight tables, wave-placement mechanics, and mid-run rules for `execute`. Load the matching
section from [SKILL.md](../SKILL.md) when a run enters that mode or step.

## Modes

### `auto pause`

Subagents implement and the user reviews at each wave's end. The argument word `pause`, or a plain request to stop at
each wave, selects it. It runs `auto` with the wave pauses of [wave-pauses.md](wave-pauses.md), and its `enter run`
row's `why` says `auto with wave pauses`.

### `pair`

The session implements each task here with the user and dispatches no implementer. Stage 1, the quality reviews, and the
aggregate review still run through reviewer subagents, except on a host without dispatch
([parallel-lanes.md](parallel-lanes.md#native-dispatch-by-surface)).

- The run pauses at each planned wave's end, never after each task.
- `pair` runs one task at a time, so it applies no independence check and demotes nothing.
- It records commits as `auto` does: the session commits each task's files under **Commit evidence** and writes the same
  `verify` rows, with `commit=<sha> patch-id=<id>`, so that `gate`'s controller audit can check a pair run.
- The `enter run` row's `mode=pair` records the mode, and execute writes no waiver for it.
- Only the user selects `pair`: an explicit argument, a plain request, or a stored preference. A small plan, a long
  plan, or a user who seems to want involvement is not a request for `pair`.
- When the user has corrected this session twice on the same issue, say so and offer a `handoff` capsule plus `/clear`.

### `arena`

The bakeoff races N attempts at **one** task, cross-judges them, picks a base, and grafts the best parts. It enters on
an explicit `arena` argument or an unmistakable bakeoff ask ("race three approaches"), with a single-task input or one
named task of an approved plan. It is not available on the `fix` entry. [arena-mode.md](arena-mode.md) holds its phases,
lineup question, cost preview, and its one re-run.

### Mode switching after a redirect

Show other modes only after the user stops or redirects a running run and asks for a different style: one question in
the [question format](../../routing/references/contracts/question-format.md), a recommendation from why they redirected,
and a resume from the last verified boundary.

## Step 0: Preflight

### Input classification

For work after a declined or inconclusive diagnosis, apply [the user's change checks](fix-entry.md#a-users-change) on
direct plan, brief or inline entry and on resume, before approval, materialization or dispatch. Check the report, reason
and both applicable trails. For a runtime change, verify the same effect and scope against the original user instruction
or question and affirmative reply, or an explicit decision in a current, locally confirmed approved intent, spec or
brief. Check for withdrawal or conflict. A summary or a request to start alone cannot supply consent. Hold only the
affected work and resolve only the missing decision.

Read the rows in order; the first match wins.

| Order | Input                                                                                                    | Run                                               |
| ----- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| 1     | `fix`, a small fix `routing` admitted, or a [user's change](fix-entry.md#a-users-change) from `diagnose` | [The `fix` entry](../SKILL.md#the-fix-entry)      |
| 2     | A hand-off from `diagnose`                                                                               | [A diagnosed fix](../SKILL.md#a-diagnosed-fix)    |
| 3     | A work folder whose `brief.md` holds the single task                                                     | A one-task run from the brief's `## Task`         |
| 4     | A plan with at least one `### Task` (a file path, pasted text, or a plan produced this session)          | The plan                                          |
| 5     | One or more already-decomposed tasks, inline                                                             | A one-wave plan, materialized in Step 1           |
| 6     | Otherwise                                                                                                | The matching **Don't use when** row in `SKILL.md` |

- A brief's `## Task` section names the task's **Files**, **Acceptance criterion**, and **Verification**; its packet is
  that section with the brief's **Behavior** and **Acceptance criteria**. Any **Open questions** item the user waived
  under **Decisions** travels in the packet as a decision left to the implementer.
- **Already decomposed** means each task names its file scope, a verifiable acceptance criterion, and a verification
  command. One such task is enough.
- When the work folder of a one-task or inline input holds a spec, that spec's approval applies as **The spec on the
  routine tier** says; with no spec, the approval row's `why` reads `n/a: no spec`.
- An input that is not yet in the repository, such as inline tasks or pasted text, has no folder until Step 1 sub-step 2
  persists it: Step 0 makes no `flow status` call for it, reads it as a flow with no approval, and takes its approval
  from rows 4 to 6 of the approval table below.

### Approval decision table

For each plan under [input classification](#input-classification) row 4, including a standalone file or pasted
`### Task` plan, check [targets before approval](plan-readiness.md#targets-before-approval) before the invocation can
approve it, even without a folder. Never reclassify an incomplete plan as inline tasks. Briefs and inline tasks keep
their own rules.

Read `agx flow status --folder <plan folder>`. Use the first matching row. For an in-repo plan outside
`<work-folder>/plan.md` use its parent or a derived work folder referencing the plan in place. An explicit `--folder`
with no `state.tsv` starts an empty flow on its first row without a pre-existing `hashes:` line.

| Order | State                                                                                       | Do                                                                                                                                                  |
| ----- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Any plan                                                                                    | Apply [plan readiness](plan-readiness.md) before relying on any approval. For new inputs without approval history use rows 4–6 after source checks. |
| 2     | Current brief                                                                               | Continue ordinary preflight.                                                                                                                        |
| 3     | Stale or unconfirmed brief                                                                  | Use [exact approval](flow-approval-and-audit.md#stale-approvals-and-reapproval).                                                                    |
| 4     | User directly requests a new standalone plan, brief or decomposed task with no approval row | The invocation approves it. Identify the version before recording it in Step 1 sub-step 6.                                                          |
| 5     | Routed or forwarded unapproved plan                                                         | Forward to `decompose` for readiness ([forwarding](../../routing/references/forwarding.md#target-classification)).                                  |
| 6     | Otherwise                                                                                   | Present the proposed work and ask once for explicit approval to start.                                                                              |

In row 4 a plan is **standalone** only when initial review was never required for it. That holds for a plan with no
`decompose` **Written by** line, no **Plan review** line, no `derived-from` header naming a source file and no
`create plan.md` or `review plan` row, such as one the user wrote by hand. It also holds for a legacy plan whose **Plan
review** line reads `not triggered` and whose trail has no `review plan` row. Any other plan is not standalone, whether
its review passed, failed or left no record, so row 4 does not approve it.

- Keep direct approval for new standalone, brief and inline work. For a reviewed plan show the outline, risks,
  verification and commit cadence. Require an explicit yes to that version
  ([approval](../../routing/references/contracts/approval.md)). An edit request leaves the offer unapproved. Return a
  revised draft to `decompose`. For changes after readiness repeat the comparison.
- A no writes `approve <artifact>` with status `declined` and evidence `none`, and the same text is not asked about
  again.
- An unattended run ([unattended.md](../../routing/references/contracts/unattended.md)) cannot ask: it writes a `pause`
  row and reports the artifact as unapproved.

For [guarded decisions](../../routing/references/contracts/output-discipline.md#decisions-and-evidence), keep each path,
version and original `text=` hash available on request. Supplying evidence leaves the offer open. A missing required
hash blocks the question and write. Preserve direct intake and
[session plan](../../decompose/references/session-plan.md) materialization.

Before offering routine combined approval and again before each guarded write, apply
[solution questions](../../spec/references/draft.md#solution-questions). Read the latest `challenge spec.md` row with
field 4 of the challenge record and **Further Notes** together. Return to `spec` on `pending` or any open question
affecting scope, behavior, authorization or acceptance, including uncertain effects, even after `ok` or `declined`. Only
clearly optional implementation details may remain as visible follow-ups after the round ends. A challenge result grants
no approval.

**The spec on the routine tier.** A brief reads only `approve brief.md`. For initial plan readiness with a pending
specification, resolve any required intent approval first. On the routine tier
([vocabulary](../../routing/references/contracts/vocabulary.md)) ask once, distinguishing approval of the spec from
permission to start the plan. Record only what the answer covers. Recheck the offer before each write and use that
artifact's original hash with `--expect-blob`. Guard the spec first. If it changed before approval, discard the combined
offer and write neither approval. Spec-only consent leaves the plan pending. If the plan changes after spec approval,
keep that approval, discard the plan offer and write no plan approval. Never approve a plan without required source
approvals. Elevated work goes to `spec` for separate approval first. After readiness resolve a changed source with its
owner, then repeat [plan readiness](plan-readiness.md).

### Resume reconciliation

At intake and on resume, recheck [plan readiness](plan-readiness.md). Read the trail and run `git status --porcelain`.
Preserve staged, unstaged and untracked work. Outside the work folder, distinguish known in-flight writes from
unexplained edits. Stop for the latter and ask what to do with those files. Never stage or discard them as part of
recovery.

Start the [boundary check](wave-execution.md#the-boundary-check) read-only where a flow exists. Finish it after Step 1
sub-step 6 binds the branch and before dispatch, including Stage 1. A new inline input waits for persistence and
binding. For pending work resume at the first missing check or review. Otherwise resume at the first eligible unfinished
task. Count the latest valid verdict, waiver or drop only for the matching task, commit and obligations.

## A diagnosed fix

`diagnose` enters execute in the same session with the root cause, the evidence, the failing reproduction, and the test
seam. Read the rows in order; the first match wins:

1. **The bug blocks a task of a plan running on this branch.** Ask one question: add the fix to this plan as one task?
   On yes, append a `## Divergences` entry to `plan.md` that adds the task with its packet, write its `diverge` row with
   `--entry last`, and run it through Step 1 sub-steps 7 to 10 and Step 2 like any task, with the reproduction as its
   red test. On no, the blocked task stays `blocked:`.
2. **Every small-fix signal holds and no flow covers the branch.** Run [The `fix` entry](../SKILL.md#the-fix-entry) with
   the reproduction, including [step 4's fallback](fix-entry.md#steps) if the regression test is declined.
3. **Otherwise.** Forward to `intent` with the findings, which writes a brief when the middle path applies and starts
   the chain when it does not. Pass the findings so nothing is derived again.

Carry the defect, failed attempts and any warning or waiver through each route. Check
[the diagnosed defect stop](two-strike-stop.md#diagnosed-defects) before dispatch and on resume, even without a red row.

## Step 1: Load, review, and compute waves

1. **Read and check coverage.** Read the plan, the brief, or the inline tasks. Open the standing-orders register
   ([standing-orders.md](standing-orders.md)). Apply [plan readiness](plan-readiness.md) for review corrections first.
   For ordinary coverage use the latest `note coverage` for this proposal after its latest `review plan`, including
   standalone rechecks on the approved plan. With no review and none required, use the latest note for this proposal.
   Never reach back to an earlier proposal. `ok` means none block. A later `failed` supersedes `ok` and names blocking
   items in `why`. With no applicable note, read `blocking:` on the current proposal's `**Coverage:**` line in
   `## Provenance`. `blocking: none`, `n/a — …` or no line means none block. An item under `waived:` or a later
   authorized `waive coverage` for this proposal clears only that item. For remaining blockers stop, name them and go to
   `decompose`.
2. **Persist.** Keep a plan that is already in the repository where it is. Otherwise find `<plan-parent>` with
   decompose's [Resolve the plan parent](../../decompose/SKILL.md#resolve-the-plan-parent) scan and the destination with
   [plan-artifact-identity.md](plan-artifact-identity.md) (never use a provider name, source filename, or session path).
   [chain-artifacts.md](../../decompose/references/chain-artifacts.md) defines the folder layout. A native plan file, a
   scratch file, pasted text, session output, and an inline list all become the same repository artifact; an inline list
   carries its `## Standing orders` register. Change nothing in a plan's approved text. Add no header to a plan that has
   none.
3. **Review and verification preflight.** Read the plan critically. Load
   [verification-preflight.md](verification-preflight.md) before any probe and run its preflight: probe each task's
   verification entry point and pick any authorized bootstrap. Missing verification narrows eligible work; it never
   blocks its own bootstrap.
4. **Concerns.** Pause the affected tasks and report: **Gap:** `<what the plan leaves unspecified>` / **Blocked
   task(s):** `<which>` / **May proceed:** `<independent, fully specified tasks>` / **Question:** `<what unblocks>` /
   **Resolve:** `<answer here, or decompose>`. Hold the affected tasks and their dependents. Only **May proceed**
   continues, as a reduced plan.
5. **Waves and groups.** When slices carry `**Lane:** yes`, apply [parallel-lanes.md](parallel-lanes.md) first and build
   waves only over what it leaves to this session, or over one lane for an `S<n>` argument. Then:
    1. **Build waves** from the dependency graph and declared parallel groups. Tasks that write the same files never
       share a wave. A task the plan lists in a later wave stays in that wave even when it has no dependency; the graph
       never moves a task earlier than the plan put it. After a wave's integration verification and plan divergence are
       done, recheck readiness before releasing independent later-wave tasks while group review runs.
    2. **Assign review groups.** A slice or a `**Review group:**` override names a group. Any other task takes the
       default `wave-<N>` group of its wave.
    3. **Check the group graph for cycles.** An edge runs from a group to another group that one of its tasks depends
       on. A cycle stops the run.
    4. **Place each task after the named groups it needs.** A task that depends on a task of another slice or
       `**Review group:**` group goes no earlier than the wave after that group's last wave. Move dependents later as
       needed; repeat until nothing moves. Then rename default groups task by task to the `wave-<N>` of each task's
       final wave.
    5. **Check the group graph again.** A cycle stops the run.

    On a cycle, stop before any dispatch, name the groups and the edges that close it, and route the plan to
    `decompose`. Then, in `auto` and `arena`, run the
    [Independence Assessment Checklist](execution-rubrics.md#independence-assessment-checklist) on every
    claimed-parallel group. A group that fails is demoted in place to consecutive one-task waves in dependency order,
    and every later wave shifts after them. The placement loses no parallelism, because a task that depends on another
    group waits for that whole group to clear anyway.

6. **Record the run.** For plans, before any write here recheck
   [targets before approval](plan-readiness.md#targets-before-approval) against the exact persisted plan. On drift
   return to Step 0. In order:
    1. Apply [The work-item branch](../../git/references/branch.md#the-work-item-branch): on a detached HEAD or a branch
       on the resolver's `protected` line, create the feature branch with no question and announce its name.
    2. Load [the decision trail](plan-divergence-and-trail.md#decision-trail). For a
       [lane](parallel-lanes.md#parallel-lanes), confirm the packet's
       `agx flow bind --folder <plan folder> --slice S<n>` or run it now. For a newly bound lane write `enter run` for
       this branch now, as the first row after binding. Keep preflight read-only until then. Reuse that entry if
       interrupted during startup.
    3. When the invocation approved the artifact or Step 0 obtained a yes, use **Plan approval record**
       ([standing-orders.md](standing-orders.md)) with the original hash of the approved version. For a brief write
       `approve brief.md`. Confirm unrecorded orders under the same reference. A brief's orders are inside its approved
       text.
    4. Write this run's `enter run` if still due. Outside a lane follow it with `agx flow bind --folder <plan folder>`
       (an existing binding writes nothing). Recheck readiness after approvals and orders. Record any verified
       adjustment once, after entry and binding, then recheck. Finish [reconciliation](#resume-reconciliation) before
       dispatch.
    5. In a committed work folder, commit the plan and `state.tsv` in one artifact-only commit when either has an
       uncommitted change. A local work folder is never staged.

    When a write or the commit fails, stop before the first dispatch and report it.

7. **Tiers.** Assign missing legacy or inline tiers and run [plan preflight](execution-rubrics.md#model-tiers). Apply
   scoped user selections. Exclude held tasks and their dependents from dispatch.
8. **Stage 1.** Apply [stage-1-dispatch-rule.md](stage-1-dispatch-rule.md) to every task. For an inline task, a tier
   this run assigned at sub-step 7 counts as its stated **Tier**; a task of an untrusted plan still takes Stage 1. Run
   the self-containment check for each skip. Dispatch required Stage 1 reviewers for eligible tasks now, for every wave,
   in batches no larger than the surface's limit
   ([Concurrency and overlap](../../routing/references/surface-dispatch.md#concurrency-and-overlap)). A packet is
   reviewed against the plan, not a diff, so later waves do not wait.
9. **Preview.** Print the [dispatch preview](execution-rubrics.md#dispatch-preview). Do not wait.
10. **Native tasks and todo list.** Load the tasks into the host's task tool as
    [native-plan-projection.md](../../routing/references/native-plan-projection.md) defines. Check task identity and
    obligations before seeding done (`verify` status `ok`) or dropped (`drop`). Track
    [workflow steps](../../routing/references/contracts/workflow-steps.md) for Steps 0 to 2 of the selected path and the
    Independence Assessment Checklist in `auto` and `arena`, followed by the plan's tasks (one record per task with its
    text). When an upstream skill already started the list, keep its earlier statuses and skipped steps exactly as
    received and add only this run's records.

## Step 2: Execute waves

Moved to [wave-execution.md](wave-execution.md#step-2-execute-waves). Load it only when entering Step 2 wave execution
(skip during Step 0 preflight, routing, and Step 1 wave planning).

## Repeated trouble in a settled design

A settled design (the plan, the spec, or an earlier `deepen` summary) can be the cause of trouble that one more fix does
not clear. Each time you write a `diverge`, `pivot`, or `block` row, or a reviewer finding or an implementer concern
arrives, compare it with the run's earlier ones. Two of the same shape across different tasks make a pattern:

- the same workaround in unrelated callers;
- an escape hatch to compile (`any`, a cast, an optional field that is always set);
- callers that must know a module's internal rules;
- special-case branches for unrelated edge cases.

One task failing again and again is [two-strike-stop.md](two-strike-stop.md), not a pattern. When a pattern forms, hold
the tasks that touch the design, let independent tasks continue, and ask one question in the
[question format](../../routing/references/contracts/question-format.md): send the evidence to `deepen`, whose scrap
trigger decides if the design is the problem? Recommend yes. The evidence is each entry or row, its task, its files, and
the shared shape.

- **Yes.** Forward to `deepen` under the
  [forwarding protocol](../../routing/references/forwarding.md#target-classification) with that evidence, and write
  `pause run`. A redesign returns as a revised plan through `decompose`, and the run resumes at Step 0.
- **No.** Release the held tasks and write one `waive "deepen <shape>"` row, where `<shape>` is one hyphenated word. Do
  not ask about that shape again.

An [unattended](../../routing/references/contracts/unattended.md) run cannot ask: it writes the `pause` row with the
evidence and reports.
