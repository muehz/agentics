# Plan readiness

Use this table for a plan at intake, on every resume (including a pause or lane), before dispatch or release of
dependent work, at each wave or group boundary and at completion. Recompute from the artifacts and trail in this work
folder. A launch packet, a prior comparison or a completed wave grants no permission. Briefs and small fixes keep their
own checks. A [reply-only run](../SKILL.md#reply-only-run) can read no artifact: apply this table to the plan, approval
and review facts the conversation states, and never hold only because the file can't be opened.

## Targets before approval

Before any new plan approval or reapproval, including direct invocation, check the exact proposal against
[implementation targets](../../decompose/references/step-procedures.md#implementation-targets). Check the dispatch
surface, planning basis, each task's tier, target model, effort and fallbacks, and matching index where applicable.
Repeat before each offer and approval write. A defect blocks approval of that version. Name the gap and return it to
`decompose` before persistence or run setup. Never fill gaps from the driver. Valid direct intake needs no extra
question.

When continuing under a verified prior approval (including a legacy approved plan with no target headers/fields), **run
the approved legacy plan unchanged**: **never** re-gate on missing targets, demand new metadata, or re-ask plan
approval. Preserve [legacy handling](execution-rubrics.md#model-tiers) without retrofitting the plan. Check runtime
availability separately at Step 1 sub-step 7 and before use. If the host driver is `unknown` (or unlisted/`Auto`) on a
positional surface and no concrete approved target or scoped pin resolves a plan task, hold affected plan tasks and ask
the user for a **scoped model and effort selection** — **NEVER** invent a `"My picks"` table, **NEVER** fall back to
flat inheritance, and **NEVER** say `"Nothing is blocked beyond that"` (state explicitly which plan tasks and dependents
are held). Only the affected task and its dependents wait for an unavailable or unresolved selection.

## Decide from the evidence

First check [review corrections](../../decompose/references/coverage-check.md#review-corrections) and coverage. A
missing required review or unresolved blocker is a safety hold. A recorded `decompose | waive | coverage | ok` row (or
`waived:` coverage item) for this proposal clears coverage readiness for the named item(s) — **proceed immediately**
without sending the run back to `decompose` once no unwaived blocking items remain (stop, name any remaining unwaived
blockers, and route them to `decompose`). Preserve the actual `review plan failed` verdict. After failure require the
latest subsequent `note coverage` to be `ok`. Match the review revision, round and corrected text hash, and verify the
linked correction for every blocker. Match the draft before approval and the version that received readiness afterward,
even if the outline has since changed. For an approved reconciliation require unchanged findings, fixes and coverage
rechecked and recorded against that version. A later failure supersedes success. Return missing or inconsistent proof to
`decompose` for the correction check. Never infer closure from approval, a generic coverage pass or a waiver. Keep the
one initial review separate from packet and completion reviews.

Read `agx flow status --folder '<plan folder>'` and the underlying rows. Use the first matching row. An approval
describes exact content. The separate `readiness: plan.md` line reports evidence only.

| Evidence                                                                                                      | Next action                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Required source missing or not current here, or invalid provenance                                            | Hold affected work even on unchanged plan text. Resolve with the source owner first.                                                                       |
| New plan or task with no approval stated or recorded                                                          | Use rows 4–6 of [initial intake](mode-procedures.md#approval-decision-table). An edit request or silence gives no approval.                                |
| Older helper with no readiness line                                                                           | Keep the old exact approval rules. Require current approval for an existing plan.                                                                          |
| `blocked`, absent or unreadable plan, lost or revoked approval, missing local proof, or inconsistent evidence | Identify the gap. Recover missing evidence with its owner or use [exact approval](flow-approval-and-audit.md#stale-approvals-and-reapproval) where needed. |
| `current` with current approval and no later governing approval                                               | Continue ordinary preflight, including the checks below for orders and divergences.                                                                        |
| `compare` with a [verified chain](#verify-the-chain)                                                          | [Compare](#compare-and-release) even if only a source approval changed. This line alone never releases work.                                               |
| Anything else                                                                                                 | Hold and use the exact approval route.                                                                                                                     |

A declared source is required. Missing, stale, revoked, unapproved or unconfirmed sources hold affected work. Routed or
forwarded unapproved plans always forward to `decompose` — **never** ask approval inline on a routed entry. At initial
routine intake when both `spec.md` and `plan.md` are unapproved (and solution questions are clear), ask **ONE** combined
approval covering BOTH, requiring the spec approval first and emitting **BOTH**
`approve spec.md --expect-blob <spec-hash>` AND `approve plan.md --expect-blob <plan-hash>` rows on yes. For a reviewed
plan with no approval stated or recorded, use only explicit approval of the version shown. A bare `"Continue."` replying
to a multi-question offer records **neither** plan approval **nor** a model override until the user explicitly says yes
to each. On a stale approval requiring exact reapproval, show the diff/change and ask **one** approval question once
(never offer a menu recommending `decompose` re-review). Before each guarded write recheck the full offer, including
orders and source evidence. On drift discard the offer and present the revision again. For a valid standalone or legacy
plan keep its original provenance requirements on unchanged text. Edits without the full verified chain require exact
approval. A pasted hash, copied row or new header cannot establish consent or origin. Never rewrite past rows, backfill
evidence or turn a stale approval into a current one.

## Verify the chain

For comparison require all of the following.

- Check the latest successful, unrevoked plan approval against
  [this clone's ledger](flow-approval-and-audit.md#the-ledger) for this folder, target and original hash, even on
  changed text. Respect the approval's `blob=` or `text=` rule and the strict time check after revocation.
- Require the plan derived from its sibling specification and that specification from its sibling intent, both
  originally and now. Prove the original links with a matching `plan-source` ledger line or verified earlier copies. For
  the latter check the approved plan and the corresponding approved spec at that point in the trail, each under its own
  hash rule. Use the [bounded history lookup](flow-approval-and-audit.md#stale-approvals-and-reapproval) for committed
  versions. Missing original proof requires exact approval, including for a local plan.
- Require current, locally confirmed approvals of both sources. Compare source approval order to the plan in the trail,
  including rows tied in time. A later approval of either always requires comparison. After an intent change check that
  the spec still covers it. Resolve any mismatch with its owner before relying on it.

## Compare and release

1. When available, verify the earlier plan copy against the original approval hash and compare it to the whole current
   outline. If only the original link is proven, say the historical diff is unavailable and check the entire outline
   against both approved sources and the task trail. Never assume nothing changed.
2. Map every task, path, dependency and check to allowed work. Map every required outcome and constraint back to its
   tasks and proof. Preserve slice ownership, review duties, standing orders and permission boundaries. Apply these
   checks to recorded orders and divergences even outside the approval hash and even on `current`. Ignore and report
   unrecorded entries. Check the rows and any required local attestations, including for reconciled entries that status
   omits.
3. Trace pending and completed tasks to their original packets, commits, verification and review evidence. Preserve
   identities across reorders and trace each split to its unfinished predecessor. Use distinct IDs for new tasks. Hold
   conflicting IDs. Never inherit a verdict, drop or waiver for different work. Require fresh verification for changed
   obligations, including affected completed work. Recompute dependencies, groups and packet checks. Apply
   [Stage 1](stage-1-dispatch-rule.md) to new, changed or unverifiable packets. Retain prior proof only where it still
   covers the same work.
4. Hold only uncertain or out-of-scope work and its dependents. Explain the specific gap and ask for clarification or
   correction. Restore a dropped requirement or change it explicitly through its governing document. Send a new outcome,
   weaker acceptance condition or wider permission to its owner for review and fresh approval before use. Recheck scope
   and plan after resolution. Never complete with unresolved holds.
5. When the checks hold, independent reorders, splits of unfinished tasks and path corrections can proceed without
   another readiness question or approval row. After read-only preflight and before release, record the adjustment and
   reason once in the plan's [divergence trail](plan-divergence-and-trail.md#plan-divergence). Name affected tasks,
   versions and what was verified. Log `diverge` with `--entry last` immediately after appending. With no copy record
   the missing baseline and verified coverage instead of inventing a change. End an already-applied adjustment with
   `Reconciled: <YYYY-MM-DD>.` so Gate proposes no further body edit. Before appending, check for a matching entry and
   valid `diverge` row bound to its hash, including reconciled history. Reuse that record for the same adjustment.
   Report incomplete records and resolve the gap without duplicating the entry. Preserve all earlier entries.
6. Immediately before acting on a comparison, including recording it, dispatch, release and completion, reread full plan
   and source contents, status, approvals, review and task evidence, divergences and applicable orders. On drift discard
   the result and repeat from the table, including after a new record. A matching entry prevents duplication only.
   Continue ordinary preflight, verification and review gates for eligible work.
