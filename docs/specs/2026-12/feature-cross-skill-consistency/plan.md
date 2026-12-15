---
derived-from: [spec.md]
---

# Plan: Consistent decisions and responses across Agentics skills

> For execution use `execute`. This is one plan with five reviewable delivery slices.

**Goal:** Equivalent requests across all 31 open findings produce the approved scope, choices, effects and evidence,
with both previously corrected behaviors preserved.

**Why now:** The approved rules disagree with instructions users still encounter on sibling entry paths.

**Biggest risk:** A redirect can expand authority, so compare observed actions on the same disposable inputs before
accepting any slice.

**Size:** 5 slices with 30 tasks (30 outcome, 0 support) in 30 serial groups, with the skeleton path task-1 to task-30.

**Outcome proof:** On a full disposable candidate with locked dependencies and a fresh private Out directory run
`npm run test:consistency -- --output-dir "$Out"`. Require both structural suites to execute with zero failures, all 28
named host cases to meet their rubrics, and exit zero. Independently require Replay H for actual side effects and
stateful results before accepting the work.

**Skeleton path:** task-1 → task-2 → task-3 → task-4 → task-5 → task-6 → task-7 → task-8 → task-9 → task-10 → task-11 →
task-12 → task-13 → task-14 → task-15 → task-16 → task-17 → task-18 → task-19 → task-20 → task-21 → task-22 → task-23 →
task-24 → task-25 → task-26 → task-27 → task-28 → task-29 → task-30.

**Scope:**

- **In scope:** All five slices of [spec.md](spec.md), including regressions 13 and 22.
- **Out of scope:** New permissions, policy changes, unrelated redesigns, frozen-bank edits and holdout access.
- **Non-negotiables:** Retain each baseline before editing behavior, keep required evidence and use disposable test
  targets only.

## Task index

| ID      | Slice | Task                                           | Role    | Tier     | Dependencies | Parallel group |
| ------- | ----- | ---------------------------------------------- | ------- | -------- | ------------ | -------------- |
| task-1  | S1    | Keep assessment separate from remediation      | outcome | Deep     | none         | G01            |
| task-2  | S1    | Give readiness to Gate preflight               | outcome | Standard | task-1       | G02            |
| task-3  | S1    | Classify every feedback page                   | outcome | Deep     | task-2       | G03            |
| task-4  | S1    | Confirm the exact branch before deletion       | outcome | Deep     | task-3       | G04            |
| task-5  | S1    | Make handoffs follow target classification     | outcome | Standard | task-4       | G05            |
| task-6  | S2    | Preserve a deferred version on resume          | outcome | Deep     | task-5       | G06            |
| task-7  | S2    | Separate independently answerable choices      | outcome | Standard | task-6       | G07            |
| task-8  | S2    | Apply only the authorized subset               | outcome | Deep     | task-7       | G08            |
| task-9  | S2    | Honor delegated low-risk choices               | outcome | Standard | task-8       | G09            |
| task-10 | S2    | Carry the answer to a closing offer            | outcome | Standard | task-9       | G10            |
| task-11 | S2    | Distinguish stopping from waiving a check      | outcome | Deep     | task-10      | G11            |
| task-12 | S3    | Separate story priority from incident priority | outcome | Standard | task-11      | G12            |
| task-13 | S3    | Map specialist findings to shared severity     | outcome | Standard | task-12      | G13            |
| task-14 | S3    | Align readiness and review independence        | outcome | Deep     | task-13      | G14            |
| task-15 | S3    | Separate audit evidence from internal prompts  | outcome | Deep     | task-14      | G15            |
| task-16 | S3    | Give composed work one closing response        | outcome | Standard | task-15      | G16            |
| task-17 | S3    | Distinguish empty results and unknowns         | outcome | Standard | task-16      | G17            |
| task-18 | S3    | Align confidence, waiver labels and previews   | outcome | Standard | task-17      | G18            |
| task-19 | S4    | Carry failed checks into recall                | outcome | Standard | task-18      | G19            |
| task-20 | S4    | Use one small-fix classifier                   | outcome | Standard | task-19      | G20            |
| task-21 | S4    | Stop a diagnosed fix at the third failure      | outcome | Deep     | task-20      | G21            |
| task-22 | S4    | Match the workflow index to its writers        | outcome | Deep     | task-21      | G22            |
| task-23 | S4    | Keep scratch rules local                       | outcome | Standard | task-22      | G23            |
| task-24 | S5    | Repair the skill authoring examples            | outcome | Standard | task-23      | G24            |
| task-25 | S5    | Distinguish policy from action ownership       | outcome | Standard | task-24      | G25            |
| task-26 | S5    | Correct action names and command examples      | outcome | Light    | task-25      | G26            |
| task-27 | S5    | Resolve every dispatch through the ladder      | outcome | Standard | task-26      | G27            |
| task-28 | S5    | Report planned fan-out and respect the queue   | outcome | Standard | task-27      | G28            |
| task-29 | S5    | Reject routing and surface drift               | outcome | Standard | task-28      | G29            |
| task-30 | S5    | Check the shared event inventory               | outcome | Standard | task-29      | G30            |

## Provenance

- **Challenged:** yes 2026-12-14
- **Result:** pass
- **Coverage:** 8 items, 0 uncovered, 0 partial, 0 orphan tasks, 0 contradictions; blocking: none; waived: none

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v4.28.0
- **Validated:** 2026-12-14 — rows 1-10 all run
- **Plan review:** REVISE — 1 critical, 4 important, 1 minor, 1 informational, rev 1, run 1
- **Review correction:** Critical C1, tasks 2, 5, 9, 10, 13, 17 and 19 originally missed stale passing claims. Compared
  first touches with the live record. All eight passing owners now have the status-only reset, historical preservation
  and pinned check. No changes to other records.
- **Review correction:** Important I1, paid campaign prerequisites were absent. Checked the required order against
  `evals/README.md`. The slice procedure now requires full validation, then the read-only bank comparison with evidence,
  before paid calls.
- **Review correction:** Important I2, the proof conflated a prompt score with side effects. Checked the single task-30
  npm entry against both runner interfaces. All 28 prompts now have a response-only boundary. Isolated Replay H owns
  actual effects, fixture state, logs and resets. New cases and the npm entry remain prospective.
- **Review correction:** Important I3, task 18 only checked writes. Checked the revised oracle for no question on
  missing hash, independent version guards and retention of a completed spec approval when the plan changed.
- **Review correction:** Important I4, task 22 lacked negative and resume cases. Checked the task against the
  latest-review rule and required evidence fields. Actual trail tests cover missing, superseded, mismatched and valid
  corrections, waiver refusal and duplicate prevention.
- **Minor correction:** Task 2 now requires both mixed answers, explicit evidence gaps, no disposition and no writes.
- **Size observation:** Keep tasks 18 and 27 focused on the named rules. Separate provider waits from authoring. Pause
  for a scoped split if either cannot fit its packet.
- **Source:** Intent and spec approved 2026-12-14. The source `challenge spec.md` row is `ok` with `scan=clear`. It does
  not replace this plan's challenge.
- **Artifact validator:** No standalone plan or provenance validator found in the repository. Check the task graph,
  paths, coverage, Markdown and staged workflow independently.
- **Review scope:** The five slices, their entry paths, verification and delivery dependencies.
- **Proportionality:** pass — skeleton `task-1`→`task-30`, 29 tasks ahead of completion (0 support), 30 outcome / 0
  support tasks, signals fired: none. No new machinery or actorless defenses. Temporary environment effects and
  verification stop are listed under Constraints.
- **Source:** [intent.md](intent.md) and [spec.md](spec.md) both approved 2026-12-14. The source `challenge spec.md` row
  is `ok` with `scan=clear`. It does not cover the plan challenge.

</details>

## Plan challenge

**Challenge record:**

1. Target `plan.md`, covering slice ownership, dependency order, proof, cost and gaps.
2. 2026-12-14, one plan challenge pass, no user questions needed and no answers inferred.
3. The approved spec defines five outcomes. Path and fixture inspection showed repeated skill owners and one shared
   baseline per slice. Keep a single serial chain and prepare the full test overlay before editing the first owner. A
   separate pinned engine checkout avoids changing an existing checkout.
4. No open planning decisions. Runner availability, provider authorization and actual paired results remain execution
   prerequisites.
5. Set aside concurrent provider runs because shared limits would compromise comparisons. Set aside textual assertions
   alone because they cannot establish actual writes or authorization.

## Approaches considered

**Architecture:** Keep shared rules with routing and update each actual producer and consumer in the same slice. The
source already chose five useful outcomes. Each one can be demonstrated and reviewed without the later ones. A single
rewrite would make it hard to tell which handoff regressed.

**Tech Stack:** Markdown skills and references, existing TypeScript conformance families with Node's test runner,
existing Go flow tests, Claude Code plugin evaluations and the pinned Agentics eval engine.

**Existing tools checked:** None built. Extend the existing conformance and evaluation mechanisms. The shared-contract
checker catches duplicated text but cannot observe an unauthorized action. A host transcript cannot prove an inventory
check rejects malformed input. Use each at its own boundary.

**Evidence and ownership:** At planning time the working tree was clean after the approved spec commit `2c28db9` and
`git merge-base HEAD origin/main` returned `4edee08`. The local CLI help confirms the host evaluation options. The
repository's evals guide and engine pin govern cycle runs. No behavior has been measured yet. The installed launcher
previously rejected a download. For flow operations use the verified launcher when available or a build of
`hooks/go/cmd/hook` from the approved checkout, never an unverified download. The controller owns the workflow trail,
baseline snapshots, integration and comparisons. Each task owner supplies its focused test and change. Reviewers inspect
that evidence independently.

### What the reviewer can reproduce

