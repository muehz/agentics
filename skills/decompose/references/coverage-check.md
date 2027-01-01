# Coverage check

Step 5 runs this read-only pass whenever `spec.md` sits beside the plan (also checking any sibling `intent.md` for
contradictions). It runs after the proportionality check and its refill, and before the artifact validator and the plan
review, so the review sees the plan the coverage fixes produced. The pass inventories what the source committed to,
gives each item a disposition, and reports orphan tasks and contradictions. It never edits `spec.md`, `intent.md`, or
`divergences.md`.

## When it runs

With a `spec.md` sibling, the pass inventories the spec. When `intent.md` is also present, the pass checks the intent's
`## Decisions` for contradiction. (If `intent.md` sits in the folder without an approved `spec.md`, `decompose` does not
plan directly from it — route to `spec` per [flow.md](../../execute/references/flow.md#enter-the-requested-phase).)

Read any sibling `divergences.md` and show open differences alongside the inventory. These notes supply context only.
They cannot change the approved sources, grant approval, waive coverage or clear a gap.

The pass does not inventory a legacy `design.md` that the plan read in place with no spec beside it. The pass records
`n/a — legacy design.md, not inventoried` for it. That value wins over `n/a — no sibling source`. A slicing-only plan
(no `### Task` entries) records `n/a — slicing only`. A plan with no sibling source records `n/a — no sibling source`.

## Inventory units

With a spec present:

- Each `## Success Criteria` item.
- Each `## User Stories` story, every priority, together with its **Independent test** line.
    - Read existing story priorities `P1`, `P2` and `P3` as `must ship`, `ships degraded` and `follow-up` respectively.
      Leave the source unchanged.
    - User Stories is an optional section. Its absence means none, never a gap, and Success Criteria carry the
      inventory.
- `## Scope Decisions` entries, checked for contradiction against the plan, never for coverage. A decision is a
  constraint, not a deliverable.

## The trace

A task covers an item when its `**Covers:**` field names the item's location, such as `spec.md Success Criteria 2` or
`spec.md User Stories 3`. The pass compares two texts, so it needs no command and runs in any session that can read the
source and the plan. It reads the field and infers nothing, so a re-run on the same plan returns the same result. A task
with no `**Covers:**` field, on a plan written before the field existed, is traced by reading its acceptance criteria
against the item, and the report says which tasks were traced that way.

## Dispositions

| Disposition                                   | Meaning                                                                                                                          |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `covered` (task IDs)                          | Every clause of the item traces to at least one `outcome` task outside a retired slice.                                          |
| `partial`                                     | Some clause of the item has no task, or only `support` tasks or only tasks in a retired slice cover the item.                    |
| `uncovered`                                   | No task traces to the item.                                                                                                      |
| `n/a — constraint, checked for contradiction` | A negative decision or an exclusion ("X is out of scope"). No task can cover it, so the pass checks it against the plan instead. |
| `n/a — outside selected slice`                | The source assigns the item to a slice outside the current request's selected set.                                               |

The `n/a — outside selected slice` disposition has two more rules:

- The item is never `uncovered` or `blocking`.
- The pass judges an item with no slice owner normally.

## Orphans and contradictions

**Orphan tasks** are tasks that trace to no inventoried item. **Contradictions** are an intent decision or a spec
`## Scope Decisions` entry that the spec or the plan contradicts. Name the artifact and the location within it.

## Severity

Read the rows in order. The first match wins.

| #   | Finding                                                                                                       | Severity   |
| --- | ------------------------------------------------------------------------------------------------------------- | ---------- |
| 1   | An `uncovered` or `partial` item whose text carries align's `(policy: <skill>: <id>)` suffix, for a `must` id | `blocking` |
| 2   | A contradiction                                                                                               | `blocking` |
| 3   | An `uncovered` user story with priority `follow-up`                                                           | `warning`  |
| 4   | Any other `uncovered` item                                                                                    | `blocking` |
| 5   | Otherwise: a `partial` item or an orphan task                                                                 | `warning`  |

For row 1, use the skill recorded on the spec's **Policy skills** line. Never re-run policy discovery for this check. A
recorded skill that cannot be loaded, or a policy id absent from that skill's index, gets no escalation, and the report
says so.

## The report

Show a table in the Step 5 chat report. Give one row per inventoried item, orphan task, and contradiction:

| Source item | Location | Disposition and task IDs | Severity |
| ----------- | -------- | ------------------------ | -------- |

## The gate

A `blocking` finding holds Step 6's execution question until a plan edit fixes it or the user waives it. This is a
process gate ([gates.md](../../routing/references/contracts/gates.md)): name the cost once, which is that `execute` will
build a plan that leaves the item undelivered, and yield on the next reply that still declines. A waiver needs no
reason. Record the waived item IDs (with the reason the user gave, or `none given` when the decline is phrased only as
an instruction such as `"skip X"`) directly in `**Coverage:**` under `waived:` and in the chat report.

Update `**Coverage:**` in `plan.md`, format and restage under `committed` storage, and recheck the corrected plan before
offering the new version. Even "skip X and approve it" cannot approve text the user has yet to see.

A fix or waiver changes only `plan.md`, never `spec.md` or `intent.md`.

## The `**Coverage:**` line

Record the result on the Provenance block's `**Coverage:**` line:

```text
<N> items, <U> uncovered, <P> partial, <O> orphan tasks, <C> contradictions; blocking: <ids or none>; waived: <item — reason; …> or none
```

or one of the `n/a — …` forms above. A waived item appears under `waived`, with its reason or `none given`, never under
`blocking`. A plan update scoped to one slice still inventories the whole source and counts tasks across every slice, so
the line always reflects the whole plan. Items the source assigns outside the selected set take
`n/a — outside selected slice` and never block the execution offer.

## Review corrections

Use this check before offering a corrected draft, on resume, and after approved reconciliation. Read `**Plan review:**`,
`**Review correction:**`, and `**Coverage:**` in [Provenance](plan-template.md#provenance). Hold work on missing
required review evidence or any mismatch. A newer `READY` review supersedes earlier `REVISE` findings and needs no
correction note for them. Only when the latest review returned `REVISE`, keep `REVISE` and its original counts in
`**Plan review:**` and require the verified corrections below. For a session plan retain the same checks in Provenance
and verify the exact session text on handoff.

On resume verify existing proof first. When every blocker has a verified correction matching the current plan, continue
ordinary preflight without repeating the initial review.

### Record a correction

1. Recheck every Critical and Important finding against the final tasks. In `## Provenance`, record each finding,
   location, fix, and observable check result on its own `**Review correction:**` line. Recheck final coverage against
   the sources, including required tests, and verify each claimed waiver by item. A coverage waiver cannot close a
   review blocker.
2. Update `**Coverage:**` and `**Result:**` in `## Provenance`, format `plan.md`, and stage it under `committed` storage
   (never stage under `local` storage). Verify the saved version still matches every recorded check. Hold the offer if
   any blocker remains unfixed or any required coverage is missing without a recorded waiver.

### Verify existing proof

1. Inspect `## Provenance` after a `REVISE` verdict. Require a verified `**Review correction:**` entry for each Critical
   and Important finding, matching fixes in the current tasks, and clean final coverage (with any waived items listed
   under `waived:`). Missing, partial, stale, or inconsistent proof holds work for Decompose to recover and recheck.
2. Verify against the active `plan.md` before offering approval and on resume.
3. After the user approves a reconciliation at Gate, retain closure only if the findings, fixes, and coverage still hold
   against the reconciled plan and sources. Recheck them and update `**Review correction:**` / `**Coverage:**` if
   anything changed; if a blocker reopens, return to Decompose.

## Standalone re-run

Recheck coverage without redoing decomposition, creating the plan, or running another challenge.

- Reread the sources and any sibling `divergences.md`. Report open differences separately per
  [When it runs](#when-it-runs).
- Update `**Coverage:**` directly in `plan.md` (since `plan.md` retains its first-approval snapshot across edits,
  updating `**Coverage:**` never invalidates an existing plan approval) and stage under `committed` storage per
  [save-and-stage.md](save-and-stage.md).
- Recheck [review corrections](#review-corrections) if the latest `**Plan review:**` is `REVISE` (a coverage pass alone
  cannot clear a review hold).
- Report blocking items and offer a fix or waiver, recording authorized waivers in `**Coverage:**` (`waived:`) and chat.
  Apply [re-entry](step-procedures.md#step-0-preflight-edge-cases) before continuing.
