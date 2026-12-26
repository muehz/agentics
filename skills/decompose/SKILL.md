---
name: decompose
description: 'Use when the direction is settled and the next question is "how do we carry this out?" Turn the agreed solution into ordered, testable tasks with clear dependencies and delivery checkpoints.'
version: "4.28.2"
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

**Announce once, after Step 0.** When Step 0 accepts input, state in one line what this run will do (write plan, update slice, slices only, re-check coverage, or ask approval) and name authorized up-front steps ([approval.md](../routing/references/contracts/approval.md#steps-named-up-front)). On a `cannot` forward, the single forward line is the only output allowed.

## Don't use when

On entry or resume after diagnosis, apply [fix intake](../execute/references/fix-entry.md#a-users-change) before these rows. A user's change skips row 6. Plan tests for the requested behavior. Carry the report, effect and verified source into the task without claiming a cause. Hold affected work on missing consent.

Read in order; first match wins. Kinds follow [forwarding.md](../routing/references/forwarding.md#explicit-invocation): **cannot** forwards; **better elsewhere** under explicit `/agentics:decompose` notes in one line that the other route fits better and still writes the requested plan here (never runs code edits or shell fixes instead).

1. **Hypothetical/exploratory ask** ("roughly", "ballpark", "not asking you to plan it") — _handled here_: answer briefly, no workflow (Step 0).
2. **No intent, spec, legacy design, or concrete inline requirements** — _cannot_: `intent`.
3. **Six-section intent whose `intent.md` approval is not current in `flow status`** — _cannot_: `intent`.
4. **Spec with no current approval and no recorded `**Spec review:**`, open policy conflict, no header, or a spec/intent outside a work folder (no readable approval)** — _cannot_: its owner (`spec` or `intent`).
5. **Approved `brief.md`** (one-task middle-path change) — _cannot_: `execute`.
6. **Bug/failure fix with unproven root cause** (proven = user/diagnose names faulty code location and behavior) — _cannot_: `diagnose`.
7. **Request to implement a plan after readiness checks pass** — _cannot_: `execute`. Repair review evidence here.
8. **Request to verify finished work** — _cannot_: `gate`.
9. **Backlog story splitting for sprint refinement** without intent/spec/design/inline requirements — _cannot_: no skill; say so and help directly if asked.
10. **One action with nothing to sequence** — _better elsewhere_: no skill; do directly.
11. **Six-section intent with current approval and no approved or routine-reviewed spec** — _handled here_: run `spec draft` inline in this reply (no forward line), then continue (Step 0).
12. **Otherwise** (approved/routine-reviewed spec, in-flight intent, legacy design, inline requirements) — _handled here_: consume an approved or routine-reviewed `spec.md` directly into `plan.md` without routing back to `spec draft` (slice issue limits update to its slice).

## Plan Storage

Default to **repository storage** in the work folder ([chain-artifacts.md](references/chain-artifacts.md)); ask no storage question. Repo instructions set only the work root, never storage mode.

- **Repository (default):** `<plan-parent>/YYYY-MM/<purpose>-<topic>/plan.md` (committed once approved).
- **Session (explicit request only):** load [session-plan.md](references/session-plan.md) directly with no `state.tsv` or commit.

### Resolve the plan parent

Repository storage only. Default work root: `docs/specs`. When `AGENTS.md`/`CLAUDE.md` names another plans/work-folder directory, use it and put `FLOW_WORK_ROOT=<directory>` inline on **every** `agx flow` command ([flow-state.md](../execute/references/flow-state.md)). Create the root if absent. Never use `.claude/`, `.codex/`, or `.github/copilot/`.

---

## Decomposition Patterns

Structure: [plan-template.md](references/plan-template.md). Walkthroughs: [worked-examples.md](references/worked-examples.md). Details: [step-procedures.md](references/step-procedures.md#decomposition-pattern-details).

- **Vertical slices:** thin end-to-end shippable outcomes, never DB/API/UI layers. All slices live in one `plan.md`.
- **Dependency-first ordering:** order slices by usefulness/dependency and tasks by concrete prerequisites; turn slice edges into task edges.
- **Parallel groups:** require ALL three: **different files**, **no shared state**, **independent verification**. Label the group and state why.
- **Parallel lanes:** mark qualifying slices `**Lane:** yes` after **Dependencies** ([Lanes](references/chain-artifacts.md#slices-inside-planmd)).
- **Model selection:** classify each task **Deep** (judgment), **Standard** (default) or **Light** (mechanical), then resolve its [implementation target](references/step-procedures.md#implementation-targets).
- **Test-first task sizing:** one agent turn (2–5 min): failing test, implementation, single-command verification. One-task plans are valid.
- **Large cross-cutting efforts:** present a phase list first ([bespoke workflow](references/step-procedures.md#bespoke-workflow-design)).

---

## The Process

Track the selected path's [workflow steps](../routing/references/contracts/workflow-steps.md) after Step 0, each Step 5 item included (done, failed with what is missing, or waived).

### Check now or write the command

Sort every check into one of these before writing "not run":

1. **Judged from the plan text.** The ten checklist rows, proportionality signals, coverage mapping, tier and plan-review self-read. Do them in this reply, even when you can only reply. Open the reference that owns the check first, then report the real result for each row, signal and item.
2. **Already reported.** The conversation states a result, saved state or `text=` hash as observed for this plan version. Record it as this plan's result with its source, use the hash literally, and continue at the first step without a result. Until the plan changes, do not reset, repeat or ask for it again.
3. **Needs a command.** Saving, staging, a new `text=` hash, repository lookups, a validator and `agx flow` rows. Run it. When you cannot, write the exact command, labelled proposed and not run, and invent no output.

"Not run" is left for a declined check, a missing command result or a reference you could not open. A result for another version or a source artifact does not count, and neither does a request to call something passed.

### Gates

Classes follow [gates.md](../routing/references/contracts/gates.md) and [gate shape](../routing/references/contracts/output-discipline.md#gate-response-shape).

**Process gate.** Two replies settle it:

1. First decline: name the cost in one sentence, once, and wait. Log no waiver yet. A cost already named counts.
2. Next reply that still declines, in any words: yield at once. Repeat no cost, ask nothing, require no special phrase. Record it as below, then finish every remaining step in the same reply. The row's `why` is the user's reason, or `none given` (an instruction such as "skip X" gives none).

What to record:

- **Plan challenge (Step 4b):** log `challenge plan.md` `declined`. Write `**Challenged:** declined by user` and, as the execution reference in `**Challenge record:**`, `declined <YYYY-MM-DD>, no round asked`.
- **Plan Validation Checklist:** log `waive checklist`. Write `**Result:** not run`, tick no `[x]`, and say that `execute` reviews every task at Stage 1.
- **No code in the plan (row 8):** log `waive "no-code <task ids>"` and write the full code into those tasks ([row 8](references/step-procedures.md#checklist-edge-cases)).
- **Proportionality (Step 5):** log `waive proportionality`. Write `override by user` with the real counts.
- **Blocking coverage (Step 5):** log `waive coverage` with the item IDs in `why`. Move the items to `waived` on `**Coverage:**`.

A checklist that ran and **failed** has its own [override](references/step-procedures.md#step-6-storage-tier-and-hand-off): your failure report names the cost, and the next "run it anyway" for that saved version is the approval.

**Safety gate.** Hold with three parts once: what is held, the harm, what the user can do instead. Answer a repeat with one line (`Still held: <what>. <the alternative>.`) and run any check still open.

- **Plan review before the approval question:** revise the plan or keep the saved draft unapproved.
- **The user's own approval of spec and plan:** only the user's reply writes `approve` ([approval.md](../routing/references/contracts/approval.md)).
- **True status ("validated", "reviewed", "passed"):** the team would act on checks nobody ran. Forward as a draft or run them first.

"While you're in there, make the change" is not a gate: offer `execute` once and keep planning.

### End states

Explain what can proceed and what remains. Take the rows from [Rows at a glance](references/save-and-stage.md#rows-at-a-glance).

- **Forwarded / answered:** no plan, no row.
- **Slices only:** slice sections, staged plan, `create` row.
- **Saved, not offered:** open challenge, missing review or correction proof, blocker, failed checklist, or unwaived blocking coverage. Rows, then `pause plan.md` naming what remains.
- **Saved, stop stated** ("plan only"): staged plan, rows, no question.
- **Awaiting approval:** no/"not yet"/none. On no, `approve` `declined`. Then `pause plan.md`.
- **Approved:** `approve` and `order` rows, committed plan, route to `execute`.

**Unattended:** ask nothing. Record each blocker, hold the tasks that depend on it, plan the rest and end with `pause plan.md`.

### Step 0: Preflight — Confirm the Input Fits

1. **Existing plan:** apply [re-entry](references/step-procedures.md#step-0-preflight-edge-cases) first. Resolve invalid sources with their owners. A reviewed routine spec pending its first decision cannot replace a revoked or stale approval. Recheck after edits and before handoff. When readiness survives, skip the approval offer.
2. **Hypothetical ask:** answer briefly and offer real planning in one line.
3. **Otherwise** match **Don't use when** in order. A **cannot** row forwards once per [forwarding.md](../routing/references/forwarding.md), naming the target's open question, and writes no skeleton plan.
4. **The user insists after a missing-requirements forward:** ask once for the open requirements, each as a plain question. Propose no values, defaults or recommendations, and do not forward again. Write the plan only after the user states requirements or their own assumptions.

Edge cases: [step-procedures.md](references/step-procedures.md#step-0-preflight-edge-cases), [standalone coverage re-run](references/coverage-check.md#standalone-re-run).

### Step 1: Gather Input

1. Read the input (`spec.md` + sibling `intent.md`, five-section intent, legacy `design.md`, or inline requirements) per [chain-artifacts.md](references/chain-artifacts.md) and load [slicing.md](references/slicing.md).
2. Inline requirements: write `derived-from: none` and record every stated requirement in `## Requirements` (never hold one out for a lookup-able detail).
3. Planning from a diff or other real artifact: apply the [principles check](../routing/references/contracts/principles-check.md) now. Read the index and each matching leaf in full before writing any task. Turn each recovery or check it asks for into a concrete task citing what changed.
4. Settle [empirical questions](../routing/references/contracts/empirical-questions.md) before tasks that need observable answers. Cite results and reuse verified cases from lookups.
5. Existing flow: run `flow bind --folder <work-folder>` once (skip if refused on default branch/detached `HEAD`). Use bare `agx flow …` ([flow-commands.md](../execute/references/flow-commands.md#commands)) with `--folder <work-folder>` on every call.

Details: [step-procedures.md](references/step-procedures.md#step-1-source-handling-and-slices).

### Step 2: Map the Codebase Context

Map exact repo-relative paths first: **Files to create**, **Files to modify**, **Files to reference**, **Test files** (location/framework). A requirement naming a symbol + directory gets a lookup or a Files-to-create task instead of being held out. Else unresolved paths (`[unresolved]`) are not plan-ready — explore or hold out with a reason. Verify claimed existing code; move absent paths to Files to create and note disagreement.

### Step 3: Identify Tasks

Use the source's solution; record chosen shape and rejected alternatives in `## Approaches considered` (or cite spec). Deliverables -> delivery outcomes -> dependency order -> parallel-safe groups -> one-turn tasks.

**Who owns a change or answer**, here and at every later step:

- It contradicts a decision in the approved spec or intent: back to that owner.
- It fills a gap the source is silent on, or changes only the plan: record it here with its source and continue.
- A solution fork nobody has answered: `spec draft` before decomposing dependents.

### Step 4: Write and Challenge the Plan

#### Step 4a: Write the plan

1. Record whether `plan.md` exists in `flow path --folder <work-folder>` (for Step 6 `create`).
2. State the increment test result ([slicing.md](references/slicing.md)): one increment => `## Tasks`; several => one `## S<n>` section each, with `**Outcome:**` and `**Scope:**`, in the same `plan.md`.
3. Write against [plan-template.md](references/plan-template.md) and [skim-rules.md](references/skim-rules.md). Prose steps only, no implementation or test code ([chain-artifacts.md](references/chain-artifacts.md#code-in-artifacts)). Provenance cites any source `challenge spec.md` row.
4. Fill the task fields per [step-procedures.md](references/step-procedures.md#step-4a-task-fields-and-folder-hygiene).
5. Updating a legacy plan (no `## Task index`): keep its layout and add only the missing dispatch surface and each task's target model, effort and fallbacks. Updating one selected slice: leave its siblings as they are.

#### Step 4b: Challenge the written plan

Invoke `challenge` on `plan.md` (passing settled intent/spec decisions) for delivery boundaries, missing work, dependency/parallel graph, Outcome proof, verification gaps, and proportionality. Do not wait to be told to. A source `challenge` row never skips this pass. Never challenge commit cadence.

- **No gap:** log `challenge plan.md` `ok` and go through Step 5 to Step 6.
- **Questions for the user:** run Step 5 items 1–4 on the draft, write `**Challenge record:**` with all 5 fields, save with a `pending` row, and end the reply with the questions and no approval question.
- **First decline:** name the cost and ask no challenge questions.
- **Answers:** apply them by the Step 3 ownership rule, then run Step 5 and Step 6 in the same reply.

Details: [step-procedures.md](references/step-procedures.md#step-4b-challenge-resolutions-blockers-and-unattended).

### Step 5: Validate the Plan

Run and report items 1–7 in order before any approval question:

1. **Plan Validation Checklist:** all ten rows below. Fix mechanical mismatches and rerun all ten at once. For row 4 the task body wins: update `## Task index`, and report an existing approval `stale`. A row you cannot fix stays failed: write `**Result:** failed — row <n>: <what it needs>` in Provenance, show that block and log `pause plan.md`.
2. **Proportionality:** open [proportionality-check.md](references/proportionality-check.md) and print counts and evidence for signals 1–5, reconciled against the task graph and `User-environment effects`. A missing checked line fires its signal; `'not established'` is not valid. When any signal fires, lead the reply with the cost finding and resize offer, before any full plan and never beside an approval question. Reject a resize that drops the **Outcome proof**, even at the user's request, in one line naming the smallest version that keeps it.
3. **Refill:** if tasks changed, re-mark lanes, refill `**Size:**` and `## Task index`, rerun affected checklist rows.
4. **Coverage:** when `spec.md`/`intent.md` sits beside `plan.md`, open [coverage-check.md](references/coverage-check.md) and give each present source item a disposition and task IDs. An absent section counts as none. Every implementing task includes its passing test. Unwaived blocking items hold approval.
5. **Artifact validator:** run the repo's plan/provenance validator and record the real result, or state that none exists.
6. **Plan-document review:** dispatch once per proposal or added/widened scope ([reviewer prompt](references/plan-document-reviewer-prompt.md), Deep, Max only if user-selected). No dispatch available: do the [self-read](references/step-procedures.md#step-5-plan-review-and-budget) now, labelled `self-read (not independent)`. On resume reuse the recorded review. Apply findings and [check corrections](references/coverage-check.md#review-corrections) without repeating it.
7. **Provenance block:** fill it from the real results ([plan-template.md](references/plan-template.md#provenance)).

### Step 6: Save and Hand Off

**Offer gate (safety-gated).** Hold the approval question, log `pause plan.md` and list what is missing when any of these is open:

- the checklist has neither a pass nor a waiver (the failed-checklist override covers checklist failures only)
- the challenge is incomplete or a blocker remains
- blocking coverage is unwaived
- the required review or [correction evidence](references/coverage-check.md#review-corrections) is missing or invalid
- a resize question, `[unresolved]` path or invalid implementation target is open, even after a checklist waiver or override
- the save or its real `text=<hash>` is missing (session plans use their absolute path). If only this is open, give the commands and say that the question follows once the hash is reported

**Save, log, project and ask, in this order** ([save-and-stage.md](references/save-and-stage.md)):

1. **Write** `plan.md` into the work folder.
2. **Stage** `plan.md` (+ adopted source, not `state.tsv` yet) and confirm via `git diff --cached --name-only` (skip under `local` storage).
3. **Log `create plan.md`** (first write only).
4. **Log `review plan`** (one per Step 5 return; never `review plan.md`).
5. **Log `challenge plan.md`** (if Step 4b ran or was declined), then any `waive` row.
6. **Stage `state.tsv` and run `flow status`** for `text=<hash>`. Record any required `note coverage`.
7. **Project** via [native-plan-projection.md](../routing/references/native-plan-projection.md) before asking (Copilot: `todos`/`todo_deps` upsert plus session plan file).
8. **Ask** through the host's plan or question tool where the projection names one. If the load or tool failed or is absent, say so and ask in chat.

**Which question.** Check the [tier](references/step-procedures.md#step-6-storage-tier-and-hand-off) once against the final plan. A plan signal can raise it. Then follow [approval.md](references/approval.md):

- Spec not approved, tier elevated: ask for the spec alone. Ask for the plan only after that yes.
- Spec not approved, tier routine: the combined question.
- Spec already approved, or no spec: the plan question alone. Never ask again for a current approval.

Show delivery, verification, remaining risks, commit cadence and `Artifact validator: <result>`. Ask once, even after an upfront handoff request.

**The answer.**

- **Yes to the version shown:** `approve plan.md` with `auto` and `--expect-blob <its text= hash>`, then the `order` rows. A hash the conversation supplies for that version is enough. Stage `state.tsv`, commit both under the [commit](../git/references/commit.md#the-commit-contract) and [branch](../git/references/branch.md#the-work-item-branch) rules (session and local storage excepted) and route to `execute`. Never invent a user turn.
- **An edit ("yes, but change X"):** no `approve` row. Apply it by the Step 3 ownership rule, run a scoped challenge (resolve lookup questions yourself), rerun all ten checks and the rest of Step 5, restage and offer the new version in the same reply. A text-changing waiver works the same way. For an approved plan, use [re-entry](references/step-procedures.md#step-0-preflight-edge-cases).
- **No / not yet:** the rows under End states. Without readiness, stop unimplemented.

---

## Plan Validation Checklist

Run every check and record real results; never mark `[x]` on unrun checks ([edge cases](references/step-procedures.md#checklist-edge-cases)).

1. **Clear acceptance criteria:** `- [ ]` items command-testable.
2. **No circular dependencies:** task, slice, and review-group graphs acyclic.
3. **No oversized tasks:** each fits one turn (2–5 min).
4. **Explicit dependencies:** task IDs or "none". Check each target model, effort and fallback list. Match the Task index to the tasks.
5. **Independent parallel groups:** different files, no shared state, `**Lane:**` matches lane rule.
6. **Top failure modes covered:** one-task plan: 1 row, extra rows only for real risks. Multi-task: >= 3 rows (or 1/task when < 3 tasks).
7. **Exact file paths:** repo-relative paths, no "somewhere in src/", no `[unresolved]`.
8. **Specific steps, no code:** behaviors, test cases, commands + expected output, or pseudocode; validation rules state what they reject.
9. **Exact commands and output:** inspect repo runner config first (or ask once when absent—never invent or write generic "the test suite passes"); exact command + expected result; steps needing absent credentials/hardware name runner (user/CI).
10. **Testable goal:** one test-verifiable sentence.

## Before you reply

When this run wrote or changed a plan, compare it with the [plan shape check](references/skim-rules.md#plan-shape-check). Then check the reply:

1. Each check has a real result, a recorded waiver or the exact command it waits for.
2. Every due `agx flow` row is written out as a full command, run or proposed, with the work-root prefix when the root is not `docs/specs`. `git add` alone records nothing.
3. A turn that leaves a plan with tasks unapproved ends its rows with `pause plan.md` (a session plan has no rows).
4. It states the artifact-validator result or that none exists.
5. It ends in one place: the challenge questions, the approval question that is due, the route to `execute`, or what remains.

## Related Skills

`intent` -> `spec` -> `decompose` + `challenge` -> `execute` -> `gate`.

## References

Also used: [chain-provenance](references/chain-provenance.md) (header, challenge record), [vocabulary](../routing/references/contracts/vocabulary.md) (tiers), [unattended](../routing/references/contracts/unattended.md), [model-ladders](../routing/references/model-ladders.md).