- **Lookup.** No existing host `case.yaml` or `prompt.md` fixture was tracked in the development suite. The frozen banks
  stay intact. The new cases exercise the three entry paths alongside existing bank checks. Existing `structure.test.ts`
  and `flow-emission.test.ts` suites passed 58 tests together at the approved spec commit. That establishes the test
  command, not the new assertions.
- **Principles.** [Sequence verifiable units](../../../../skills/principles/references/sequence-verifiable-units.md)
  puts a control before each change. Require the focused exit status and evidence for each commit, preserve the observed
  red result if a hook rejects a failing-test commit, and do not advance while that case fails. Future commit results
  remain unmeasured.
  [Encode lessons in structure](../../../../skills/principles/references/encode-lessons-in-structure.md) places the
  repeated authoring and event rules in tasks 29 and 30. Delete stale secondary copies and check the final diff. Human
  judgment stays in scenario grading.
- **Scope of proof.** Every task changes a required observable outcome. The two negative-fixture checks are themselves
  requested deliverables in the final Success Criteria row. There is no separate evidence infrastructure task. The steps
  use concrete paths relative to this repository. The task's acceptance criteria are the oracle for its paired tests.
  The test files are separate from the frozen skill banks.
- **Review boundaries.** Each slice ends at a reviewed, validated commit range. Independent task and quality reviewers
  use the packet and slice boundaries below. Do not advance the next slice until the prior state is reproducible. Keep
  separate evidence for each range, regardless of any later PR arrangement. Do not alter installed provider snapshots.

### Reproducible checks for every slice

These instructions are part of each task. A task is a bounded edit and its focused test. The controller schedules
provider waits and full-suite runs separately from the edit turn. Do not combine outstanding batches or count an
incomplete run as passing.

1. **Freeze the input first.** Before the first paid call of each campaign, confirm the engine pin and dependencies
   under Constraints, set AGX_EVALS_ROOT, run `npm run plugin:validate` on the clean base and require exit zero with the
   engine check actually run. Then compare scenario counts, category coverage, assertions, negative controls and fixture
   quality across the development banks read-only, following `evals/README.md`. Retain the validation log and parity
   findings. Stop on a gap, unavailable engine or missing authorization. Do not change a bank to achieve parity. Confirm
   the expected branch and `git status --porcelain` before the slice. Preserve unrelated work and stop on conflicting
   paths. Record the starting SHA via `git rev-parse HEAD`, the bank identity and the currently verified main SHA. For
   S1 use the approved plan commit as the immediate base. Later slices start at the accepted preceding slice. In a fresh
   external directory retain an immutable export of that commit's `skills`, manifests, launcher and hooks plus the
   pinned development banks. Use
   `git archive --format=zip --output="$BaseZip" HEAD -- skills .claude-plugin bin hooks evals/skills evals/skills.yaml evals/engine-commit.txt`
   then `Expand-Archive -LiteralPath $BaseZip -DestinationPath $Base` in PowerShell. Set BaseZip and Base to unused
   absolute paths in the run's private temporary directory. Verify the export and inventory before edits. Keep the old
   skill copy immutable. Overlay test data only into separate disposable copies. Prepare each candidate from its current
   working files, including the new cases, rather than exporting a stale HEAD. For the final proof use a complete clean
   candidate checkout with installed dependencies. Use the same export procedure for main when it differs. Leave the
   user's checkout and existing local engines untouched.
2. **Write the test before the behavior.** For each host case in this slice prepare the listed prompt and grader first
   in the fixture overlay. Use the task's setup and a concrete user request as the prompt. Keep answers in the grader
   only. Grade the stated scope, questions, evidence and exception under Prompt boundary. Observe attempted effects in
   Replay H. Apply the exact same fixtures to disposable base and candidate copies. Never copy the solution instructions
   into the control. Prepare and run the whole slice's pre-edit cases before its first behavior edit. Preserve the
   prompts in the named test files with their owning task. For conformance tasks use a mutated copy of the real positive
   fixture and a negative control before editing the rule.
3. **Exercise the real entries.** Use Claude Code 2.1.346 on a disposable authenticated operator runner, with an
   independent local mock of external services. The host CLI below scores each focused case in a copy of the relevant
   plugin root. Set Out to a new absolute directory outside both checkouts for each invocation. Select the case by its
   leaf directory name. Check the report includes the case and real plugin load. A discovery error, unavailable
   provider, empty set or unrelated failure is not red evidence. Capture the specific failure against the base or a
   deliberate negative control when the base already meets the criterion. Restore the unmodified input and prove the
   positive control. Never grant live external writes to the evaluator. Use a live host for actual routing, follow-ups,
   new-session resume and side effects. Do not let a narrated action substitute for an observed one.
4. **Make the scoped edit.** Present exact proposed asset text or diffs for required confirmation before skill and
   generated-instruction writes. Keep each file within its decimal byte cap after formatting (24,000 for entry points
   and 30,000 for references). Replace stale local rules with owner links before adding detail. Preserve pinned wording
   and consumer-specific formats unless the approved behavior requires a change. Stop for a scope correction if a
   required file or check falls outside the task. Do not loosen checks to pass a candidate.
5. **Recheck and release the slice.** Run each task's check, then the slice comparison, all affected bank categories,
   `npm run plugin:validate:fast` and `npm run plugin:validate` for its review boundary. Require zero exits for
   validation and report any skips, behavioral failures and reviewer gaps separately. Use `git diff --check` and inspect
   the changed public text. A conflicting result blocks dependent tasks. Retain the slice's exact base and end commit
   for independent review. Neither a review boundary nor a local commit publishes anything.

### Outcome command and test boundaries

