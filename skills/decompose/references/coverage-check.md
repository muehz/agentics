# Coverage check

Step 5 runs this read-only pass whenever `spec.md` or `intent.md` sits beside the plan. It runs after the
proportionality check and its refill, and before the artifact validator and the plan review, so the review sees the plan
the coverage fixes produced. The pass inventories what the source committed to, gives each item a disposition, and
reports orphan tasks and contradictions. It never edits `spec.md` or `intent.md`.

## When it runs

With a `spec.md` sibling, the pass inventories the spec. When `intent.md` is also present, the pass checks the intent's
`## Decisions` for contradiction. With only an `intent.md` sibling, which happens only for an in-flight five-section
intent, the pass inventories the intent alone. The pass does not inventory a legacy `design.md` that the plan read in
place with no spec or intent beside it. The pass records `n/a — legacy design.md, not inventoried` for it. That value
wins over `n/a — no sibling source`. A slicing-only plan (no `### Task` entries) records `n/a — slicing only`. A plan
with no sibling source records `n/a — no sibling source`.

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

With only an intent present:

- Each `## Outcome` item.
- Each user decision in `## Decisions`, excluding the assistant-selected routing entry and the `**Challenge record:**`
  entry. Neither entry is a requirement a task can cover.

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
reason. Record it as one row, with the reason the user gave or `none given` (a decline phrased only as an instruction,
such as `"skip X"`, gives no reason and logs `none given`):

    agx flow log decompose waive coverage ok "<item ids>: <reason, or none given>" none "decompose ask for approval" --folder <work-folder>

If the waiver changes the draft, update `**Coverage:**`, restage and log the waiver. Recheck the corrected plan before
offering the new version. Even "skip X and approve it" cannot approve text the user has yet to see.

A fix or waiver changes only the plan or the recorded waiver, never `spec.md` or `intent.md`.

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

Use this check before offering a corrected draft, on resume and after approved reconciliation. In a work folder read the
latest `review plan` in trail order. Match the proposal, verdict, revision, round and findings to
[Provenance](plan-template.md#provenance). Hold work on missing required review evidence or any mismatch. Never reach
past a newer review. A matching `review plan ok` supersedes earlier failures and needs no correction note for them. Only
if the latest review failed (`REVISE`), retain `review plan failed` and require the proof below. A correction check
never writes a review or approval row. For a session plan retain checks in Provenance and verify the exact session text
on handoff without writing rows.

On resume verify existing proof first. When it holds, continue ordinary preflight without repeating the initial review
or logging another note. Record a result only for a new check.

### Record a correction

1. Recheck every Critical and Important finding against the final tasks. In draft Provenance record each finding,
   location, fix and observable check result. Recheck final coverage against the sources, including required tests, and
   verify each claimed waiver by item. A coverage waiver cannot close a review blocker.
2. Finish Provenance and formatting before taking the plan's `text=` hash from `agx flow status --folder <work-folder>`.
   Verify the saved version still matches the checks. Log the result after its failed review row. Use the actual review
   revision and round. Put the hash only in the reason so the note does not change the plan it names.

       agx flow log decompose note coverage <ok|failed> "rev=<n> round=<k> text=<hash> <checked findings and coverage or remaining gaps>" "plan.md#provenance" "<next>" --folder <work-folder>

    Use `ok` only when every blocker is fixed and verified and no required coverage is missing without a recorded
    waiver. Otherwise use `failed`, identify the gaps and pause. A missing hash or failed write holds the plan.

### Verify existing proof

1. Take the latest `note coverage` after that failed review. Require `ok`, the `plan.md#provenance` pointer, matching
   `rev=`, `round=` and `text=`, and evidence of a successful check for each blocker. Verify the linked fixes and final
   coverage. An earlier success cannot override a later failure. Missing, partial, stale or inconsistent proof holds
   work for Decompose to recover and recheck. Reuse a verified result without another row.
2. Before readiness match the current draft. After readiness match the version that received guarded approval **before**
   comparing any later edits. Use the approved hash and verified provenance. Never substitute a changed working copy for
   missing proof.
3. After the user approves a reconciliation at Gate, retain closure only if the findings, fixes and coverage are
   unchanged. Recheck them and record a fresh result against the reconciled hash, preserving all earlier rows. If
   anything no longer holds, record failure and return to Decompose.

## Standalone re-run

Recheck coverage without redoing decomposition, creating the plan or running another challenge.

- For an unapproved draft, update `**Coverage:**` and stage per [save-and-stage.md](save-and-stage.md). Recheck
  [review corrections](#review-corrections) if required.
- With an existing approval, including stale or unconfirmed, leave the plan untouched. Log `note coverage` with `failed`
  and the blocking IDs for any failure. If the latest review failed, follow [Review corrections](#review-corrections)
  for any new note. A coverage pass alone cannot clear the hold. Otherwise log `ok` with evidence `none` when clear.
  Report blocking items and offer a fix or waiver. Log authorized waivers only in the trail. Apply
  [re-entry](step-procedures.md#step-0-preflight-edge-cases) before continuing.
