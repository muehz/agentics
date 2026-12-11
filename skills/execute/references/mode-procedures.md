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
cost preview, and its one re-run.

### Mode switching after a redirect

Show other modes only after the user stops or redirects a running run and asks for a different style: one question in
the [question format](../../routing/references/contracts/question-format.md), a recommendation from why they redirected,
and a resume from the last verified boundary.

## Step 0: Preflight

### Input classification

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

Read `agx flow status --folder <plan folder>` and its `approvals:` and `hashes:` lines. The artifact is `brief.md` for a
brief and `plan.md` otherwise. Read the rows in order; the first match wins.

| Order | State                                                                              | Do                                                                                                                                                                        |
| ----- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | The latest `review plan` row reports open blocking findings with no later `ok` run | Hold: the plan review is a safety gate. Say what is held and why, and offer `decompose` to revise it.                                                                     |
| 2     | `current`                                                                          | Approved. Run.                                                                                                                                                            |
| 3     | `stale` or `unconfirmed here`                                                      | Present the artifact by path and hash, ask one approval question, and follow [Stale approvals and reapproval](flow-approval-and-audit.md#stale-approvals-and-reapproval). |
| 4     | No approval, and the user told execute in their own words to run this plan or task | That is the approval. Show the path and hash before Step 1 sub-step 6 writes the row.                                                                                     |
| 5     | No approval, and execute was selected by `routing` or forwarded by another skill   | Forward to `decompose`, whose approval question this is ([forwarding.md](../../routing/references/forwarding.md#target-classification)).                                  |
| 6     | Otherwise (for example, only a claim that someone else approved)                   | Ask the user once whether they approve.                                                                                                                                   |

- The words and form never matter: `/agentics:execute <plan>`, "looks good, build it", and "just do it" in reply to the
  question all approve ([approval.md](../../routing/references/contracts/approval.md)).
- "Yes, but change X" is an edit request: send the change to `decompose`, which revises the plan and asks again; the
  approval binds the revised text.
- A no writes `approve <artifact>` with status `declined` and evidence `none`, and the same text is not asked about
  again.
- An unattended run ([unattended.md](../../routing/references/contracts/unattended.md)) cannot ask: it writes a `pause`
  row and reports the artifact as unapproved.

**The spec on the routine tier.** When the work folder holds a `spec.md` and `approvals:` lists no current `spec.md`,
the plan is not approved alone. On the routine tier ([vocabulary.md](../../routing/references/contracts/vocabulary.md))
ask the one combined question that approves the spec and the plan together, and on yes write both rows, each with its
own `--expect-blob`. On the elevated tier, forward to `spec`, resumed at its approval step. A brief stands in for the
spec and the plan, so a brief run reads only `approve brief.md`.

### Resume reconciliation

Before any dispatch, reconcile the branch with the trail. Read `unaccounted:` and `mismatch:` from `flow status`, and
run `git status --porcelain`. Read the rows in order; the first match wins:

1. A `mismatch:` line: show it, and on the user's yes write the repair row it needs (`auto:<sha>` for the commit), as
   [The commit check](flow-approval-and-audit.md#the-commit-check) says.
2. An unaccounted commit that the stack filter of **The boundary check** keeps, or a dirty working tree outside the work
   folder: stop and ask the user what it is. A commit the user made or directed gets its `commit user` row.
3. A `verify <task>` row with status `pending`: that task resumes at its review group's quality review.
4. Otherwise: resume at the first task whose latest `verify` row is not `ok` and that has no `drop` row.

## A diagnosed fix

`diagnose` enters execute in the same session with the root cause, the evidence, the failing reproduction, and the test
seam. Read the rows in order; the first match wins:

1. **The bug blocks a task of a plan running on this branch.** Ask one question: add the fix to this plan as one task?
   On yes, append a `## Divergences` entry to `plan.md` that adds the task with its packet, write its `diverge` row with
   `--entry last`, and run it through Step 1 sub-steps 7 to 10 and Step 2 like any task, with the reproduction as its
   red test. On no, the blocked task stays `blocked:`.
2. **Every small-fix signal holds and no flow covers the branch.** Run [The `fix` entry](../SKILL.md#the-fix-entry); the
   reproduction is its red test.
3. **Otherwise.** Forward to `intent` with the findings, which writes a brief when the middle path applies and starts
   the chain when it does not. Pass the findings so nothing is derived again.

Diagnose's three-attempt limit holds across implementers: see [two-strike-stop.md](two-strike-stop.md).

## Step 1: Load, review, and compute waves

1. **Read and check coverage.** Read the plan, the brief, or the inline tasks. Open the standing-orders register
   ([standing-orders.md](standing-orders.md)). Check coverage: the latest `note coverage` row in `agx flow status` holds
   the result (a coverage re-check on an approved plan writes that row and leaves the plan unedited). Status `failed`
   names the blocking items in its `why`; `ok` means none block. With no such row, read the `**Coverage:**` line in
   `## Provenance`: its `blocking:` field names the items, and `blocking: none`, `n/a — …`, or no line means none block.
   Blocking items stop the run before anything else: name them and go to `decompose`. An item under the line's `waived:`
   field, or named in a `waive coverage` row later than the result, never stops the run.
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
       done, release each later-wave task that has no edge into that wave while the wave's group review runs.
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

6. **Record the run.** Everything that could refuse the plan has now passed. In order:
    1. Apply [The work-item branch](../../git/references/branch.md#the-work-item-branch): on a detached HEAD or a branch
       on the resolver's `protected` line, create the feature branch with no question and announce its name.
    2. When the invocation approved the artifact, or Step 0 asked and the user said yes, write the approval through
       **Plan approval record** ([standing-orders.md](standing-orders.md)) with the hash the user was shown. For a
       brief, the same steps write `approve brief.md`.
    3. Confirm unrecorded standing orders as [standing-orders.md](standing-orders.md) says. A brief has none to confirm:
       its orders are inside its approved text.
    4. Load [plan-divergence-and-trail.md](plan-divergence-and-trail.md), which holds the row forms. Write the run's
       `enter run` row, then run `agx flow bind --folder <plan folder>`. It binds this branch once and writes nothing
       when the branch is already bound.
    5. In a committed work folder, commit the plan and `state.tsv` in one artifact-only commit when either has an
       uncommitted change. A local work folder is never staged.

    When a write or the commit fails, stop before the first dispatch and report it.

7. **Tiers.** Assign each task a model tier ([execution-rubrics.md](execution-rubrics.md#model-tiers)) and apply the
   first clear model, effort, or tier instruction within its scope.
8. **Stage 1.** Apply [stage-1-dispatch-rule.md](stage-1-dispatch-rule.md) to every task. For an inline task, a tier
   this run assigned at sub-step 7 counts as its stated **Tier**; a task of an untrusted plan still takes Stage 1. Run
   the self-containment check for each skip. Dispatch every required Stage 1 reviewer now, for every wave, in batches no
   larger than the surface's limit
   ([Concurrency and overlap](../../routing/references/surface-dispatch.md#concurrency-and-overlap)). A packet is
   reviewed against the plan, not a diff, so later waves do not wait.
9. **Preview.** Print the [dispatch preview](execution-rubrics.md#dispatch-preview). Do not wait.
10. **Native tasks and todo list.** Load the tasks into the host's task tool as
    [native-plan-projection.md](../../routing/references/native-plan-projection.md) defines. A task whose latest
    `verify` row is `ok` is seeded as done; one with a `drop` row is seeded as dropped. Track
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
