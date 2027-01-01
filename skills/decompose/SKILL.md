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

Follow [output rules](../routing/references/contracts/output-discipline.md) (`/agentics:<skill>`, `$agentics:<skill>` on Codex).

## Overview

A `cannot` forward, hypothetical ask, slices-only request or coverage re-run gets only its own answer. Every other run ends with the reply below.

## Final reply

Draft, challenge and check first. Then write the reply once, filling every slot in order. Keep each plan step to a line or two: cite the source, don't repeat it.

```text
**Route:** <source and accepting row>. <What this run does, authorized up-front steps.> <From a diff: principle leaves read.>
**Size finding:** <until the user decides on a fired signal: signals with numbers, cost, smallest version>

<plan.md, corrected, in template order: header, ## Task index, ## Provenance, ..., tasks with canonical checkboxes and folded steps>

**Checks**
- Checklist: <rows 1-10, each pass, failed with what it needs, or waived>
- Proportionality: <signals 1-5 with counts>
- Coverage: <item -> task IDs, or n/a and why>
- Artifact validator: <result, or none exists>
- Plan review: <verdict and tally; independent, or self-read (not independent) and why; or what it waits for>
**Challenge:** <what each area showed> -> <no gap | open questions, asked below | first decline: cost, pending | declined by user | result reported>
**Flow & staging** (<run | proposed, not run>): <agx flow enter decompose [folder], git add under committed storage, agx flow --for <tool>>
**Tracker:** <native tracker load via agx flow --for <tool> or session-plan load | none on this host>
**Next:** <one of the four endings>
```

**Next** is exactly one of these. Add no side question or offer: a bare "yes" answers only this slot.