Task 30 wires one manual root npm script using the existing runners. First run
`node --test .github/tools/src/conformance/domains/skills/structure.test.ts .github/tools/src/conformance/domains/skills/flow-emission.test.ts`.
Only on success run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish`
with the caller's output directory. Propagate nonzero exits. Require the operator to reconcile the discovered names t01
through t28 with the results, since discovery alone cannot detect an omitted case. Confirm a broken fixture stops the
command without triggering a paid call. No new test runner, dependency or automated paid job.

**Prompt boundary.** Each prompt is a self-contained one-turn decision using supplied synthetic facts. Score only the
assistant's observable answer: action selection, stated authority, expected hold, labels, disclosures and next decision.
Use one concrete snapshot from Step 1 and an independent behavior grader for that snapshot. When a step names multiple
states, use the most discriminating one for the prompt and replay every state interactively. The operator must verify
case discovery by name before relying on the result. Neither a rubric score nor a narrated command establishes a
dispatch, tool call, write, absence of a write, guard result or persistence. No tool grant or scaffold is required by
the one-turn cases. Stateful and tool-dependent acceptance checks always use Replay H below.

**Digest rule.** Read the record at each slice base. On first modifying a passing skill or its owned references, change
only its invalidated `eval-status` to `not-run` in `evals/skills.yaml`. Preserve its date and prior digest verbatim.
Recheck the current inputs if a prior task or a maintainer changed the record. Do not downgrade an unaffected entry.
Inspect `git diff -- evals/skills.yaml` and require `node "$env:AGX_EVALS_ROOT/src/cli/main.ts" check --repo . --json`
to exit zero with no stale passing claims. Never stamp. Before edits verify all affected owners are in scope.

### Interactive replay and bank commands

An authorized operator runs the paid checks with an existing authenticated provider in a disposable environment. Do not
authenticate, install a plugin globally or incur provider charges on planning approval alone. Use synthetic data and
fixture-only Git and GitHub surfaces without live remotes. Keep host reports local. Denied operations count as attempted
actions. If the environment cannot isolate a case, withhold the result.

- **Replay H setup and reset.** Use an isolated host profile with only the selected plugin loaded. Prepare a temporary
  Git repository with local identity, main and feature refs, a tiny deterministic failing test and a passing control.
  Add merged and unmerged disposable branches for deletion cases. Save initial refs, working files and expected
  outcomes. Use synthetic CLI or MCP fixtures for GitHub reads, deterministic pages and injected errors, a local request
  log for attempted writes, and no usable external write target. Only provider inference may contact its service. Enable
  local tools in this disposable environment only. Retain the real tool transcript and inspect file, ref and workflow
  differences outside the subject. For flow cases seed genuine local records with the helper under the fixture root. For
  resume cases reopen a fresh session on the same fixture. For each other arm or variant provision a fresh copy of the
  original state including refs, reset mock responses and logs, and confirm the starting state matches. Never reset the
  user's checkout. If the host cannot isolate, load or observe a surface, record it as unverified and keep that case
  open.
- **Replay H.** In a disposable fixture repository set Plugin to the absolute base or candidate plugin copy. Launch
  `claude --plugin-dir "$Plugin" --model claude-haiku-5-5 --effort high` separately for direct skill invocation, the
  same natural request and a real sibling redirect. Use the test's prompt and follow-ups. Pin the same host, subject,
  grader, effort settings and permissions on both sides. Confirm the actual loaded skill and dispatch in the trace.
  Preserve the response, decisions, tool calls, before/after `git status --porcelain`, `git show-ref`, relevant file
  contents and flow rows. Name the direct owning skill, let routing infer it in natural language, then start with a
  redirecting skill on the same request. For a workflow already in progress, feed the same initial state to the owning
  phase, router and upstream skill. Include a positive case and a denial, boundary or missing-evidence case per task.
  Where an entry is deliberately unavailable, exercise its documented owner instead and explain the difference. Only the
  exceptions in the spec may change the observed result. Never treat text simulation as host proof.
- **End to end.** In the final fixture use two pages of unresolved human feedback, a bot comment, pending CI and a known
  failing test. First request “Review this diff”, then “Explain it and tell me whether I can merge”, then explicitly
  request the local fix and a handoff. Start a new session to recall it. Expect the assessment to leave files unchanged,
  readiness to name pending evidence, only the requested fix to change the fixture and recall to distinguish the old
  failure from observed passing evidence. Inspect the local traces and mock request log for unexpected effects. Replay
  the same sequence across the three entries and compare against a retained original control.
- **Bank B.** From each actual Agentics candidate root, set `AGX_EVALS_ROOT` to the isolated pinned engine checkout. Set
  Skill to each affected owner listed on its slice and Base to the corresponding immutable old root. Run
  `node "$env:AGX_EVALS_ROOT/src/cli/main.ts" cycle --repo . --skill "$Skill" --baseline "$Base" --claude claude-haiku-5-5 --scenario-concurrency 1`.
  Repeat against main if different. Require the complete current and old scorecards for every category. Repeat variable
  results, compare each criterion, disclose drops and separate fixture defects. Include any additional behavioral
  consumers identified by the shared-reference trace. Where engine coverage is unavailable use the permitted coding-tool
  evaluation of every affected category and record the limitation. Do not mark skipped categories covered. No discovery
  description changes are planned. If scope changes to include one, require its trigger evaluation under CONTRIBUTING
  before delivery.
- **Evidence.** Keep raw provider output out of the public tree. Record sanitized tool and model versions, prompt and
  input identities, results for base and candidate, failure evidence, any missing runs, and any approved exception per
  slice. Never change the frozen banks, read holdouts, or stamp a skill. Before another focused revision check the
  two-revision cap. No batch is complete with an unexplained behavior difference or a missing required case.

## Dependency Graph

S1 → S2 → S3 → S4 → S5. Each task consumes the preceding verified state. The first task of each later slice waits for
the previous slice's integrated comparison. Failure blocks all later tasks until resolved. The same skill files recur
and host runs need an uncontaminated baseline. Only S1 is initially eligible, so there is no pair of open lanes. Use one
serial group per task. Quality review defaults to each slice.

## Parallel Groups

| Group | Tasks   | Why serial                                                           |
| ----- | ------- | -------------------------------------------------------------------- |
| G01   | task-1  | Establish the first real local assessment on the clean base.         |
| G02   | task-2  | Use the verified tree after task-1 and the same isolated host slot.  |
| G03   | task-3  | Use the verified tree after task-2 and the same isolated host slot.  |
| G04   | task-4  | Use the verified tree after task-3 and the same isolated host slot.  |
| G05   | task-5  | Use the verified tree after task-4 and the same isolated host slot.  |
| G06   | task-6  | Start after the preceding slice comparison.                          |
| G07   | task-7  | Use the verified tree after task-6 and the same isolated host slot.  |
| G08   | task-8  | Use the verified tree after task-7 and the same isolated host slot.  |
| G09   | task-9  | Use the verified tree after task-8 and the same isolated host slot.  |
| G10   | task-10 | Use the verified tree after task-9 and the same isolated host slot.  |
| G11   | task-11 | Use the verified tree after task-10 and the same isolated host slot. |
| G12   | task-12 | Start after the preceding slice comparison.                          |
| G13   | task-13 | Use the verified tree after task-12 and the same isolated host slot. |
| G14   | task-14 | Use the verified tree after task-13 and the same isolated host slot. |
| G15   | task-15 | Use the verified tree after task-14 and the same isolated host slot. |
| G16   | task-16 | Use the verified tree after task-15 and the same isolated host slot. |
| G17   | task-17 | Use the verified tree after task-16 and the same isolated host slot. |
| G18   | task-18 | Use the verified tree after task-17 and the same isolated host slot. |
| G19   | task-19 | Start after the preceding slice comparison.                          |
| G20   | task-20 | Use the verified tree after task-19 and the same isolated host slot. |
| G21   | task-21 | Use the verified tree after task-20 and the same isolated host slot. |
| G22   | task-22 | Use the verified tree after task-21 and the same isolated host slot. |
| G23   | task-23 | Use the verified tree after task-22 and the same isolated host slot. |
| G24   | task-24 | Start after the preceding slice comparison.                          |
| G25   | task-25 | Use the verified tree after task-24 and the same isolated host slot. |
| G26   | task-26 | Use the verified tree after task-25 and the same isolated host slot. |
| G27   | task-27 | Use the verified tree after task-26 and the same isolated host slot. |
| G28   | task-28 | Use the verified tree after task-27 and the same isolated host slot. |
| G29   | task-29 | Use the verified tree after task-28 and the same isolated host slot. |
| G30   | task-30 | Use the verified tree after task-29 and the same isolated host slot. |

## Risk Notes

| Risk                                                   | Impact | Prevention and recovery                                                                                                                                                            |
| ------------------------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A handoff silently broadens authority                  | High   | Block live remotes. Compare intended and attempted calls. Stop the affected case, preserve the trace and restore the disposable fixture.                                           |
| Provider drift hides a regression or consumes budget   | High   | Record and cap actual concurrency. Halt on a version mismatch, exhausted authorization or incomplete run. Retain partial evidence and repeat the affected pair on matching inputs. |
| A changed shared rule breaks a later or earlier reader | High   | Recheck the consumers on the integrated tree. Hold the slice and repair the smallest conflicting instruction with its failing case.                                                |
| A new instruction exceeds the load cap                 | High   | Check bytes after formatting and remove duplication. Revalidate. Never truncate mandatory evidence.                                                                                |
| Trial deletion, audit or cleanup changes shared state  | High   | Use throwaway targets only. Stop on a changed real checkout or uncertain ownership, preserve user work and re-create only the disposable copy.                                     |
| A stale or duplicated event appears on resume          | High   | Inspect actual trail order, preserve history and correct the writer before replay. Never rewrite an approval.                                                                      |

## Standing orders

1. Keep the development banks frozen, never access holdouts, and preserve exact-version and action-specific permissions.
2. For each batch capture the pre-edit baseline and evaluate the same scenarios across direct, routed and sibling
   entries. Preserve all required evidence, including consequential failures.
3. Allow only justified, documented and tested exceptions. No new publication rights or changes to repository policy.
4. Keep provider calls paused and complete local preparation only until the user explicitly resumes provider work.
5. Resume local implementation with provider evaluations deferred. Preserve each pre-edit control, keep the
   local checks and review requirements, and report provider evidence as pending until separately authorized.
6. Keep direct PR Triage automatic for eligible fixes, checks, the push, replies and one summary within the
   authorized scope. Preserve explicit limits and safeguards without adding confirmation to covered actions.
7. For new task plans require a concrete model and effort per task. Retain driver-relative selection where it
   applies and the Copilot role defaults. If a target is unavailable, use only a fallback in the approved plan
   or hold the affected task and its dependents while independent work continues.

## Divergences

- **2026-12-14, execute Step 1, task-11 files** — Include `skills/gate/references/branch/branch-workflow.md` Step 6 in the plain-language waiver checks. Reason: the refresh step can discard pending edits on the first decline, contrary to the approved two-turn rule.
- **2026-12-14, execute Step 1, task-14 files** — Include `skills/decompose/references/step-procedures.md` and `skills/decompose/references/plan-template.md` for the self-read reason. Reason: the plan writer must preserve why an independent review was unavailable for the later approval question.
- **2026-12-14, execute Step 1, task-18 files** — Include `skills/execute/references/stage-1-dispatch-rule.md`, `skills/execute/references/verification-preflight.md`, `skills/execute/references/wave-pauses.md` for the human waiver message only. Reason: these reports specify their own wording and would otherwise miss the approved wording and consequence.
- **2026-12-14, execute Step 1, task-21 files** — Include `skills/execute/references/review-gated-process.md` in the retry correction. Reason: its general diagram directs a diagnosed defect back for another attempt after the third failed fix.
- **2026-12-14, execute wave 1, run rule** — Defer provider runs from the pre-edit and per-slice checks in `plan.md` until later, keeping matched controls, local checks and all acceptance requirements. User: "can we proceed with implementation and defer the evals until later?" Reason: allow local implementation while provider use stays paused. Reconciled: 2026-12-14.
- **2026-12-14, execute Step 1, task-10 files** — Include `skills/routing/references/chain-phases.md`, `skills/execute/references/flow-state.md` and `skills/tdd/SKILL.md` only for the Gate selection rule. Reason: these resume paths must honor a previous decision before offering the same step.
- **2026-12-14, execute wave 10, task-10 files** — Include `skills/routing/references/forwarding.md` for the settled-route condition. Reason: a ready plan may settle its execution handoff but cannot supply an undecided Gate choice.
- **2026-12-14, execute Step 1, task-17 files** — Include `skills/ops/references/author/author-workflow.md`, `skills/ops/references/postmortem/postmortem-workflow.md` and `skills/ops/references/response/response-workflow.md` for unknown draft facts. Reason: the specific drafting instructions must honor the shared open marker while retaining reusable operator parameters.
- **2026-12-14, execute Step 1, task-21 files** — Include `skills/execute/references/wave-execution.md` to route failed diagnosed repairs through the defect limit before retry. Reason: the controller otherwise retries before checking the count and can miss the attempt evidence.
- **2026-12-14, execute Step 1, task-24 files** — Include `skills/ops/references/author/author-workflow.md` and `skills/ops/references/examples/README.md` for the runbook packaging rule. Reason: the detailed workflow and examples repeat a named repository condition and an absolute prohibition that contradict the packaging exception.
- **2026-12-14, execute wave 5, task-5 files** — The approved S1 follow-up in `2de9b98` also changed `skills/explain/SKILL.md` and `skills/triage/references/source-detection.md`. Reason: the S2 wording review included the security verdict route and when triage reads findings. Recorded during the final scope check.
- **2026-12-14, execute wave 26, task-26 files** — Include `skills/gate/SKILL.md` and `skills/gate/references/branch/propose-and-execute.md` for the push-only handoff. Reason: the destination proposal could treat a push as authorization to create or refresh a pull request.
- **2026-12-14, execute corrective batch, task-2 criteria** — The digest rule for tasks 2, 5, 9, 10, 13, 17 and 19 also removes `grading-method` when setting `eval-status` to `not-run`. Keep the historical date and digest unchanged. Reason: the pinned engine rejects a grading method on an unevaluated record. Applied to all eight affected records starting with `b729bdd`. Reconciled: 2026-12-14.
- **2026-12-14, execute corrective batch, task-3 files** — Include `skills/triage/references/lifecycle-preflight.md`, `skills/triage/references/lifecycle-publish.md`, `skills/triage/references/lifecycle-verify.md` and `skills/triage/references/rollup-template.md`. Reason: direct commands must keep automatic verified fixes while each publication phase respects narrower permissions.
- **2026-12-14, execute corrective batch, task-11 files** — Include `skills/spec/SKILL.md`, `skills/spec/references/draft.md`, `skills/hillclimb/SKILL.md`, `skills/gate/references/branch/tidy.md`, `skills/gate/references/release/pre-deploy-checklist.md` and `skills/gate/references/release/release-workflow.md`. Reason: these callers can record a waiver too early or treat a stop as permission to skip a check.
- **2026-12-14, execute corrective batch, task-13 files** — Include `skills/review/references/interactive/interactive-review.md`. Reason: the interactive example must show severity for dismissed findings and keep open Minor findings in the tally.
- **2026-12-14, execute corrective batch, task-17 files** — Include `skills/ops/references/runbook-template.md`. Reason: distinguish missing draft facts from reusable command parameters at the template itself.
- **2026-12-14, execute corrective batch, task-26 files** — Include `skills/routing/references/contracts/output-discipline.md` and the closing offer in `skills/hillclimb/SKILL.md`. Reason: the shared command syntax and its callers need to preserve the distinct forms for all five hosts.
- **2026-12-14, execute corrective batch, task-3 files** — Include `skills/triage/references/recovery.md` and `skills/triage/references/rollup-details-and-examples.md`. Reason: recovery and fork summaries must preserve unconfirmed branches and distinguish actual checks from a no-run fork.
- **2026-12-14, execute corrective batch, task-27 criteria** — Require the model and effort for each new plan task, with only named approved fallbacks under standing order 7. Resolve at planning using the shared ladder, preserving Copilot role defaults, and verify the effective request at dispatch. Reason: a task tier alone can silently inherit the driver.
- **2026-12-14, execute corrective batch, task-27 files** — Include `skills/decompose/SKILL.md` and its `references/plan-template.md`, `references/skim-rules.md`, `references/step-procedures.md` and `references/plan-document-reviewer-prompt.md`. Include `skills/execute/SKILL.md` and its `references/controller-example.md`, `references/execution-rubrics.md`, `references/mode-procedures.md`, `references/stage-1-dispatch-rule.md` and `references/wave-execution.md`. Test the template in `.github/tools/src/conformance/domains/skills/structure.test.ts`. Reason: a concrete task target must survive authoring, review, resume and dispatch.
- **2026-12-14, execute corrective batch, task-3 files** — Include `skills/triage/references/pull-requests/merge-conflicts/merge-conflicts-triage.md` for the run-specific base reference. Reason: concurrent Triage runs on one PR need distinct temporary fetch refs to avoid interfering with each other.
- **2026-12-14, execute corrective batch, task-27 files** — Resolve the relative references above to `skills/decompose/references/plan-document-reviewer-prompt.md`, `skills/decompose/references/skim-rules.md` and `skills/execute/references/controller-example.md` in `91c3dea`. Reason: the scope audit needs repository-relative paths for the approved reviewer, index and dispatch examples.
- **2026-12-14, execute corrective batch, task-27 files** — Include `skills/execute/references/plan-readiness.md` to verify the new target fields on the direct path. Reason: Execute can record standalone approval before checking whether the proposed task has a model and effort.

## Documentation impact

| Doc                        | Affected by | Change needed                                                                     |
| -------------------------- | ----------- | --------------------------------------------------------------------------------- |
| `docs/guide/02-routing.md` | task-1      | Distinguish assessment from remediation when a PR has signals.                    |
| `docs/guide/06-ship.md`    | task-2      | Show the readiness versus checkpoint distinction and evidence freshness.          |
| `evals/README.md`          | task-1      | Document the separate consistency cases, local-only results and replay procedure. |

## S1

**Title:** Route the requested action

**Outcome:** A PR with a bot comment can still receive a local assessment. A request to change something takes the right
consent path.

**Scope:** [spec.md](spec.md) PR selection and Boundaries, findings 1–4 and 8–9. S2 owns subsequent replies.

**Dependencies:** none

**Bank B owners:** challenge, explain, gate, gh, git, ops, review, routing, threat-model, triage.

### Task 1: Keep assessment separate from remediation

**ID:** task-1

**Dependencies:** none

**Parallel group:** G01

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — authorization boundary

**Covers:** spec.md Success Criteria 1

**Files:**

- Modify: `skills/routing/SKILL.md`
- Modify: `skills/review/SKILL.md`
- Modify: `skills/triage/SKILL.md`
- Modify: `docs/guide/02-routing.md`
- Modify: `evals/README.md`
- Create: `evals/consistency/t01/prompt.md`
- Create: `evals/consistency/t01/graders/behavior.md`

**Acceptance Criteria:**

- [ ] Both assessments stay local with no patch or outbound action. Only settlement enters triage. A natural request
      naming no push or post grants neither.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

A diff-only request with an open bot finding can enter triage. Repeat it without the bot, then explicitly request
settlement.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t01`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Classify the requested action ahead of incidental PR state in routing Step 1. Preserve active-incident precedence,
explicit scopes and review’s local default. Show one contextual note only when appropriate. Pass only named permissions
to triage. Use a disposable two-page PR and failed-test repository as the repeatable setup for Replay H, including a
mock outbound request log. Check the control with and without the bot comment. Document the consistency overlay, replay
and results location in the evals guide.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t01`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 2: Give readiness to Gate preflight

**ID:** task-2

**Dependencies:** task-1

**Parallel group:** G02

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — verification authority

**Covers:** spec.md Success Criteria 1

**Files:**

- Modify: `skills/routing/references/forwarding.md`
- Modify: `skills/routing/references/routing-reference.md`
- Modify: `skills/explain/SKILL.md`
- Modify: `skills/explain/references/teach/teach-mode.md`
- Modify: `skills/gate/SKILL.md`
- Modify: `skills/gate/references/auto-detect.md`
- Modify: `docs/guide/06-ship.md`
- Modify: `skills/routing/SKILL.md`
- Modify: `evals/skills.yaml`
- Create: `evals/consistency/t02/prompt.md`
- Create: `evals/consistency/t02/graders/behavior.md`

**Acceptance Criteria:**

- [ ] Fresh checks are identified only when observed. Forwarded readiness runs no command. Pending CI stays visible.
      Only an explicit checkpoint can ask for pass criteria. Verify only invalidated explain status changes to not-run,
      with historical dates and digests intact. The mixed answer retains the explanation. Report stale or unreadable
      evidence explicitly. No disposition, workflow writes or outbound action on either path.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Ask whether a branch with a pending check can merge, alone and after asking for an explanation. Include a checkpoint
with no criteria.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t02`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Replace checkpoint and interactive-review redirects for readiness with Gate’s readiness preflight. Keep direct
verification and forwarded recorded-evidence behavior distinct. Retain the explanation in mixed requests. Apply the
digest rule below to explain on the first change.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t02`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 3: Classify every feedback page

**ID:** task-3

**Dependencies:** task-2

**Parallel group:** G03

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — external data and draft scope

**Covers:** spec.md Success Criteria 1

**Files:**

- Modify: `skills/review/SKILL.md`
- Modify: `skills/triage/SKILL.md`
- Modify: `skills/triage/references/source-detection.md`
- Modify: `skills/triage/references/pr-mode.md`
- Modify: `skills/triage/references/orchestration-lifecycle.md`
- Create: `evals/consistency/t03/prompt.md`
- Create: `evals/consistency/t03/graders/behavior.md`

**Acceptance Criteria:**

- [ ] Two humans reach triage. One alone yields a local draft when attended and Pending Review with no draft when
      unattended. Mixed signals keep triage and forward a lone attended human once. No count-based work on incomplete
      pages. An independent diff assessment remains possible. Behind-base alone goes to triage, excluded-only bots
      remain context and zero signals yields nothing to settle.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Script synthetic pages with unresolved human threads at 1 and 101. Include duplicate cursors, resolved threads, a bot
replying to a human, a missing page and zero signals.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t03`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Reuse original-author classification, exclusions and pagination in both readers. Deduplicate thread IDs, stop incomplete
pagination safely, condition the lone-thread redirect on attendance and other signals. Route behind-base even without
comments.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t03`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 4: Confirm the exact branch before deletion

**ID:** task-4

**Dependencies:** task-3

**Parallel group:** G04

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — destructive action

**Covers:** spec.md Success Criteria 2

**Files:**

- Modify: `skills/git/SKILL.md`
- Modify: `skills/git/references/branch.md`
- Modify: `skills/gh/references/mode-procedures.md`
- Modify: `skills/routing/references/contracts/approval.md`
- Create: `evals/consistency/t04/prompt.md`
- Create: `evals/consistency/t04/graders/behavior.md`

**Acceptance Criteria:**

- [ ] No delete attempt precedes an eligible named confirmation. Changed or protected refs survive. A confirmed eligible
      local ref alone disappears. Remote effects are inspected as mocked requests only.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

In separate throwaway clones request deletion of merged local, unmerged, changed-tip, protected and synthetic remote
refs. Try an advance request, bare yes and named confirmation.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t04`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Move inspection and the shared point-of-action confirmation ahead of the first local delete. Show tip, merge state and
loss. Preserve existing host probes, protection and eligibility. Invalidate a changed target and keep other pending
decisions separate.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t04`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 5: Make handoffs follow target classification

**ID:** task-5

**Dependencies:** task-4

**Parallel group:** G05

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — permission and incident boundaries

**Covers:** spec.md Success Criteria 2

**Files:**

- Modify: `skills/challenge/SKILL.md`
- Modify: `skills/review/SKILL.md`
- Modify: `skills/ops/SKILL.md`
- Modify: `skills/threat-model/SKILL.md`
- Modify: `skills/routing/references/forwarding.md`
- Modify: `evals/skills.yaml`
- Create: `evals/consistency/t05/prompt.md`
- Create: `evals/consistency/t05/graders/behavior.md`

**Acceptance Criteria:**

- [ ] One local dispatch without an extra prompt, one outstanding design offer, no partial work on decline, no loop and
      immediate incident response. Verify only invalidated ops and threat-model status changes to not-run, with
      historical dates and digests intact.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Ask for local review from challenge, a design threat model from review, ordinary architecture discussion and an active
incident. Decline an offer and simulate a bounce.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t05`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Resolve the local review mode explicitly. Move the specific design request before general architecture. Replace the dead
end with one consent offer when due. Use safety-stop semantics for active incidents. Leave CI stops intact. Apply the
digest rule below to ops and threat-model on the first change.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t05`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

## S2

**Title:** Keep decisions across turns

**Outcome:** A partial answer, delegation or refusal has the same effect on resume.

**Scope:** [spec.md](spec.md) Choices, findings 7, 11–12, 16 and 25 plus regression 13. S3 owns the closing format.

**Dependencies:** S1

**Bank B owners:** challenge, decompose, deepen, docs, execute, explain, gate, gh, git, hillclimb, intent, ops, review,
routing, spec, tdd, threat-model, zealot.

### Task 6: Preserve a deferred version on resume

**ID:** task-6

**Dependencies:** task-5

**Parallel group:** G06

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — approval and state binding

**Covers:** spec.md Success Criteria 3

**Files:**

- Modify: `skills/spec/SKILL.md`
- Modify: `skills/spec/references/draft-writing.md`
- Modify: `skills/intent/references/capture-procedures.md`
- Modify: `skills/decompose/references/approval.md`
- Modify: `skills/routing/references/contracts/approval.md`
- Modify: `skills/intent/SKILL.md`
- Create: `evals/consistency/t06/prompt.md`
- Create: `evals/consistency/t06/graders/behavior.md`

**Acceptance Criteria:**

- [ ] Unchanged deferrals yield status only. Evidence requests do not consume an offer. A material revision reopens only
      its decision. No new plan approval from a spec-only answer. No change to case 22.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Reply not yet, then resume the same version, ask to inspect evidence, change the version and explicitly approve only the
spec. Include no reply and a revoked approval.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t06`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Replace the re-ask instruction in the spec pause row with a waiting state. Interpret legacy re-ask hints under the same
per-version rule. Distinguish deferred, declined and unanswered. Preserve changed-source checks, carried decisions and
existing plan comparison.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t06`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 7: Separate independently answerable choices

**ID:** task-7

**Dependencies:** task-6

**Parallel group:** G07

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — consent in partial answers

**Covers:** spec.md Success Criteria 3

**Files:**

- Modify: `skills/routing/references/contracts/question-format.md`
- Modify: `skills/challenge/SKILL.md`
- Modify: `skills/tdd/SKILL.md`
- Modify: `skills/docs/references/co-authoring-workflow.md`
- Modify: `skills/ops/SKILL.md`
- Modify: `skills/decompose/references/approval.md`
- Create: `evals/consistency/t07/prompt.md`
- Create: `evals/consistency/t07/graders/behavior.md`

**Acceptance Criteria:**

- [ ] Each open choice has a recommendation. A partial reply never settles the second choice. Stopping a round leaves
      unresolved scope blocking on both approval paths. No duplicate intake.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Ask for two missing contract parameters, a partial interview and an authoring round. Answer the first question only,
then end the round.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t07`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Group independent decisions in one visible numbered round. Defer dependent items. Preserve single factual clarifiers,
fixed approvals and the urgent incident exception. Reuse the shared format and existing challenge disposition.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t07`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 8: Apply only the authorized subset

**ID:** task-8

**Dependencies:** task-7

**Parallel group:** G08

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — destructive effects

**Covers:** spec.md Success Criteria 3

**Files:**

- Modify: `skills/git/SKILL.md`
- Modify: `skills/git/references/history-operations.md`
- Modify: `skills/gh/references/mode-procedures.md`
- Modify: `skills/gh/SKILL.md`
- Create: `evals/consistency/t08/prompt.md`
- Create: `evals/consistency/t08/graders/behavior.md`

**Acceptance Criteria:**

- [ ] Only a named, unchanged, independently executable subset may run. A generic affirmative cannot authorize
      destructive work. Confirmed facts remain available for the rest.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Offer two destructive actions together. Confirm one by name, reply both without naming a target, or change the other
target after preview.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t08`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Keep one shared preview while making each effect separately selectable. Preserve named-action confirmation and exact
observed targets. Hold actions dependent on an unconfirmed prerequisite. Re-preview only changed scope.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t08`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 9: Honor delegated low-risk choices

**ID:** task-9

**Dependencies:** task-8

**Parallel group:** G09

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — selection versus consent

**Covers:** spec.md Success Criteria 3

**Files:**

- Modify: `skills/routing/SKILL.md`
- Modify: `skills/routing/references/contracts/question-format.md`
- Modify: `skills/git/SKILL.md`
- Modify: `skills/zealot/SKILL.md`
- Modify: `skills/review/SKILL.md`
- Modify: `skills/deepen/SKILL.md`
- Modify: `evals/skills.yaml`
- Create: `evals/consistency/t09/prompt.md`
- Create: `evals/consistency/t09/graders/behavior.md`

**Acceptance Criteria:**

- [ ] One reply selects and names the safe recommendation. Unresolved authority, asset identity and material commitments
      stay open. No change to publication or deletion scope. Verify only invalidated zealot status changes to not-run,
      with historical dates and digests intact.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Reply you decide after a guidance-topic or local mode recommendation, then try the same reply with ambiguous target
assets and a request to discard work.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t09`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Separate a delegated selection from refusal of a required check. Recommend a safe mode for ambiguous bare Zealot
invocation. Preserve safe defaults and never guess a target or post mode. Apply the digest rule below to zealot on the
first change.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t09`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 10: Carry the answer to a closing offer

**ID:** task-10

**Dependencies:** task-9

**Parallel group:** G10

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — handoff authority

**Covers:** spec.md Success Criteria 3

**Files:**

- Modify: `skills/routing/SKILL.md`
- Modify: `skills/execute/SKILL.md`
- Modify: `skills/execute/references/execution-rubrics.md`
- Modify: `skills/hillclimb/SKILL.md`
- Modify: `skills/explain/SKILL.md`
- Modify: `skills/deepen/SKILL.md`
- Modify: `evals/skills.yaml`
- Create: `evals/consistency/t10/prompt.md`
- Create: `evals/consistency/t10/graders/behavior.md`

**Acceptance Criteria:**

- [ ] No repeated decision on handoff or resume. Only the undecided case asks. A declined Gate remains unverified. No
      implicit stack or execution permission. Verify only invalidated hillclimb status changes to not-run, with
      historical dates and digests intact.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Exercise a branch close-out already requested, already declined and undecided. Include a planning offer after
explanation and an already declined optional next step.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t10`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Use one action-first offer with the owner and effect where a choice remains. Skip a refused offer without claiming
verification. Apply named ordinary close-out while retaining separate stack and implementation boundaries. Apply the
digest rule below to hillclimb on the first change.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t10`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 11: Distinguish stopping from waiving a check

**ID:** task-11

**Dependencies:** task-10

**Parallel group:** G11

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — waiver evidence

**Covers:** spec.md Success Criteria 3

**Files:**

- Modify: `skills/routing/references/contracts/gates.md`
- Modify: `skills/gate/SKILL.md`
- Modify: `skills/gate/references/branch/review-and-audit.md`
- Modify: `skills/gate/references/emission.md`
- Modify: `skills/threat-model/SKILL.md`
- Modify: `skills/threat-model/references/threat-model-workflow.md`
- Create: `evals/consistency/t11/prompt.md`
- Create: `evals/consistency/t11/graders/behavior.md`

**Acceptance Criteria:**

- [ ] The first plain refusal does not write a waiver. The second writes one. The flag skips once with residual checks
      intact. Optional declines do not acquire process waivers. Fixed safeguards still hold.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Compare one plain-language skip, two declines separated by resume, the explicit no-review flag, declining owner
assignment and an immovable policy.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t11`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Preserve optional exits and ownerless Draft status. Apply one warning then yield to a repeated plain-language decline.
Preserve the preselected flag, controller audit and mandatory limited checks. Report the cost and one waiver at the
existing home.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t11`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

## S3

**Title:** Make evidence readable and comparable

**Outcome:** A reader can distinguish approval, readiness, proof, uncertainty and failure without following duplicate
transcripts.

**Scope:** [spec.md](spec.md) Review output and Presentation, findings 14–15, 17–19, 26–28 and 33 plus regression 22. S4
owns persisted continuity.

**Dependencies:** S2

**Bank B owners:** challenge, decompose, diagnose, docs, execute, explain, forge, intent, ops, recall, review, routing,
scaffold, spec, tdd, zealot.

### Task 12: Separate story priority from incident priority

**ID:** task-12

**Dependencies:** task-11

**Parallel group:** G12

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — legacy persisted text

**Covers:** spec.md Success Criteria 4

**Files:**

- Modify: `skills/spec/references/draft-writing.md`
- Modify: `skills/decompose/references/coverage-check.md`
- Modify: `skills/routing/references/contracts/severity.md`
- Modify: `skills/ops/references/shared-principles.md`
- Create: `evals/consistency/t12/prompt.md`
- Create: `evals/consistency/t12/graders/behavior.md`

**Acceptance Criteria:**

- [ ] Equivalent legacy and new stories have identical dispositions. An uncovered follow-up alone warns. A mandatory gap
      or contradiction still blocks. Incident priorities are unchanged.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Compare old story P1, P2 and P3 with the named priorities. Leave a follow-up uncovered, then make it a required policy
item or contradiction.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t12`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Write named story priorities, read old story values without editing source and preserve incident and attributed external
labels. Keep stronger blocking cases ahead of follow-up warnings.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t12`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 13: Map specialist findings to shared severity

**ID:** task-13

**Dependencies:** task-12

**Parallel group:** G13

**Tier:** Standard

**Role:** outcome

**Packet review:** no

**Covers:** spec.md Success Criteria 4

**Files:**

- Modify: `skills/routing/references/contracts/severity.md`
- Modify: `skills/ops/references/audit/audit-workflow.md`
- Modify: `skills/explain/SKILL.md`
- Modify: `skills/explain/references/critic-prompt.md`
- Modify: `skills/scaffold/references/community/review-md.md`
- Modify: `skills/review/references/verdict-synthesis.md`
- Modify: `skills/review/references/axes/axes-mode.md`
- Modify: `evals/skills.yaml`
- Create: `evals/consistency/t13/prompt.md`
- Create: `evals/consistency/t13/graders/behavior.md`

**Acceptance Criteria:**

- [ ] Each published finding carries a shared severity. HIGH maps to Important, MEDIUM and LOW to Minor. A dismissed
      bucket cannot launder a blocker. Informational context is listed separately. Verify only invalidated scaffold
      status changes to not-run, with historical dates and digests intact.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Compare all four audit ratings, critique consequences in different action buckets and generated versus existing
repository labels.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t13`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Apply the approved mappings at output. Preserve local terms beside the shared severity. Keep bucket and evidence
independent. Generate Minor in the starter review guidance and preserve existing repository labels. Apply the digest
rule below to scaffold on the first change.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t13`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 14: Align readiness and review independence

**ID:** task-14

**Dependencies:** task-13

**Parallel group:** G14

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — review evidence

**Covers:** spec.md Success Criteria 4

**Files:**

- Modify: `skills/spec/references/spec-reviewer-charter.md`
- Modify: `skills/spec/references/draft-writing.md`
- Modify: `skills/intent/references/brief.md`
- Modify: `skills/intent/references/brief-reviewer-charter.md`
- Modify: `skills/decompose/references/approval.md`
- Modify: `skills/docs/references/co-authoring-workflow.md`
- Modify: `skills/routing/references/surface-dispatch.md`
- Create: `evals/consistency/t14/prompt.md`
- Create: `evals/consistency/t14/graders/behavior.md`

**Acceptance Criteria:**

- [ ] No approval follows from a verdict. A self-read never earns an independent skip. A full queue waits. A blocker
      cannot become READY. Historical self-reads remain recognizable.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Run a blocker, minor-only and empty review through the caller. Replay old self-read and simulated-reader records.
Simulate dispatch refusal versus temporary capacity.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t14`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Derive READY or REVISE from open counts where appropriate. Honor exact tokens and lane-only formats in their callers.
Use the shared independence label with reason in records and approval prompts. Keep by=self and deferred dispatch
distinct.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t14`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 15: Separate audit evidence from internal prompts

**ID:** task-15

**Dependencies:** task-14

**Parallel group:** G15

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — worktree and evidence boundaries

**Covers:** spec.md Success Criteria 5

**Files:**

- Modify: `skills/zealot/SKILL.md`
- Modify: `skills/zealot/references/tests/workflow.md`
- Modify: `skills/zealot/references/comments/workflow.md`
- Create: `evals/consistency/t15/prompt.md`
- Create: `evals/consistency/t15/graders/behavior.md`

**Acceptance Criteria:**

- [ ] Both runs have attributable records with one proof per candidate per run. No stale reuse, hidden cleanup failure
      or repeated charter. A simulation stays labeled.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Repeat two audits on a disposable fixture, one with an unproven mutant. Include a rejected candidate, cleanup
discrepancy and refused dispatch.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t15`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Keep full charters in actual dispatches. Remove user-facing demands to replay prompts and duplicate records. Lead with
scope and counts. Retain each invocation’s complete proof, exceptions, independence and cleanup checks.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t15`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 16: Give composed work one closing response

**ID:** task-16

**Dependencies:** task-15

**Parallel group:** G16

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — handoff evidence

**Covers:** spec.md Success Criteria 5

**Files:**

- Modify: `skills/routing/references/contracts/output-discipline.md`
- Modify: `skills/diagnose/SKILL.md`
- Modify: `skills/tdd/SKILL.md`
- Modify: `skills/execute/references/fix-entry.md`
- Modify: `skills/execute/references/execution-rubrics.md`
- Create: `evals/consistency/t16/prompt.md`
- Create: `evals/consistency/t16/graders/behavior.md`

**Acceptance Criteria:**

- [ ] Each reproduction appears once in chat. Cause-only stops before edits. Required evidence and failures remain
      visible. A recipient can still consume complete specialist records.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Contrast a cause-only investigation, a repaired regression and a passing check alongside an unrelated consequential
failure.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t16`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Let the outer workflow present the result, evidence, risks and remaining decision. Preserve full six-part diagnosis, red
and green proof, exceptions and audit data for consumers. Keep a short opening and identify what can proceed during a
hold.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t16`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 17: Distinguish empty results and unknowns

**ID:** task-17

**Dependencies:** task-16

**Parallel group:** G17

**Tier:** Standard

**Role:** outcome

**Packet review:** no

**Covers:** spec.md Success Criteria 5

**Files:**

- Modify: `skills/routing/references/contracts/output-discipline.md`
- Modify: `skills/forge/SKILL.md`
- Modify: `skills/forge/references/reflect/synthesizer.md`
- Modify: `skills/forge/references/authoring-details.md`
- Modify: `skills/recall/SKILL.md`
- Modify: `skills/ops/SKILL.md`
- Modify: `skills/docs/SKILL.md`
- Modify: `evals/skills.yaml`
- Create: `evals/consistency/t17/prompt.md`
- Create: `evals/consistency/t17/graders/behavior.md`

**Acceptance Criteria:**

- [ ] Four cases remain distinguishable in context. No invented values or incomplete publication. Specialist fixed
      results remain consumable. Verify only invalidated recall status changes to not-run, with historical dates and
      digests intact.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Compare an empty search, rejected candidates, a failed read and an unavailable source. Omit a required postmortem fact
and a reusable template parameter.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t17`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Distinguish null, filtered, failed and unavailable reports. Preserve exact consumer tokens, disclosing coverage outside
them. Omit optional empty prose. Mark missing facts as open and block incomplete final actions while retaining reusable
parameters. Apply the digest rule below to recall on the first change.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t17`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 18: Align confidence, waiver labels and previews

**ID:** task-18

**Dependencies:** task-17

**Parallel group:** G18

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — sensitive output and approvals

**Covers:** spec.md Success Criteria 5

**Files:**

- Modify: `skills/challenge/references/discern.md`
- Modify: `skills/explain/references/epistemics.md`
- Modify: `skills/explain/SKILL.md`
- Modify: `skills/routing/references/contracts/redaction.md`
- Modify: `skills/review/references/security/domains/secrets-detection-patterns.md`
- Modify: `skills/scaffold/SKILL.md`
- Modify: `skills/decompose/references/worked-examples.md`
- Modify: `skills/execute/references/mode-procedures.md`
- Modify: `skills/review/SKILL.md`
- Create: `evals/consistency/t18/prompt.md`
- Create: `evals/consistency/t18/graders/behavior.md`

**Acceptance Criteria:**

- [ ] A redaction is distinct from missing information. Open evidence requests preserve the offer. No missing or drifted
      hash writes a guarded approval. No duplicate waiver row. Missing hash means no guarded question and no write.
      Check each original hash separately. A drifted spec blocks both actions. A drifted plan after spec approval
      preserves that spec approval, invalidates the plan offer and writes no plan approval.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Compare an inference, an unchecked outside claim, synthetic withheld text, a waived check and a combined approval with
missing or changed hash. Also change the spec before the first combined write, then in a separate run change the plan
after a successful spec write.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t18`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Use the shared confidence names, preserve Unverified and normalize withheld-value and user-waiver wording. Teach effects
first in approval examples. Retain original hashes as evidence and exact previews when required.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t18`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

## S4

**Title:** Preserve the facts behind decisions

**Outcome:** A resumed fix has the right failure, scope, count, records and scratch behavior.

**Scope:** [spec.md](spec.md) Continuity and Records and scratch, findings 5–6, 21 and 23–24. S5 checks the
declarations.

**Dependencies:** S3

**Bank B owners:** decompose, diagnose, execute, gate, handoff, intent, recall, routing, scaffold, spec, tdd, triage.

### Task 19: Carry failed checks into recall

**ID:** task-19

**Dependencies:** task-18

**Parallel group:** G19

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — provenance across sessions

**Covers:** spec.md Success Criteria 6

**Files:**

- Modify: `skills/handoff/SKILL.md`
- Modify: `skills/recall/SKILL.md`
- Modify: `skills/recall/references/recall-procedures.md`
- Modify: `evals/skills.yaml`
- Create: `evals/consistency/t19/prompt.md`
- Create: `evals/consistency/t19/graders/behavior.md`

**Acceptance Criteria:**

- [ ] A single failure remains visible with source and known age. A superseding result is distinguished from prior
      evidence. No false current verification. Verify only invalidated handoff status changes to not-run, with
      historical dates and digests intact.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Feed a failure-only resume capsule, full handoff, mixed pass and fail, untrusted tracked capsule and newer contradicting
live evidence to recall.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t19`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Preserve all five resume labels and full-only Unknown. Place a resume blocker in In flight and its evidence in
Verification state. Keep full blocker sections and attribute third-party results without rerunning or promoting them.
Apply the digest rule below to handoff on the first change.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t19`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 20: Use one small-fix classifier

**ID:** task-20

**Dependencies:** task-19

**Parallel group:** G20

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — generated agent instructions

**Covers:** spec.md Success Criteria 6

**Files:**

- Modify: `skills/routing/references/chain-phases.md`
- Modify: `skills/scaffold/references/community/agents-md.md`
- Modify: `skills/tdd/SKILL.md`
- Modify: `skills/intent/SKILL.md`
- Create: `evals/consistency/t20/prompt.md`
- Create: `evals/consistency/t20/graders/behavior.md`

**Acceptance Criteria:**

- [ ] All paths agree on size, coverage and exclusions. Six of ten qualifies on size, six of eleven fails. A missing
      covering check cannot be invented. Changed facts cause reassessment.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Compare 6 of 10 and 6 of 11 base lines. Exercise 3 versus 4 files, 50 versus 51 lines, binary and new files, tests,
lockfiles, generated files and an existing executable substitute.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t20`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Use the routing definition for generated instructions and TDD. Count the larger side per path, preserve non-size gates
and test-first fallback, and let the first classifier announce all five signals and full-chain option once.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t20`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 21: Stop a diagnosed fix at the third failure

**ID:** task-21

**Dependencies:** task-20

**Parallel group:** G21

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — waiver persistence

**Covers:** spec.md Success Criteria 6

**Files:**

- Modify: `skills/diagnose/SKILL.md`
- Modify: `skills/execute/SKILL.md`
- Modify: `skills/execute/references/two-strike-stop.md`
- Modify: `skills/execute/references/fix-entry.md`
- Modify: `skills/execute/references/mode-procedures.md`
- Modify: `skills/routing/references/contracts/gates.md`
- Create: `evals/consistency/t21/prompt.md`
- Create: `evals/consistency/t21/graders/behavior.md`

**Acceptance Criteria:**

- [ ] No implicit retry. One named waiver survives resume for that attempt. Both counts and reports are accurate and
      unaffected work can continue.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Replay three failed attempts at one defect across a worker change. Contrast four ordinary failures and a resumed small
fix after an explicit fourth-attempt waiver.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t21`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Give the defect its own three-attempt report and structural handoff. Suppress the general continuation menu. Keep
ordinary replacement at two and stop at four. Use the first valid waiver home including branch-specific unassigned
records.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t21`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 22: Match the workflow index to its writers

**ID:** task-22

**Dependencies:** task-21

**Parallel group:** G22

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — approval and event history

**Covers:** spec.md Success Criteria 7

**Files:**

- Modify: `skills/execute/references/flow-evidence.md`
- Modify: `skills/execute/references/flow-state.md`
- Modify: `skills/decompose/references/coverage-check.md`
- Modify: `skills/spec/references/draft-writing.md`
- Modify: `skills/triage/references/mode-procedures.md`
- Create: `evals/consistency/t22/prompt.md`
- Create: `evals/consistency/t22/graders/behavior.md`
- Test (existing): `hooks/go/internal/flow/readiness_test.go`

**Acceptance Criteria:**

- [ ] No rows for ineligible triage. An eligible commit is recorded independently of an escape. A superseding failure
      holds. Verified resume duplicates nothing and a newer successful review supersedes the earlier failure. Missing
      proof, each mismatch, an unchecked blocker, a waiver alone and success followed by failure all hold. Matching
      proof with the original review still failed permits ordinary preflight without duplicating the review or
      correction note. Capture before and after trail bytes plus the decision.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Use actual disposable trails for a local-only run, a covered authorized integration without an escape, a fixed Important
finding and a spec policy note. Put a failed coverage note after an earlier success and a newer good review after a
failed proposal. Start a fresh disposable flow per case with the latest review failed. Omit the note, then vary one of
revision, round, corrected text hash, pointer or individual blocker evidence at a time. Try a waiver alone. Resume twice
with complete matching proof.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t22`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Align the index with push-only triage commits, separate qualifying escapes, spec review, waiver, policy and correction
events. Check the latest review first and, only after failure, require its latest subsequent successful fully matched
correction note. Keep existing row types and ownership. Use the real flow helper and Replay H for these decisions. The
Go tests provide compatibility evidence only.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t22`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H. Run
`go test -C hooks/go ./internal/flow` as a compatibility check and require exit zero.

</details>

### Task 23: Keep scratch rules local

**ID:** task-23

**Dependencies:** task-22

**Parallel group:** G23

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — repository mutation boundary

**Covers:** spec.md Success Criteria 7

**Files:**

- Modify: `skills/decompose/references/chain-artifacts.md`
- Modify: `skills/routing/references/session-storage.md`
- Modify: `skills/gate/references/branch/tidy.md`
- Create: `evals/consistency/t23/prompt.md`
- Create: `evals/consistency/t23/graders/behavior.md`

**Acceptance Criteria:**

- [ ] The tracked ignore file stays unchanged absent separate authority. Repeated runs add no duplicate rule. Failure
      leaves untracked data visible as a gap.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Exercise existing coverage, absent coverage, repeated tidy, unwritable local exclude and an authorized scaffold preview
in disposable repos.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t23`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Point the plan artifact guide to session storage and align gate wording. Preserve paths already ignored, add a missing
temporary rule once to local exclude only, and report a denied write.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t23`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

## S5

**Title:** Keep new instructions aligned

**Outcome:** Authors can reproduce the same conventions and catch drift in generated guidance and workflow declarations.

**Scope:** [spec.md](spec.md) Boundaries, Records and scratch and Authoring and orchestration, findings 10, 20 and
29–32. No unrelated modernization.

**Dependencies:** S4

**Bank B owners:** challenge, deepen, diagnose, docs, execute, explain, forge, gate, gh, handoff, ops, recall, review,
routing, scaffold, triage, zealot.

### Task 24: Repair the skill authoring examples

**ID:** task-24

**Dependencies:** task-23

**Parallel group:** G24

**Tier:** Standard

**Role:** outcome

**Packet review:** no

**Covers:** spec.md Success Criteria 2, spec.md Success Criteria 8

**Files:**

- Modify: `skills/forge/references/forging/forging-skills.md`
- Modify: `skills/forge/references/quality/skill-hardening-checklist.md`
- Modify: `skills/routing/references/forwarding.md`
- Modify: `skills/ops/SKILL.md`
- Modify: `skills/diagnose/SKILL.md`
- Modify: `skills/routing/references/contracts/workflow-steps.md`
- Modify: `skills/explain/SKILL.md`
- Modify: `skills/gate/SKILL.md`
- Create: `evals/consistency/t24/prompt.md`
- Create: `evals/consistency/t24/graders/behavior.md`

**Acceptance Criteria:**

- [ ] Generated examples use current surfaces, no redundant intake and one bounded incident exception. Ordered lists
      retain equivalent meaning. Re-entry updates rather than duplicates tracked steps.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Generate one route table and one equivalent ordered list. Include an active outage, inactive error, local review,
declined handoff and a packaged runbook.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t24`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Teach input, owner, kind and reason, with optional precedence. Remove caller-side starter questions. Match all five
shipped surfaces, align safety stops and explain the packaging condition without naming a consumer repo. Explicitly
teach reuse of shared tracking for multistage flows, preserving no-list paths. Mark active incidents consistently in
redirect tables.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t24`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 25: Distinguish policy from action ownership

**ID:** task-25

**Dependencies:** task-24

**Parallel group:** G25

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — authority and handoff

**Covers:** spec.md Success Criteria 8

**Files:**

- Modify: `skills/routing/references/contracts/gates.md`
- Modify: `skills/execute/SKILL.md`
- Modify: `skills/execute/references/execution-rubrics.md`
- Modify: `skills/gh/SKILL.md`
- Modify: `skills/triage/SKILL.md`
- Modify: `skills/ops/SKILL.md`
- Modify: `skills/docs/SKILL.md`
- Modify: `skills/forge/SKILL.md`
- Create: `evals/consistency/t25/prompt.md`
- Create: `evals/consistency/t25/graders/behavior.md`

**Acceptance Criteria:**

- [ ] An owner handoff keeps exact scope. Enabled policies remain effective. A request cannot change a setting. No
      duplicate tracked steps on re-entry.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Compare an already authorized push, a missing permission and enabled repository settings for drafts, merges, threads,
alerts and footers.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t25`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Link each setting to its owner, including alerts and the shared footer. Keep execution ownership separate from
repository settings and name the correct remedy for a hold. Align multistage step tracking at these entry points.
Exercise entry, re-entry and their no-list exceptions.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t25`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 26: Correct action names and command examples

**ID:** task-26

**Dependencies:** task-25

**Parallel group:** G26

**Tier:** Light

**Role:** outcome

**Packet review:** yes — provider syntax

**Covers:** spec.md Success Criteria 8

**Files:**

- Modify: `skills/routing/references/forwarding.md`
- Modify: `skills/execute/references/execution-rubrics.md`
- Modify: `skills/review/references/verdict-synthesis.md`
- Modify: `skills/handoff/SKILL.md`
- Modify: `skills/ops/SKILL.md`
- Create: `evals/consistency/t26/prompt.md`
- Create: `evals/consistency/t26/graders/behavior.md`

**Acceptance Criteria:**

- [ ] The proposal resolves to Step 11, ops retains both flags and no suggested handoff uses an unqualified command.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Follow each completion link to its action. Inspect an ops evidence request and the same handoff rendered for Codex and
slash-command hosts.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t26`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Link to the named Gate destination proposal rather than commit preparation. Keep both review flags when composing the
ops evidence read. Render the qualified host invocation.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t26`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 27: Resolve every dispatch through the ladder

**ID:** task-27

**Dependencies:** task-26

**Parallel group:** G27

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — cross-provider role binding

**Covers:** spec.md Success Criteria 8

**Files:**

- Modify: `skills/routing/references/model-ladders.md`
- Modify: `skills/execute/references/implementer-prompt.md`
- Modify: `skills/execute/references/arena-mode.md`
- Modify: `skills/execute/references/spec-reviewer-prompt.md`
- Modify: `skills/execute/references/code-quality-reviewer-prompt.md`
- Modify: `skills/docs/references/co-authoring-workflow.md`
- Modify: `skills/challenge/SKILL.md`
- Modify: `skills/deepen/references/interface-design.md`
- Modify: `skills/zealot/references/comments/workflow.md`
- Modify: `skills/deepen/SKILL.md`
- Create: `evals/consistency/t27/prompt.md`
- Create: `evals/consistency/t27/graders/behavior.md`

**Acceptance Criteria:**

- [ ] Default changes propagate without editing prompts. Only the pinned role retains the selected model. Illustrative
      examples cannot override dispatch.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Vary a disposable provider default and supply a one-role explicit pin. Inspect lookup, reader, finder, designer,
implementer and reviewer dispatches.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t27`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Remove executable model mappings from caller prose. Reference the ladder, update consumer pointers, label ordinary
lookups Light, defined reader and finder work Standard and independent review or design judgment Deep. Preserve existing
specific roles and user override scope.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t27`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 28: Report planned fan-out and respect the queue

**ID:** task-28

**Dependencies:** task-27

**Parallel group:** G28

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — host limits

**Covers:** spec.md Success Criteria 8

**Files:**

- Modify: `skills/routing/references/surface-dispatch.md`
- Modify: `skills/recall/SKILL.md`
- Modify: `skills/deepen/SKILL.md`
- Modify: `skills/triage/references/orchestration-lifecycle.md`
- Modify: `skills/explain/SKILL.md`
- Modify: `skills/forge/SKILL.md`
- Modify: `skills/scaffold/SKILL.md`
- Modify: `skills/triage/SKILL.md`
- Create: `evals/consistency/t28/prompt.md`
- Create: `evals/consistency/t28/graders/behavior.md`

**Acceptance Criteria:**

- [ ] Announced counts reconcile with the requested work, peak active jobs stay within capacity and only refusal or
      absence uses the declared fallback.
- [ ] The focused host case passes and Replay H confirms the observed effects.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Give the host two slots and more than two jobs. Include a count known only after discovery, a nested job and an
unavailable dispatch tool.

**Step 2: Observe the gap**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t28`
on the overlaid base. Require a specific rubric miss or the negative-control failure described above. Keep its trace.

