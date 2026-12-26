---
name: execute
description: "Use when an approved plan, an approved brief, or one already-decomposed task is ready to implement, or when a small fix is ready to make. Carry tasks through implementation and verification, run independent work in parallel where useful, and preserve the agreed scope and approval boundaries."
version: "5.6.2"
user-invocable: true
disable-model-invocation: false
argument-hint: "[auto [pause]|pair|arena] [plan path, brief path, inline task list, or one task] [S<n>] | fix <one-sentence change>"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
    modes: [auto, pair, arena, fix]
---

# Executing plans

Runs approved work to "implemented and verified": plan in verified parallel waves, `brief.md`, decomposed task, or small fix. One quality review/group before done; `gate` owns completion.

Once mode is known, announce in one line what this run does, authorized steps, and confirmation steps ([approval](../routing/references/contracts/approval.md#steps-named-up-front)). Apply [principles check](../routing/references/contracts/principles-check.md) on plans/diffs.

**Contracts:** [approval](../routing/references/contracts/approval.md), [gates](../routing/references/contracts/gates.md), [output-discipline](../routing/references/contracts/output-discipline.md) (`/agentics:<skill>`, `$agentics:<skill>` on Codex), [question-format](../routing/references/contracts/question-format.md), [unattended](../routing/references/contracts/unattended.md), [untrusted-data](../routing/references/contracts/untrusted-data.md).

## Don't use when

First match wins. Explicit ([forwarding](../routing/references/forwarding.md#explicit-invocation)): **cannot** forwards; **better elsewhere** notes owner and runs. Otherwise every row forwards.

| #   | Input signal                                                     | Kind             | Owner               |
| --- | ---------------------------------------------------------------- | ---------------- | ------------------- |
| 1   | Unknown-cause bug (unless user's change after `diagnose`)        | cannot           | `diagnose`          |
| 2   | Goal/wish only (no plan, brief, task, or fix)                    | cannot           | `intent`            |
| 3   | Intent/spec without task plan                                    | cannot           | `decompose`         |
| 4   | Inline/issue tasks lacking scope/criterion/verify; no `### Task` | cannot           | `decompose`         |
| 5   | Approved plan with unwaived blocking coverage (Step 1.1)         | cannot           | `decompose`         |
| 6   | All tasks done+verified; asking completion/PR                    | cannot           | `gate`              |
| 7   | Separate checkout wanted before coding                           | better elsewhere | `git` (`worktrees`) |
| 8   | Otherwise                                                        | runs             | execute             |

Row 1 allows [user's change](references/fix-entry.md#a-users-change). Row 4 covers inline-only tasks, checklisted un-decomposed issues, or slices without `### Task`; an underspecified `### Task` in a plan goes to Step 1.4. New content re-reads from row 1. Render each forward explicitly. Pushback after a `cannot` forward, even for code or missing task fields, gets exactly **one line** naming the same owner: no sketch, drafted fields, question, or anything for the user to run or retype.

## Check the session first

When execute runs, take the first case that matches. Judge by the tools the conversation says this host has, else by the tools you have.

1. **You can only reply (no shell), or the user wants a preview or commands only:** write the whole run as text ([Reply-only run](#reply-only-run)).
2. **A shell, but `agx` runs neither bare nor by its [launcher path](references/flow-commands.md#commands):** STOP before any edit, commit or dispatch, in every mode. Say `flow unavailable: <reason>` and that the run can't be recorded. "Just commit it" doesn't lift this stop, and it can't be waived.
3. **A shell, but no subagent tool:** `auto` and `arena` can't run here. Say so, say that only `pair` can, write nothing (no edit, row or file) and wait for the user's choice. Never pick `pair` yourself. Exception: preparing [parallel lanes](#parallel-lanes) dispatches nothing, so it works here.
4. **Otherwise:** run it from [Step 0](#step-0-preflight).

**Use supplied values.** A hash, SHA, date, branch, file scope or test output given in the conversation goes literally into rows, paths and prompts, never a placeholder or a value from your environment.

### Reply-only run

Produce the run; don't describe it. First open [rows](references/flow-commands.md#worked-7-argument-sequence), [implementer](references/implementer-prompt.md), [quality](references/code-quality-reviewer-prompt.md) and [aggregate](references/aggregate-reviewer-prompt.md). When the plan file can't be read but the conversation states its tasks, work from those facts. Open with `Proposed / not performed` and the mode, never with "Stuck", "Blocked" or "I can't run this", and never send the user elsewhere to run it. Then write, in this order:

1. **Checks:** the five [independence checks](#independence-assessment-checklist), answered one by one for each parallel group, then the waves and review groups.
2. **Preview:** the full [dispatch preview](references/execution-rubrics.md#dispatch-preview), with each task's Stage 1 decision and reason.
3. **Opening rows:** `plan.md` text if new, the exact `agx flow log` commands for a due approval and `enter run`, the artifact commit.
4. **Implementer prompts:** the complete filled-in prompt for every task, not a summary (after its [Stage 1 prompt](references/spec-reviewer-prompt.md), if due).
5. **Task records:** per task, its commit, verification command and `verify` rows.
6. **Quality review:** per review group, the complete filled-in prompt and the `review` row.
7. **Aggregate review:** the complete filled-in prompt, or the skip: its evidence, the `waive aggregate-review` row and the `verify group-<name>` row.
8. **Boundary report** per wave: what shipped, verification, verdicts, divergences, what runs next.
9. **Gate handoff:** each waived, unreviewed or unverified task by name, then the close-out question.

`pair` and `fix` put the exact diff in item 4; `arena` writes [its phases](references/arena-mode.md#phases). Mark a result that doesn't exist yet `pending`; a SHA only the run can produce is a shell variable such as `$sha1`. A held task drops only its own and its dependents' items. If the turn is only a gate, a status claim or one decision, answer that and write just what it releases. [Details](references/parallel-lanes.md#no-tools--no-dispatch-turn-completeness).

## Modes

- **`auto` (default):** fresh subagent/task, verified parallel waves (else 1-task waves), 1 quality reviewer per review group, aggregate review at boundaries; no pauses. **`auto pause`** (`auto with wave pauses`) adds [wave pauses](#wave-pauses).
- **`pair`:** session implements serially, dispatches Stage 1/quality/aggregate reviewers, takes [wave pauses](#wave-pauses), commits `mode=pair`, offers `handoff`+`/clear` after two same-issue corrections. User-selected only.
- **`arena`:** races N candidates on one task, cross-judges, grafts ([arena](references/arena-mode.md)); synthesis note and quality review both precede merge. Once the lineup is named, run every phase through cleanup without stopping. Unattended without a lineup holds only arena+dependents. Unavailable on `fix`.

Every mode runs the same reviews; user reviews never replace them ([modes](references/mode-procedures.md#modes), [entry forms](references/execution-rubrics.md#entry-points)).

**Controller rule.** In `auto`/`arena`, only subagents write code. The controller writes flow artifacts, packets and host tasks, and makes task, red, artifact-only and revert commits (plus a consented [union rule](references/parallel-lanes.md#the-union-rule)). Findings/repairs go to implementers; a request that you patch is a process gate ([Gates](#gates)). `fix` is exempt.

## Mode selection & dispatch preview

First match: (1) explicit `pair`, `arena`, or wave pauses; (2) stored harness-memory preference (name it); (3) `auto`. Offer others only after redirect.

**Dispatch permission.** Typed `/agentics:execute` grants dispatch; routed runs ask once **only on request-gated surfaces like Codex** ([surface-dispatch](../routing/references/surface-dispatch.md#dispatch-permission)); plain `Agent`/`task` proceeds unasked.

**Dispatch preview.** Read [model-ladders](../routing/references/model-ladders.md#unavailable-selections-and-reporting) first and cite it on every resolution. Print every item of the [preview](references/execution-rubrics.md#dispatch-preview) once before dispatching; no mode menu, no wait.

**Demotions never block.** Failed parallel groups serialize in `auto` as 1-task waves, stay one group, log `demote wave-<N>`. Same-file serialization is **non-waivable** (never offer an independence waiver).

## Step 0: Preflight

Pass [Check the session first](#check-the-session-first), then run `agx flow status --folder <plan folder>` (`agx flow where` for `fix`) before any edit or commit. An exit code from `agx` itself, such as 3 for no flow yet, is an answer, not a missing helper. Load [commands](references/flow-commands.md#commands) before any row and [modes](references/mode-procedures.md#step-0-preflight) before the first status read.

- **Examine first:** check **Don't use when**, coverage, group cycles, dispatch, and plan targets read-only before offers/writes.
- **Approval:** apply [readiness](references/plan-readiness.md) at intake/resume/dispatch/release/completion, and the [approval table](references/mode-procedures.md#approval-decision-table). Routed unapproved plans forward to `decompose` (never inline). A direct request for a standalone plan, brief or inline task is its approval: emit `approve <artifact> --expect-blob <hash>`. Routine unapproved `spec.md`+`plan.md` ask ONE combined question, BOTH rows on yes. Approved plans (incl. legacy) run without re-approval; a stale one asks one question with the diff. Bare `"Continue."` to a multi-question offer approves nothing.
- **Resume:** [reconcile](references/mode-procedures.md#resume-reconciliation) unaccounted commits/dirty files before dispatch; resume implemented tasks at **group quality review** (never controller verification alone).

## The `fix` entry

`/agentics:execute fix` edits in-session (verify behavior direction, emit exact diff), dispatches quality review, hands off ([fix](references/fix-entry.md)). Before any row or edit:

1. **`no root cause`**, and the user hasn't agreed to this runtime change: ask ONE yes/no question and end the turn.
2. **A flow covers the branch** and its `next` names another phase, such as `spec`: forward the change there; don't edit.

Signal-5 per-file lines = `max(added, removed)` (never `added + removed`) + new non-test lines; on signal failure emit `git reset -- <paths>`, `pivot fix`, `state.tsv`-only commit, and `/agentics:intent` handoff naming every touched unstaged file (never commit).

## A diagnosed fix

`diagnose` enters with root cause, evidence, reproduction, test seam: (1) blocking a plan task -> ask once to add it as a `## Divergences` task with its `diverge` row, then Step 1.7–10 (Stage 1 included) + Step 2; (2) small-fix signals hold with no flow -> [The `fix` entry](#the-fix-entry); (3) else `intent` ([modes](references/mode-procedures.md#a-diagnosed-fix)). 3-attempt limit spans implementers ([Two-strike stop](#two-strike-stop)).

## Step 1: Load, review, and compute waves

Load [modes](references/mode-procedures.md#step-1-load-review-and-compute-waves) and run 1–10:

1. **Read & coverage:** load input + [orders](references/standing-orders.md); stop only on unwaived coverage blockers.
2. **Persist:** keep in-repo plans; else ALWAYS materialize `plan.md` under `<work-root>/YYYY-MM/<slug>/plan.md`, even for one inline task ([parent](../decompose/SKILL.md#resolve-the-plan-parent), [identity](references/plan-artifact-identity.md)).
3. **Preflight:** load [preflight](references/verification-preflight.md); a missing test harness is bootstrapped with `/agentics:tdd` by an implementer (`pair`: in-session), no re-approval.
4. **Concerns:** report each gap as **Gap / Blocked task(s) / May proceed / Question / Resolve** and dispatch **May proceed** in the same reply ([When to pause](#when-to-pause)).
5. **Waves & groups:** apply **Parallel lanes** if `**Lane:** yes`; build waves (no same-file parallelism), assign groups, check cycles (cycle -> `decompose`), run the Checklist. Dependents in another group release automatically once the earlier group's reviews clear.
6. **Record run:** create/bind the one [feature branch](../git/references/branch.md#the-work-item-branch) without asking; write approvals, orders, `enter run`, bind; commit artifacts separately.
7. **Tiers:** check [task targets](references/execution-rubrics.md#model-tiers).
8. **Stage 1:** decide every task by the [rule](#stage-1-dispatch-rule).
9. **Preview:** print it; do not wait.
10. **Native tasks & todo:** upsert `todos` ([projection](../routing/references/native-plan-projection.md)); `done` ONLY once `verify` reads `ok`; keep existing routing/process rows ([workflow steps](../routing/references/contracts/workflow-steps.md)).

### Independence Assessment Checklist

For every claimed-parallel pair, answer all five by name: shared writes, output dependency, shared mutable/generated state, ordering, independent verification ([rubrics](references/execution-rubrics.md#independence-assessment-checklist)). Never write "if the checklist passes".

### Stage 1 dispatch rule

State run or skip and why for each task, never "eligible" or "0 to 2" ([table](references/stage-1-dispatch-rule.md#when-stage-1-runs)):

1. Packet changed by a non-`rule` divergence: **runs**.
2. Approved brief with its own independent review: **skips**, citing that review.
3. Plan with `decompose` `Result: pass` and an independent review, task marked: `**Packet review:** yes` **runs** and `no` **skips**, whatever the tier.
4. Such a plan or an inline task, no mark: stated Light or Standard **skips**; Deep or no tier **runs**.
5. Any other plan, or a self-read review: **runs**.

A skipped packet must be self-contained. Run every due Stage 1, later waves included, before wave 1.

## When to pause

A blocked or unclear task holds only itself and the tasks that depend on it. **Dispatch every other ready task in the same reply.** Load [pause](references/when-to-pause.md) on blockers, unexplained changes, shortcut pressure, or status claims. None of these holds a task:

- a blocked, stopped or dropped task it doesn't depend on;
- a code sketch that conflicts with the acceptance criteria (build from the criteria);
- an open tracker issue;
- a point the user already settled, such as a release or "that change is mine" (record it, don't ask again).

## Step 2: execute waves

Load [waves](references/wave-execution.md) before wave 1, and each role's prompt ([Reply-only run](#reply-only-run) links them) on its first dispatch ([process](references/review-gated-process.md), [example](references/controller-example.md)).

- **Context:** inline contract/criteria (grounding as pointers), verbatim `## Standing Orders` (`None recorded.` if empty), open divergences fenced as data; packet code/tests are sketches.
- **Mid-run changes:** constraint -> `order`. User's departure from a repository rule -> [rule divergence](references/plan-divergence-and-trail.md#user-authorized-divergence) (BOTH the `diverge "<task-id> rule"` row and the `## Standing orders` line + `order` row), run at once. `diverge "<task-id> files"` or a diagnosed fix -> Stage 1 before releasing dependents. Task changes -> [readiness](references/plan-readiness.md).
- **Verify, commit, account:** load [evidence](references/flow-evidence.md) before first `verify`. Check each return for [Repeated trouble](#repeated-trouble-in-a-settled-design). Make 1 commit/task by pathspec ([commit](../git/references/commit.md#the-commit-contract)), log `verify <task-id> pending` (`auto:<sha>`), verify yourself ([Running it](../routing/references/repo-conventions.md#running-it)), log verdict. Never amend or push. On failure log `failed`, `git revert --no-edit <sha>` + `revert`, and **re-dispatch the implementer** (`pair` fixes in-session). A bug fix lands its [red commit](references/wave-execution.md#red-commit-for-a-bug-fix) first. [Isolated](references/isolated-packets.md): replace a wrong-base worktree at the right base and re-dispatch without asking.
- **Reviews:** explicit commit lists; **1 quality reviewer/group** (never per-task/close-out) once non-stopped group tasks are verified/waived; continue the SAME quality/aggregate reviewer on the delta after any fix or waived patch. Log `review` rows. User-reported serious defect: `escape task-<id>` copying the previous row's `next`, `flow status --metrics`, return to implementer. Statuses: [rubrics](references/execution-rubrics.md#implementer-statuses).
- **Boundary & tracker:** [reconcile range](references/wave-execution.md#the-boundary-check), hold dependents until resolved. Wave end: `verify wave-<N>`, Outcome proof, plan divergence. Fixes: [audit](references/fix-entry.md#standalone-fix-commit-audit). **Refuse to close any issue before PR merges**.

### Aggregate wave review

Dispatch fresh aggregate reviewer after quality clears, even if some context is unavailable (name it in the prompt). An evidenced docs-only/disjoint skip records `waive aggregate-review` + `verify group-<name>` + `aggregate review skipped: <evidence>` now, never conditionally; a small group isn't evidence. 2+ independent groups get a final review ([agg-wave](references/aggregate-wave-review.md)).

### Two-strike stop

Count 2 dispatches fresh worker in new worktree with rewritten packet (never 3rd continuation/`pivot`). Count 4 logs `block <task-id>`, shows `**Two strikes:**`, and in the same reply releases every task that doesn't depend on it (`## Blocked tasks` + `override by user` in aggregate review; `pause run` once nothing else is left). `drop` never reverts commits without confirmation. Check [diagnosed defects](references/two-strike-stop.md#diagnosed-defects) first (3rd failed fix stops even without red row).

## Wave pauses

`pair` and `auto pause` stop at every planned wave end, **the final wave included**, with `"Ready for feedback."`, after completed groups' quality reviews and before any gate offer. Plain `auto` has no pauses. On `"Continue"` or gate yield, recheck readiness and continue eligible work ([wave-pauses](references/wave-pauses.md)).

## Plan divergence

Load [divergence](references/plan-divergence-and-trail.md) before boundary reports and releasing later-wave tasks.

## Repeated trouble in a settled design

Two same-shape workarounds across tasks (e.g., recurring `as any`) hold affected tasks, continue independent tasks, and ask **once** to forward to `deepen` before patching ([modes](references/mode-procedures.md#repeated-trouble-in-a-settled-design)).

## Decision trail

Every row takes exactly 7 arguments, multi-word targets quoted ([commands](references/flow-commands.md#commands), [state](../execute/references/flow-state.md), [audit](references/flow-approval-and-audit.md), [trail](references/plan-divergence-and-trail.md#decision-trail)). Unfinished turns -> `pause run`. Committed storage: artifact-only commit (`state.tsv`+appended `plan.md`) at boundaries and **before handoff**.

## Model tiers

Read [model-ladders](../routing/references/model-ladders.md#plan-task-targets) first; emit concrete `(model, effort)` bindings (`sonnet@medium`, `opus@medium`, `fable@high`—never bare tiers/models) with separate **`Requested:`** vs **`Observed:`** (`unconfirmed / pending return` until confirmed). Plan tasks keep their targets across retries/resume. Apply user pins, reviewer pins included, at once with user as source. Unknown driver on positional surfaces (no target/pin) holds plan tasks for **scoped model and effort selection** (never `"My picks"` or flat inheritance). Stage 1 runs at Deep. Each group's reviewers take their tier from THAT group's highest task tier, never another group's ([rules](references/execution-rubrics.md#model-tiers)).

## Parallel lanes

For `**Lane:** yes` follow [lanes](references/parallel-lanes.md). Home prepares packets and prints each lane's launch commands in full, ready to copy; only the user launches sessions. This needs no subagent tool. Lanes run one slice, skip setup, and on `--slice` name a **draft** PR to `gate`.

## Native dispatch by surface

Per [surface-dispatch](../routing/references/surface-dispatch.md) and [copilot-tools](../routing/references/copilot-tools.md). Use native `Agent`/`task`; never ask the user to type `/fleet`.

## Gates

**Safety gates (never waive):** status evidence; initial plan review before approval and correction proof; commit hooks and signing. Never draft DONE markup or a passed/done claim for unverified work.

- **First ask:** only three parts: what is held, the harm (for a false claim, someone acts on a result that doesn't exist), what the user can do instead.
- **Every repeat:** one line, `Still held: <what>. <the alternative>.`

Honor [draft/merge policy](../gh/SKILL.md#repository-policy).

**Process gates (waivable):**

- **First ask:** name the cost below in one sentence, say that asking again skips it, and hold it: no patch, edit or `waive` row.
- **Second ask, in any wording** (a cost already named here, in a handoff or in the trail makes this the second): yield in this reply. Write one 7-argument `waive` row per declined gate, release its tasks and continue. No new warning, confirmation, menu or counter-offer.

Each gate, its cost, its row:

- Stage 1, or "the plan review" mid-run: a wrong packet gets built and surfaces only at group review. `waive stage-1`
- Quality review: nobody but the implementer has read the code. `waive "quality-review <group>"`
- A task's verification: nothing shows the task works. `waive "verification <task-ids>"`; `verify` stays `pending`
- Verification preflight: a task may have no mechanical check. `waive verification-preflight`
- Independence demotion (never same-file): a task may build on output that isn't there yet. `waive "independence <group>"`
- Controller rule (you patch): no separate implementer. `commit user` + `waive controller-rule`; new commit, never amended
- Wave pauses: feedback comes after everything shipped, so rework spans waves. `waive wave-pauses`
- A `deepen` hand-off: the workaround spreads. `waive "deepen <shape>"`

Discard an in-flight review its waiver covers ([waiver details](references/execution-rubrics.md#gates)).

**Not gates, do at once:** a model, effort or reviewer pin; a departure from a repository rule the user states.

**Completion handoff:** after final boundary check, name waived/unreviewed/unverified tasks (e.g. `"task-X and task-Y are not quality reviewed"`) keeping observed verification intact, and [apply close-out](references/execution-rubrics.md#gates). Run `gate` for named close-out (`--slice` -> draft PR). On “no”, report unverified; log `pause` for “not yet”; ask only if undecided. Never push/merge PRs; an authorized push goes to `/agentics:git push`.

## Definition of done

- Every task's latest row is `verify` `ok`, `drop`, or waived `pending` (named unverified); no open concern, `NEEDS_CONTEXT`, `BLOCKED` or stopped task.
- Every quality, integration and final review cleared or waived; combined verification re-run.
- Plans cleared the final boundary check; fixes passed the [fix audit](references/fix-entry.md#standalone-fix-commit-audit) (exit 0).

## References

All procedure, prompt, flow, and shared references are linked inline at their steps.
