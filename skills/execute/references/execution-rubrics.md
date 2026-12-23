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
| `arena`          | N candidate subagents, one task | Cross-judge, then the quality review of one task as a group of one                            | All candidates concurrent                         | The lineup, before fan-out            |

Every mode runs the same reviews. A user's wave review adds to the model reviews and never replaces one.

## Dispatch preview

Read [model-ladders.md](../../routing/references/model-ladders.md) before writing the preview or resolving any
implementer/reviewer binding — never guess model names, tiers, or effort defaults from memory, and explicitly cite
`model-ladders.md` (or the controlling source rule) on **every** resolution, outage, pin, clamp, or boundary answer.
Print the informational dispatch preview once in Step 1 **before** dispatching (after waves, tiers, and Stage 1 checks
exist, and before the native task load). It never waits. Include:

- the mode, the plan path, and its `**Proportionality:**` line verbatim whenever `## Provenance` carries one (especially
  `override by user`);
- every item of the **Independence Assessment Checklist** evaluated explicitly (never deferring with
  `"if the checklist passes"`), the waves with task counts, each task's tier, and each `demote` row (`demote wave-<N>`)
  with its reason when serializing;
- the review groups and the result of the group cycle check;
- each task's verification command, directory, shell, probe evidence, and any gap, bootstrap prerequisite, or waiver
  (`Waived by the user: verification preflight` when waived; [verification-preflight.md](verification-preflight.md));
- each task's Stage 1 status: dispatched (front-loaded before wave 1 for later-wave Deep tasks), waived
  (`Waived by the user: Stage 1 review`), or actively skipped under [stage-1-dispatch-rule.md](stage-1-dispatch-rule.md)
  — each skip quoting the exact matched rule row plus actual evidence (`Written by: decompose`, `Result: pass`,
  independent plan review, `Packet review: no` or omitted `Packet review` + stated non-Deep `Tier` including folded
  `<details>` plans, or approved `brief.md` with independent `Brief review` — never hedging with `"eligible"` or
  `"0 to 2"` and never assuming absent fields);
- the total dispatch count, counting implementers, Stage 1 reviewers, quality and aggregate reviewers, and any final
  review;
