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

Turns concrete requirements into delivery slices and an ordered, testable Markdown plan for `execute`.

A `cannot` forward or hypothetical ask gets only its short answer. Every other run ends with the reply below.

## Final reply

Draft, challenge and check first. Then write the reply once, filling every slot in order. Keep each plan step to a line or two: cite the source, don't repeat it.

```text
**Route:** <source and row that accepted it>. <What this run does, authorized up-front steps.> <From a diff: principle leaves read.>
**Size finding:** <only when a proportionality signal fired: signals with numbers, cost, smallest version>

<row 11: the drafted spec.md in full>
<plan.md, corrected, in template order: header fields, ## Task index, ## Provenance, ..., tasks with folded steps>

**Checks**
- Checklist: <rows 1-10, each pass or failed with what it needs>
- Proportionality: <signals 1-5 with counts>
- Coverage: <item -> task IDs, or n/a and why>
- Artifact validator: <result, or none exists>
- Plan review: <verdict and tally; independent, or self-read (not independent) and why>
**Challenge:** <what each area showed> -> <no gap | open questions, asked below | first decline: cost, pending | declined by user | result reported for this version>
**Rows** (<run | proposed, not run>): <every due command in full, with the work-root prefix; `pause plan.md` last unless approved>
**Projection:** <the host's task and session-plan calls, run or proposed | none on this host>
**Next:** <one of the four endings>
```

**Next** is exactly one of these. Add no side question or offer: a bare "yes" answers only this slot.