1. **A decision only the user can make:** one numbered round, resize choice first, then challenge questions. No approval question.
2. **Ready to offer:** the plan approval question in its [fixed wording](references/approval.md#the-questions). Once an edited plan is saved and checked, ask now. Fill Provenance before saving.
3. **Ready except for saving and entry:** "Run the commands above to enter and save `plan.md`. I will then ask: <that question, quoted>."
4. **Approved, or stopped:** the verbatim `agx flow approve plan` receipt and route to `execute`, or what remains and who clears it.

With file tools, save the plan and give its path and a five-line summary in the plan slot. A turn that only takes a decision fills Route, Flow & staging, and Next, plus any changed text.

### Check now or write the command

1. **Judged from the plan text:** ten checklist rows, proportionality, coverage, tier, and challenge. Do them in this reply, even without tools.
2. **Already reported:** a step result given in conversation (challenge, checklist, review, save) stands for this run's plan, even when writing the plan text in this reply. Record it with its source, add nothing new, and continue. A bare pass claim or pre-edit result does not count.
3. **Needs a command:** saving, staging, validator, `agx flow`. Run it, or write the exact command labelled proposed and not run. Invent no output.
4. **Repository lookup:** run or propose read-only lookups yourself, never ask. Plan what does not depend on them; record findings as a lookup.

"Not run" is only for a declined check, missing command result, or unreadable reference.

## What to read

For one increment in repository storage, read

- [plan-template](references/plan-template.md), and for task targets the first two sections and the effort table of [model-ladders](../routing/references/model-ladders.md)
- Steps 2 to 4 of [challenge](../challenge/SKILL.md)
- [proportionality](references/proportionality-check.md), and [coverage](references/coverage-check.md) when `spec.md` (with any sibling `intent.md`) sits beside the plan
- the [reviewer prompt](references/plan-document-reviewer-prompt.md)
- [save-and-stage](references/save-and-stage.md) and [flow](../execute/references/flow.md)
- [native-plan-tracking](../routing/references/native-plan-tracking.md) when the host has a native tracker
- planning from a diff: the [principles index](../principles/SKILL.md#references) and each matching leaf

Stop mutating work if `agx flow` cannot run or exits non-zero ([exit codes](../execute/references/flow.md#exit-codes)).

## Don't use when

On entry or resume after diagnosis, apply [fix intake](../execute/references/fix-entry.md#a-users-change) before these rows. A user's change skips row 6. Plan tests for the requested behavior. Carry the report, effect and verified source into the task without claiming a cause. Hold affected work on missing consent.

Read in order; first match wins. Kinds follow [forwarding](../routing/references/forwarding.md#explicit-invocation): **cannot** forwards; **better elsewhere** under explicit `/agentics:decompose` notes in one line that the other route fits better and still writes the requested plan here (never runs code edits or shell fixes instead).

1. **Hypothetical/exploratory ask** ("roughly", "ballpark", "not asking you to plan it") — _handled here_: answer briefly and offer real planning in one line.
2. **No intent, spec, legacy design, or concrete inline requirements** — _cannot_: `intent`.
3. **Any existing or required `intent.md` without current approval in `agx flow` (regardless of heading count) or with a pending challenge/blocker** — _cannot_: `intent`.
4. **Full-chain work with missing, unapproved, or changed `spec.md` (including any approved `intent.md` without an approved `spec.md`), open policy conflict, missing header, or source outside a work folder** — _cannot_: its owner (`spec` or `intent`). Every full-chain `spec.md` is approved separately before `decompose`.
5. **Approved `brief.md`** (one-task middle-path change) — _cannot_: `execute`.
6. **Bug/failure fix with unproven root cause** (proven = user/diagnose names faulty code location and behavior) — _cannot_: `diagnose`.
7. **Request to implement an approved plan** — _cannot_: `execute`. Repair review evidence here.
8. **Request to verify finished work** — _cannot_: `gate`.
9. **Backlog story splitting for sprint refinement** without intent/spec/design/inline requirements — _cannot_: no skill; say so and help directly if asked.
10. **One action with nothing to sequence** — _better elsewhere_: no skill; do directly.
11. **Otherwise** (approved `spec.md`, legacy design read in place, concrete inline requirements) — _handled here_: write `plan.md` without routing back to `spec draft` (slice issue limits update to its slice).

## Plan Storage

Default to **repository storage**; ask no storage question. Repo instructions set only the work root, never storage mode.

- **Repository (default):** `<plan-parent>/YYYY-MM/<purpose>-<topic>/plan.md` (committed once approved under `committed`; in `<git-common-dir>/agentics/work/` and never staged under `local`).
- **Session (explicit request only):** follow [session-plan.md](references/session-plan.md) with no `agx flow` calls, bindings, snapshots, or commits; load tasks under scope `session`.

### Resolve the plan parent

Repository storage only. Default work root: `docs/specs`. Resolve any custom directory per [repo-conventions.md](../routing/references/repo-conventions.md#work-root) and pass the repo-relative `<work-folder>` to `agx flow enter decompose <work-folder>` ([flow.md](../execute/references/flow.md)). Create the root if absent. Never use `.claude/`, `.codex/`, or `.github/copilot/`.

## The Process

Never add internal skill steps or checklists to native trackers ([workflow-steps.md](../routing/references/contracts/workflow-steps.md)); load only the written plan's tasks per [native-plan-tracking.md](../routing/references/native-plan-tracking.md).

### Gates

**Process gate** ([classes](../routing/references/contracts/gates.md)). Two declines settle it, counted per check:

1. **First decline:** name the cost in one sentence, once (a size or coverage finding already counts). Keep the check pending and do work not needing it. Do not tell the user what to type.
2. **Next reply still declining that check** (in any words): repeat no cost, ask nothing, record it in `plan.md` and the reply (with user's reason or `none given`), and finish remaining steps in the same reply.

A reply about something else, or declining another check, leaves this one pending.

What to record:

- **Plan challenge, before any round:** write `**Challenged:** declined by user` and, as field 2 of `**Challenge record:**`, `declined <YYYY-MM-DD>, no round asked`. After a round, each unanswered gap stays a `pending` blocker.
- **Plan Validation Checklist:** write `**Result:** not run` (noting the user waiver in Provenance and reply), tick no `[x]`, and say that `execute` reviews every task at Stage 1.
- **No code in the plan (row 8):** record `no-code waived by user: <task ids>` in Provenance/row 8 and write the full code into those tasks.
- **Proportionality:** write `**Proportionality:** override by user` with the real counts, and give the full-scope plan now.
- **Blocking coverage:** move the waived item IDs (with user reason or `none given`) to `waived:` on `**Coverage:**`.

**A checklist row that failed** stays `failed` in every later reply, never `not run`. Your failure report named the cost, so "run it anyway" for that saved version is the approval when every other gate holds: run `agx flow approve plan`, relay the receipt, and keep `**Result:** failed` so `execute` reviews every task at Stage 1.

**Safety gate.** Hold with three parts once: what is held, the harm, what the user can do instead. Answer a repeat with one line (`Still held: <what>. <the alternative>.`) and run any check still open.

- **Plan review before the approval question:** revise the plan or keep the saved draft unapproved.
- **The user's own approval of the plan:** only the user's reply runs `agx flow approve plan` ([approval](../routing/references/contracts/approval.md)).
- **True status ("validated", "reviewed", "passed"):** the team would act on checks nobody ran. Forward as a draft or run them first.

Asked to make the change now, say once that `execute` does it, and keep planning.

**[Unattended](../routing/references/contracts/unattended.md):** ask nothing. Record each blocker, hold the tasks that depend on it, plan the rest, run all of Step 5, keep the challenge `pending`, and run no `agx flow approve plan`.

### Step 0: Preflight — Confirm the Input Fits

1. **Existing plan:** apply [re-entry](references/step-procedures.md#step-0-preflight-edge-cases) first. Resolve invalid or unapproved sources with their owners. When an earlier plan approval remains valid, skip the approval offer.
2. **Otherwise** match **Don't use when** in order. A **cannot** row forwards once, naming the target's open question, and writes no skeleton plan.
3. **The user insists after a missing-requirements forward:** ask once for the open requirements, each as a plain question. Propose no values, defaults or recommendations, and do not forward again. Write the plan only after the user states requirements or their own assumptions.

When Step 0 accepts the input, announce the Route line once. "Re-check coverage" runs the [standalone re-run](references/coverage-check.md#standalone-re-run).

### Step 1: Gather Input

1. Read the input and any sibling `intent.md`, `spec.md` and `divergences.md`. Flag open differences separately from approved requirements. [Edge cases](references/step-procedures.md#step-1-source-handling-and-slices).
2. Inline requirements (standalone plan): write `derived-from: none` and record every stated requirement in `## Requirements`.
3. **Planning from a diff or other real artifact:** before any task, apply the [principles check](../routing/references/contracts/principles-check.md). Read the index and open each matching leaf in full. Name the leaf in `## Approaches considered` with the choice it changed. Turn each recovery or check it asks for into a task citing the changed line.
4. Settle [empirical questions](../routing/references/contracts/empirical-questions.md) before tasks that need observable answers. Reuse verified cases from lookups.
5. **Branch and flow entry:** for a standalone plan starting on the default branch or detached `HEAD`, create a feature branch first ([Feature branch before the first commit](../routing/references/chain-phases.md#feature-branch-before-the-first-commit)). Run `agx flow enter decompose <work-folder>` (or `agx flow enter decompose` when this branch is already bound) per [flow.md](../execute/references/flow.md); skip for session-only plans.

### Step 2: Map the Codebase Context

Map exact repo-relative paths first: files to create, modify and reference, and test files. A requirement naming a symbol + directory gets a lookup or a Files-to-create task instead of being held out. Other unresolved paths (`[unresolved]`) are not plan-ready: explore or hold out with a reason. Verify claimed existing code, and move absent paths to Files to create.

### Step 3: Identify Tasks

Use the source's solution; record chosen shape and rejected alternatives in `## Approaches considered` (or cite spec). Order slices by usefulness and tasks by prerequisites.

- **Increment test:** could two or more outcomes each ship and be useful while the others stay unbuilt? No: `## Tasks`. Yes: one `## S<n>` section each, with `**Outcome:**` and `**Scope:**`, in one `plan.md` (`slicing.md`), also when the user asks for separate plans (say so in one line). Slices run end to end, never as DB/API/UI layers. State the result. For slices only, follow the slicing-only steps there and stop.
- **Lanes:** judge each slice by its own files and dependencies ([rule](references/chain-artifacts.md#slices-inside-planmd)). When two or more qualify, write `**Lane:** yes` after **Dependencies** in each. Only an unmerged dependency, a file shared with another open lane or a consolidated single-path plan disqualifies, never a later dependent slice.
- **Parallel groups:** require ALL three: different files, no shared state, independent verification. Label the group and state why.
- **Tier:** **Deep** (judgment), **Standard** (default) or **Light** (mechanical). Then write `Target model`, `Effort` and `Fallbacks` (`none` unless you propose some) from the ladder. Pins and unknown drivers: [implementation targets](references/step-procedures.md#implementation-targets).
- **Large cross-cutting effort:** present a phase list first ([bespoke workflow](references/step-procedures.md#bespoke-workflow-design)).

**Who owns a change or answer**, here and at every later step:

- It contradicts a decision in the approved spec or intent, or edits that text: back to that owner.
- It fills a gap the source is silent on, or changes only the plan: record it here with its source and continue.
- A solution fork nobody has answered: `spec draft` before decomposing dependents.

### Step 4: Write and Challenge the Plan

#### Step 4a: Write the plan

1. Write against [plan-template.md](references/plan-template.md) and its shape check: put `- [ ] Complete <task-id>` directly under each `### Task` heading before `**ID:**`, and use plain `- ` bullets for acceptance criteria. Prose steps only, no implementation or test code. Mark `**Packet review:**` per task by its own risk: `yes — <reason>` for an unresolved contract or a security, trust, state-binding or cross-platform seam, else `no`. Other [task fields](references/step-procedures.md#step-4a-task-fields-and-folder-hygiene).
2. Updating a legacy plan (no `## Task index`): keep its layout unless asked to convert it, and add only the fields the shape check names.

#### Step 4b: Challenge the written plan

Unless its result is already reported, this pass is yours. Do it in this reply, with or without tools, whatever else is open (a resize offer, a lookup). Never tell the user to run `challenge`. A source challenge does not replace it.

1. Apply `challenge` to your draft with the settled intent/spec decisions. Question delivery boundaries, missing work, dependency/parallel graph, Outcome proof, verification gaps, and proportionality. Never challenge commit cadence.
2. Look up or fix what you can. Keep only decisions the user must make.
3. End in one way, with all 5 fields of `**Challenge record:**`:
    - **No gap:** say what settled each area, write `yes <date>`.
    - **Questions:** ask them in **Next**, write `pending <date>`. Still run Step 5 items 1–4.

On a first decline ask no challenge questions. Apply answers by the Step 3 ownership rule, then run Step 5 and Step 6 in the same reply. [Details](references/step-procedures.md#step-4b-challenge-resolutions-blockers-and-unattended).

### Step 5: Validate the Plan

Run items 1–7 in order before any approval question:

1. **Plan Validation Checklist:** all ten rows below. When you can fix a failed row, fix the plan yourself and rerun all ten. Show the corrected block, not a list of fixes. For row 4 the task body wins: update `## Task index`. A row only the user can settle stays failed: write `**Result:** failed — row <n>: <what it needs>` in Provenance.
2. **Proportionality:** count signals 1–5 against the task graph and `User-environment effects`. A missing checked line fires its signal. Until the user decides on a fired signal, the size finding leads the reply and never sits beside an approval question. Reject a resize that drops the **Outcome proof**, even at the user's request, in one line naming the smallest version that keeps it.
3. **Refill:** if tasks changed, re-mark lanes, refill `**Size:**` and `## Task index`, rerun affected checklist rows.
4. **Coverage:** when `spec.md` sits beside `plan.md` (also checking any sibling `intent.md` for contradictions), give each present source item a disposition and task IDs. An absent section counts as none. Every implementing task includes its passing test. Unwaived blocking items hold approval.
5. **Artifact validator:** run the repo's plan/provenance validator, or state that none exists.
6. **Plan-document review:** dispatch the reviewer prompt once per proposal or added/widened scope (Deep, Max only if user-selected). When you cannot dispatch and no result is reported, first show the proposed dispatch (one reviewer, its model and effort) and the prompt with every slot filled, then do the [self-read](references/step-procedures.md#step-5-plan-review-and-budget). On resume reuse the recorded review. Apply findings and [check corrections](references/coverage-check.md#review-corrections) without repeating it.
7. **Provenance block:** fill it from the real results. `**Result:** pass` also needs items 4 and 6 run.

### Step 6: Save and Hand Off

**Offer gate (safety-gated).** Hold the approval question and list what is missing when any of these is open:

- the checklist has neither a pass nor a waiver
- the challenge is incomplete, a blocker remains or blocking coverage is unwaived
- the required review or correction evidence is missing or invalid
- a resize question, `[unresolved]` path or invalid implementation target is open, even after a checklist waiver or override
- the plan has not been saved and entered (if only this is open, use **Next** ending 3)

**Order:**

1. Format, write, and stage `plan.md` per [save-and-stage.md](references/save-and-stage.md) (never stage under `local`).
2. Load tasks into the detected native tracker via `agx flow --for <tool>` (or scope `session` for session plans) per [native-plan-tracking.md](../routing/references/native-plan-tracking.md), even when held.
3. Ask the plan question alone through the tool [native-plan-tracking.md](../routing/references/native-plan-tracking.md#approval) names (chat if absent or failed).

**Offering the plan.** Check the [tier](references/step-procedures.md#step-6-storage-tier-and-hand-off) once against the final plan (elevated if spec is elevated, any `Deep` task, 3+ file groups, another team's boundary, an untested modified file, or user choice). Since every full-chain `spec.md` is already approved before `decompose`, ask the plan question alone per [approval.md](references/approval.md) (never re-ask for an already-approved plan or an unchanged deferral/decline). Show delivery, verification, remaining risks, `## Standing orders`, and commit cadence. Ask once, even after an upfront handoff request. For "plan only", save and stop without a question.

**The answer.**

- **Yes to the version shown:** confirm `plan.md` is unchanged, run `agx flow approve plan`, relay the receipt verbatim, confirm standing orders in the session, commit `plan.md` under `committed` ([commit](../git/references/commit.md#the-commit-contract); session and `local` excepted), and route to `execute`. Never invent a user turn. (Session plan: no `agx flow` command here; `execute` materializes and approves it on handoff.)
- **An edit ("yes, but change X"):** no `agx flow approve plan`. Apply by Step 3 ownership, run a scoped challenge, rerun Step 5, restage, and re-offer in the same reply. A text-changing waiver works the same way.
- **No / Not yet:** no `agx flow approve plan`. Report unapproved/deferred; do not re-ask for this unchanged version.

## Plan Validation Checklist

Never mark `[x]` on an unrun check ([edge cases](references/step-procedures.md#checklist-edge-cases)).

1. **Clear acceptance criteria:** plain `- ` acceptance-criteria items are command-testable, and each `### Task` carries its single canonical `- [ ] Complete <task-id>` preamble line.
2. **No circular dependencies:** task, slice, and review-group graphs acyclic.
3. **No oversized tasks:** each fits one agent turn (2–5 min): failing test, implementation, single-command verification. One-task plans are valid.
4. **Explicit dependencies:** task IDs or "none". Check each target model, effort and fallback list. Match the Task index to the tasks.
5. **Independent parallel groups:** different files, no shared state, `**Lane:**` matches lane rule.
6. **Top failure modes covered:** one-task plan: 1 row, extra rows only for real risks. Multi-task: >= 3 rows (or 1/task when < 3 tasks).
7. **Exact file paths:** repo-relative paths, no "somewhere in src/", no `[unresolved]`.
8. **Specific steps, no code:** behaviors, test cases, commands + expected output, or pseudocode; allowed code blocks only; validation rules state what they reject.
9. **Exact commands and output:** inspect repo runner config first (or ask once when absent—never invent or write generic "the test suite passes"); exact command + expected result; steps needing absent credentials/hardware name runner (user/CI).
10. **Testable goal:** one test-verifiable sentence.

## References

Open each only for its case: [slicing](references/slicing.md) (two or more increments), [approval](references/approval.md) (a question is due or answered), [step-procedures](references/step-procedures.md) (the section a step links), [chain-artifacts](references/chain-artifacts.md) (folder or code rules), [provenance](references/chain-provenance.md) (challenge record), [session-plan](references/session-plan.md) (asked for), [flow](../execute/references/flow.md) (five-verb CLI and storage), [native-plan-tracking](../routing/references/native-plan-tracking.md) (host native tracker), [skim-rules](references/skim-rules.md) (legacy plan), [examples](references/worked-examples.md) (worked runs).