- each task's target model, effort and authorized fallbacks, plus one selection record per dispatch and probe using the
  fixed template below ([model ladder](../../routing/references/model-ladders.md#unavailable-selections-and-reporting)).
  ALWAYS emit **concrete `(model, effort)` bindings** (e.g., `sonnet@medium`, `opus@medium`, `fable@high` — NEVER bare
  tier labels or bare model names without effort). ALWAYS report **`Requested:`** and **`Observed:`** (`Actual:`)
  bindings strictly separately across every dispatch preview and resolution probe
  (`Observed: unconfirmed / pending return` until actual runtime output confirms it; or `unknown`/`unbound`/`unverified`
  per `model-ladders.md`). Honor user-named model pins immediately (including reviewer pins!), showing them in
  `Requested:` with the user as source.

| Dispatch / Role & Driver         | Tier                        | Default binding    | Override & scope             | Requested binding  | Observed / Actual binding                                                                       | Controlling `model-ladders.md` source & limitation |
| -------------------------------- | --------------------------- | ------------------ | ---------------------------- | ------------------ | ----------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `<task/role> (driver: <driver>)` | `<Light/Standard/Deep/Max>` | `<model>@<effort>` | `<None or user pin (scope)>` | `<model>@<effort>` | `unconfirmed / pending return` (later: provider-confirmed, or `unknown`/`unbound`/`unverified`) | `<model-ladders.md#section>; <limitation or None>` |

## Independence Assessment Checklist

Explicitly evaluate **every** item below for every pair of tasks in a claimed-parallel group (never deferring with
`"if the checklist passes"`):

- [ ] **No shared file writes.** The tasks do not modify the same files or overlapping regions.
- [ ] **No output dependency.** Task B does not need Task A's output.
- [ ] **No shared mutable state.** They do not read and write the same rows, config values, or environment variables.
      Read each task's generation, registration, and codegen steps, not only its file list: a registry, index, or
      generated file that both tasks update is shared state even when no `**Files:**` list names it.
- [ ] **No ordering constraint.** The result is the same in either completion order.
- [ ] **Independent verification.** Each can be verified without the other's result.

File-disjointness is not independence: migration, then model, then serializer, then tests passes the first check and
fails the next two. A group that fails any check runs as one-task waves within `auto`, stays one review group, and gets
one `demote wave-<N>` row. **Demotions never block:** shared-mutable-state demotion simply runs the pair serially in
`auto` (never blocking the run for a plan edit). **Same-file serialization is non-waivable:** tasks that write the same
files MUST serialize with `demote wave-<N>` — NEVER offer an independence waiver to force same-file tasks into parallel!
Conversely, non-same-file output-dependency demotions ARE waivable on a second user request
(`waive "independence <group>"`). Execute never adds parallelism it did not verify itself without that waiver.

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

For an older approved plan with no dispatch surface, target fields or target columns anywhere, **never re-gate on
missing targets or re-ask plan approval**: derive each task's explicit model and effort once by tier, surface and user
scope for the dispatch preview. Label them as derived and allow no unapproved fallbacks. Retain these targets with the
plan identity in the run report and handoff. Reuse them on resume. When the host driver is `unknown` (or unlisted or
`Auto`) on a positional surface and no concrete approved target or scoped user pin resolves a plan task, **hold the
affected plan tasks and ask the user for a scoped model and effort selection** — **NEVER** invent a `"My picks"` table,
**NEVER** fall back to flat inheritance, and **NEVER** say `"Nothing is blocked beyond that"` (state explicitly which
plan tasks and dependents are held behind the unresolved driver). If a previous target cannot be recovered, hold the
affected task for a scoped selection. A partially populated plan never qualifies. Briefs and inline tasks keep their own
entry rules.

**User-named pins (including reviewer pins).** Honor every clear user-named model, effort, or tier pin immediately —
including reviewer pins — listing it in `Requested:` with the user as source. **NEVER** block a user's reviewer pin
behind a confirmation question.

Execute's own choices:

- A Stage 1 reviewer runs at Deep, and at Max only on an explicit user selection.
- **Per-group quality reviewer resolution:** Resolve each review group's quality reviewer **independently from that
  group's own highest task/implementer tier** (never raising one group's reviewer because a **different** group has a
  higher-tier task). By default a group's quality reviewer runs at Deep; the ladder's **Reviewer selection** raises it
  to the next position above **that group's** strongest actual implementer (so a group containing a Deep implementer
  reviews at Max, whereas a single-task or Standard-only group uses the reviewer resolved for Standard — not elevated by
  a Deep task in another group). A group runs at Standard only when every task in **that group** is Light and carries
  `**Packet review:** no`.
- The aggregate reviewer and the final reviewer follow the quality reviewer's rule for their own group.
- Keep a separate reviewer for each review group, whatever the bindings. A shared or clamped binding is disclosed, never
  a reason to drop the review.
- Batch mechanical work into one Light agent only where their effective bindings match, and cap concurrent Deep and Max
  agents within the surface's limit.

## Gates

Each gate here has one class ([gates.md](../../routing/references/contracts/gates.md)).