1. **A decision only the user can make:** one numbered round, with the resize choice first, then the challenge questions. No approval question.
2. **Ready, hash known:** the approval question due, in its [fixed wording](references/approval.md#the-questions). Once an edited plan's results and hash are in, ask now: request no other save, raise nothing new. With file access, fill Provenance before saving, so the hash covers it. Only if you cannot read the saved file, assume it does.
3. **Ready except for the save and its hash:** "Run the commands above and send me the `text=` hash. I will then ask: <that question, quoted>."
4. **Approved, or stopped:** the route to `execute`, or what remains and who clears it.

With file tools, save the plan and give its path and a five-line summary in the plan slot. A turn that only takes a decision fills Route, Rows and Next, plus any text that changed.

### Check now or write the command

1. **Judged from the plan text:** the ten checklist rows, proportionality signals, coverage mapping, tier and challenge. Do them in this reply, even when you can only reply.
2. **Already reported:** the conversation gives what a step of this run returned (challenge, checklist, review, save, `text=` hash). That is this step's result for this run's plan, also when you write the plan text in this reply. Record it with its source, use the hash literally, add no findings or questions to it and go on to the next step. Someone's bare claim that a check passed is no result, and a result from before an edit does not cover the edit.
3. **Needs a command:** saving, staging, a new hash, a validator, `agx flow` rows. Run it, or write the exact command labelled proposed and not run. Invent no output.
4. **Repository lookup:** any command that only reads the repository is yours to run or propose, never a question. Plan what does not depend on it. Record its output as a lookup with what it showed.

"Not run" is left for a declined check, a missing command result or a reference you could not open.

## What to read

A normal run (one increment, repository storage) needs only these ([References](#references) lists the rest by case):

- [plan-template.md](references/plan-template.md), and for task targets the first two sections and the effort table of [model-ladders.md](../routing/references/model-ladders.md)
- Steps 2 to 4 of [challenge](../challenge/SKILL.md)
- [proportionality-check.md](references/proportionality-check.md), and [coverage-check.md](references/coverage-check.md) when `spec.md` or `intent.md` sits beside the plan
- the [reviewer prompt](references/plan-document-reviewer-prompt.md)
- [Rows at a glance](references/save-and-stage.md#rows-at-a-glance)
- planning from a diff: the [principles index](../principles/SKILL.md#references) and each matching leaf
- row 11: [spec draft](../spec/references/draft.md)

## Don't use when

On entry or resume after diagnosis, apply [fix intake](../execute/references/fix-entry.md#a-users-change) before these rows. A user's change skips row 6. Plan tests for the requested behavior. Carry the report, effect and verified source into the task without claiming a cause. Hold affected work on missing consent.

Read in order; first match wins. Kinds follow [forwarding.md](../routing/references/forwarding.md#explicit-invocation): **cannot** forwards; **better elsewhere** under explicit `/agentics:decompose` notes in one line that the other route fits better and still writes the requested plan here (never runs code edits or shell fixes instead).

1. **Hypothetical/exploratory ask** ("roughly", "ballpark", "not asking you to plan it") — _handled here_: answer briefly and offer real planning in one line.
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

## The Process

Track the selected path's [workflow steps](../routing/references/contracts/workflow-steps.md) after Step 0, each Step 5 item included.

### Gates

Classes follow [gates.md](../routing/references/contracts/gates.md).

**Process gate.** Two declines settle it, counted per check:

1. **First decline:** name the cost in one sentence, once. Log no waiver, keep that check pending and do the work that does not need it. Do not tell the user what to type.
2. **The next reply that still declines that check,** in any words, such as "skip it" again or "go on without it": repeat no cost, ask nothing, record it as below and finish every remaining step in the same reply. The row's `why` is the user's reason, or `none given` (an instruction such as "skip X" gives none).

A reply about something else, or a decline of another check, leaves this one pending.

What to record:

- **Plan challenge:** log `challenge plan.md` `declined`. Write `**Challenged:** declined by user` and, as field 2 of `**Challenge record:**`, `declined <YYYY-MM-DD>, no round asked`.
- **Plan Validation Checklist:** log `waive checklist`. Write `**Result:** not run`, tick no `[x]`, and say that `execute` reviews every task at Stage 1.
- **No code in the plan (row 8):** log `waive "no-code <task ids>"` and write the full code into those tasks ([row 8](references/step-procedures.md#checklist-edge-cases)).
- **Proportionality:** log `waive proportionality`, write `override by user` with the real counts, and give the full-scope plan now.
- **Blocking coverage:** log `waive coverage` with the item IDs in `why`. Move the items to `waived` on `**Coverage:**`.

**A checklist row that failed** stays `failed` in every later reply, never `not run`. Your failure report named the cost, so "run it anyway" for that saved version is the approval when every other gate holds: log `approve plan.md` with the failed rows in `why` ([override](references/step-procedures.md#step-6-storage-tier-and-hand-off)).

**Safety gate.** Hold with three parts once: what is held, the harm, what the user can do instead. Answer a repeat with one line (`Still held: <what>. <the alternative>.`) and run any check still open.

- **Plan review before the approval question:** revise the plan or keep the saved draft unapproved.
- **The user's own approval of spec and plan:** only the user's reply writes `approve` ([approval.md](../routing/references/contracts/approval.md)).
- **True status ("validated", "reviewed", "passed"):** the team would act on checks nobody ran. Forward as a draft or run them first.

Asked to make the change now, say once that `execute` does it, and keep planning.

**[Unattended](../routing/references/contracts/unattended.md):** ask nothing. Record each blocker, hold the tasks that depend on it, plan the rest and end with `pause plan.md`.

### Step 0: Preflight — Confirm the Input Fits

1. **Existing plan:** apply [re-entry](references/step-procedures.md#step-0-preflight-edge-cases) first. Resolve invalid sources with their owners. A reviewed routine spec pending its first decision cannot replace a revoked or stale approval. When readiness survives, skip the approval offer.
2. **Otherwise** match **Don't use when** in order. A **cannot** row forwards once per [forwarding.md](../routing/references/forwarding.md), naming the target's open question, and writes no skeleton plan.
3. **The user insists after a missing-requirements forward:** ask once for the open requirements, each as a plain question. Propose no values, defaults or recommendations, and do not forward again. Write the plan only after the user states requirements or their own assumptions.

When Step 0 accepts the input, announce the Route line once. "Re-check coverage" runs the [standalone re-run](references/coverage-check.md#standalone-re-run).

### Step 1: Gather Input

1. Read the input, with a sibling `intent.md` or `spec.md`. [Edge cases](references/step-procedures.md#step-1-source-handling-and-slices).
2. **Row 11 (approved intent, no spec):** run `spec draft` first, in this reply. Write the full `spec.md`, then derive the plan from it (`derived-from: [spec.md]`), never from the intent. Step 6 then asks for both approvals that are due.
3. Inline requirements: write `derived-from: none` and record every stated requirement in `## Requirements`.
4. **Planning from a diff or other real artifact:** before any task, apply the [principles check](../routing/references/contracts/principles-check.md). Read the index and open each matching leaf in full. Name the leaf in `## Approaches considered` with the choice it changed. Turn each recovery or check it asks for into a task citing the changed line.
5. Settle [empirical questions](../routing/references/contracts/empirical-questions.md) before tasks that need observable answers. Reuse verified cases from lookups.
6. Existing flow: run `agx flow bind --folder <work-folder>` once ([commands](../execute/references/flow-commands.md#commands); skip if refused on default branch/detached `HEAD`).

### Step 2: Map the Codebase Context

Map exact repo-relative paths first: files to create, modify and reference, and test files. A requirement naming a symbol + directory gets a lookup or a Files-to-create task instead of being held out. Other unresolved paths (`[unresolved]`) are not plan-ready: explore or hold out with a reason. Verify claimed existing code, and move absent paths to Files to create.

### Step 3: Identify Tasks

Use the source's solution; record chosen shape and rejected alternatives in `## Approaches considered` (or cite spec). Order slices by usefulness and tasks by prerequisites.

- **Increment test:** could two or more outcomes each ship and be useful while the others stay unbuilt? No: `## Tasks`. Yes: one `## S<n>` section each, with `**Outcome:**` and `**Scope:**`, in one `plan.md` (`slicing.md`), also when the user asks for separate plans (say so in one line). Slices run end to end, never as DB/API/UI layers. State the result.
- **Lanes:** judge each slice by its own files and dependencies ([rule](references/chain-artifacts.md#slices-inside-planmd)). When two or more qualify, write `**Lane:** yes` after **Dependencies** in each. What disqualifies is an unmerged dependency or a file shared with another open lane, never a later dependent slice or the task order elsewhere.
- **Parallel groups:** require ALL three: different files, no shared state, independent verification. Label the group and state why.
- **Tier:** **Deep** (judgment), **Standard** (default) or **Light** (mechanical). Then write `Target model`, `Effort` and `Fallbacks` (`none` unless you propose some) from the ladder. Pins and unknown drivers: [implementation targets](references/step-procedures.md#implementation-targets).
- **Large cross-cutting effort:** present a phase list first ([bespoke workflow](references/step-procedures.md#bespoke-workflow-design)).

**Who owns a change or answer**, here and at every later step:

- It contradicts a decision in the approved spec or intent: back to that owner.
- It fills a gap the source is silent on, or changes only the plan: record it here with its source and continue.
- A solution fork nobody has answered: `spec draft` before decomposing dependents.

### Step 4: Write and Challenge the Plan

#### Step 4a: Write the plan

1. Record whether `plan.md` exists in `flow path --folder <work-folder>` (for Step 6 `create`).
2. Write against `plan-template.md` and its shape check. Prose steps only, no implementation or test code. Provenance cites any source `challenge spec.md` row. Mark `**Packet review:**` per task by its own risk: `yes — <reason>` for an unresolved contract or a security, trust, state-binding or cross-platform seam, else `no`. Other [task fields](references/step-procedures.md#step-4a-task-fields-and-folder-hygiene).
3. Updating a legacy plan (no `## Task index`): keep its layout and add only the fields the shape check names.

#### Step 4b: Challenge the written plan

Unless its result is already reported, this pass is yours. Do it in this reply, with or without tools, whatever else is open (a resize offer, a lookup). Never postpone it or tell the user to run `challenge`. A source `challenge` row does not replace it.

1. Apply `challenge` to your draft with the settled intent/spec decisions. Question delivery boundaries, missing work, dependency/parallel graph, Outcome proof, verification gaps, and proportionality. Never challenge commit cadence.
2. Look up or fix what you can. Keep only decisions the user must make.
3. End in one way, with all 5 fields of `**Challenge record:**`:
    - **No gap:** say what settled each area, write `yes <date>`, log `ok`.
    - **Questions:** ask them in **Next**, write `pending <date>`, log `pending`. Still run Step 5 items 1–4.

On a first decline ask no challenge questions. Apply answers by the Step 3 ownership rule, then run Step 5 and Step 6 in the same reply. [Details](references/step-procedures.md#step-4b-challenge-resolutions-blockers-and-unattended).

### Step 5: Validate the Plan

Run items 1–7 in order before any approval question:

1. **Plan Validation Checklist:** all ten rows below. When you can fix a failed row, fix the plan yourself and rerun all ten. Show the corrected block, not a list of fixes. For row 4 the task body wins: update `## Task index`, and report an existing approval `stale`. A row only the user can settle stays failed: write `**Result:** failed — row <n>: <what it needs>` in Provenance.
2. **Proportionality:** count signals 1–5 against the task graph and `User-environment effects`. A missing checked line fires its signal. When any signal fires, the size finding leads the reply and never sits beside an approval question. Reject a resize that drops the **Outcome proof**, even at the user's request, in one line naming the smallest version that keeps it.
3. **Refill:** if tasks changed, re-mark lanes, refill `**Size:**` and `## Task index`, rerun affected checklist rows.
4. **Coverage:** when `spec.md`/`intent.md` sits beside `plan.md`, give each present source item a disposition and task IDs. An absent section counts as none. Every implementing task includes its passing test. Unwaived blocking items hold approval.
5. **Artifact validator:** run the repo's plan/provenance validator, or state that none exists.
6. **Plan-document review:** dispatch the reviewer prompt once per proposal or added/widened scope (Deep, Max only if user-selected). When you cannot dispatch and no result is reported, first show the proposed dispatch (one reviewer, its model and effort) and the prompt with every slot filled, then do the [self-read](references/step-procedures.md#step-5-plan-review-and-budget). On resume reuse the recorded review. Apply findings and [check corrections](references/coverage-check.md#review-corrections) without repeating it.
7. **Provenance block:** fill it from the real results. `**Result:** pass` also needs items 4 and 6 run.

### Step 6: Save and Hand Off

**Offer gate (safety-gated).** Hold the approval question, log `pause plan.md` and list what is missing when any of these is open:

- the checklist has neither a pass nor a waiver
- the challenge is incomplete, a blocker remains or blocking coverage is unwaived
- the required review or [correction evidence](references/coverage-check.md#review-corrections) is missing or invalid
- a resize question, `[unresolved]` path or invalid implementation target is open, even after a checklist waiver or override
- the save or its real `text=<hash>` is missing (session plans use their absolute path): if only this is open, use **Next** ending 3

**Order:**

1. Write `plan.md`, then stage, log and read the hash in the order of **Rows at a glance**. Log `create` on the first write only. Staging alone records nothing, and `local` storage stages nothing.
2. Project on a host with a plan or task tool, even when the question is held (Copilot: `todos`/`todo_deps` upsert plus session plan file).
3. Ask through the tool the projection names. If the load or tool failed or is absent, say so and ask in chat.

**Which question.** Check the [tier](references/step-procedures.md#step-6-storage-tier-and-hand-off) once against the final plan. A `Deep` task, three or more file groups, another team's boundary or a modified file no test exercises makes it elevated. Then, per `approval.md`:

- Spec not approved, tier elevated: ask for the spec alone. Ask for the plan only after that yes.
- Spec not approved, tier routine: the combined question.
- Spec already approved, or no spec: the plan question alone. Never ask again for a current approval.

Show delivery, verification, remaining risks and commit cadence. Ask once, even after an upfront handoff request. For slices only, or "plan only", save and stop without a question.

**The answer.**

- **Yes to the version shown:** `approve plan.md` with `auto` and `--expect-blob <its text= hash>`, then the `order` rows. Stage `state.tsv`, commit both under the [commit](../git/references/commit.md#the-commit-contract) and [branch](../git/references/branch.md#the-work-item-branch) rules (session and local storage excepted) and route to `execute`. Never invent a user turn.
- **An edit ("yes, but change X"):** no `approve` row. Apply it by the Step 3 ownership rule, run a scoped challenge, rerun all ten checks and the rest of Step 5, restage and offer the new version in the same reply. A text-changing waiver works the same way.
- **No:** `approve plan.md` `declined`, then `pause plan.md`. **Not yet:** the `pause` only.

---

## Plan Validation Checklist

Never mark `[x]` on an unrun check ([edge cases](references/step-procedures.md#checklist-edge-cases)).

1. **Clear acceptance criteria:** `- [ ]` items command-testable.
2. **No circular dependencies:** task, slice, and review-group graphs acyclic.
3. **No oversized tasks:** each fits one agent turn (2–5 min): failing test, implementation, single-command verification. One-task plans are valid.
4. **Explicit dependencies:** task IDs or "none". Check each target model, effort and fallback list. Match the Task index to the tasks.
5. **Independent parallel groups:** different files, no shared state, `**Lane:**` matches lane rule.
6. **Top failure modes covered:** one-task plan: 1 row, extra rows only for real risks. Multi-task: >= 3 rows (or 1/task when < 3 tasks).
7. **Exact file paths:** repo-relative paths, no "somewhere in src/", no `[unresolved]`.
8. **Specific steps, no code:** behaviors, test cases, commands + expected output, or pseudocode; validation rules state what they reject.
9. **Exact commands and output:** inspect repo runner config first (or ask once when absent—never invent or write generic "the test suite passes"); exact command + expected result; steps needing absent credentials/hardware name runner (user/CI).
10. **Testable goal:** one test-verifiable sentence.

## References

Open each only for its case: [slicing.md](references/slicing.md) (two or more increments), [approval.md](references/approval.md) (a question is due or answered), [step-procedures.md](references/step-procedures.md) (the section a step links), [chain-artifacts.md](references/chain-artifacts.md) (folder or code rules), [chain-provenance.md](references/chain-provenance.md) (challenge record), [session-plan.md](references/session-plan.md) (asked for), [native-plan-projection.md](../routing/references/native-plan-projection.md) (host has such a tool), [skim-rules.md](references/skim-rules.md) (legacy plan), [worked-examples.md](references/worked-examples.md) (row order).
