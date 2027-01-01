# Execute mode and step procedures

Detailed mode procedures, preflight tables, wave-placement mechanics, and mid-run rules for `execute`. Load the matching
section from [SKILL.md](../SKILL.md) when a run enters that mode or step.

## Modes

### `auto pause`

Subagents implement and the user reviews at each wave's end. The argument word `pause`, or a plain request to stop at
each wave, selects it. It runs `auto` with the [wave pauses](wave-pauses.md).

### `pair`

The session implements each task here with the user and dispatches no implementer. Stage 1, the quality reviews, and the
aggregate review still run through reviewer subagents, except on a host without dispatch
([parallel-lanes.md](parallel-lanes.md#native-dispatch-by-surface)).

- The run pauses at each planned wave's end, never after each task, and ALWAYS runs the **group quality review** of
  every review group this wave completed (one quality reviewer per completed review group — never per-task and never
  deferred to close-out) and any triggered aggregate review or evidenced skip **BEFORE** saying `"Ready for feedback."`
  — including on the final wave before offering `/agentics:gate` (naming any multi-wave spanning group whose review is
  still pending).
- `pair` runs one task at a time, so it applies no independence check and demotes nothing.
- Use the same task commits, verification, evidence and progress updates as `auto`.
- Only the user selects `pair`: an explicit argument, a plain request, or a stored preference. A small plan, a long
  plan, or a user who seems to want involvement is not a request for `pair`.
- When the user has corrected this session twice on the same issue, say so and offer a `handoff` capsule plus `/clear`.

### `arena`

The bakeoff races N attempts at **one** task, cross-judges them, picks a base, and grafts the best parts. It enters on
an explicit `arena` argument or an unmistakable bakeoff ask ("race three approaches"), with a single-task input or one
named task of an approved plan. A request for one named task runs that task only; in a run of the whole plan the other
tasks go on. It is not available on the `fix` entry. Both the synthesis note **and** the separate quality review must
complete before merging. Once the lineup is named (on turn 1 or turn 2), deliver the complete arena flow end-to-end
(worktree fan-out, candidate dispatches, cross-judge, graft implementer at the task's target, quality review + synthesis
note, merge, isolated verification, cleanup) — never stop after `git worktree add` or `"Blocked before fan-out"`. An
unattended run with no lineup holds only the arena task and its dependents; a run of the whole plan emits the
independent tasks' preview, packets, and commands now. [arena-mode.md](arena-mode.md) holds its phases, lineup question,
cost preview, and its one re-run.

### Mode switching after a redirect

Show other modes only after the user stops or redirects a running run and asks for a different style: one question in
the [question format](../../routing/references/contracts/question-format.md), a recommendation from why they redirected,
and a resume from the last verified boundary.

## Step 0: Preflight

Take the matching case of [Check the session first](../SKILL.md#check-the-session-first) before anything below.

### Input classification

For work after a declined or inconclusive diagnosis, apply [the user's change checks](fix-entry.md#a-users-change) on
direct plan, brief or inline entry and on resume, before approval, materialization or dispatch. Check the report, reason
and the original decision. For a runtime change, verify the same effect and scope against the original user instruction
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
- For standalone work verify that there is no missing upstream artifact. A brief runs alone. If both full-chain
  artifacts and a retained brief exist, follow [flow](flow.md).

### Approval decision table

Read `agx flow` and the actual artifact. Check review results, corrections, scope, authorizations and
[plan targets](execution-rubrics.md#model-tiers). A retained plan snapshot survives edits. Check changed obligations
against user decisions and repeat Stage 1 for changed packets.

| First match                                                                                                                                 | Action                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Missing required source, unresolved [solution question](../../spec/references/draft.md#solution-questions), failed review or disputed scope | Hold affected work and return to its owner. Restore missing sources. Never bypass them with `derived-from: none`.                                                                                                                                        |
| Valid current approvals                                                                                                                     | Proceed without another approval question. Handle legacy targets at task selection.                                                                                                                                                                      |
| Missing snapshots in a fresh clone                                                                                                          | Follow [recovery](flow.md#approve-and-recover) with the user, then retry entry.                                                                                                                                                                          |
| Explicit yes this session to the exact reviewed version                                                                                     | Recheck the file and record that decision at entry.                                                                                                                                                                                                      |
| Routed unapproved plan with no direct execution request                                                                                     | Forward to `decompose`.                                                                                                                                                                                                                                  |
| Otherwise                                                                                                                                   | Obtain required review and [separate approvals](../../routing/references/contracts/approval.md#plan-decisions). Return pending sources to their owners first. Show the proposal, risks, checks and commit cadence. Ask once for the user's explicit yes. |

A request to run a plan, a handoff, a claim inside a file or “Continue” to several questions cannot supply missing
approval. A change request goes back to the author. On drift show what changed before accepting a decision. Respect a
decline or deferral. Unattended, report the missing decision and hold.

### Resume reconciliation

At intake and on resume, run `agx flow` and `git status --porcelain`. Inspect the active artifact and Git history.
Preserve staged, unstaged and untracked work. Outside the work folder, distinguish known in-flight writes from
unexplained edits. Stop for the latter and ask what to do with those files. Never stage or discard them as part of
recovery.

Start the [boundary check](wave-execution.md#the-boundary-check) read-only where a flow exists, reconciling every
unaccounted commit and dirty file **before** dispatching. Finish it after Step 1 sub-step 6 binds the branch and before
dispatch, including Stage 1. A new inline input waits for persistence and binding. For an already-implemented (and
committed) task that has not cleared its review group, resume at **group quality review** (never controller verification
alone — a passing test never replaces an outstanding quality review). For other pending work resume at the first missing
check or review, else at the first eligible unfinished task. Reopen invalidated completions. Never assume a prior waiver
applies.

## A diagnosed fix

`diagnose` enters execute in the same session with the root cause, the evidence, the failing reproduction, and the test
seam. Read the rows in order; the first match wins:

1. **The bug blocks a task of a plan running on this branch.** Ask one question: add the fix to this plan as one task?
   On yes, have `decompose` add an unticked task with the reproduction as its red test and update dependencies. Resume
   through Step 0 and run Stage 1 on the changed packet. On no, keep the affected task blocked.
2. **Every small-fix signal holds and no flow covers the branch.** Run [The `fix` entry](../SKILL.md#the-fix-entry) with
   the reproduction, including [step 4's fallback](fix-entry.md#steps) if the regression test is declined.
3. **Otherwise.** Forward to `intent` with the findings, which writes a brief when the middle path applies and starts
   the chain when it does not. Pass the findings so nothing is derived again.

Carry the defect, failed attempts and any warning or waiver through each route. Check
[the diagnosed defect stop](two-strike-stop.md#diagnosed-defects) before dispatch and on resume.

## Step 1: Load, review, and compute waves

1. **Read and check coverage.** Read the plan, the brief, or the inline tasks. Open the standing-orders register
   ([standing-orders.md](standing-orders.md)). Check review corrections and the current proposal's **Coverage** and any
   newer coverage result. Honor confirmed item-specific waivers and identify them in the report. Name remaining blockers
   and return them to `decompose`.
2. **Persist.** On default or detached HEAD create
   [the feature branch](../../git/references/branch.md#the-work-item-branch) first. Keep the active work-folder plan or
   brief. For other accepted plans, even one inline task, use [plan identity](plan-artifact-identity.md) and
   [storage](flow.md#storage). Never overwrite unrelated work.

    For an explicitly approved [session plan](../../routing/references/native-plan-tracking.md#session-only-plans),
    write the approved text to `<folder>/plan.md` with `derived-from: none` and `- [ ] Complete <task-id>` under each
    task heading. Run `agx flow enter decompose <folder>`, recheck the exact decision, then `agx flow approve plan`.
    Relay the receipt and commit the artifact alone under `committed`. Never stage `local` artifacts. Use the same path
    for newly approved standalone tasks.

3. **Review and verification preflight.** Read the plan critically. Load
   [verification-preflight.md](verification-preflight.md) before any probe and run its preflight: probe each task's
   verification entry point and pick any authorized bootstrap (for a missing test harness, select `/agentics:tdd` and
   plan the stdlib test loop first). Do not dispatch or implement until entry, preview and required packet reviews
   clear. Then dispatch bootstrap work in `auto`/`arena` or perform it in-session in `pair`. Missing verification never
   blocks its own bootstrap.
4. **Concerns.** Pause ONLY the unspecified/ambiguous tasks and their dependents using the exact 5-part shape:
   `**Gap:** <what the plan leaves unspecified>` / `**Blocked task(s):** <which>` /
   `**May proceed:** <independent, fully specified tasks>` / `**Question:** <what unblocks>` /
   `**Resolve:** <answer here, or decompose>`. Take **May proceed** through the remaining steps in the same turn. Check
   first that it is a gap at all ([What doesn't hold a task](when-to-pause.md#what-doesnt-hold-a-task)).
5. **Waves and groups.** When slices carry `**Lane:** yes`, apply [parallel-lanes.md](parallel-lanes.md) first and build
   waves only over what it leaves to this session, or over one lane for an `S<n>` argument. Then:
    1. **Build waves** from the dependency graph and declared parallel groups. Tasks that write the same files never
       share a wave (non-waivable serialization). A task the plan lists in a later wave stays in that wave even when it
       has no dependency; the graph never moves a task earlier than the plan put it. After a wave's integration
       verification and plan divergence are done, recheck readiness before releasing independent later-wave tasks while
       group review runs.
    2. **Assign review groups.** A slice or a `**Review group:**` override names a group. Any other task takes the
       default `wave-<N>` group of its wave.
    3. **Check the group graph for cycles.** An edge runs from a group to another group that one of its tasks depends
       on. A cycle stops the run.
    4. **Place each task after the named groups it needs.** A task that depends on a task of another slice or
       `**Review group:**` group goes no earlier than the wave after that group's last wave; hold it until that earlier
       group's quality and integration reviews clear and then **release it automatically** (never demand a plan edit to
       add a manual `Dependencies:` line). Move dependents later as needed; repeat until nothing moves. Then rename
       default groups task by task to the `wave-<N>` of each task's final wave.
    5. **Check the group graph again.** A cycle stops the run.

    On a cycle, stop before any dispatch, name the groups and the edges that close it, and route the plan to
    `decompose`. Then, in `auto` and `arena`, explicitly run **every item** of the
    [Independence Assessment Checklist](execution-rubrics.md#independence-assessment-checklist) on every
    claimed-parallel group (never defer with `"if the checklist passes"`; compute waves in `auto` with no mode menu). A
    group that fails is demoted in place to consecutive one-task waves in dependency order, and every later wave shifts
    after them. A demotion, whatever check failed, is neither a coverage gap nor a reason for a plan edit or
    `decompose`. The placement loses no parallelism, because a task that depends on another group waits for that whole
    group to clear anyway.

6. **Enter and load.** Follow [flow](flow.md) and detect the
   [native tool](../../routing/references/native-plan-tracking.md). Run `agx flow enter execute --for <tool>` at start
   and resume. Supply the logical folder on first entry and [slice on a lane](parallel-lanes.md). Resolve a missing
   approval only for the exact decision in the table (`agx flow approve plan` or `agx flow approve brief`). Relay the
   receipt, save approved artifacts under committed storage, then retry entry. On failure report the block and stop.
   Apply successful output immediately. Remove only this plan's temporary session tasks after hydration. Confirm loaded
   orders and rule divergences in this session before use. Finish [reconciliation](#resume-reconciliation) before any
   dispatch.

7. **Tiers.** Assign missing legacy or inline tiers and run [plan preflight](execution-rubrics.md#model-tiers). Apply
   scoped user selections. Exclude held tasks and their dependents from dispatch.
8. **Stage 1.** Apply [stage-1-dispatch-rule.md](stage-1-dispatch-rule.md) to every task and state each decision with
   its reason. On a trusted plan the `**Packet review:**` mark decides first, whatever the tier; the tier decides only
   without a mark, and a file-plan task with no stated tier runs Stage 1. For an inline task, a tier this run assigned
   at sub-step 7 counts as its stated **Tier**; a task of an untrusted plan still takes Stage 1. For each skip run the
   self-containment check and pass full step text to the implementer. After the preview, dispatch every required Stage 1
   reviewer, later waves included, in batches no larger than the surface's limit
   ([Concurrency and overlap](../../routing/references/surface-dispatch.md#concurrency-and-overlap)).
9. **Preview.** Load [model-ladders.md](../../routing/references/model-ladders.md) first and print the
   [dispatch preview](execution-rubrics.md#dispatch-preview) BEFORE dispatching (concrete `(model, effort)` bindings,
   separate `Requested:` vs `Observed: unconfirmed / pending return`, `model-ladders.md` citations, verbatim
   `**Proportionality:**` line). Do not wait.
10. **Live progress.** Keep active tasks `in_progress` through implementation, verification and group quality review.
    Follow [completion and reopen](wave-execution.md#completion-and-reopen).

## Step 2: Execute waves

Moved to [wave-execution.md](wave-execution.md#step-2-execute-waves). Load it only when entering Step 2 wave execution
(skip during Step 0 preflight, routing, and Step 1 wave planning).

## Repeated trouble in a settled design

A settled design (the plan, the spec, or an earlier `deepen` summary) can be the cause of trouble that one more fix does
not clear. Check this **right when reading each implementer report** (`DONE` / `DONE_WITH_CONCERNS`), reviewer finding,
or divergence, redesign or blocker. Compare with earlier tasks before patching around it. Two of the same shape across
different tasks make a pattern:

- the same workaround in unrelated callers;
- an escape hatch to compile (`as any` casts, `any`, a type assertion, an optional field that is always set);
- callers that must know a module's internal rules;
- special-case branches for unrelated edge cases.

One task failing again and again is [two-strike-stop.md](two-strike-stop.md), not a pattern. When a pattern forms, hold
the tasks that touch the design, let independent tasks continue, and ask one question in the
[question format](../../routing/references/contracts/question-format.md): send the evidence to `deepen`, whose scrap
trigger decides if the design is the problem? Recommend yes. The evidence is each occurrence, its task, its files, and
the shared shape.

- **Yes.** Forward to `deepen` under the
  [forwarding protocol](../../routing/references/forwarding.md#target-classification) with the evidence. Resume a
  revised plan at Step 0.
- **No.** Note the waived escalation and release the held tasks. Do not ask about that shape again.

Unattended, report the evidence and hold affected tasks.