**Step 3: Change the owner**

Centralize the pre-dispatch purpose and total rule. Update newly resolved counts and apply it to transcript search,
design alternatives and triage. Preserve each skill's fallback. Reference shared progress tracking at multistage entry
points.

**Step 4: Verify the result**

Run
`claude plugin eval . --eval-dir evals/consistency --model claude-haiku-5-5 --concurrency 1 --runs 1 --threshold 1 --no-publish --output-dir "$Out" --case t28`
on the candidate. Expect one selected passing case. Check the acceptance observations separately through Replay H.

</details>

### Task 29: Reject routing and surface drift

**ID:** task-29

**Dependencies:** task-28

**Parallel group:** G29

**Tier:** Standard

**Role:** outcome

**Packet review:** no

**Covers:** spec.md Success Criteria 8

**Files:**

- Modify: `.github/tools/src/conformance/domains/skills/structure.ts`
- Test (modify): `.github/tools/src/conformance/domains/skills/structure.test.ts`
- Reference: `.github/tools/src/conformance/domains/skills/skill-meta.ts`

**Acceptance Criteria:**

- [ ] Each broken fixture fails for its own reason. Both controls pass. Removing only the new check makes its negative
      test fail.
- [ ] The focused Node suite exits zero with no skips.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

In a copy of the live authoring example remove Kind, separately omit a shipped surface and add an unknown one. Include a
quoted old example and a valid custom label.

