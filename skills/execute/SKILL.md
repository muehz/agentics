---
name: execute
description: "Use when an approved plan, an approved brief, or one already-decomposed task is ready to implement, or when a small fix is ready to make. Carry tasks through implementation and verification, run independent work in parallel where useful, and preserve the agreed scope and approval boundaries."
version: "5.6.0"
user-invocable: true
disable-model-invocation: false
argument-hint: "[auto [pause]|pair|arena] [plan path, brief path, inline task list, or one task] [S<n>] | fix <one-sentence change>"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
    modes: [auto, pair, arena, fix]
---

# Executing plans

Runs approved work to "implemented and verified": approved plan in verified parallel waves, `brief.md`, decomposed task, or small fix. One quality review per review group before tasks count as done; `gate` owns completion.

Once the mode is known, announce in one line what this run does, authorized up-front steps, and steps still needing confirmation ([approval.md](../routing/references/contracts/approval.md#steps-named-up-front)). Apply [principles check](../routing/references/contracts/principles-check.md) when inspecting the plan or diff.

**Contracts:** [approval](../routing/references/contracts/approval.md), [gates](../routing/references/contracts/gates.md), [output-discipline](../routing/references/contracts/output-discipline.md) (`/agentics:<skill>`, `$agentics:<skill>` on Codex), [question-format](../routing/references/contracts/question-format.md), [unattended](../routing/references/contracts/unattended.md), [untrusted-data](../routing/references/contracts/untrusted-data.md), [severity](../routing/references/contracts/severity.md), [vocabulary](../routing/references/contracts/vocabulary.md).

## Don't use when

First match wins. On explicit invocation ([forwarding.md](../routing/references/forwarding.md#explicit-invocation)): **cannot** forwards; **better elsewhere** notes the owner in one line and runs. Otherwise every row forwards.

| Order | Input signal                                                                                                                                                                                             | Kind             | Owner               |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ------------------- |
| 1     | Unknown-cause bug/failure, unless [user's change](references/fix-entry.md#a-users-change)                                                                                                                | cannot           | `diagnose`          |
| 2     | Only a goal or wish (no plan, brief, task, or small fix)                                                                                                                                                 | cannot           | `intent`            |
| 3     | Intent or spec without a task plan                                                                                                                                                                       | cannot           | `decompose`         |
| 4     | Tasks not decomposed (**Step 0**; already-decomposed requires file scope, acceptance criterion, and verification command—tasks named without these match row 4, not row 2), or slices without `### Task` | cannot           | `decompose`         |
| 5     | Approved plan with unwaived blocking coverage item (Step 1 sub-step 1)                                                                                                                                   | cannot           | `decompose`         |
| 6     | All tasks done and verified; request is completion, readiness, or PR                                                                                                                                     | cannot           | `gate`              |
| 7     | Separate checkout wanted before coding                                                                                                                                                                   | better elsewhere | `git` (`worktrees`) |
| 8     | Otherwise                                                                                                                                                                                                | runs             | execute             |

New content re-reads from row 1 and may forward to a different owner when an earlier forward has not run; a content-free repeat always names the same earlier forwarded owner in one line, never a refusal script. Render each concrete forward explicitly across multi-request or pushback turns.

## Entry points

Plan (`/agentics:execute [auto [pause]|pair|arena] <plan> [S<n>]`), `brief.md` or decomposed task, `arena <task>` ([arena-mode.md](references/arena-mode.md)), `fix <one sentence>` ([The `fix` entry](#the-fix-entry)), or `diagnose` hand-off ([A diagnosed fix](#a-diagnosed-fix)). Table: [execution-rubrics.md](references/execution-rubrics.md#entry-points).

## Modes

- **`auto` (default):** fresh subagent/task, verified parallel waves (else 1-task waves), 1 quality reviewer/group, aggregate review at boundaries. **`auto pause`** pauses at wave ends ([Wave pauses](#wave-pauses)).
- **`pair`:** session implements serially with user, still dispatches Stage 1/quality/aggregate reviewers, pauses at wave ends, commits `mode=pair`, offers `handoff` + `/clear` after two same-issue corrections. User-selected only.
- **`arena`:** races N concurrent candidates on one task, cross-judges, grafts ([arena-mode.md](references/arena-mode.md)). Unavailable on `fix`.

Every mode runs the same model reviews; user reviews never replace them ([mode-procedures.md](references/mode-procedures.md#modes), [execution-rubrics.md](references/execution-rubrics.md#modes-comparison)).

**Controller rule.** In `auto`/`arena`, only subagents write code; controller writes only flow artifacts (`state.tsv`, `## Divergences`, `## Standing orders`) and host task records, making only task, red, and `git revert --no-edit <sha>` commits. Findings, failed verifications, and harness repairs go to an implementer. Controller patches are a process gate: state cost once (including `gate` controller-audit visibility) and hold the finding—dispatch no implementer for it until the user answers; on next ask, patch, commit, log `commit user` (`auto:<sha>`) + `waive controller-rule`. `fix` is exempt ([fix-entry.md](references/fix-entry.md)).

## Mode selection & dispatch preview

Pick first match: (1) explicit `pair`, `arena`, or wave pauses; (2) stored harness-memory preference (name it); (3) `auto`. Offer others only after redirect.

**Dispatch permission.** Typed `/agentics:execute` grants dispatch on request-gated surfaces; routed/forwarded runs ask once **only on request-gated surfaces such as Codex** ([surface-dispatch](../routing/references/surface-dispatch.md#dispatch-permission)), while plain `Agent`/`task` dispatch proceeds without a question (stopping per [Native dispatch by surface](#native-dispatch-by-surface) on no).

**Dispatch preview.** Run [Independence Assessment Checklist](#independence-assessment-checklist) and print the concrete Dispatch preview once in Step 1 (without waiting): plan path, proportionality, waves/tiers/demotions, review groups & cycle check, verification preflight, Stage 1 statuses (each skip quoting matched rule row + actual `Written by`, `Result`, and `Packet review` or stated `Tier` without assuming absent fields), total dispatch count, and per-dispatch requested binding, observed binding, and controlling `model-ladders.md` citation ([execution-rubrics.md](references/execution-rubrics.md#dispatch-preview), [model-ladders](../routing/references/model-ladders.md#unavailable-selections-and-reporting)).

**Demotions never block.** A claimed-parallel group failing independence runs as 1-task waves in `auto`, stays one review group, logs `demote wave-<N>`. If only a subset shares a file, serialize only conflicting tasks (`demote`) and keep others parallel. Overriding is a process gate: state finding/cost once; on next ask, run parallel with `waive "independence <group>"` (shared-file tasks stay serial).

## Step 0: Preflight

Call `agx flow … --folder <plan folder>` ([flow-commands](references/flow-commands.md#commands), [decision trail](references/plan-divergence-and-trail.md#decision-trail)). Load [mode-procedures.md](references/mode-procedures.md#step-0-preflight) before first `agx flow status`.

- **Examine first:** run read-only refusing checks (**Don't use when**, Step 1 coverage, group cycles, dispatch availability for `auto`/`arena`) before asking approval or logging rows.
- **Approval:** open blocking `review plan` findings -> safety hold (`decompose` revises); `current` runs; `stale`/`unconfirmed here` still asks once to re-approve ([stale approvals](references/flow-approval-and-audit.md#stale-approvals-and-reapproval)); direct invocation approves **only** a plan with no approval row (show path/hash; a repo plan whose folder has no `state.tsv` starts its flow with `--folder` on its first row and approves without a pre-existing `hashes:` line, and an in-repo plan not named `<work-folder>/plan.md` uses its parent directory or a derived work folder with a read-in-place reference instead of stopping to ask); routed/forwarded unapproved plans forward to `decompose`; else ask once. Unattended logs `pause`. Unapproved routine `spec.md` takes combined approval; elevated forwards to `spec`.
- **Resume & pushback:** reconcile `mismatch:`, stack-filtered `unaccounted:`, dirty tree outside work folder, and `pending` `verify` rows (a task's status is its latest `verify` row across all commits, so `failed` followed by a cleared fix commit is `ok`) before dispatch ([resume reconciliation](references/mode-procedures.md#resume-reconciliation)). Process-gate yield logs one `waive` row.

## The `fix` entry

`/agentics:execute fix` runs a small fix with no plan — session edits, dispatched reviewer reviews, `gate` gets offer ([fix-entry.md](references/fix-entry.md)).

## A diagnosed fix

`diagnose` enters with root cause, evidence, failing reproduction, test seam: (1) if blocking a plan task, ask once to append `## Divergences` task + `diverge` row (`--entry last`) with red reproduction, then run Step 1 sub-steps 7–10 (tiers, Stage 1, preview, native tasks) and Step 2; (2) if small-fix signals hold with no active flow, run [The `fix` entry](#the-fix-entry); (3) else forward to `intent` ([mode-procedures.md](references/mode-procedures.md#a-diagnosed-fix)). 3-attempt limit spans implementers ([Two-strike stop](#two-strike-stop)).

## Step 1: Load, review, and compute waves

Load [mode-procedures.md](references/mode-procedures.md#step-1-load-review-and-compute-waves) and run sub-steps 1–10:

1. **Read & coverage:** load input + [standing-orders.md](references/standing-orders.md); stop on unwaived blocking coverage items.
2. **Persist:** keep in-repo plans; else persist via [Resolve the plan parent](../decompose/SKILL.md#resolve-the-plan-parent), [plan-artifact-identity](references/plan-artifact-identity.md), and [chain-artifacts](../decompose/references/chain-artifacts.md) without editing approved text.
3. **Verification preflight:** load [verification-preflight.md](references/verification-preflight.md); missing verification narrows work, never blocks bootstrap.
4. **Concerns:** pause only unspecified/blocked tasks and dependents with **Gap / Blocked / May proceed / Question / Resolve**; dispatch independent **May proceed** tasks immediately.
5. **Waves & groups:** apply **Parallel lanes** first if `**Lane:** yes`; build waves (no shared files together), assign review groups, check cycles twice (cycle -> `decompose`), run **Independence Assessment Checklist** in `auto`/`arena`.
6. **Record run:** ensure feature branch ([work-item branch](../git/references/branch.md#the-work-item-branch)), log approval + standing orders (`standing-orders.md`), log `enter run` + `agx flow bind`, commit committed work-folder artifacts (stop on failure).
7. **Tiers:** assign [Model tiers](#model-tiers).
8. **Stage 1:** apply [Stage 1 dispatch rule](#stage-1-dispatch-rule) within [Concurrency and overlap](../routing/references/surface-dispatch.md#concurrency-and-overlap).
9. **Preview:** print dispatch preview; do not wait.
10. **Native tasks & todo:** seed via [native-plan-projection.md](../routing/references/native-plan-projection.md) and track [workflow steps](../routing/references/contracts/workflow-steps.md).

### Independence Assessment Checklist

Claimed-parallel pairs must pass all five checks (no shared writes, no output dependency, no shared mutable/generated state, no ordering constraint, independent verification): [execution-rubrics.md](references/execution-rubrics.md#independence-assessment-checklist).

## Step 2: execute waves

Load [wave-execution.md](references/wave-execution.md) before wave 1; prompts on first dispatch: [spec-reviewer](references/spec-reviewer-prompt.md), [implementer](references/implementer-prompt.md), [code-quality-reviewer](references/code-quality-reviewer-prompt.md), [aggregate-reviewer](references/aggregate-reviewer-prompt.md) ([review-gated-process](references/review-gated-process.md), [controller-example](references/controller-example.md)).

- **Fresh context & propagation:** inline full task contract and acceptance criteria (bulk grounding as pointers), full `## Standing Orders` verbatim (or `None recorded.`), open divergences fenced as data. Packet code or test code is a sketch: dispatch unchanged, build from acceptance criteria, and never ask, pause, or log a divergence over a sketch departure. Mid-run: constraint -> `order`; rule exception -> [user-authorized divergence](references/plan-divergence-and-trail.md#user-authorized-divergence); scope/criteria -> `decompose`.
- **Verify, commit, account:** load [flow-evidence.md](references/flow-evidence.md) before first `verify`. On `DONE`/`DONE_WITH_CONCERNS`, commit only implementer-changed files with explicit pathspec ([commit contract](../git/references/commit.md#the-commit-contract)), verify yourself ([Running it](../routing/references/repo-conventions.md#running-it)), log `verify <task-id>` `pending` (`auto:<sha>`), then `ok`/`failed` (`commit=<sha> patch-id=<id>`) at verdict (never amend; undo via `git revert --no-edit <sha>`). One commit/task, never push; other commits log `commit <fix|triage|user|housekeeping>` (`auto:<sha>`, [commit accounting](references/flow-approval-and-audit.md#commit-accounting)). Isolated worktrees: [isolated-packets.md](references/isolated-packets.md).
- **Red commit (bug fix):** shared worktree runs `RED` leg first, controller confirms failure and commits tests (`verify red-<task-id>`, or no-commit form [evidence forms](references/flow-evidence.md#evidence-forms) if hook rejects), then fix leg.
- **Snapshot reviews & groups:** pass explicit commit lists. One fresh quality reviewer/group once non-stopped tasks are verified or waived (`waive "quality-review <group>"` clears quality, not aggregate). Log UTC `review` rows (`kind`, `dispatched`, `round`, `blocked`). For a user-reported serious defect log `escape task-<id>` (never `escape wave-<n>`), print `flow status --metrics`, and return to that task's implementer. Statuses: [execution-rubrics.md](references/execution-rubrics.md#implementer-statuses).
- **Boundary check:** at each group boundary and before handoff, check `agx flow status` `unaccounted:` (stack-filtered via [stack-base resolver](references/plan-divergence-and-trail.md#the-stack-base-resolver); `not computed` != `none`) and diff commit paths vs packet `**Files:**` (`diverge` with `<task-id> file scope` for extras) before releasing dependents. Standalone fixes run [standalone fix commit audit](references/fix-entry.md#standalone-fix-commit-audit).
- **Wave end & state:** post a boundary report at every review-group boundary before releasing dependents (`Group: <id> | Verify rows: <task>=ok/pending | Quality: <verdict or waive> | Aggregate: <verdict or skip evidence> | Unaccounted: <none or shas>`), run `verify wave-<N>`, skeleton Outcome proof, and plan divergence. **Tracker state:** `execute` closes no tracker issue; a linked issue stays open until its PR merges, and an open issue never holds a dependent. Update host task tool per `native-plan-projection.md`.

### Stage 1 dispatch rule

Reviews task packets at Deep tier before implementation ([stage-1-dispatch-rule.md](references/stage-1-dispatch-rule.md)).

### Aggregate wave review

Runs at every review-group boundary after quality clears (`review` `kind=integration` or evidenced `waive aggregate-review` before `verify group-<name>`); 2+ independent groups also get a final integration review ([aggregate-wave-review.md](references/aggregate-wave-review.md)).

### Two-strike stop

Two failures bring one fresh implementer; two more stop that task (not the run) and ask the user ([two-strike-stop.md](references/two-strike-stop.md)).

## Wave pauses

`pair` and `auto pause` stop at wave ends after aggregate review clears. Once `"Continue"` arrives at a pause (or a process gate yields), proceed in that same reply using the plan already in context; a missing verification command becomes a recorded gap, not a new hold ([wave-pauses.md](references/wave-pauses.md)).

## Plan divergence

Load [plan-divergence-and-trail.md](references/plan-divergence-and-trail.md) before each boundary report and before releasing later-wave tasks.

## Repeated trouble in a settled design

Two `diverge`/`pivot`/`block` rows, findings, or concerns of the same shape across different tasks signal a design problem. Hold affected tasks, let independent tasks run, ask once to forward evidence to `deepen` (recommend yes; yes -> forward + `pause run`, no -> release + `waive "deepen <shape>"`, unattended -> `pause`; [mode-procedures.md](references/mode-procedures.md#repeated-trouble-in-a-settled-design)).

## Decision trail

Log decisions to `state.tsv` via `agx flow log` with a one-line `why` ([flow-state.md](../execute/references/flow-state.md), [decision trail](references/plan-divergence-and-trail.md#decision-trail)). Sequence per task/group: (1) `verify <task-id> pending auto:<sha>` on task commit, (2) one `review` row per reviewer return (`kind=packet|quality|integration dispatched=<ts> round=<k> blocked=<sec>`), (3) `verify <task-id> ok|failed commit=<sha> patch-id=<id>` at verdict; dropped tasks log `drop <task-id> cancelled`; unfinished turns log `pause run`. In a committed work folder, stage `state.tsv` (and appended `plan.md` entries) with its own `git add` and commit in an artifact-only commit at each wave/run boundary and **before the completion handoff** (in `auto` and `pair` alike)—never inside a task, red, or revert commit.

## Model tiers

Load [model-ladders.md](../routing/references/model-ladders.md) before resolving tier/model/effort (report observed bindings). Stage 1 = Deep; quality/aggregate/final = Deep (Max if group had a Deep implementer; Standard only if all tasks are Light with `**Packet review:** no`). An explicit user model pin (including a below-Deep reviewer pin) applies at once while keeping the separate reviewer ([execution-rubrics.md](references/execution-rubrics.md#model-tiers)).

## Parallel lanes

Plans with `**Lane:** yes` write launch packets and start no lane session ([parallel-lanes.md](references/parallel-lanes.md)).

## Native dispatch by surface

Per [surface-dispatch.md](../routing/references/surface-dispatch.md). If absent/refused, `auto`/`arena` implement and log nothing and state only `pair` runs here (never auto-select `pair`). In-session `pair` reviews: [parallel-lanes.md](references/parallel-lanes.md#native-dispatch-by-surface).

## Gates

Safety gates (status evidence; plan review before approval—on an approved plan, a user's "plan review" means Stage 1 packet review, a process gate, while the safety-gate plan review applies only before approval inside `decompose`; commit hooks and signing) and repository policy (draft PRs, no push/merge) never waive. On a first decline of a process gate, name its cost once and **hold** that gate's work while waiting for a reply (canceling/discarding any in-flight review on waiver). On the **second** declining reply, yield **every** declined gate with one `waive` row each and proceed immediately in that same reply using the plan already in context (ignoring `flow status` `invalid:`): `waive "quality-review <group>"` (closes each covered task's pending `verify` row as `ok` from the controller's own verification), `waive "verification <task-ids>"`, `waive controller-rule` (+ `commit user`), `waive "independence <group>"`, `waive "deepen <shape>"`, plus Stage 1, wave-pause, and preflight waivers ([execution-rubrics.md](references/execution-rubrics.md#gates)).

**Completion handoff:** after final boundary check, offer `gate` and wait (naming waived tasks). Named close-out ("commit, push, and open a draft PR", "then gate it") runs `gate` directly (earlier draft-PR/push naming answers only plain draft proposal, never `gh stack`; [gate Answers](../gate/references/branch/propose-and-execute.md#answers)). Execute never pushes; "not yet" logs `pause`.

## When to pause

Load [when-to-pause.md](references/when-to-pause.md) on blockers, gaps, shortcut pressure, or status claims.

## Definition of done

- Every task's latest `verify` row is `ok`, `drop`, or waived `pending` (named unverified); all `DONE_WITH_CONCERNS` resolved/accepted.
- Every review group cleared quality review (or waived) and every triggered integration/final review cleared (or waived); verification re-run over combined changes.
- Plan runs have no stack-filtered unaccounted commit in `agx flow status` and every out-of-packet path has a `diverge` row. Standalone fixes passed [standalone fix commit audit](references/fix-entry.md#standalone-fix-commit-audit) (exit 0). Open `NEEDS_CONTEXT`, `BLOCKED`, or stopped tasks mean not done.

## References

- **Procedures:** [mode-procedures](references/mode-procedures.md), [wave-execution](references/wave-execution.md), [rubrics](references/execution-rubrics.md), [controller-example](references/controller-example.md), [review-gated-process](references/review-gated-process.md), [when-to-pause](references/when-to-pause.md), [fix-entry](references/fix-entry.md)
- **Prompts:** [spec-reviewer](references/spec-reviewer-prompt.md), [implementer](references/implementer-prompt.md), [code-quality-reviewer](references/code-quality-reviewer-prompt.md), [aggregate-reviewer](references/aggregate-reviewer-prompt.md)
- **Flow & controls:** [flow-state](references/flow-state.md), [flow-evidence](references/flow-evidence.md), [flow-approval-and-audit](references/flow-approval-and-audit.md), [flow-commands](references/flow-commands.md), [plan-artifact-identity](references/plan-artifact-identity.md), [plan-divergence-and-trail](references/plan-divergence-and-trail.md), [standing-orders](references/standing-orders.md), [stage-1-dispatch-rule](references/stage-1-dispatch-rule.md), [aggregate-wave-review](references/aggregate-wave-review.md), [verification-preflight](references/verification-preflight.md), [two-strike-stop](references/two-strike-stop.md), [wave-pauses](references/wave-pauses.md), [isolated-packets](references/isolated-packets.md), [parallel-lanes](references/parallel-lanes.md), [arena-mode](references/arena-mode.md)
- **Shared:** [model-ladders](../routing/references/model-ladders.md), [surface-dispatch](../routing/references/surface-dispatch.md), [copilot-tools](../routing/references/copilot-tools.md), [chain-artifacts](../decompose/references/chain-artifacts.md)
