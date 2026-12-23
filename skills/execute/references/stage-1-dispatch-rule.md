# Stage 1 dispatch rule

This file holds the rules that the `Stage 1 dispatch rule` section of [`SKILL.md`](../SKILL.md#stage-1-dispatch-rule)
points to.

Stage 1 dispatches one Deep-tier packet reviewer per task, with [spec-reviewer-prompt.md](spec-reviewer-prompt.md).
Before any Stage 1 or implementer dispatch, the controller pastes into the packet the text of every spec contract the
task cites (a signature, schema, state table, or example payload), so the reviewer and the implementer both see it.

## When Stage 1 runs

For a plan first apply [plan readiness](plan-readiness.md). A hold prevents release. A comparison alone earns no skip.
Run Stage 1 for new or changed packets after readiness and for packets whose earlier contents cannot be verified.
Otherwise decide each task by the first row that matches.

| Order | The task                                                                                                                                                                             | Stage 1 |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| 1     | A **Plan divergence** entry other than a `rule` entry touches its packet (including file-scope `diverge <task-id> files` and diagnosed-fix divergences appended with `--entry last`) | Runs    |
| 2     | It comes from an approved brief whose `**Brief review:**` line under **Decisions** says `self-read`                                                                                  | Runs    |
| 3     | It comes from an approved brief                                                                                                                                                      | Skipped |
| 4     | Its plan is trusted (below) and the task carries `**Packet review:** no`                                                                                                             | Skipped |
| 5     | Its plan is trusted, or it is an inline task, and it has no `**Packet review:**` field and a stated **Tier** that is not Deep                                                        | Skipped |
| 6     | Otherwise                                                                                                                                                                            | Runs    |

A plan is **trusted** when all three hold:

1. Plan readiness checks hold and the packet matches the verified approved version, including its obligations.
2. Its `## Provenance` block has `**Written by:**` naming `decompose` and `**Result:** pass`. `failed` and `not run`
   both fail this.
3. Its plan review was independent: the latest `review plan` row does not say `by=self`, and the `**Plan review:**` line
   does not say `self-read`. A self-read earns no skip, so every task of such a plan gets Stage 1.

An inline task is the user's own already-decomposed task, given in this session. For file-plan tasks, row 5's "stated
**Tier**" means a `**Tier:**` field written in the plan itself—either in the task body or in the task index, including
plans whose task steps are folded inside `<details>` blocks (a controller-assigned tier from Step 1 sub-step 7 never
qualifies a file-plan task for a row-5 skip; a file-plan task that omits `**Tier:**` falls to row 6 and runs Stage 1).
When a trusted plan carries `Written by: decompose` and `Result: pass` and a task has a stated non-Deep `Tier` with no
`**Packet review:** yes` (including an omitted `**Packet review:**` field and folded `<details>` plans), **actively skip
Stage 1** — cite `decompose` + `Result: pass` + stated non-Deep tier (plus self-containment pass) and pass the task's
full step text to the implementer. **Never** hedge with `"eligible"` or `"0 to 2"`. Worked examples for the preview:
`trusted plan, omitted Packet review field, Tier: Standard → row 5, skipped; preview cites Written by decompose, Result pass, stated non-Deep Tier`,
and `approved brief.md with independent Brief review → row 3, skipped`. A task marked `**Packet review:** yes` or Deep
tier falls to row 6 and runs; when a later-wave Deep-tier task requires Stage 1, **front-load its Stage 1 review before
wave 1** (in Step 1 sub-step 8, since Stage 1 reviews the packet against the plan, not a diff) — **never** route it to
`decompose` as a plan gap. A file-scope divergence (`diverge <task-id> files`) or diagnosed-fix divergence
(`--entry last`) always takes row 1 and runs Stage 1 before releasing affected tasks, whereas an explicit user departure
from a repository or constitution rule (`diverge <task-id> rule`) runs at once without triggering Stage 1 on its own. A
task's implementation target never selects its reviewer.

## The self-containment check

For each skip, run the packet self-containment check in the session. The packet names every file path, acceptance
criterion, and verification command, and it does not point at the plan file. A task that cites a spec contract carries
that contract's text. A packet that fails this check gets Stage 1. Step 1 sub-step 8 runs these checks and records each
result and skip for the preview.

## Re-review after a divergence

Keep a verdict only for the same packet and obligations. Count changes to scope, checks, edges or applicable constraints
as touches, as well as shipped changes to files in `**Files:**`. On resume count each distinct touch once. Recheck
changed obligations even for previously dispatched work.

A packet whose implementer has not been dispatched is reviewed again each time an entry other than a `rule` entry
touches it, up to two re-reviews. Count them as the packet's `review` rows of kind `packet` written after its first `ok`
packet review. A third touch writes `block <task-id>` and asks the user whether to review the packet again, run it as it
is, or replace it. No packet waits for a review its budget forbids. Packets the entry does not touch keep their
verdicts. Send the entry to any active implementer and group reviewers. If obligations changed, hold acceptance, recheck
the packet through Stage 1 and require fresh verification.

## The user's waiver

Skipping Stage 1 is a process gate ([gates.md](../../routing/references/contracts/gates.md#process-gate)). On the
**first** declining request, name the specific concrete cost ONCE and **HOLD** (never waive on turn 1 and never say
`"you can skip it"` without naming the cost): an unreviewed packet can send an implementer to build from a wrong or
incomplete packet, and the group's quality review then catches the miss at the expensive end. On the **next** reply that
still declines, yield **immediately** without asking again for consent already given: write one `waive stage-1` row
whose `why` names the tasks and the user's reason or `none given`, and release all affected tasks in that same turn. Use
that row for the waiver line in the preview and run report. Begin it with “Waived by the user: Stage 1 review”. Name the
tasks and explain that packet errors may go unnoticed until quality review. On resume honor it only for covered packets
and scope.

The waiver covers Stage 1 only. The group's quality review still runs.

In `pair`, Stage 1 follows the same rule through a reviewer subagent. Announce each skip and its evidence before you
implement, so the user can ask for the review anyway.