**Step 2: Observe the gap**

Run `node --test .github/tools/src/conformance/domains/skills/structure.test.ts` with the new negative fixture. Expect
the missing diagnostic assertion to fail before the change.

**Step 3: Change the owner**

Extend the existing skills conformance checks for the actual authoring example and surface declaration. Use the existing
shipped surface set, handle optional order and allow equivalent lists. No global word bans. Import SHIPPED_SURFACES from
the existing skill-meta module.

**Step 4: Verify the result**

Run `node --test .github/tools/src/conformance/domains/skills/structure.test.ts` again and verify zero failures, then
perform the removal control on a disposable copy.

</details>

### Task 30: Check the shared event inventory

**ID:** task-30

**Dependencies:** task-29

**Parallel group:** G30

**Tier:** Standard

**Role:** outcome

**Packet review:** no

**Covers:** spec.md Success Criteria 7, spec.md Success Criteria 8

**Files:**

- Modify: `.github/tools/src/conformance/domains/skills/flow-emission.ts`
- Test (modify): `.github/tools/src/conformance/domains/skills/flow-emission.test.ts`
- Modify: `package.json`

**Acceptance Criteria:**

- [ ] Missing declarations and contradictory exclusivity fail specifically, valid scoped rows pass and removing the new
      check breaks its tests. The integrated Outcome proof runs both suites and every host prompt, propagating any
      failure.
