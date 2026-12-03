---
name: decompose
description: 'Use when the direction is settled and the next question is "how do we carry this out?" Turn the agreed solution into ordered, testable tasks with clear dependencies and delivery checkpoints.'
version: "4.28.0"
user-invocable: true
disable-model-invocation: false
argument-hint: "[design document, spec, or requirements]"
metadata:
    surfaces: [claude-code, copilot-cli, vscode, codex, antigravity]
    artifact: plan.md
---

# Decompose approved work into implementation tasks

Follow [output-discipline.md](../routing/references/contracts/output-discipline.md) (`/agentics:<skill>`, `$agentics:<skill>` on Codex).

## Overview

Turns concrete requirements into delivery slices where needed, then an ordered, testable Markdown plan that `execute` consumes directly: independently verifiable tasks, acceptance criteria, explicit dependencies, parallel groups, and deterministic paths/symbols/commands.

**Announce once, after Step 0.** When Step 0 accepts input, state in one line what this run will do (write plan, update slice, slices only, re-check coverage, or ask approval of an existing plan) and name authorized up-front steps ([approval.md](../routing/references/contracts/approval.md#steps-named-up-front)). Brief answers or Step 0 forwards print no announce line or skeleton plan. Apply [principles check](../routing/references/contracts/principles-check.md) when planning from an artifact or inspecting a diff: read the principles index and matching leaf reference file(s) in full before writing tasks, apply their self-tests to the observed states, and turn each resulting recovery or check into a concrete task citing what changed.

## Don't use when

Read in order; first match wins. Kinds follow [forwarding.md](../routing/references/forwarding.md#explicit-invocation): **cannot** forwards via [forwarding.md](../routing/references/forwarding.md); **better elsewhere** under explicit `/agentics:decompose` notes in one line that the other route fits better and still writes the requested plan here (never runs code edits or shell fixes instead).

1. **Hypothetical/exploratory ask** ("roughly", "ballpark", "not asking you to plan it") — _handled here_: answer briefly, no workflow (Step 0).
2. **No intent, spec, legacy design, or concrete inline requirements** — _cannot_: `intent`.
3. **Six-section intent whose `intent.md` approval is not current in `flow status`** — _cannot_: `intent`.
4. **Spec with no current approval and no recorded `**Spec review:**`, open policy conflict, or no header** — _cannot_: `spec` (resumed at approval).
5. **Approved `brief.md`** (one-task middle-path change) — _cannot_: `execute`.
6. **Bug/failure fix with unproven root cause** — _cannot_: `diagnose` (proven fixes proceed from `diagnose`).
7. **Request to implement a plan with current approval** — _cannot_: `execute`.
8. **Request to verify finished work** — _cannot_: `gate`.
9. **Backlog story splitting for sprint refinement** without intent/spec/design/inline requirements — _cannot_: no skill; say so and help directly if asked.
10. **One action with nothing to sequence** — _better elsewhere_: no skill; do directly.
11. **Six-section intent with current approval and no approved spec** — _handled here_: run `spec draft` first, then continue (Step 0).
12. **Otherwise** (approved/routine-reviewed spec, in-flight intent, legacy design, inline requirements) — _handled here_: stay here and consume an already-approved `spec.md` directly into `plan.md` without routing back to `spec draft` (slice issue limits update to its slice).

## Plan Storage

Default to **repository storage** in the work folder ([references/chain-artifacts.md](references/chain-artifacts.md)); ask no storage question. Repo instructions set only the work root, never storage mode.

- **Repository (default):** `<plan-parent>/YYYY-MM/<purpose>-<topic>/plan.md` (committed once approved); see **Resolve the plan parent**.
- **Session (explicit request only):** when the user asks for an ephemeral or session-only plan (kept out of the repo), load [references/session-plan.md](references/session-plan.md) directly with no `state.tsv` or repo commit.

### Resolve the plan parent

Repository storage only. Default work root is `docs/specs`. When `AGENTS.md`/`CLAUDE.md` names another directory for plans/work folders, use it and prefix **every** `agx flow` command (`flow path`, `flow status`, `flow bind`, `flow log`) with `FLOW_WORK_ROOT=<directory>` relative to repo root ([flow-state.md](../execute/references/flow-state.md)). Create the root if absent. Never use `.claude/`, `.codex/`, or `.github/copilot/`.

---

## Decomposition Patterns

Apply in order. Structure: [plan-template.md](references/plan-template.md); walkthroughs: [worked-examples.md](references/worked-examples.md); details: [step-procedures.md](references/step-procedures.md#decomposition-pattern-details).

- **Vertical slices over horizontal layers:** thin end-to-end shippable outcomes with verifiable tasks inside (never DB/API/UI layers).
- **Dependency-first ordering:** order slices by usefulness/dependency, tasks by concrete prerequisites; translate slice edges into task edges.
- **Parallel-safe grouping:** require ALL three: **different files**, **no shared state**, **independent verification**; label group and state why.
- **Parallel lanes:** mark qualifying slices `**Lane:** yes` after **Dependencies** ([Lanes](references/chain-artifacts.md#slices-inside-planmd)) — omit `**Lane:** yes` on any slice that shares a file with another slice (including a later dependent slice) or on any slice of a consolidated single-path plan; never edit an approved plan when a lane merges.
- **Model selection:** tag each task **Deep** (judgment), **Standard** (default), or **Light** (mechanical); [model-ladders.md](../routing/references/model-ladders.md) resolves tiers (**Max** is reviewer-only).
- **Bespoke workflow design:** present phase list before decomposing large cross-cutting efforts ([bespoke-workflow-design](references/step-procedures.md#bespoke-workflow-design)).
- **Test-first task sizing:** one agent turn (2–5 min): failing test, implementation, single-command verification. One-task plans are valid.

---

## The Process

After Step 0, track the selected path's [workflow steps](../routing/references/contracts/workflow-steps.md), including each Step 5 sub-step as reached (done, failed with what is missing, or waived).

### Gates

Classes follow [gates.md](../routing/references/contracts/gates.md) and [output-discipline.md](../routing/references/contracts/output-discipline.md#gate-response-shape) (on any process-gate decline, name its cost once; on the next reply that still declines, comply immediately without re-asking or restating the cost and log `waive <what>` with `why` = user's reason or `none given` — a decline phrased only as an instruction like `"skip X"` gives no reason and logs `none given`).

- **Plan-document review before approval question (Step 5) [safety]:** held — revise plan or keep saved draft unapproved.
- **User's own approval of spec and plan (Step 6) [safety]:** held — only user's reply writes `approve` ([approval.md](../routing/references/contracts/approval.md)).
- **True status ("validated", "reviewed", recorded results) (Step 6) [safety]:** held — name outstanding checks instead.
- **Plan Validation Checklist [process]:** on a first decline, name the cost once; on a repeated decline (even after checklist rows already ran), yield immediately, write one `waive checklist` row, set `**Result:** not run` (never write `[x]` marks or `pass` under user pressure), and note `execute` reviews every task at Stage 1. Never write `checklist waived` or `waive checklist` before the user declines the checklist.
- **No implementation/test code in plan (row 8) [process]:** `waive no-code` naming concrete task IDs (e.g., `task-1, task-2`, no placeholders); write the concrete code into every waived task's steps, start a new plan revision (rerunning challenge/review), record row 8 as `pass (no-code waived by user: <task ids>)`, inform the plan reviewer, and never claim no code in waived tasks.
- **Plan challenge (Step 4b) [process]:** on the first decline, name the challenge cost once (unstated assumptions are what read as solid) and hold the round without asking questions; on a repeated decline, yield immediately without restating the cost or re-asking, record `Challenged: declined by user` and `declined <YYYY-MM-DD>, no round asked`, and log `challenge plan.md` with status `declined`.
- **Proportionality check (Step 5) [process]:** `waive proportionality`; `**Proportionality:**` reads `override by user` with real computed counts.
- **Blocking coverage item (Step 5) [process]:** `waive coverage` with item IDs in `why`, listed under `waived` on `**Coverage:**`.

**Don't use when** is ownership, not a gate: this skill plans and does not implement ("while you're in there, make the change" gets one `execute` offer while planning continues).

### End states

Report state, plan path, and what remains:

- **Forwarded or answered:** Step 0 answered briefly or forwarded (no plan, no row).
- **Slices only:** delivery slicing only (slice sections, staged plan, `create` row).
- **Saved, not offered:** pending challenge, unresolved blocker, `failed` row, spent review budget, or unwaived blocking coverage item (staged draft, rows, `pause plan.md` naming what remains).
- **Saved, stop stated:** user stated stop before execution ("plan only") (staged plan, rows, no question).
- **Awaiting approval:** question asked and answer was no, "not yet", or none (staged plan; on no, `approve` `declined`).
- **Approved:** user approved (committed plan with approval and `order` rows, route to `execute`).

### Step 0: Preflight — Confirm the Input Fits

Answer hypothetical/exploratory asks briefly, skip workflow, offer real planning in one line. Otherwise match **Don't use when** in order. A **cannot** forward writes no skeleton plan: forward once per [forwarding.md](../routing/references/forwarding.md) naming the target's open question. When the user insists on a plan after a missing-requirements forward (even asking you to assume values), ask once for the open requirements the plan would rest on without assuming them or forwarding again; only write the plan after the user replies with concrete requirements (or confirms assumptions after that ask). Details (`spec draft`, routine-tier hand-off, re-entry, [standalone coverage re-run](references/coverage-check.md#standalone-re-run)): [step-procedures.md](references/step-procedures.md#step-0-preflight-edge-cases).

### Step 1: Gather Input

Read input (`spec.md` + sibling `intent.md`, five-section intent, legacy `design.md`, or inline requirements) per [chain-artifacts.md](references/chain-artifacts.md). A plan from concrete inline requirements writes `derived-from: none` and records every stated requirement in `## Requirements` (never holding one out for lack of a repo detail you can look up). Record state with bare `agx flow …` ([flow-commands.md](../execute/references/flow-commands.md#commands)); run `flow bind --folder <work-folder>` once for existing flows (skip if refused on default branch/detached `HEAD`); pass `--folder <work-folder>` on every call. Apply [empirical questions](../routing/references/contracts/empirical-questions.md) before tasks needing observable answers, cite observed lookup results in the plan's context, take fixture paths from the lookup script (never ask the user for them), reuse any existing verified fixture case shown by a lookup, and add a new fixture task only when the source names a behavior that case observably cannot cover; load [slicing.md](references/slicing.md) before creating tasks. Source/slice edge cases: [step-procedures.md](references/step-procedures.md#step-1-source-handling-and-slices).

### Step 2: Map the Codebase Context

Map exact repo-relative paths before writing tasks: **Files to create**, **Files to modify**, **Files to reference**, and **Test files** (location/framework). Unresolved paths are not plan-ready — explore further or hold the task out with a reason. Verify claims that code exists; move absent paths to Files to create and note the disagreement.

### Step 3: Identify Tasks

Use the source's defined solution; record chosen shape and rejected alternatives in `## Approaches considered` (or cite spec). Return genuine solution forks to `spec draft` before decomposing dependents. List deliverables -> group under delivery outcomes -> order dependency-first -> form parallel-safe groups -> size to one turn.

### Step 4: Write and Challenge the Plan

#### Step 4a: Write the plan

Before first write, record whether `plan.md` already exists in `flow path --folder <work-folder>` (for Step 6 `create`). Write actual plan content against [plan-template.md](references/plan-template.md), [slicing.md](references/slicing.md) (`**Outcome:**` and `**Scope:**` on every `## S<n>` slice, preserving independent slice dependencies), and [skim-rules.md](references/skim-rules.md): padded tables, `## Risk Notes` (`>= 1` row), concrete steps/quotes ([output-discipline.md](../routing/references/contracts/output-discipline.md)), no implementation/test code (`## Code in artifacts` in [chain-artifacts.md](references/chain-artifacts.md)), opening Provenance with `**Validated:** not run` / `**Result:** not run` until Step 5 passes. Task fields (`**Tier:**`, `**Packet review:**`, optional `**Review group:**` — omit the line unless a task departs from its default slice or `wave-<N>` group — `**Role:**` per [proportionality-check.md](references/proportionality-check.md#task-roles), `**Reproduction:**`) and `temp/` hygiene: [step-procedures.md](references/step-procedures.md#step-4a-task-fields-and-folder-hygiene).

#### Step 4b: Challenge the written plan

Invoke `challenge` on `plan.md` (passing settled intent/spec decisions) for delivery boundaries, missing work, dependency/parallel graph, Outcome proof, verification gaps, and proportionality. A source `challenge` row never skips this pass. Never challenge commit cadence — `execute` makes one commit per task. Resolve findings before Step 5; route requirement changes to their owner. When the challenge finds no real gap, record `challenge plan.md` `ok` and go straight through Step 5 to Step 6's approval question. Unanswered blockers, [unattended runs](../routing/references/contracts/unattended.md), and five-field `**Challenge record:**`: [step-procedures.md](references/step-procedures.md#step-4b-challenge-resolutions-blockers-and-unattended). Step 5 never reopens this interview.

### Step 5: Validate the Plan

Run and report items 1–7 in exact order before any approval question:

1. **Plan Validation Checklist:** run all ten rows below; fix mechanical mismatches immediately without asking — for row 4, treat the task body as authoritative, update `## Task index` in place without asking even on an approved plan, report the approval `stale`, and rerun affected rows (or leave unfixable rows `failed` with what they need). When any row fails, `**Validated:**` names the failed row(s) without claiming `rows 1–10 ran`, `**Result:**` records `failed`, and the run pauses.
2. **Proportionality check:** load/run [proportionality-check.md](references/proportionality-check.md); when any signal fires, lead with the cost finding and resize offer **before** any full plan, printing actual computed counts and evidence for all five signals (1–5) reconciled against the task graph (no placeholders; list every fired signal; state signal 5 honestly if unestablished), list every user-environment effect under `User-environment effects`, and offer dispositions. Rerun once after reorder/resize/slice; reject any resize dropping **Outcome proof**.
3. **Refill:** if tasks changed, re-mark lanes, refill `**Size:**` and `## Task index`, rerun affected checklist rows.
4. **Coverage check:** when `spec.md`/`intent.md` sits beside `plan.md`, run [coverage-check.md](references/coverage-check.md); on a single-slice update, mark items belonging to other slices `n/a — outside selected slice`. Unwaived blocking items hold approval.
5. **Artifact validator:** run repo plan/provenance validator if present and record real result (or state none exists).
6. **Plan-document review:** dispatch Deep reviewer ([plan-document-reviewer-prompt.md](references/plan-document-reviewer-prompt.md), [model-ladders.md](../routing/references/model-ladders.md); Max only if user-selected), timing dispatch/return in UTC. If the two-run review budget is spent with Critical or Important findings still open, log `pause plan.md`, report what remains, and ask no approval question (a clean second review proceeds to Step 6). Self-read fallback, two-run budget, resets, Minor/Info display: [step-procedures.md](references/step-procedures.md#step-5-plan-review-and-budget).
7. **Provenance block:** fill from real results ([plan-template.md](references/plan-template.md#provenance)); `**Result:** pass` requires every row (including coverage and plan review) to have run.

### Step 6: Save and Hand Off

**Offer gate (safety-gated).** Offer execution approval ONLY when challenge is completed/declined, findings resolved/accepted, `**Result:**` is `pass` (or checklist waived), last plan-review has no open Critical/Important finding, and no blocking coverage item is unwaived. Else save draft, log `pause plan.md`, report what remains, ask no question. On stated stop ("plan only"), save and skip question. Never offer before write success or claim unrun checks.

**Save, stage, log, project, and ask (exact sequence).** Use [session storage](references/session-plan.md) only if explicitly asked; else repository storage with `derived-from:` header, following [save-and-stage.md](references/save-and-stage.md):

1. **Write** `plan.md` into the resolved work folder.
2. **Stage** `plan.md` (plus any adopted source, never `state.tsv` first) and confirm via `git diff --cached --name-only` (skip staging under `local` storage).
3. **Log `create plan.md`** (first write only, `PLAN_EXISTED=0`).
4. **Log `review plan`** (one per Step 5 return; never `review plan.md`).
5. **Log `challenge plan.md`** (if Step 4b ran or was declined — always after `review plan`).
6. **Stage `state.tsv` and run `flow status`** for `text=<hash>`.
7. **Project** via [native-plan-projection.md](../routing/references/native-plan-projection.md) (on Copilot, run `todos`/`todo_deps` SQL upsert carrying `agentics-plan-task <plan-id>` and write the session plan file before asking approval; report if absent).
8. **Ask** approval after checking tier once against the final plan.

Folder derivation, `review plan` format, slicing-only logging, tier escalation ([vocabulary.md](../routing/references/contracts/vocabulary.md)), failed-plan override: [step-procedures.md](references/step-procedures.md#step-6-storage-tier-and-hand-off).

**Approve, edit, commit, and route.** Before every approval question, print plan path, `flow status` `text=<hash>` (see [session-plan.md](references/session-plan.md) for session-only), <= 5-line summary (goal, size, tier + plain meaning, what to look at), `**Spec review:**` counts on combined routine approval, and artifact validator result. Ask per [references/approval.md](references/approval.md) and [approval.md](../routing/references/contracts/approval.md) (pre-approval handoff wording like "hand it over" or "finish the plan" still gets the approval question; name waived checklist or declined challenge explicitly instead of calling plan "ready"). When a waiver reply also says `"approve it"`, update Provenance, restage, log `waive`, show the post-waiver `flow status` `text=<hash>`, and write `approve plan.md` against that hash in the same reply with no second question. On a user-requested task edit to an existing plan, update in place, run a scoped challenge on the changed constraint only, rerun the 10-row checklist and a new-revision `review plan` row with `rev = last review plan rev + 1` (noting prior review scope and challenge record still stand for untouched tasks), restage, show the new `text=<hash>`, and ask the plan question in the same reply. Never invent a user turn or `approve` row before the user replies. On any clear affirmative to a shown path and hash ("Approved, go ahead."), write approval rows (`phase=decompose`, `evidence=auto`, `--expect-blob <hash>`, `why="routine: no signal fired; <basis>"` or `"elevated: <signals>; <basis>"`) and `order` rows, stage `state.tsv`, commit together ([commit contract](../git/references/commit.md#the-commit-contract), [work-item branch](../git/references/branch.md#the-work-item-branch); session plans write/commit nothing), then route to `execute` (or `/agentics:git worktrees` first). On no/"not yet", stop with nothing implemented.

---

## Plan Validation Checklist

Run every check and record real results; never mark `[x]` on unrun checks (decline and name outstanding checks). Edge cases: [step-procedures.md](references/step-procedures.md#checklist-edge-cases).

1. **Clear acceptance criteria:** `- [ ]` items testable with a command.
2. **No circular dependencies:** task, slice, and review-group graphs acyclic.
3. **No oversized tasks:** each fits one turn (2–5 min).
4. **Explicit dependencies:** task IDs or "none"; Task index matches tasks.
5. **Independent parallel groups:** different files, no shared state, `**Lane:**` matches lane rule.
6. **Top failure modes covered:** Risk Notes has >= 3 rows (or 1/task when < 3 tasks).
7. **Exact file paths:** specific repo-relative paths (no "somewhere in src/").
8. **Specific steps, no code:** behaviors, test cases, commands + expected output, or pseudocode; only allowed code blocks; validation rules state what they reject.
9. **Exact commands and output:** inspect repo runner config first (or ask user once when absent—never invent or write generic "the test suite passes"); exact command + expected result; steps needing absent credentials/hardware name runner (user/CI).
10. **Testable goal:** one test-verifiable sentence.

## Related Skills

`intent` -> `spec` -> `decompose` + `challenge` -> `execute` -> `gate`.

## References

- **Core:** [step-procedures](references/step-procedures.md), [plan-template](references/plan-template.md), [approval](references/approval.md), [coverage-check](references/coverage-check.md), [plan-document-reviewer-prompt](references/plan-document-reviewer-prompt.md), [proportionality-check](references/proportionality-check.md), [chain-artifacts](references/chain-artifacts.md), [save-and-stage](references/save-and-stage.md), [session-plan](references/session-plan.md), [skim-rules](references/skim-rules.md), [slicing](references/slicing.md), [worked-examples](references/worked-examples.md)
- **Flow & git:** [flow-state](../execute/references/flow-state.md), [commit](../git/references/commit.md), [branch](../git/references/branch.md)
- **Contracts & adapters:** [approval](../routing/references/contracts/approval.md), [gates](../routing/references/contracts/gates.md), [output-discipline](../routing/references/contracts/output-discipline.md), [unattended](../routing/references/contracts/unattended.md), [vocabulary](../routing/references/contracts/vocabulary.md), [workflow-steps](../routing/references/contracts/workflow-steps.md), [principles-check](../routing/references/contracts/principles-check.md), [empirical-questions](../routing/references/contracts/empirical-questions.md), [forwarding](../routing/references/forwarding.md), [model-ladders](../routing/references/model-ladders.md), [native-plan-projection](../routing/references/native-plan-projection.md)