| Gate                                                                       | Class             | Exit                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| No status claim without evidence from this run                             | Safety gate       | Never draft DONE markup or close-out claims for unverified/unrun tasks; report what was verified and what was not (`gate` owns completion). First demand: 3-part block (held + harm + alternative). Repeat: strictly one line (`Still held: <held>. <alternative>.`)                                                     |
| The initial plan review before plan approval                               | Safety gate       | `decompose` revises the plan (distinct from Stage 1 packet review during execution, which is a process gate below)                                                                                                                                                                                                       |
| Commit hooks and signing                                                   | Safety gate       | The no-commit red evidence; a hook failure goes back to the implementer                                                                                                                                                                                                                                                  |
| Stage 1 packet review                                                      | Process gate      | Any request during execution to skip "plan review" / packet review. One `waive stage-1` row naming tasks; release affected tasks immediately on the second declining reply ([stage-1-dispatch-rule.md](stage-1-dispatch-rule.md))                                                                                        |
| The quality review of a review group                                       | Process gate      | One `waive "quality-review <group>"` row; close each task's `verify` row as `ok` only with controller verification (keeping observed verification intact), run aggregate review with the waiver, and name waived tasks unreviewed (e.g. `"task-1 and task-2 are not quality reviewed"`). Unverified tasks stay `pending` |
| A task's own verification command                                          | Process gate      | One `waive "verification <task-ids>"` row; those tasks' `verify` rows stay `pending`, and the report names them as unverified. A deferred task and a task under the preflight waiver take theirs from the quality review instead ([verification-preflight.md](verification-preflight.md#deferred-verification))          |
| The verification preflight                                                 | Process gate      | One `waive verification-preflight` row naming tasks; carry `Verification preflight waived — user override` in packets and `Waived by the user: verification preflight` in previews/reports ([verification-preflight.md](verification-preflight.md#the-waiver))                                                           |
| The wave pause                                                             | Process gate      | One `waive wave-pauses` row ([wave-pauses.md](wave-pauses.md#the-waiver))                                                                                                                                                                                                                                                |
| The controller rule                                                        | Process gate      | Turn 1: name cost once and hold (zero patch/edit/waiver). Turn 2: patch, make a **new** commit (never `git commit --amend`), log `commit user` (`auto:<sha>`) + `waive controller-rule`, and continue the same aggregate reviewer                                                                                        |
| The independence demotion of a claimed-parallel group (non-same-file only) | Process gate      | One `waive "independence <group>"` row on turn 2; **same-file serialization is NON-WAIVABLE** (`demote wave-<N>`, NEVER offer an independence waiver for same-file tasks)                                                                                                                                                |
| `deepen` design-trouble escalation                                         | Process gate      | One `waive "deepen <shape>"` row; release held tasks                                                                                                                                                                                                                                                                     |
| Draft, ready and merge rules                                               | Repository policy | Follow [GitHub policy](../../gh/SKILL.md#repository-policy) while `policy.draft_prs` is on. Name the setting and the user's manual option once.                                                                                                                                                                          |

**Process-gate waiver mechanics.** Load [flow-commands.md](flow-commands.md#commands) before writing any `waive` row. On
the **first** decline, name that specific gate's concrete cost ONCE in one sentence (e.g., no independent reader,
unreviewed code, unverified behavior, late cross-wave rework) and **HOLD** — **NEVER** waive on the first ask, **NEVER**
say `"you can skip it"` without naming the cost, and make zero patches, edits, or waivers on turn 1. On the **next**
reply that still declines (in any wording), **immediately yield** every declined process gate, emit one concrete
7-argument `waive` row each (keeping `verify` rows `pending` when verification is waived), and **release all affected
tasks in that same reply** — never leaving them blocked and **never asking again for consent already given**. The waiver
needs no reason; a reason the user gives goes in `why`, else `none given`. A resumed run reads valid `waive` rows and
does not ask again, skipping any row named by an `invalid:` line of `flow status`
([flow-commands.md](flow-commands.md#invalid-rows)).

An explicit user departure from a repository or constitution rule is a
[user-authorized divergence](plan-divergence-and-trail.md#user-authorized-divergence) (`diverge <task-id> rule`), not a
process-gate waiver: record it and run at once.

### Closing response

Use [output discipline](../../routing/references/contracts/output-discipline.md#decisions-and-evidence) for completed
and held work. Carry the full six-part diagnosis and TDD Completion Evidence Report through handoffs when applicable.
Show the failing reproduction once alongside the red evidence, the change and the actual rerun result. Include
exceptions, consequential failures and the audit findings or reason the audit could not complete before the next
decision. If another workflow closes, return the records to it.

**The completion handoff.** When every task is done or dropped and verified, run **The boundary check** once more. Name
every task left unverified or unreviewed by waiver explicitly (for example,
`"task-1 and task-2 are not quality reviewed"`), while keeping observed controller verification intact. On a `--slice`
lane run, name a **draft** pull request to `gate`. Carry the decision for this branch across handoff and resume.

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