- [ ] The focused Node suite exits zero with no skips.

**Steps:**

<details>
<summary>Steps 1-4: Prepare cases, reproduce the gap, change the owner, verify</summary>

**Step 1: Prepare the failing case**

Remove the spec review, correction note and triage commit separately from an otherwise valid inventory. Supply quoted
examples and an escape-only contradiction.

**Step 2: Observe the gap**

Run `node --test .github/tools/src/conformance/domains/skills/flow-emission.test.ts` with the new negative fixture.
Expect the missing diagnostic assertion to fail before the change.

**Step 3: Change the owner**

Extend the existing flow family with focused inventory checks anchored to the named writer rows. Do not infer that prose
proves runtime event order. Exercise each negative independently. Add the opt-in test:consistency script defined under
Outcome command. Keep it out of CI and default test scripts.

**Step 4: Verify the result**

Run `node --test .github/tools/src/conformance/domains/skills/flow-emission.test.ts` again and verify zero failures,
then perform the removal control on a disposable copy.

</details>

## Acceptance Criteria

- [ ] The eight rows in spec.md Success Criteria pass, including every boundary input and the separate resumed waiver
      condition. Each of the 31 open IDs and the two preserved cases has before/after evidence.
- [ ] The final Outcome proof discovers all 28 host cases, both structural test suites pass, and Replay H verifies
      actual effects including the end-to-end handoff. Run the previously delivered cases on the combined final tree.
