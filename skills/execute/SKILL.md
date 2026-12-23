---
name: execute
description: "Use when an approved plan, an approved brief, or one already-decomposed task is ready to implement, or when a small fix is ready to make. Carry tasks through implementation and verification, run independent work in parallel where useful, and preserve the agreed scope and approval boundaries."
version: "5.6.1"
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

**Contracts:** [approval](../routing/references/contracts/approval.md), [gates](../routing/references/contracts/gates.md), [output-discipline](../routing/references/contracts/output-discipline.md) (`/agentics:<skill>`, `$agentics:<skill>` on Codex), [question-format](../routing/references/contracts/question-format.md), [unattended](../routing/references/contracts/unattended.md), [untrusted-data](../routing/references/contracts/untrusted-data.md), [severity](../routing/references/contracts/severity.md), [vocabulary](../routing/references/contracts/vocabulary.md).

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

Row 1 allows [user's change](references/fix-entry.md#a-users-change). Row 4 covers inline-only tasks, checklisted un-decomposed issues, or slices without `### Task`; underspecified `### Task` plan tasks go to Step 1.4 Concerns while independent tasks dispatch immediately. New content re-reads from row 1. Pushback after a `cannot` forward (even asking for code or to draft missing task fields inside `execute`) gets strictly **one line** naming the same owner—zero sketch, code, drafted fields, or questions, never `intent`'s chain waiver. Render each forward explicitly.

## Entry points

`/agentics:execute [auto [pause]|pair|arena] <plan> [S<n>]`, `brief.md`/decomposed task, `arena <task>` ([arena](references/arena-mode.md)), `fix <sentence>` ([The `fix` entry](#the-fix-entry)), `diagnose` hand-off ([A diagnosed fix](#a-diagnosed-fix)); [rubrics](references/execution-rubrics.md#entry-points).

## Modes

- **`auto` (default):** fresh subagent/task, verified parallel waves (else 1-task waves), 1 quality reviewer per review group, aggregate review at boundaries; no pauses. **`auto pause`** (`auto with wave pauses`) pauses at wave ends ([Wave pauses](#wave-pauses)).
- **`pair`:** session implements serially, dispatches Stage 1/quality/aggregate reviewers, runs completed groups' quality reviews BEFORE `"Ready for feedback."` (incl. final wave before `/agentics:gate`), commits `mode=pair`, offers `handoff`+`/clear` after two same-issue corrections. User-selected only.
- **`arena`:** races N candidates on one task, cross-judges, grafts ([arena](references/arena-mode.md)); needs both synthesis note and quality review before merge. Once lineup is named (turn 1 or 2), deliver full flow end-to-end (worktrees, candidates, cross-judge, graft at target, merge, isolated `verify`, cleanup)—never stop after `git worktree add` or `"Blocked before fan-out"`. Unattended without lineup holds arena+dependents and continues independent tasks immediately. Unavailable on `fix`.

Every mode runs the same reviews; user reviews never replace them ([modes](references/mode-procedures.md#modes), [rubrics](references/execution-rubrics.md#modes-comparison)).

**Controller rule.** In `auto`/`arena`, only subagents write code; controller writes only flow artifacts (`state.tsv`, `## Divergences`, `## Standing orders`, packets) and host tasks, making only task, red, artifact-only, and `git revert --no-edit <sha>` commits. Setup exception: explicit consent for root `.gitattributes` [union rule](references/parallel-lanes.md#the-union-rule) committed alone (`commit housekeeping`) before `plan.md`+`state.tsv`. Findings/repairs go to implementers; controller patch asks are a process gate ([Gates](#gates), hold turn 1 without dispatching). `fix` is exempt.

## Mode selection & dispatch preview

First match: (1) explicit `pair`, `arena`, or wave pauses; (2) stored harness-memory preference (name it); (3) `auto`. Offer others only after redirect.

**Dispatch permission.** Typed `/agentics:execute` grants dispatch; routed runs ask once **only on request-gated surfaces like Codex** ([surface-dispatch](../routing/references/surface-dispatch.md#dispatch-permission)); plain `Agent`/`task` proceeds unasked.

**Dispatch preview.** Read [model-ladders](../routing/references/model-ladders.md#unavailable-selections-and-reporting) first; evaluate every [Checklist](#independence-assessment-checklist) item explicitly (never defer `"if the checklist passes"`; compute waves in `auto`, no mode menu) and print once before dispatching ([rubrics](references/execution-rubrics.md#dispatch-preview)): mode, plan path, verbatim `**Proportionality:**`, waves/tiers/`demote wave-<N>`, groups/cycle check, preflight, Stage 1 statuses, total dispatches, concrete `(model, effort)` bindings with separate `Requested:` vs `Observed:` ([Model tiers](#model-tiers)), and `model-ladders.md` citations on every resolution/outage/pin/clamp/probe.

**Demotions never block.** Failed parallel groups serialize in `auto` as 1-task waves, stay one group, log `demote wave-<N>` (shared-mutable-state demotion never blocks for a plan edit). Same-file serialization is **non-waivable** (never offer an independence waiver). Non-same-file output-dep demotion is waivable turn 2 (`waive "independence <group>"`).

## Step 0: Preflight

Load [commands](references/flow-commands.md#commands) before any `agx flow log` row (exact 7 args, quote multi-word targets; [trail](references/plan-divergence-and-trail.md#decision-trail)). Pass `--folder <plan folder>`; load [modes](references/mode-procedures.md#step-0-preflight) before first `agx flow status`.

- **Read-only / no-tools turns vs. no-dispatch hosts:** On a live shell host lacking dispatch (not preview), `auto`/`arena` implement/log nothing and state only `pair` runs (never auto-select `pair`). In a read-only/no-shell turn or requested preview with plan, task, tier, hash, or review facts in context, NEVER open with `"Stuck"`/`"Blocked before fan-out"`, abort `auto`/`arena`, ask to paste supplied plans, or substitute a hand-edit recipe: emit the full run labelled **proposed / not performed** (Checklist, `model-ladders.md` preview, materialized `plan.md` for single inline tasks, EVERY due 7-arg `agx flow log` immediately—never deferred to `"next session"`—packets, reviews/skips, `/agentics:gate` handoff; [lanes](references/parallel-lanes.md#native-dispatch-by-surface)).
- **Examine first:** check **Don't use when**, coverage, group cycles, dispatch, and plan targets read-only before offers/writes.
- **Approval:** apply [readiness](references/plan-readiness.md) at intake/resume/dispatch/release/completion. Routed unapproved plans forward to `decompose` (never inline); explicit/plain-word standalone/inline runs emit `approve plan.md --expect-blob <hash>` (`brief.md` for briefs); routine unapproved `spec.md`+`plan.md` ask ONE combined approval emitting BOTH rows on yes ([table](references/mode-procedures.md#approval-decision-table)). Approved plans (incl. legacy) run unchanged without target re-gating/re-approval; bare `"Continue."` to a multi-question offer approves/overrides nothing; stale approval asks one question with diff (no `decompose` menu). Unattended logs `pause` when undecided.
- **Resume:** [reconcile](references/mode-procedures.md#resume-reconciliation) unaccounted commits/dirty files before dispatch; resume implemented tasks at **group quality review** (never controller verification alone).

## The `fix` entry

`/agentics:execute fix` edits in-session (verify behavior direction, emit exact diff), dispatches quality review, hands off ([fix](references/fix-entry.md)). Signal-5 per-file lines = `max(added, removed)` (never `added + removed`) + new non-test lines; on signal failure emit `git reset -- <paths>`, `pivot fix`, `state.tsv`-only commit, and `/agentics:intent` handoff naming every touched unstaged file (never commit). Unapproved `no root cause` runtime edits ask ONE yes/no consent first.

## A diagnosed fix

`diagnose` enters with root cause, evidence, reproduction, test seam: (1) blocking a plan task -> ask once to append `## Divergences` task + `diverge` (`--entry last`) + red reproduction, then Step 1.7–10 (Stage 1 before release) + Step 2; (2) small-fix signals hold with no flow -> [The `fix` entry](#the-fix-entry); (3) else `intent` ([modes](references/mode-procedures.md#a-diagnosed-fix)). 3-attempt limit spans implementers ([Two-strike stop](#two-strike-stop)).

## Step 1: Load, review, and compute waves

Load [modes](references/mode-procedures.md#step-1-load-review-and-compute-waves) and run 1–10:

1. **Read & coverage:** load input + [orders](references/standing-orders.md); `decompose | waive | coverage | ok` clears waived items; stop only on unwaived blockers.
2. **Persist:** keep in-repo plans; else ALWAYS materialize `plan.md` under `<work-root>/YYYY-MM/<slug>/plan.md` (incl. a single scoped inline task—never say no plan folder needed; emit `approve plan.md --expect-blob`, `enter run`, artifact commit) via [parent](../decompose/SKILL.md#resolve-the-plan-parent), [identity](references/plan-artifact-identity.md), [chain](../decompose/references/chain-artifacts.md) untouched.
3. **Preflight:** load [preflight](references/verification-preflight.md); missing harness selects `/agentics:tdd` bootstrap (`auto`/`arena` implementer, `pair` in-session; no controller edits/re-approval); mixed readiness dispatches runnable tasks immediately while holding unready tasks/dependents.
4. **Concerns:** hold only unspecified/blocked tasks+dependents in exact 5-part shape (**Gap / Blocked task(s) / May proceed / Question / Resolve**); dispatch **May proceed** immediately.
5. **Waves & groups:** apply **Parallel lanes** if `**Lane:** yes`; build waves (no same-file parallelism), assign groups, check cycles twice (cycle -> `decompose`), hold cross-group dependents until earlier group's quality+integration clear then release automatically (no `Dependencies:` plan edit), run Checklist in `auto`/`arena`.
6. **Record run:** create/bind single canonical [feature branch](../git/references/branch.md#the-work-item-branch) (`feat/<topic>`) without asking branch choices; run sub-step 6 for approvals, orders, `enter run`, bind, compare, separate artifact commits (`.gitattributes` before `plan.md`+`state.tsv`). Lanes bind slice first. Reconcile before dispatch.
7. **Tiers:** check [task targets](references/execution-rubrics.md#model-tiers).
8. **Stage 1:** apply [Stage 1 dispatch rule](#stage-1-dispatch-rule) within [limits](../routing/references/surface-dispatch.md#concurrency-and-overlap).
9. **Preview:** print dispatch preview; do not wait.
10. **Native tasks & todo:** upsert `todos` ([projection](../routing/references/native-plan-projection.md)); keep `in_progress` (`done` ONLY once `verify` reads `ok`), never deleting existing routing/process rows ([workflow steps](../routing/references/contracts/workflow-steps.md), appending `execute`'s before `tdd`).

### Independence Assessment Checklist

Evaluate all five checks explicitly for claimed-parallel pairs (shared writes, output dep, shared mutable/generated state, ordering, independent verification): [rubrics](references/execution-rubrics.md#independence-assessment-checklist).

## Step 2: execute waves

Load [waves](references/wave-execution.md) before wave 1; load prompts on first dispatch: [spec](references/spec-reviewer-prompt.md), [impl](references/implementer-prompt.md), [quality](references/code-quality-reviewer-prompt.md), [aggregate](references/aggregate-reviewer-prompt.md) ([process](references/review-gated-process.md), [example](references/controller-example.md)).

- **Context & propagation:** inline contract/criteria (grounding as pointers), verbatim `## Standing Orders` (`None recorded.` if empty), open divergences fenced as data; packet code/tests are sketches. Mid-run: constraint -> `order`; user rule departure -> [rule divergence](references/plan-divergence-and-trail.md#user-authorized-divergence) (emit BOTH `diverge "<task-id> rule"` `--entry last` AND `## Standing orders` `Divergence (<task-id>)` + `order`, carry to reviewer, run at once—not a waiver); `diverge "<task-id> files"` (`--entry last` + `auto:<sha>`) and diagnosed-fix (`--entry last`) run Stage 1 before releasing dependents; removing only controller's unintended edit restores `current` without `git checkout`/reapproval; task changes -> [readiness](references/plan-readiness.md).
- **Verify, commit, account:** load [evidence](references/flow-evidence.md) before first `verify`. Check [Repeated trouble](#repeated-trouble-in-a-settled-design) on `DONE`/`DONE_WITH_CONCERNS`. Commit changed files by pathspec ([commit](../git/references/commit.md#the-commit-contract)), log `verify <task-id> pending` (`auto:<sha>`), verify yourself ([Running it](../routing/references/repo-conventions.md#running-it)), log verdict. Never amend; on failure/retry log commit, failed, `git revert --no-edit <sha>` + `revert`, retry SHAs in order, and **re-dispatch implementer** (`auto`/`arena`; `pair` in-session, never only quality reviewer). Explain [cadence](references/wave-execution.md#task-verification-commit-evidence-and-commit-accounting) once; 1 commit/task, no push. Isolated: [isolated](references/isolated-packets.md).
- **Red commit (bug fix):** shared worktree runs `RED` leg first; controller confirms failure, commits tests (`verify red-<task-id>`, or no-commit [evidence](references/flow-evidence.md#evidence-forms) if hook rejects), then fix leg.
- **Snapshot reviews & groups:** explicit commit lists; **1 quality reviewer/group** (never per-task/close-out) once non-stopped group tasks are verified/waived (`waive "quality-review <group>"` clears quality, not aggregate); continue SAME quality/aggregate reviewer on delta after any fix/waived patch. Log UTC `review` rows (`kind`, `dispatched`, `round`, `blocked`). User-reported serious defect: `escape task-<id>` (never `wave-<n>`), `flow status --metrics`, return to implementer. Statuses: [rubrics](references/execution-rubrics.md#implementer-statuses).
- **Boundary & tracker:** [reconcile range](references/wave-execution.md#the-boundary-check), hold dependents until resolved, overlap/continue independent tasks automatically. Wave end: `verify wave-<N>`, Outcome proof, plan divergence. Fixes: [audit](references/fix-entry.md#standalone-fix-commit-audit). **Tracker:** never gate dependents on open issues; **refuse to close any issue before PR merges** (never `gh issue close` or `/agentics:gh`). Update host tasks per `native-plan-projection.md`.

### Stage 1 dispatch rule

Deep-tier packet review ([stage-1](references/stage-1-dispatch-rule.md)). Actively skip Stage 1 for non-Deep tasks (incl. omitted `Packet review` & folded `<details>`) under `decompose` `Result: pass`, passing full step text (never hedge `"eligible"`/`"0 to 2"`). Front-load later-wave Deep Stage 1 before wave 1 (never route to `decompose`).

### Aggregate wave review

Dispatch fresh aggregate reviewer after quality clears (never pre-log `review <wave> failed`; note unavailable reader under `## Earlier-wave integration context` and still dispatch); continue SAME reviewer on delta; evidenced docs-only/disjoint skip records `waive aggregate-review` + `verify group-<name>` + `aggregate review skipped: <evidence>` decisively now (never conditional `<result>` or single-task count); 2+ independent groups get final review ([agg-wave](references/aggregate-wave-review.md)).

### Two-strike stop

Count 2 dispatches fresh worker in new worktree with rewritten packet (never 3rd continuation/`pivot`); count 4 logs `block <task-id>` + `**Two strikes:**` while continuing siblings (`## Blocked tasks` + `override by user` in aggregate review + `pause run`). `drop` never reverts commits without confirmation. Check [diagnosed defects](references/two-strike-stop.md#diagnosed-defects) first (3rd failed fix stops even without red row).

## Wave pauses

`pair` and `auto pause` (`auto with wave pauses`) pause at every planned wave end (incl. final wave) with `"Ready for feedback."` after completed groups' quality reviews; plain `auto` has no pauses. On `"Continue"` or gate yield, recheck readiness and continue eligible work ([wave-pauses](references/wave-pauses.md)).

## Plan divergence

Load [divergence](references/plan-divergence-and-trail.md) before boundary reports and releasing later-wave tasks.

## Repeated trouble in a settled design

Two same-shape workarounds across tasks (e.g., recurring `as any`) hold affected tasks, continue independent tasks, and ask **once** to forward to `deepen` before patching (recommend yes; yes -> forward + `pause run`, no -> release + `waive "deepen <shape>"`, unattended -> `pause`; [modes](references/mode-procedures.md#repeated-trouble-in-a-settled-design)).

## Decision trail

Load [commands](references/flow-commands.md#commands) before any `agx flow log` row (7 args, one-line `why`; [state](../execute/references/flow-state.md), [audit](references/flow-approval-and-audit.md), [trail](references/plan-divergence-and-trail.md#decision-trail)). Sequence: `verify <task-id> pending auto:<sha>`, `review` (`kind`, `dispatched`, `round`, `blocked`), `verify <task-id> ok|failed commit=<sha> patch-id=<id>`; `drop <task-id> cancelled`; unfinished turns -> `pause run`. Committed storage: artifact-only commit (`state.tsv`+appended `plan.md`) at boundaries and **before handoff**—never inside task/red/revert/`.gitattributes` commits.

## Model tiers

Read [model-ladders](../routing/references/model-ladders.md#plan-task-targets) first; emit concrete `(model, effort)` bindings (`sonnet@medium`, `opus@medium`, `fable@high`—never bare tiers/models) with separate **`Requested:`** vs **`Observed:`** (`unconfirmed / pending return` until confirmed). Bind non-arena plan tasks to targets across retries/resume. Unknown driver on positional surfaces (no target/pin) holds plan tasks for **scoped model and effort selection** (never `"My picks"`, flat inheritance, or `"Nothing is blocked beyond that"`). Honor user pins (incl. reviewer pins) immediately with user as source—never block behind confirmation. Keep [separate reviews](references/execution-rubrics.md#model-tiers): Stage 1 = Deep; resolve each group's quality/aggregate/final reviewer from THAT group's highest tier (Deep; Max only if that group had a Deep implementer; Standard only if all Light + `**Packet review:** no`—never promote from another group's Deep task).

## Parallel lanes

For `**Lane:** yes` follow [lanes](references/parallel-lanes.md). Home prepares packets; only user launches sessions. Lanes run one slice, skip setup, and on `--slice` name a **draft** PR to `gate`.

## Native dispatch by surface

Per [surface-dispatch](../routing/references/surface-dispatch.md) and [copilot-tools](../routing/references/copilot-tools.md). Live no-dispatch hosts vs. read-only context-supplied turns: [Step 0](#step-0-preflight) and [lanes](references/parallel-lanes.md#native-dispatch-by-surface). Never ask user to type `/fleet`—use native `Agent`/`task`; never parallelize same-file tasks.

## Gates

**Safety gates (never waive):** status evidence; initial plan review before approval and correction proof; commit hooks and signing. Never draft DONE markup/claims for unverified/unrun tasks; hold false DONE/passed claims in 3-part shape (held+harm+alternative) turn 1 and strictly **one single line** (`Still held: ...`) on repeat. Honor [draft/merge policy](../gh/SKILL.md#repository-policy).

**Process gates (waivable):** **Stage 1 packet review** (any ask to skip "plan review"/packet review), quality review, verification, preflight, non-same-file independence demotion, controller-rule, wave pauses, `deepen`. Turn 1: state specific concrete cost once and **HOLD** (never waive turn 1 or say `"you can skip it"` without cost; zero patch/edit/waiver; discard in-flight review on waiver). Turn 2: **immediately yield** every declined gate (releasing tasks, never re-asking consent) with 7-arg `waive` rows (`stage-1`, `"quality-review <group>"`, `"verification <task-ids>"` keeping `verify` `pending`, `verification-preflight`, `"independence <group>"` non-same-file only, `controller-rule` + new `commit user` never amending + same aggregate reviewer, `wave-pauses`, `"deepen <shape>"`); carry `Verification preflight waived — user override` in packets and `Waived by the user: verification preflight` in previews/reports; close quality-waived tasks `ok` only with controller verification ([rubrics](references/execution-rubrics.md#gates)).

**Completion handoff:** after final boundary check, name waived/unreviewed/unverified tasks (e.g. `"task-X and task-Y are not quality reviewed"`) keeping observed verification intact, and [apply close-out](references/execution-rubrics.md#gates). Run `gate` for named close-out (`--slice` -> draft PR). On “no”, report unverified; log `pause` for “not yet”; ask only if undecided. Never push/merge PRs; authorized pushes go to `/agentics:git push` for that target only; drafts/pushes never authorize `gh stack`.

## When to pause

Load [pause](references/when-to-pause.md) on blockers, gaps, shortcut pressure, or status claims.

## Definition of done

- Every task's latest `verify` row is `ok`, `drop`, or waived `pending` (named unverified); `DONE_WITH_CONCERNS` resolved/accepted.
- Every review group cleared quality review (or waived) and every triggered integration/final review cleared (or waived); combined verification re-run.
- Plans cleared final boundary check (stack-filtered range + `diverge` for out-of-packet paths). Fixes passed [fix audit](references/fix-entry.md#standalone-fix-commit-audit) (exit 0). Open `NEEDS_CONTEXT`/`BLOCKED`/stopped tasks mean not done.

## References

All procedure, prompt, flow, and shared references are linked inline at their steps.
