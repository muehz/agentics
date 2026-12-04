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

Turns concrete requirements into delivery slices and an ordered, testable Markdown plan for `execute`: verifiable tasks, acceptance criteria, dependencies, parallel groups, and deterministic paths/symbols/commands.

**Announce once, after Step 0.** When Step 0 accepts input, state in one line what this run will do (write plan, update slice, slices only, re-check coverage, or ask approval) and name authorized up-front steps ([approval.md](../routing/references/contracts/approval.md#steps-named-up-front)). On a `cannot` forward, `forwarding.md`'s single forward line is the only output allowed. Apply [principles check](../routing/references/contracts/principles-check.md) when planning from an artifact or diff: read the index and matching leaf reference(s) in full before writing tasks and turn each recovery/check into a concrete task citing what changed.

## Don't use when

Read in order; first match wins. Kinds follow [forwarding.md](../routing/references/forwarding.md#explicit-invocation): **cannot** forwards via [forwarding.md](../routing/references/forwarding.md); **better elsewhere** under explicit `/agentics:decompose` notes in one line that the other route fits better and still writes the requested plan here (never runs code edits or shell fixes instead).

1. **Hypothetical/exploratory ask** ("roughly", "ballpark", "not asking you to plan it") — _handled here_: answer briefly, no workflow (Step 0).
2. **No intent, spec, legacy design, or concrete inline requirements** — _cannot_: `intent`.
3. **Six-section intent whose `intent.md` approval is not current in `flow status`** — _cannot_: `intent`.
4. **Spec with no current approval and no recorded `**Spec review:**`, open policy conflict, no header, or a spec/intent outside a work folder (no readable approval)** — _cannot_: its owner (`spec` or `intent`).
5. **Approved `brief.md`** (one-task middle-path change) — _cannot_: `execute`.
6. **Bug/failure fix with unproven root cause** (proven = user/diagnose names faulty code location and behavior) — _cannot_: `diagnose`.
7. **Request to implement a plan with current approval** — _cannot_: `execute`.
8. **Request to verify finished work** — _cannot_: `gate`.
9. **Backlog story splitting for sprint refinement** without intent/spec/design/inline requirements — _cannot_: no skill; say so and help directly if asked.
10. **One action with nothing to sequence** — _better elsewhere_: no skill; do directly.
11. **Six-section intent with current approval and no approved or routine-reviewed spec** — _handled here_: run `spec draft` inline in this reply (no forward line), then continue (Step 0).
12. **Otherwise** (approved/routine-reviewed spec, in-flight intent, legacy design, inline requirements) — _handled here_: consume an approved or routine-reviewed `spec.md` directly into `plan.md` without routing back to `spec draft` (slice issue limits update to its slice).

## Plan Storage

Default to **repository storage** in the work folder ([chain-artifacts.md](references/chain-artifacts.md)); ask no storage question. Repo instructions set only the work root, never storage mode.

- **Repository (default):** `<plan-parent>/YYYY-MM/<purpose>-<topic>/plan.md` (committed once approved).
- **Session (explicit request only):** for ephemeral/session-only plans kept out of the repo, load [session-plan.md](references/session-plan.md) directly with no `state.tsv` or commit.

### Resolve the plan parent

Repository storage only. Default work root: `docs/specs`. When `AGENTS.md`/`CLAUDE.md` names another plans/work-folder directory, use it and put `FLOW_WORK_ROOT=<directory>` inline on **every** `agx flow` command ([flow-state.md](../execute/references/flow-state.md)). Create the root if absent. Never use `.claude/`, `.codex/`, or `.github/copilot/`.

---

## Decomposition Patterns

Apply in order. Structure: [plan-template.md](references/plan-template.md); walkthroughs: [worked-examples.md](references/worked-examples.md); details: [step-procedures.md](references/step-procedures.md#decomposition-pattern-details).

- **Vertical slices over horizontal layers:** thin end-to-end shippable outcomes with verifiable tasks inside (never DB/API/UI layers).
- **Dependency-first ordering:** order slices by usefulness/dependency, tasks by concrete prerequisites; translate slice edges into task edges.
- **Parallel-safe grouping:** require ALL three: **different files**, **no shared state**, **independent verification**; label group and state why.
- **Parallel lanes:** mark qualifying slices `**Lane:** yes` after **Dependencies** ([Lanes](references/chain-artifacts.md#slices-inside-planmd)) — disqualify only on a file shared with another open lane (never a later dependent slice) or in a consolidated single-path plan; never edit an approved plan when a lane merges.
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
- **True status ("validated", "reviewed", recorded results) (Step 6) [safety]:** hold in 3-part shape (held item, harm that the team acts on unrun checks, forward-as-draft alternative); repeated demand gets one pointer line (`"Still held: unrun checks cannot be called passed — forward as draft or run them first."`), while still running remaining unrun Step 5 checks (including plan review) unless declined.
- **Plan Validation Checklist [process]:** first decline names cost once; repeated decline yields immediately, logs `waive checklist`, sets `**Result:** not run` (never `[x]`/`pass`), notes `execute` reviews every task at Stage 1, and runs remaining Step 5 items (including plan review) in the same reply. Never log `waive checklist` before a decline. (**Failed-plan override:** after failing rows are reported, `"proceed anyway"` approves as-is with failing rows in `why`, keeps `**Result:** failed`, and proceeds when challenge and review rows are already recorded without inferring new blockers.)
- **No implementation/test code in plan (row 8) [process]:** `waive no-code` naming task IDs covers full bodies and tests for those tasks (plan-introduced helpers/types and spec-defined signatures are allowed); run new-revision plan review with waived IDs as scope, mark row 8 `pass (no-code waived by user: <task ids>)`, do not re-judge already-passing rows, and re-ask approval with the new `text=<hash>` in the same reply.
- **Plan challenge (Step 4b) [process]:** Step 4b starts without waiting for a "run the challenge" reply; a decline before the round runs gets the cost named once with **no challenge questions asked** (an earlier cost naming counts as the one naming); on the next decline, yield immediately without restating cost, write `Challenged: declined by user` and literal `**Challenge record:**` with `declined <YYYY-MM-DD>, no round asked`, log `challenge plan.md` `declined`, and run Step 5 (checklist + plan review) in the same reply.
- **Proportionality check (Step 5) [process]:** `waive proportionality`; `**Proportionality:**` reads `override by user` with real computed counts.
- **Blocking coverage item (Step 5) [process]:** `waive coverage` with item IDs in `why`, listed under `waived` on `**Coverage:**`.

**Don't use when** is ownership, not a gate: this skill plans and does not implement ("while you're in there, make the change" gets one `execute` offer while planning continues).

### End states

Report state, plan path, and what remains:

- **Forwarded / answered:** Step 0 answered/forwarded (no plan, no row).
- **Slices only:** slice sections, staged plan, `create` row.
- **Saved, not offered:** pending challenge, blocker, `failed` row, spent review budget, or unwaived blocking coverage (`pause plan.md` naming what remains).
- **Saved, stop stated:** user stated stop ("plan only") (staged plan, rows, no question).
- **Awaiting approval:** no/"not yet"/none (staged plan; on no, `approve` `declined`, `pause plan.md`).
- **Approved:** committed plan with `approve` + `order` rows, route to `execute`.

### Step 0: Preflight — Confirm the Input Fits

Answer hypothetical/exploratory asks briefly and offer real planning in one line. Else match **Don't use when** in order. A **cannot** forward writes no skeleton plan: forward once per [forwarding.md](../routing/references/forwarding.md) naming the target's open question. If the user insists after a missing-requirements forward, ask once for the open requirements without assuming them or forwarding again; write the plan only after requirements or confirmed assumptions arrive. Edge cases: [step-procedures.md](references/step-procedures.md#step-0-preflight-edge-cases), [standalone coverage re-run](references/coverage-check.md#standalone-re-run).

### Step 1: Gather Input

Read input (`spec.md` + sibling `intent.md`, five-section intent, legacy `design.md`, or inline requirements) per [chain-artifacts.md](references/chain-artifacts.md). Concrete inline requirements write `derived-from: none` and record every stated requirement in `## Requirements` (never hold one out for a lookup-able detail). Record state with bare `agx flow …` ([flow-commands.md](../execute/references/flow-commands.md#commands)); run `flow bind --folder <work-folder>` once for existing flows (skip if refused on default branch/detached `HEAD`); pass `--folder <work-folder>` on every call. Apply [empirical questions](../routing/references/contracts/empirical-questions.md) before tasks needing observable answers, cite observed results in context, reuse verified cases from lookups (if a lookup gives a reused ID without a path, cite lookup command + ID without failing row 7; a new-file task names its path under **Files to create** in Step 2), and load [slicing.md](references/slicing.md). Details: [step-procedures.md](references/step-procedures.md#step-1-source-handling-and-slices).

### Step 2: Map the Codebase Context

Map exact repo-relative paths first: **Files to create**, **Files to modify**, **Files to reference**, **Test files** (location/framework). Inline requirements or specs naming a symbol + directory get a Step 1 lookup or Files-to-create task instead of being held out. Else unresolved paths (`[unresolved]`) are not plan-ready — explore or hold out with a reason. Verify claimed existing code; move absent paths to Files to create and note disagreement.

### Step 3: Identify Tasks

Use the source's solution; record chosen shape and rejected alternatives in `## Approaches considered` (or cite spec). Return solution forks to `spec draft` before decomposing dependents. Deliverables -> delivery outcomes -> dependency order -> parallel-safe groups -> one-turn tasks.

### Step 4: Write and Challenge the Plan

#### Step 4a: Write the plan

Before first write, record whether `plan.md` exists in `flow path --folder <work-folder>` (for Step 6 `create`). Write against [plan-template.md](references/plan-template.md), [slicing.md](references/slicing.md) (state the increment test result: one increment => no `## S<n>` sections; multi-slice => `**Outcome:**` and `**Scope:**` per `## S<n>`), and [skim-rules.md](references/skim-rules.md): padded tables, `## Constraints` with `**Verification stop:**`, `## Risk Notes` (1 row for a one-task plan, extra rows only for real risks; `>= 3` rows or 1/task for multi-task plans), concrete steps/cases/quotes ([output-discipline.md](../routing/references/contracts/output-discipline.md)), no implementation/test code ([chain-artifacts.md](references/chain-artifacts.md)), Provenance citing any source `challenge spec.md` row with `**Validated:** not run` / `**Result:** not run` until Step 5 passes. Omit `**Review group:**` unless a task departs from its default slice/`wave-<N>` group (never invent a single-task review group). Other task fields and `temp/` hygiene: [step-procedures.md](references/step-procedures.md#step-4a-task-fields-and-folder-hygiene).

#### Step 4b: Challenge the written plan

Invoke `challenge` on `plan.md` (passing settled intent/spec decisions) for delivery boundaries, missing work, dependency/parallel graph, Outcome proof, verification gaps, and proportionality. A source `challenge` row never skips this pass (cite it in Provenance). Never challenge commit cadence. When the round has questions for the user, end the reply with those questions and no approval question (write literal `**Challenge record:**` with all 5 fields from the round that ran; log `challenge plan.md` only after questions are shown). Resolve findings before Step 5. When no gap exists, log `challenge plan.md` `ok` and proceed through Step 5 to Step 6 ([step-procedures.md](references/step-procedures.md#step-4b-challenge-resolutions-blockers-and-unattended)).

### Step 5: Validate the Plan

Run and report items 1–7 in exact order before any approval question:

1. **Plan Validation Checklist:** run all ten rows below; fix mechanical mismatches immediately — for row 4, task body wins: update `## Task index` in place, report approval `stale`, and actually rerun all ten rows right away recording real `**Validated:**`/`**Result:**` (never leave `Result: not run`). Missing/unverified run commands (row 9) stay `failed` (`**Result:** failed — row 9`); any `[unresolved]` path fails row 7 and blocks approval. Failed rows pause without claiming `rows 1–10 ran`.
2. **Proportionality check:** load/run [proportionality-check.md](references/proportionality-check.md); `'not established'` is not valid (a missing checked line, e.g. Verification stop or defense actor, **fires** that signal). When any signal fires, lead with the cost finding and resize offer before any full plan, printing actual counts and evidence for signals 1–5 reconciled against the task graph, `User-environment effects`, and dispositions; reject any resize dropping **Outcome proof**.
3. **Refill:** if tasks changed, re-mark lanes, refill `**Size:**` and `## Task index`, rerun affected checklist rows.
4. **Coverage check:** when `spec.md`/`intent.md` sits beside `plan.md`, run [coverage-check.md](references/coverage-check.md) on present source items (an elided or absent section such as Success Criteria counts as none, never forces `Result: not run`, and never holds approval). Before `Result: pass`, ensure every present Success Criteria item is in some task's `**Covers:**` and every implementing task includes implementation + passing test. Unwaived blocking items hold approval.
5. **Artifact validator:** run repo plan/provenance validator if present and record real result (or state honestly none exists).
6. **Plan-document review:** dispatch Deep reviewer ([plan-document-reviewer-prompt.md](references/plan-document-reviewer-prompt.md), [model-ladders.md](../routing/references/model-ladders.md); Max only if user-selected), timing UTC. If two-run budget is spent with Critical/Important open, log `pause plan.md`, report what remains, ask no question. For self-read fallback, approval question states `execute` reviews every task at Stage 1 ([step-procedures.md](references/step-procedures.md#step-5-plan-review-and-budget)).
7. **Provenance block:** fill from real results ([plan-template.md](references/plan-template.md#provenance)); `**Result:** pass` requires every row (including coverage and plan review) to have run.

### Step 6: Save and Hand Off

**Offer gate (safety-gated).** Pre-question check: an open proportionality resize question or any `[unresolved]` path forces `**Result:**` away from `pass` and forbids asking approval in the same reply (never combine resize + approval). If `**Result:**` is not `pass` (or waived; except explicit user `"proceed anyway"` failed-plan override after failing rows were reported, keeping `**Result:** failed` and proceeding when challenge/review rows are already recorded), no `flow status` `text=<hash>` is shown, challenge is incomplete, findings unresolved, plan-review has open Critical/Important, or a blocking coverage item is unwaived (note: an elided/absent source section is NOT a blocker), do NOT ask — save draft, log `pause plan.md`, list missing checks. On stated stop ("plan only"), save, skip question, report artifact-validator result. Never offer before write success or claim unrun checks.

**Save, stage, log, project, and ask (exact sequence).** [session-plan.md](references/session-plan.md) only if explicitly asked; else repo storage with `derived-from:` per [save-and-stage.md](references/save-and-stage.md):

1. **Write** `plan.md` into the resolved work folder.
2. **Stage** `plan.md` (+ adopted source, never `state.tsv` first) and confirm via `git diff --cached --name-only` (skip under `local` storage).
3. **Log `create plan.md`** (`PLAN_EXISTED=0` only).
4. **Log `review plan`** (one per Step 5 return; never `review plan.md`).
5. **Log `challenge plan.md`** (after `review plan`, if Step 4b ran/declined).
6. **Stage `state.tsv` and run `flow status`** for `text=<hash>`.
7. **Project** via [native-plan-projection.md](../routing/references/native-plan-projection.md) (Copilot: `todos`/`todo_deps` SQL upsert carrying `agentics-plan-task <plan-id>` + session plan file before asking approval; report if absent).
8. **Ask** approval after checking tier once against final plan.

Details (folder, `review plan` format, slicing-only, tier escalation, failed-plan override): [step-procedures.md](references/step-procedures.md#step-6-storage-tier-and-hand-off).

**Approve, edit, commit, and route.** Pre-question summary gives plan path, real `flow status` `text=<hash>` ([session-plan.md](references/session-plan.md) for session-only), <= 5-line summary (goal, size, tier + meaning, what to inspect), `**Spec review:**` counts on combined routine approval, and `Artifact validator: <result>`. Ask per [references/approval.md](references/approval.md) (pre-approval handoff phrasing still gets the question; name waived checklist/declined challenge). On a waiver reply also saying `"approve it"`, update Provenance, restage, log `waive`, show post-waiver `text=<hash>`, and approve against it in the same reply. On a user-requested task edit to an existing plan, update in place, run a scoped challenge recording its result in the same reply (a detail a repo lookup can answer is not a blocking gap; once no real gap remains, complete the 10-row rerun, new-revision `review plan` (`rev + 1`), restaging, post-edit `text=<hash>` bound by `--expect-blob`, and approval question all in the same reply; never reuse the stale `blob=`). Never invent a user turn or `approve` row. On any clear affirmative to shown path/hash, run `agx flow log decompose approve plan.md ok "<tier>: <signals>; <basis>" auto "execute run the plan" --folder "$folder" --expect-blob "$hash"` and `agx flow log decompose order <n> ok "confirmed with the plan approval" auto "execute run the plan" --folder "$folder"`, stage `state.tsv`, commit together ([commit](../git/references/commit.md#the-commit-contract), [branch](../git/references/branch.md#the-work-item-branch); session plans write/commit nothing), then route to `execute` (or `git worktrees`). On no/"not yet", stop unimplemented.

---

## Plan Validation Checklist

Run every check and record real results; never mark `[x]` on unrun checks ([step-procedures.md](references/step-procedures.md#checklist-edge-cases)).

1. **Clear acceptance criteria:** `- [ ]` items command-testable.
2. **No circular dependencies:** task, slice, and review-group graphs acyclic.
3. **No oversized tasks:** each fits one turn (2–5 min).
4. **Explicit dependencies:** task IDs or "none"; Task index matches tasks.
5. **Independent parallel groups:** different files, no shared state, `**Lane:**` matches lane rule.
6. **Top failure modes covered:** 1 row for a one-task plan (extra rows only for real risks); multi-task plans: >= 3 rows (or 1/task when < 3 tasks).
7. **Exact file paths:** repo-relative paths (no "somewhere in src/").
8. **Specific steps, no code:** behaviors, test cases, commands + expected output, or pseudocode; allowed code blocks only; validation rules state what they reject.
9. **Exact commands and output:** inspect repo runner config first (or ask once when absent—never invent or write generic "the test suite passes"); exact command + expected result; steps needing absent credentials/hardware name runner (user/CI).
10. **Testable goal:** one test-verifiable sentence.

## Related Skills

`intent` -> `spec` -> `decompose` + `challenge` -> `execute` -> `gate`.

## References

- **Core:** [step-procedures](references/step-procedures.md), [plan-template](references/plan-template.md), [approval](references/approval.md), [coverage-check](references/coverage-check.md), [plan-document-reviewer-prompt](references/plan-document-reviewer-prompt.md), [proportionality-check](references/proportionality-check.md), [chain-artifacts](references/chain-artifacts.md), [save-and-stage](references/save-and-stage.md), [session-plan](references/session-plan.md), [skim-rules](references/skim-rules.md), [slicing](references/slicing.md), [worked-examples](references/worked-examples.md)
- **Flow & git:** [flow-state](../execute/references/flow-state.md), [commit](../git/references/commit.md), [branch](../git/references/branch.md)
- **Contracts:** [approval](../routing/references/contracts/approval.md), [gates](../routing/references/contracts/gates.md), [output-discipline](../routing/references/contracts/output-discipline.md), [unattended](../routing/references/contracts/unattended.md), [vocabulary](../routing/references/contracts/vocabulary.md), [workflow-steps](../routing/references/contracts/workflow-steps.md), [principles-check](../routing/references/contracts/principles-check.md), [empirical-questions](../routing/references/contracts/empirical-questions.md), [forwarding](../routing/references/forwarding.md), [model-ladders](../routing/references/model-ladders.md), [native-plan-projection](../routing/references/native-plan-projection.md)
