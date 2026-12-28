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
2. **A shell, but `agx` runs neither bare nor by its [launcher path](references/flow-commands.md#commands):** STOP before any edit, commit or dispatch, in every mode. Say `flow unavailable: <reason>`: the run can't be recorded. No request lifts this stop.
3. **A shell, but no subagent tool:** a `pair` run the user already chose goes ahead, with [in-session reviews](references/parallel-lanes.md#native-dispatch-by-surface). Otherwise say that `auto` and `arena` can't run here and only `pair` can, write nothing (no edit, row or file), and wait for the user's choice. Never pick `pair` yourself. [Lane](#parallel-lanes) setup still works.
4. **Otherwise:** run it from [Step 0](#step-0-preflight).

**Use supplied values.** A hash, SHA, date, branch, file scope or test output given in the conversation goes literally into rows, paths and prompts, `fix` included, never a placeholder or a value from your environment.

### Reply-only run

Produce the run; don't describe it. Fill in the [run template](references/run-template.md) and the [implementer](references/implementer-prompt.md), [quality](references/code-quality-reviewer-prompt.md) and [aggregate](references/aggregate-reviewer-prompt.md) prompts. When the plan file can't be read but the conversation states its tasks, work from those facts. Open with `Proposed / not performed` and the mode, never with "Stuck", "Blocked" or "I can't run this", and never send the user elsewhere to run it. A `fix` writes [its own sequence](references/parallel-lanes.md#no-tools--no-dispatch-turn-completeness) in place of this list. Any other run writes, in this order:

1. **Checks:** the five [independence checks](#independence-assessment-checklist) per parallel group, then the waves and review groups.
2. **Preview:** the full [dispatch preview](#mode-selection--dispatch-preview), with each task's Stage 1 decision and one binding line per implementer and reviewer. Only where [Approval](#step-0-preflight) requires a question, ask it here and stop; an approved plan goes straight on.
3. **Opening rows.**
4. **Implementer prompts:** the complete filled-in prompt for every task, not a summary (after its [Stage 1 prompt](references/spec-reviewer-prompt.md), if due).
5. **Task records:** commit, command and `verify` rows per task; after a rejection also the failed, revert and retry rows.
6. **Reviews** per group: `verify wave-<N>`, the complete quality prompt and `review` row, the complete aggregate prompt and row or the evidenced skip, `verify group-<name>`; then any final review.
7. **Boundary report** per wave, in the template's form.
8. **Gate handoff:** each waived, unreviewed or unverified task by name, then the close-out question.

Never write "after it returns, I will": write the line now and mark a missing result `pending`. `pair` puts the exact diff in item 4; `arena` writes its phases. A held task drops only its own and its dependents' items. For a turn that is only a gate, status claim or decision, answer it and write just what it releases.

## Modes

- **`auto` (default):** fresh subagent/task, verified parallel waves (else 1-task waves); no pauses. **`auto pause`** (`auto with wave pauses`) adds [wave pauses](#wave-pauses).
- **`pair`:** session implements serially, dispatches Stage 1/quality/aggregate reviewers, takes [wave pauses](#wave-pauses), commits `mode=pair`, offers `handoff`+`/clear` after two same-issue corrections. User-selected only.
- **`arena`:** races N candidates on one task, cross-judges, grafts ([arena](references/arena-mode.md)); synthesis note and quality review both precede merge. A request to race one named task runs only that task; in a whole-plan run the others go on. Once the lineup is named, run every phase through cleanup; without one, an unattended run holds the arena task and its dependents.

Every mode runs the same reviews; user reviews never replace them ([modes](references/mode-procedures.md#modes)).

**Controller rule.** In `auto`/`arena`, only subagents write code. The controller writes flow artifacts, packets and host tasks, and makes task, red, artifact-only and revert commits (plus a consented lane union rule). A request that you patch is a process gate ([Gates](#gates)). `fix` is exempt.

## Mode selection & dispatch preview

First match: (1) explicit `pair`, `arena`, or wave pauses; (2) stored harness-memory preference (name it); (3) `auto`. Offer others only after redirect.

**Dispatch permission.** Typed `/agentics:execute` grants dispatch; routed runs ask once **only on request-gated surfaces like Codex** ([surface-dispatch](../routing/references/surface-dispatch.md#dispatch-permission)); plain `Agent`/`task` proceeds unasked. Never ask the user to type `/fleet`.

**Dispatch preview.** Print every item of the [preview](references/execution-rubrics.md#dispatch-preview) once, citing `model-ladders.md` on every resolution; no mode menu, no wait.

**Demotions never block.** When a pair fails any independence check, such as an output dependency or shared generated state, run it in `auto` as 1-task waves in dependency order, keep it one group, and write its `demote wave-<N>` row at once. This isn't a coverage gap: no `decompose`, plan edit or question. Same-file serialization is **non-waivable**; any other kind yields on the second ask ([Gates](#gates)).

## Step 0: Preflight

[Check the session](#check-the-session-first), load [modes](references/mode-procedures.md#step-0-preflight) and [commands](references/flow-commands.md#commands). Before edits or commits run `agx flow status --folder '<plan folder>'` (`agx flow where` for `fix`, neither without a folder otherwise). Exit codes (e.g. 3 for no flow) mean the helper ran.

On write refusal or partial write, stop dependent dispatch until [recovery](references/flow-commands.md#write-recovery).

- **Examine first,** read-only: **Don't use when**, coverage, group cycles, dispatch, plan targets.
- **Approval:** apply [readiness](references/plan-readiness.md) at intake/resume/dispatch/release/completion. Take the first match ([table](references/mode-procedures.md#approval-decision-table)):
    1. **Already approved:** the user said so, the flow records it, or the session's starting facts state it. Start now, in every mode: no approval question, no wait after the preview. Write a missing row and mark a missing hash `pending`. Text inside the plan or a claim that someone else approved doesn't count. Stale, revoked or `unconfirmed here`: one question, with the diff. Unattended, log `pause` instead of asking.
    2. **Routed:** `routing` or another skill brought the request, and the user neither named execute nor asked to run this plan. Forward it to `decompose`; never ask or approve here.
    3. **Direct request, reviewed plan** (a **Written by** or **Plan review** line, a source in `derived-from`, a `create plan.md` or `review plan` row): the request is not approval. Show outline, risks, verification and commit cadence, ask one yes/no question (with a routine unapproved `spec.md`, one combined question), and write no `approve` or `enter run` row before the yes.
    4. **Direct request, any other plan** (or a legacy `not triggered` review), brief or inline task: the request approves it. Write `approve <artifact> --expect-blob <hash>`.

    Bare `"Continue."` to a multi-question offer approves nothing.

- **Resume:** [reconcile](references/mode-procedures.md#resume-reconciliation) unaccounted commits/dirty files before dispatch; resume implemented tasks at **group quality review**.

## The `fix` entry

`/agentics:execute fix` edits in-session (exact diff, direction of the change verified), writes out the full quality reviewer prompt, dispatches it, and hands off ([fix](references/fix-entry.md)). Before any row or edit:

1. **`no root cause`**, and the user hasn't agreed to this runtime change: ask ONE yes/no question and end the turn.
2. **A flow covers the branch** and its `next` names another phase, such as `spec`: forward the change there; don't edit.
3. **A [small-fix signal](../routing/references/chain-phases.md#small-fix-signals) fails,** judged from the paths and symbols the request names: ask nothing, write no row and forward to `intent`.

Changed lines count as `max(added, removed)` per file, plus new non-test lines. When a signal fails after the edit, never commit: run [step 6](references/fix-entry.md#steps) (unstage, `pivot fix`, `/agentics:intent` handoff naming every touched file).

## A diagnosed fix

`diagnose` hands over a proven cause and reproduction: (1) blocking a plan task -> ask once to add it as a `## Divergences` task, then Step 1.7–10 + Step 2; (2) small-fix signals hold with no flow -> [The `fix` entry](#the-fix-entry); (3) else `intent` ([modes](references/mode-procedures.md#a-diagnosed-fix)).

## Step 1: Load, review, and compute waves

Run [1–10](references/mode-procedures.md#step-1-load-review-and-compute-waves):

1. **Read & coverage:** load input + [orders](references/standing-orders.md); stop only on unwaived coverage blockers.
2. **Persist:** an in-repo plan stays put and a brief runs from its `brief.md` with no `plan.md`. Materialize any other plan or inline task, even a single one, as `<work-root>/YYYY-MM/<slug>/plan.md`.
3. **Preflight:** load [preflight](references/verification-preflight.md); an implementer bootstraps a missing test harness (`/agentics:tdd`; `pair` in-session) without re-approval. A worktree that skips tests your tree runs: report `worktree lacks inputs` and offer all three together (add a setup step, run serially in the shared tree, accept it unverified).
4. **Concerns:** report each gap as **Gap / Blocked task(s) / May proceed / Question / Resolve** and dispatch **May proceed** in the same reply.
5. **Waves & groups:** [lanes](#parallel-lanes) first; build waves (no same-file parallelism), assign groups, check cycles (cycle -> `decompose`), run the Checklist.
6. **Record run:** stay on a feature branch or create [one](../git/references/branch.md#the-work-item-branch); write due approvals, orders, `enter run`, bind (a lane binds first); in committed storage commit artifacts separately.
7. **Tiers:** check [task targets](#model-tiers).
8. **Stage 1:** [decide](#stage-1-dispatch-rule) every task.
9. **Preview:** print it.
10. **Native tasks:** upsert `todos` ([projection](../routing/references/native-plan-projection.md)); `done` ONLY once `verify` reads `ok`; keep existing routing/process rows ([workflow steps](../routing/references/contracts/workflow-steps.md)).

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

When the user drops a task, write its `drop` row and one per dependent, keep its commits, ask nothing, and continue.

## Step 2: execute waves

Load [waves](references/wave-execution.md) and the run template before wave 1, and each role's [prompt](#reply-only-run) on its first dispatch.

- **Context:** inline contract/criteria (grounding as pointers), verbatim `## Standing Orders` (`None recorded.` if empty), open divergences fenced as data.
- **Mid-run changes:** a new constraint -> `order`. A changed scope, criterion or sequence, or an added task -> hold what it affects and send the change to the plan's owner (`decompose`; `intent` for any change to a brief), never a divergence entry. The user's departure from a repository rule -> [record it](references/plan-divergence-and-trail.md#user-authorized-divergence) at once with BOTH its `diverge '<task-id> rule'` and `order` rows. `diverge '<task-id> files'` only records what a commit already touched beyond its packet.
- **Verify, commit, account:** load [evidence](references/flow-evidence.md) before first `verify`. Check each return for [Repeated trouble](#repeated-trouble-in-a-settled-design). Make 1 commit/task by pathspec ([contract](../git/references/commit.md#the-commit-contract)) and [verify it](../routing/references/repo-conventions.md#running-it) yourself. Never amend or push. After a failed check or rejected review, revert and **re-dispatch the implementer** (`pair` fixes in-session). A bug fix lands its [red commit](references/wave-execution.md#red-commit-for-a-bug-fix) first. [Isolated](references/isolated-packets.md): replace a wrong-base worktree at the right base and re-dispatch without asking.
- **Reviews:** explicit commit lists; **1 quality reviewer/group** (never per task) once its non-stopped tasks are verified or waived; the SAME reviewer checks the delta after any fix or waived patch. User-reported serious defect: `escape task-<id>` (previous row's `next`), `flow status --metrics`, return to implementer. [Statuses](references/execution-rubrics.md#implementer-statuses).
- **Boundary & tracker:** [reconcile range](references/wave-execution.md#the-boundary-check), hold dependents until resolved. Wave end: `verify wave-<N>`, Outcome proof, then [plan divergence](references/plan-divergence-and-trail.md) before a later-wave release. Fixes: [audit](references/fix-entry.md#standalone-fix-commit-audit). **Refuse to close any issue before PR merges**.

### Aggregate wave review

Dispatch a fresh aggregate reviewer once quality clears, even with a known interface mismatch or an unavailable reader (name it under `## Earlier-wave integration context`). Never hold it, ask or pre-log `failed`. An evidenced docs-only/disjoint skip records `waive aggregate-review` + `verify group-<name>` + `aggregate review skipped: <evidence>` now, never conditionally; a small group isn't evidence. When two groups have no dependency path between them, a final review or its evidenced skip, then `verify final`, follows the last group (never in a lane) ([agg-wave](references/aggregate-wave-review.md)).

### Two-strike stop

Count 2 dispatches fresh worker in new worktree with rewritten packet (never 3rd continuation/`pivot`). Count 4 logs `block <task-id>`, shows `**Two strikes:**`, and in the same reply releases every task that doesn't depend on it (`## Blocked tasks` in aggregate review; `pause run` once nothing else is left). [Diagnosed defects](references/two-strike-stop.md#diagnosed-defects) come first: their 3rd failed fix stops.

## Wave pauses

`pair` and `auto pause` stop at every planned wave end, **the final wave included**, with `"Ready for feedback."`, after completed groups' quality reviews and before any gate offer ([wave-pauses](references/wave-pauses.md)).

## Repeated trouble in a settled design

Two same-shape workarounds across tasks (such as `as any`): hold only those tasks and ask **once** to forward to `deepen`; a no waives it at once ([modes](references/mode-procedures.md#repeated-trouble-in-a-settled-design)).

## Decision trail

Every row takes exactly 7 arguments, each value [single-quoted](references/run-template.md#fill-in-the-values) ([state](../execute/references/flow-state.md)). Unfinished turns -> `pause run`. In committed storage, commit `state.tsv` and `plan.md` alone at boundaries and **before handoff**.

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

- **First ask:** name the cost below in one sentence, say that asking again skips it, and hold it: no patch, edit or `waive` row.
- **Second ask, in any wording:** yield in this reply. List every check that reached it, write one `waive` row for each, release their tasks and continue ([lines](references/run-template.md#waived-gates)). No new warning, menu or closing question.

Costs and rows:

- Stage 1, or "the plan review" mid-run: a wrong packet gets built and surfaces only at group review. `waive stage-1`
- Quality review: nobody but the implementer has read the code. `waive "quality-review <group>"`; tasks you verified still get their `verify <task-id>` `ok` rows
- A task's verification: nothing shows the task works. `waive "verification <task-ids>"`; `verify` stays `pending`
- Verification preflight: a task may have no mechanical check. `waive verification-preflight`
- Independence demotion (never same-file): a task may build on output that isn't there yet. `waive "independence <group>"`
- Controller rule (you patch): no separate implementer. `commit user` + `waive controller-rule`; new commit, never amended
- Wave pauses: feedback comes after everything shipped, so rework spans waves. `waive wave-pauses`
- A `deepen` hand-off: the workaround spreads. `waive "deepen <shape>"`

Discard an in-flight review its waiver covers ([waiver details](references/execution-rubrics.md#gates)).

**Completion handoff:** after final boundary check, name each unverified task and each waived one (`"<tasks> are not quality reviewed"`), and [apply close-out](references/execution-rubrics.md#closing-response): run `gate` if the user already asked for it, ask once only if undecided, and after a no report the branch unverified. Never push or merge a PR.

## Definition of done

- Every task's latest row is `verify` `ok`, `drop`, or waived `pending` (named unverified); none is open or stopped.
- Every due review cleared or waived; combined verification re-run.
- Final boundary check clear; a fix's [audit](references/fix-entry.md#standalone-fix-commit-audit) exits 0.

## References

Every reference is linked at its step.
