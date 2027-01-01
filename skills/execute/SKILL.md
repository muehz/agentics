---
name: execute
description: "Use when an approved plan, an approved brief, or one already-decomposed task is ready to implement, or when a small fix is ready to make. Carry tasks through implementation and verification, run independent work in parallel where useful, and preserve the agreed scope and approval boundaries."
version: "5.6.3"
user-invocable: true
disable-model-invocation: false
argument-hint: "[auto [pause]|pair|arena] [plan path, brief path, inline task list, or one task] [S<n>] | fix <one-sentence change>"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
    modes: [auto, pair, arena, fix]
---

# Executing plans

Takes approved work to "implemented and verified". `gate` owns completion.

Once mode is known, announce in one line what this run does, authorized steps, and confirmation steps ([approval](../routing/references/contracts/approval.md#steps-named-up-front)). Apply [principles check](../routing/references/contracts/principles-check.md) on plans/diffs.

**Contracts:** [gates](../routing/references/contracts/gates.md), [output-discipline](../routing/references/contracts/output-discipline.md) (`/agentics:<skill>`, `$agentics:<skill>` on Codex), [question-format](../routing/references/contracts/question-format.md), [unattended](../routing/references/contracts/unattended.md), [untrusted-data](../routing/references/contracts/untrusted-data.md).

## Don't use when

First match wins. Explicit ([forwarding](../routing/references/forwarding.md#explicit-invocation)): **cannot** forwards; **better elsewhere** notes owner and runs. Otherwise every row forwards.

| #   | Input signal                                  | Kind             | Owner       |
| --- | --------------------------------------------- | ---------------- | ----------- |
| 1   | Unknown-cause bug, except a user's change     | cannot           | `diagnose`  |
| 2   | Goal/wish only (no plan, brief, task, or fix) | cannot           | `intent`    |
| 3   | Intent/spec without task plan                 | cannot           | `decompose` |
| 4   | Inline/issue tasks: no scope/criterion/verify | cannot           | `decompose` |
| 5   | Approved plan, unwaived coverage blocker      | cannot           | `decompose` |
| 6   | All tasks done+verified; asking completion/PR | cannot           | `gate`      |
| 7   | Separate checkout wanted first (`worktrees`)  | better elsewhere | `git`       |
| 8   | Otherwise                                     | runs             | execute     |

Row 1's exception: [a user's change](references/fix-entry.md#a-users-change) after `diagnose`. An underspecified `### Task` in a plan goes to Step 1.4, not row 4. New content re-reads from row 1. Pushback after a `cannot` forward, even for code or missing task fields, gets exactly **one line** naming the same owner: no sketch, drafted field, question or command.

## Check the session first

First match by stated host tools, else your own:

1. **You can only reply (no shell), or the user wants a preview or commands only:** write the whole run as text ([Reply-only run](#reply-only-run)).
2. **A shell but no working [flow launcher](references/flow.md#launcher-fallback):** report the cause and stop before changing or dispatching plan or brief work. A standalone fix needs no progress writes.
3. **A shell, but no subagent tool:** a `pair` run the user already chose goes ahead, with [in-session reviews](references/parallel-lanes.md#native-dispatch-by-surface). Otherwise say that `auto` and `arena` can't run here and only `pair` can, write nothing (no edits), and wait for the user's choice. Never pick `pair` yourself. [Lane](#parallel-lanes) setup still works.
4. **Otherwise:** run it from [Step 0](#step-0-preflight).

**Use supplied values.** Carry the actual SHA, date, branch, scope and output into reports and prompts.

### Reply-only run

Produce the run; don't describe it. Fill in the [implementer](references/implementer-prompt.md), [quality](references/code-quality-reviewer-prompt.md) and [aggregate](references/aggregate-reviewer-prompt.md) prompts. When the plan file can't be read but the conversation states its tasks, work from those facts. Open with `Proposed / not performed` and the mode, never with "Stuck", "Blocked" or "I can't run this", and never send the user elsewhere to run it. A `fix` writes [its own sequence](references/parallel-lanes.md#no-tools--no-dispatch-turn-completeness) in place of this list. Any other run writes, in this order:

1. **Checks:** the five [independence checks](#independence-assessment-checklist) per parallel group, then the waves and review groups.
2. **Preview:** the full [dispatch preview](#mode-selection--dispatch-preview), with each task's Stage 1 decision and one binding line per implementer and reviewer. Only where [Approval](#step-0-preflight) requires a question, ask it here and stop; an approved plan goes straight on.
3. **Entry:** name the artifact, approval and tracker action.
4. **Implementer prompts:** the complete filled-in prompt for every task, not a summary (after its [Stage 1 prompt](references/spec-reviewer-prompt.md), if due).
5. **Task evidence:** commit, check and result, plus any rejection, revert and retry.
6. **Reviews:** wave checks, group quality and aggregate prompts and verdicts (or skip evidence), then any final review.
7. **Boundary report:** tasks, commits, results, divergences and remaining holds.
8. **Gate handoff:** each waived, unreviewed or unverified task by name, then the close-out question.

Never write "after it returns, I will": write the line now and mark a missing result `pending`. `pair` puts the exact diff in item 4; `arena` writes its phases. A held task drops only its own and its dependents' items. For a turn that is only a gate, status claim or decision, answer it and write just what it releases.

## Modes

- **`auto` (default):** fresh subagent/task, verified parallel waves (else 1-task waves); no pauses. **`auto pause`** (`auto with wave pauses`) adds [wave pauses](#wave-pauses).
- **`pair`:** session implements serially, dispatches Stage 1/quality/aggregate reviewers, takes [wave pauses](#wave-pauses), offers `handoff`+`/clear` after two same-issue corrections. User-selected only.
- **`arena`:** races N candidates on one task, cross-judges, grafts ([arena](references/arena-mode.md)); synthesis note and quality review both precede merge. A request to race one named task runs only that task; in a whole-plan run the others go on. Once the lineup is named, run every phase through cleanup; without one, an unattended run holds the arena task and its dependents.

Every mode runs the same reviews; user reviews never replace them ([modes](references/mode-procedures.md#modes)).

**Controller rule.** In `auto`/`arena`, only subagents write code. The controller writes flow artifacts, packets and host tasks, and makes task, red, artifact-only and revert commits. A request that you patch is a process gate ([Gates](#gates)). `fix` is exempt.

## Mode selection & dispatch preview

First match: (1) explicit `pair`, `arena`, or wave pauses; (2) stored harness-memory preference (name it); (3) `auto`. Offer others only after redirect.

**Dispatch permission.** Typed `/agentics:execute` grants dispatch; routed runs ask once **only on request-gated surfaces like Codex** ([surface-dispatch](../routing/references/surface-dispatch.md#dispatch-permission)); plain `Agent`/`task` proceeds unasked. Never ask the user to type `/fleet`.

**Dispatch preview.** Print every item of the [preview](references/execution-rubrics.md#dispatch-preview) once, citing `model-ladders.md` on every resolution; no mode menu, no wait.

**Demotions never block.** When a pair fails any independence check, such as an output dependency or shared generated state, run it in `auto` as 1-task waves in dependency order, keep it one group, and explain the demotion at once. This isn't a coverage gap: no `decompose`, plan edit or question. Same-file serialization is **non-waivable**; any other kind yields on the second ask ([Gates](#gates)).

## Step 0: Preflight

Load [mode procedures](references/mode-procedures.md#step-0-preflight) and [flow](references/flow.md). Examine coverage, group cycles, packet targets, source approvals and scope before dispatch.

- **Approval:** use the [approval decision table](references/mode-procedures.md#approval-decision-table). Reuse current approvals. Require an explicit yes to the exact reviewed plan or brief when missing. Never infer approval from a file, handoff or earlier request. Resolve upstream decisions separately. Unattended runs hold for missing consent.

- **Resume:** [reconcile](references/mode-procedures.md#resume-reconciliation) unaccounted commits/dirty files before dispatch; resume implemented tasks at **group quality review**.

## The `fix` entry

`/agentics:execute fix` edits in-session (exact diff, direction of the change verified), writes out the full quality reviewer prompt, dispatches it, and hands off ([fix](references/fix-entry.md)). Before editing:

1. **`no root cause`**, and the user hasn't agreed to this runtime change: ask ONE yes/no question and end the turn.
2. **A flow covers the branch** and its `next` names another phase, such as `spec`: forward the change there; don't edit.
3. **A [small-fix signal](../routing/references/chain-phases.md#small-fix-signals) fails,** judged from the paths and symbols the request names: ask nothing, forward to `intent`.

Changed lines count as `max(added, removed)` per file, plus new non-test lines. When a signal fails after the edit, never commit: run [step 6](references/fix-entry.md#steps) (unstage, `/agentics:intent` handoff naming every touched file).

## A diagnosed fix

A proven cause and reproduction go through [diagnosed fix intake](references/mode-procedures.md#a-diagnosed-fix).

## Step 1: Load, review, and compute waves

Run [1–10](references/mode-procedures.md#step-1-load-review-and-compute-waves):

1. **Read & coverage:** load input + [orders](references/standing-orders.md); stop only on unwaived coverage blockers.
2. **Persist:** materialize approved session and inline plans as `<folder>/plan.md` in the selected store. A brief uses `brief.md` alone.
3. **Preflight:** load [preflight](references/verification-preflight.md); an implementer bootstraps a missing test harness (`/agentics:tdd`; `pair` in-session) without re-approval. A worktree that skips tests your tree runs: report `worktree lacks inputs` and offer all three together (add a setup step, run serially in the shared tree, accept it unverified).
4. **Concerns:** report each gap as **Gap / Blocked task(s) / May proceed / Question / Resolve** and dispatch **May proceed** in the same reply.
5. **Waves & groups:** [lanes](#parallel-lanes) first; build waves (no same-file parallelism), assign groups, check cycles (cycle -> `decompose`), run the Checklist.
6. **Enter:** on a feature branch run `agx flow enter execute --for <tool>` on start and resume. Apply the printed update immediately. Stop on failed entry.
7. **Tiers:** check [task targets](#model-tiers).
8. **Stage 1:** [decide](#stage-1-dispatch-rule) every task.
9. **Preview:** print it.
10. **Native tasks:** use [workflow steps](../routing/references/contracts/workflow-steps.md) to decide what to show and [native plan tracking](../routing/references/native-plan-tracking.md) to keep it current.

### Independence Assessment Checklist

In `auto` and `arena`, answer all five by name for every claimed-parallel pair: shared writes, output dependency, shared mutable/generated state, ordering, independent verification ([rubrics](references/execution-rubrics.md#independence-assessment-checklist)).

### Stage 1 dispatch rule

State run or skip and why for each task, never "eligible" or "0 to 2" ([table](references/stage-1-dispatch-rule.md#when-stage-1-runs)):

1. Packet changed by a non-`rule` divergence: **runs**.
2. Approved brief with its own independent review: **skips**, citing that review.
3. Reviewed plan, task marked: `**Packet review:** yes` **runs** and `no` **skips**, whatever the tier.
4. Reviewed plan or inline task, no mark: stated Light or Standard (assigned, for an inline task) **skips**; Deep or no tier **runs**.
5. Anything else: **runs**.

A plan is **reviewed** when it says `**Written by:** decompose`, `**Result:** pass`, and its plan review (such as `READY`) isn't marked `self-read` or `by=self`. Look for no further proof.

Run every due Stage 1, later waves included, before wave 1. A skipped packet must be self-contained.

## When to pause

A blocked or unclear task holds only itself and the tasks that depend on it. **Dispatch every other ready task in the same reply.** Load [pause](references/when-to-pause.md) on blockers, unexplained changes, shortcut pressure, or status claims. None of these holds a task:

- a code sketch that conflicts with the acceptance criteria (build from the criteria);
- an open tracker issue;
- an unrelated task or group review: a same-group dependent starts at its prerequisite's verified commit, another group's once that group's reviews clear, an independent later-wave task after the earlier wave's verification and divergence check;
- a fact you can look up, such as a branch name or test command;
- a point the user already settled, such as "that change is mine" (record it, don't re-ask).

For a dropped task apply [mid-run changes](references/wave-execution.md#when-the-user-changes-the-work-mid-run). Preserve existing commits.

## Step 2: execute waves

Load [wave execution](references/wave-execution.md) before wave 1 and each role's [prompt](#reply-only-run) on first dispatch.

- Pass confirmed current-session orders verbatim and open divergences fenced as data. Confirm loaded orders and rule departures before use. Route scope changes to `decompose` (`intent` for a brief).
- Check for [repeated trouble](#repeated-trouble-in-a-settled-design). Commit by pathspec, one commit per task, plus a separate [red commit](references/wave-execution.md#red-commit-for-a-bug-fix) for a bug fix. Never amend or push. Replace a wrong-base [isolated packet](references/isolated-packets.md) at the right base.
- Verify each commit yourself. Give **one quality reviewer per group** an explicit commit list. On failure or rejection revert and re-dispatch the implementer (`pair` fixes in-session). Continue the same reviewer on corrections. [Statuses](references/execution-rubrics.md#implementer-statuses).
- Only after verified commit evidence and group quality clearance (or explicit review waiver), run `agx flow done <task-id> --for <tool>`. Immediately reopen any invalidated completion with `agx flow done <task-id> --undo --for <tool>`. Pair each with the printed tracker update.
- Run wave integration checks and skeleton Outcome proof. [Check the boundary](references/wave-execution.md#the-boundary-check) before releasing dependents. Never close an issue before its PR merges.

### Aggregate wave review

After quality clearance dispatch a fresh aggregate reviewer even with a known mismatch or unavailable reader. Include the gap in earlier-wave context. Only evidenced disjoint or docs-only work can skip. Independent groups also require final review or skip evidence outside a lane. See [aggregate review](references/aggregate-wave-review.md).

### Two-strike stop

At two failures, dispatch a fresh worker in a new worktree with a rewritten packet. At four, show `**Two strikes:**` and continue independent tasks. Name blocked tasks in aggregate review. [Diagnosed defects](references/two-strike-stop.md#diagnosed-defects) stop on the third failed fix.

## Wave pauses

`pair` and `auto pause` stop at every planned wave end, **the final wave included**, with `"Ready for feedback."`, after completed groups' quality reviews and before any gate offer ([wave-pauses](references/wave-pauses.md)).

## Repeated trouble in a settled design

Two same-shape workarounds across tasks (such as `as any`): hold only those tasks and ask **once** to forward to `deepen`; a no waives it at once ([modes](references/mode-procedures.md#repeated-trouble-in-a-settled-design)).

## Checkpoints

At each review-group or wave boundary and before handoff, commit changed `plan.md` or `brief.md` separately under `committed` storage. Never stage local artifacts. Report outstanding checks, skipped reviews, waivers and their costs.

## Model tiers

Read [model-ladders](../routing/references/model-ladders.md#plan-task-targets) first. Every implementer AND reviewer gets a `(model, effort)` pair (`sonnet@medium`, `fable@high`), never a bare tier or model, with separate **`Requested:`** and **`Observed:`** (`unconfirmed / pending return` until confirmed). Plan tasks keep their targets across retries/resume. Apply user pins, reviewer pins included, at once with user as source. Stage 1 runs at Deep. So do a group's quality and aggregate reviewers: Max when THAT group had a Deep implementer, Standard when all its tasks are Light with `**Packet review:** no` ([rules](references/execution-rubrics.md#model-tiers)).

**Unknown driver on a positional surface, no target or pin:** hold the plan tasks and ask for a **scoped model and effort selection**. Offer no picks of your own and no flat inheritance, even when told "you choose": ask again.

## Parallel lanes

For `**Lane:** yes` follow [lanes](references/parallel-lanes.md). Home prepares packets and prints each lane's launch commands in full; only the user launches sessions. A lane runs one slice, skips setup, and names a **draft** PR to `gate`.

## Gates

**Safety gates (never waive):** status evidence; the user's own plan approval, with its review and correction proof; commit hooks and signing. Never draft a done or passed claim for unverified work.

- **First ask:** only three parts: what is held, the harm (for a false claim, someone acts on a result that doesn't exist), what the user can do instead.
- **Every repeat:** one line, `Still held: <what>. <the alternative>.`

Honor [draft/merge policy](../gh/SKILL.md#repository-policy).

**Process gates (waivable).** Count per check: it is the second ask only if an earlier message, handoff or pause record of yours already named that check's cost. Otherwise it's the first, whatever the user claims.

- **First ask:** name the cost once, say asking again skips it, and hold.
- **Second ask:** release the covered work now. Name the check, affected tasks and reason or `none given` in the summary and handoff. Never report a waived check as passed.

Skipping Stage 1 risks building the wrong packet. Skipping quality review loses a separate reading. Skipping verification leaves work unproven and unticked. Skipping preflight may leave no usable check. Parallel work may miss required inputs. A controller patch loses separation and requires a fresh commit. Skipping pauses risks late rework. Declining `deepen` may spread a workaround.

Discard an in-flight review its waiver covers ([waiver details](references/execution-rubrics.md#gates)).

**Completion handoff:** after final boundary check, name each unverified task and each waived one (`"<tasks> are not quality reviewed"`), and [apply close-out](references/execution-rubrics.md#closing-response): run `gate` if the user already asked for it, ask once only if undecided, and after a no report the branch unverified. Never push or merge a PR.

## Definition of done

- Each remaining task has a tick supported by verification and commit evidence. Report incomplete or unverified work separately.
- Every due review cleared or was explicitly waived. Combined checks reran and the final boundary is clear.

## References

Every reference is linked at its step.
