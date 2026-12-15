# Execute reference rubrics and tables

Structured tables, checklists, and rubrics referenced by [SKILL.md](../SKILL.md).

## Entry points

| Entry                                                         | Takes                                                                                                             | Section                                                                              |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `/agentics:execute [auto [pause]\|pair\|arena] <plan> [S<n>]` | An approved plan, or one lane slice of it                                                                         | [Step 0](../SKILL.md#step-0-preflight), [Parallel lanes](../SKILL.md#parallel-lanes) |
| `/agentics:execute <brief>` or one task                       | An approved `brief.md`, or one already-decomposed task                                                            | [Step 0](../SKILL.md#step-0-preflight)                                               |
| `/agentics:execute arena <task>`                              | One task: a single-task input, or one named task of an approved plan                                              | [Modes](../SKILL.md#modes), [arena-mode.md](arena-mode.md)                           |
| `/agentics:execute fix <one sentence>`                        | A small fix, with no plan                                                                                         | [The `fix` entry](../SKILL.md#the-fix-entry)                                         |
| A hand-off from `diagnose`                                    | A proven root cause, its evidence, the failing reproduction, and the test seam                                    | [A diagnosed fix](../SKILL.md#a-diagnosed-fix)                                       |
| A user's change from `diagnose`                               | A [user's change](fix-entry.md#a-users-change): the diagnose report and a `declined` or `no root cause` statement | [The `fix` entry](../SKILL.md#the-fix-entry)                                         |

## Modes comparison

| Mode             | Implementer                     | Reviewer                                                                                      | Parallelism                                       | User stop                             |
| ---------------- | ------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------- |
| `auto` (default) | Subagent per task               | One quality reviewer per review group, then the aggregate reviewer at review-group boundaries | Wave-parallel where verified, else one-task waves | None, or each wave's end with `pause` |
| `pair`           | This session, with the user     | Same as `auto`                                                                                | One task at a time                                | Each wave's end                       |
| `arena`          | N candidate subagents, one task | Cross-judge, then the quality review of one task as a group of one                            | All candidates concurrent                         | None                                  |

Every mode runs the same reviews. A user's wave review adds to the model reviews and never replaces one.

## Dispatch preview

Print the dispatch preview once, in Step 1 after waves, tiers, and the Stage 1 checks exist, and before the native task
load. It never waits. Include:

- the plan path, and its `**Proportionality:**` line verbatim when the `## Provenance` block carries one;
- the waves with task counts, each task's tier, and each demotion with its reason;
- the review groups and the result of the group cycle check;
- each task's verification command, directory, shell, probe evidence, and any gap, bootstrap prerequisite, or waiver
  ([verification-preflight.md](verification-preflight.md));
- each task's Stage 1 status: dispatched, skipped under [stage-1-dispatch-rule.md](stage-1-dispatch-rule.md) with the
  evidence, or waived by the user;
- the total dispatch count, counting implementers, Stage 1 reviewers, quality and aggregate reviewers, and any final
  review;
- each task's target model, effort and authorized fallbacks, and one selection record per dispatch, with the fields of
  the ladder's reporting table
  ([model ladder](../../routing/references/model-ladders.md#unavailable-selections-and-reporting)). Mark future calls
  pending and unobservable bindings unverified.

## Independence Assessment Checklist

Every pair of tasks in a claimed-parallel group must pass all five:

- [ ] **No shared file writes.** The tasks do not modify the same files or overlapping regions.
- [ ] **No output dependency.** Task B does not need Task A's output.
- [ ] **No shared mutable state.** They do not read and write the same rows, config values, or environment variables.
      Read each task's generation, registration, and codegen steps, not only its file list: a registry, index, or
      generated file that both tasks update is shared state even when no `**Files:**` list names it.
- [ ] **No ordering constraint.** The result is the same in either completion order.
- [ ] **Independent verification.** Each can be verified without the other's result.

File-disjointness is not independence: migration, then model, then serializer, then tests passes the first check and
fails the next two. A group that fails any check runs as one-task waves within `auto`, stays one review group, and gets
one `demote wave-<N>` row. Demotions never block. Execute never adds parallelism it did not verify itself, unless the
user waives the demotion (`waive "independence <group>"`; tasks that write the same files still run one after another).

## Implementer statuses

| Status               | Means                                                        | Do                                                                                                      |
| -------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `DONE`               | Complete, ready for review                                   | Commit and verify                                                                                       |
| `DONE_WITH_CONCERNS` | Complete, with caveats                                       | Commit and verify; hand the concerns to the reviewer                                                    |
| `RED`                | The red leg of a bug-fix task stopped after its failing test | [Red commit for a bug fix](wave-execution.md#red-commit-for-a-bug-fix)                                  |
| `NEEDS_CONTEXT`      | Missing information or a conflicting assumption              | Answer it in an updated packet and re-dispatch; a second return on the same packet counts on the ladder |
| `BLOCKED`            | The packet, tools, or dependencies must change               | Change the packet and re-dispatch; a wrong base is fixed by the controller                              |

## Model tiers

Spend the least capability that still gets each task done correctly. Standard is defined execution work, Deep is
judgment about what to do, Light is mechanical work that is cheap to verify, and Max is review of Deep work or an
explicit selection. Every rule for model, effort, driver, clamps, overrides, fallback, and reporting lives in the
[model ladder](../../routing/references/model-ladders.md). Apply it; do not restate it.

**Plan preflight.** At intake and on resume match the approved task by ID. Require one `**Dispatch surface:**` header.
For each task require a tier, concrete `**Target model:**` and `**Effort:**`, and `**Fallbacks:**` (`none` or ordered
model and effort pairs). Match the index, when present, to the body by ID, tier, target model and effort. Reject
duplicate IDs or fields. Check each selection against the
[plan task rules](../../routing/references/model-ladders.md#plan-task-targets) and the active tool before use. Hold only
affected tasks and dependents on missing, conflicting or ambiguous data. Continue independent tasks. Leave approved text
and approval records untouched. Route plan corrections through `decompose`.

For an older approved plan with no dispatch surface, target fields or target columns anywhere, derive each task's
explicit model and effort once by tier, surface and user scope for the dispatch preview. Label them as derived and allow
no unapproved fallbacks. Retain these targets with the plan identity in the run report and handoff. Reuse them on
resume. If a previous target cannot be recovered, hold the affected task for a scoped selection. A partially populated
plan never qualifies. Briefs and inline tasks keep their own entry rules.

Execute's own choices:

- A Stage 1 reviewer runs at Deep, and at Max only on an explicit user selection.
- A review group's quality reviewer runs at Deep. The ladder's **Reviewer selection** raises it to the next position
  above the strongest actual implementer, so a group with a Deep implementer reviews at Max. It runs at Standard only
  when every task in the group is Light and carries `**Packet review:** no`.
- The aggregate reviewer and the final reviewer follow the quality reviewer's rule for their group.
- Keep a separate reviewer for each review group, whatever the bindings. A shared or clamped binding is disclosed, never
  a reason to drop the review.
- Batch mechanical work into one Light agent only where their effective bindings match, and cap concurrent Deep and Max
  agents within the surface's limit.

## Gates

Each gate here has one class ([gates.md](../../routing/references/contracts/gates.md)).

| Gate                                                  | Class             | Exit                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No status claim without evidence from this run        | Safety gate       | Report what was verified and what was not; `gate` makes the completion claim                                                                                                                                                                                                                                    |
| The plan review before the plan approval              | Safety gate       | `decompose` revises the plan                                                                                                                                                                                                                                                                                    |
| Commit hooks and signing                              | Safety gate       | The no-commit red evidence; a hook failure goes back to the implementer                                                                                                                                                                                                                                         |
| The quality review of a review group                  | Process gate      | One `waive "quality-review <group>"` row; each task's `verify` row takes `ok` from your verification alone, and the report names the tasks as not reviewed. A task with neither your verification nor the review keeps its `verify` row `pending`                                                               |
| A task's own verification command                     | Process gate      | One `waive "verification <task-ids>"` row; those tasks' `verify` rows stay `pending`, and the report names them as unverified. A deferred task and a task under the preflight waiver take theirs from the quality review instead ([verification-preflight.md](verification-preflight.md#deferred-verification)) |
| Stage 1, the wave pause, the verification preflight   | Process gate      | One `waive` row each, as its reference says                                                                                                                                                                                                                                                                     |
| The controller rule                                   | Process gate      | Name the cost once (the change has no packet, no task verification, and no review); on waiver, one `waive controller-rule` row and a `commit user` row                                                                                                                                                          |
| The independence demotion of a claimed-parallel group | Process gate      | One `waive "independence <group>"` row; tasks that write the same files still run one after another                                                                                                                                                                                                             |
| Draft, ready and merge rules                          | Repository policy | Follow [GitHub policy](../../gh/SKILL.md#repository-policy) while `policy.draft_prs` is on. Name the setting and the user's manual option once.                                                                                                                                                                 |

**Process-gate waiver mechanics.** A process gate names its cost once, in one sentence, and yields on the next reply
that still declines, in any wording. The waiver needs no reason; a reason the user gives goes in the row's `why`, and
otherwise the `why` reads `none given`. Any reply that declines a process gate after the first ask is a waiver, and a
resumed run reads the `waive` rows and does not ask again. It skips a `waive` row that an `invalid:` line of
`flow status` names ([flow-state.md](flow-commands.md#invalid-rows)), so that gate is asked again.

### Closing response

Use [output discipline](../../routing/references/contracts/output-discipline.md#decisions-and-evidence) for completed
and held work. Carry the full six-part diagnosis and TDD Completion Evidence Report through handoffs when applicable.
Show the failing reproduction once alongside the red evidence, the change and the actual rerun result. Include
exceptions, consequential failures and the audit findings or reason the audit could not complete before the next
decision. If another workflow closes, return the records to it.

**The completion handoff.** When every task is done or dropped and verified, run **The boundary check** once more. Name
tasks left unverified or unreviewed by waiver. Carry the decision for this branch across handoff and resume.

- Execute never pushes or merges PRs. For a plain push, pass only the authorized ref and destination to
  [Git](../../git/SKILL.md#agenticsgit-push) once, preserving all restrictions and checks. If permission is missing or
  the target changed, ask first or hold when unattended. A push alone grants no PR write. Neither plan approval nor
  finishing a wave authorizes a push.
- For requested close-out (“then gate it”, “push and open a draft PR”), run `gate`. Apply only the named destination
  under [Gate's destination proposal](../../gate/references/branch/propose-and-execute.md#step-11-propose-the-next-step)
  and [Answers](../../gate/references/branch/propose-and-execute.md#answers). A push or draft request never covers
  `gh stack`.
- On “no”, skip Gate immediately and report the branch unverified. For “not yet”, log `pause` and leave close-out
  pending. Preserve the answer in the handoff or pause reason.
- Only if undecided, ask once and wait. Use the
  [host's command syntax](../../routing/references/contracts/output-discipline.md#skill-command-syntax). On Claude Code,
  Copilot CLI and VS Code Chat ask “Check the branch, commit in-scope changes and propose a destination (via
  `/agentics:gate branch`)?” On Codex use `$agentics:gate branch`. On Antigravity, prefix `gate branch` with `/`.