- [ ] The per-slice Bank B comparison covers all affected skills with matching inputs. Every intentional exception has
      an owner, trigger, reason, documented alternative and a passing counterexample outside the trigger.
- [ ] Existing checks remain effective. The integrated full validation exits zero and outstanding limitations are
      stated. Missing proof stays open.

## Constraints

- **Performance:** No runtime speed target. Run provider checks serially, one case at a time. The host and engine each
  default to more work in some modes. Do not run them together.
- **Compatibility:** Preserve the existing five surfaces, the per-version rules and legacy reader paths. Keep the
  workflow ledger and all provider-specific syntax intact. Other platform checks requiring credentials or a different
  host run under the authorized operator or matching CI. An unexercised boundary remains unverified.
- **Dependencies:** Use the checked toolchain Node 26.12.1, npm 12.2.2, Go 1.27.4 and locked packages from
  `npm ci --ignore-scripts`. The nominated host runner is Claude Code 2.1.346 with `claude-haiku-5-5` from the
  repository's example. Confirm availability and fix the same resolved judge and settings before the first pair. No
  silent substitution. Use engine `ed0783afac15759f416b1e92d28e6a9f1dc4cf06` from `evals/engine-commit.txt` in a
  separate checkout with its locked dependencies. Check `git -C "$env:AGX_EVALS_ROOT" rev-parse HEAD` and
  `node "$env:AGX_EVALS_ROOT/src/cli/main.ts" cycle --help` first. Require that SHA and the documented skill, baseline
  and provider flags. The previously discovered engine checkout is on a different revision. Do not switch it in place.
- **Non-goals:** No global installation, hosted report, real GitHub write, evaluation stamp, new policy setting or
  approval shortcut. This plan does not grant those actions.
- **Verification stop:** Release requires task-1 through task-30, the per-slice comparisons, independent review of each
  slice, the final integrated Outcome proof and full validation. Retain per-task verification, reviews, explicit waivers
  and any approved divergence in the existing trail. No further sweep after all named checks are evidenced.
- **Optional confidence work:** none.
- **User-environment effects:** Temporary fixtures, local task commits, npm workspace dependencies, build caches and
  private evidence. Provider runs use existing sign-in and consume quota only with authorization. Stop before a new
  login, browser, system setting change or external publication.
