---
derived-from: [intent.md]
---

# Spec: trustworthy skill evaluation results

- **Change:** Reviewers can trace a skill result to its cases, observed actions and evaluation conditions.
- **Why now:** Existing stamps and pilot reports leave gaps in the evidence for #193.
- **Out of scope:** This work excludes holdout inspection, unrelated skill changes and score-driven weakening of assertions.
- **Ask:** Approval of this elevated spec lets decompose plan the work.
- **Risk:** Missing evidence can make an unsupported action look successful or a broken fixture look like a skill failure.

## Problem Statement

The [approved intent](intent.md) covers #193 and its 13 descendants. Existing work ranges from closed regressions
to pilot results and approved changes. Issue status cannot establish what still holds. A reviewer needs to separate
skill behavior from grading errors, unavailable tools and changes in the evaluation protocol. Preserve independent
delivery and measurement of grading, input separation, session and workspace changes.

## Solution

**At a glance**

- **Behavior:** Retain valid grades, require observed action evidence and identify exactly which results need a rerun.
- **Interfaces:** Use existing evaluation commands and add a redacted evidence index to PR verification.
- **Files and modules:** Connect development banks, runner evidence, scorecards, cycle records and the skill registry.
- **Unchanged:** Existing stamp and keep checks still apply, and raw runs stay private.

### Criterion coverage and evidence identity (#193, #155)

Use the issue table in the intent as the inventory. Give each distinct acceptance condition its own row in the
verification index, including the four closed issues. A row identifies issue and criterion, source revision,
evidence reference, check performed, observed result and disposition. For a non-case criterion cite the test,
decision or measurement instead of inventing a case. Use **verified** only when the evidence proves the criterion,
**contradicted** for contrary evidence and **missing** for absent, ambiguous or inaccessible proof. Contradiction
takes precedence until resolved. Account for every row before declaring #193 complete. One failed skill assertion
can still verify that the engine correctly recorded a failure.

For case evidence join by bank kind and path, version and input digest, skill, scenario, case, turn and assertion ID.
Include configuration, lane, run and attempt identity. Link each row to the served-turn digest and receipt status,
the applicable prerequisite, the check and its outcome, and the result classification. Share repeated metadata by
explicit reference within the index. A reused ID in a different bank or attempt never satisfies the join. Missing,
conflicting or duplicate identities leave a gap. Retain original run records privately. A local path alone proves
nothing. After expiry, reuse only when the retained index independently proves every required check. A digest
identifies bytes but cannot by itself prove delivery or execution.

### From request to grade (#156, #157, #158, #163, #164, #173, #206)

1. Inventory every development case against its declared assertion set. Serve only explicit subject inputs and
   declared artifacts. Retire inference from mixed grading prose. Before any provider call, reject missing named
   inputs and conflicting bytes at a shared destination. Accept identical duplicates, including forge happy on
   Windows. Author review compares rendered turns with the prior version and checks for disclosures, omitted
   variants and late facts. For blind migration require an authorized aggregate equivalence and validation report
   without content disclosure. Missing proof stays open. Never read or modify holdouts in this workflow.
2. Start a fresh subject session per independent case and resume only that case for later turns. Exclude grading
   keys, categories, scenario titles, assertion IDs and evaluator instructions. Preserve the complete conversation
   and grade one case per call. Separate staged text from confirmed delivery. A null reader receipt proves staging
   only. A mismatched receipt stops grading for that lane. Missing proof for a required turn leaves a gap.
3. Supply repository facts before a conversational response needs them. Starting with zealot, gate and execute,
   check all development banks for assumed shell access. Cover the three initial #157 banks and the remaining 23
   under #173. Record exceptions by case and reason. A visible request the subject ignores is a failure when
   delivery and prerequisites are established.
4. Preserve the raw grader result and advisory feedback. Check a disclosure quote against the exact served text of
   the cited case and turn. Accept a matching disclosing passage as invalidating the affected assertion. Record a
   nonmatch or absent quote as rejected or uncheckable, with the reason, without invalidating on that claim alone.
   Check missing-prerequisite claims against the turn sequence and fixture evidence. A confirmed missing prerequisite
   invalidates that assertion. A without-skill pass triggers scrutiny for disclosure or weak discrimination and
   cannot establish a leak by itself.
5. Retain pass/fail for every independently supported sibling across groups. Exclude confirmed invalid assertions
   from both pass and fail counts, report their IDs and reasons, and block a passing stamp and keep decision.
   An empty valid set has no score. An incomplete or malformed card, missing required read or unresolved evidence
   gap cannot supply a complete result. Preserve good evidence for diagnosis without splicing partial cycles.
   Align the evaluation reference with this distinction between advisory feedback and confirmed invalidity.

### Action evidence (#159, #206)

Classify each assertion by what it tests. Advice and interviews stay conversational. A claim about running a
command, editing a file or committing requires a graded disposable workspace case linked to the original assertion.
Retain the same behavioral obligation through conversion. A smoke check alone cannot replace it. For mixed cases
keep the conversation together and evaluate the action and prose separately. Count each obligation once.

Move the entire action-dependent case, including all turns and dependent prose checks, into one graded workspace
heading. Preserve assertion IDs and record the old-to-new bank mapping. Remove the migrated case from the
canonical scoring inventory in the same approved conversion. Only independent conversational cases remain in
the canonical cycle. Never award canonical points for proposing a migrated action. Require the union of the two
inventories to cover every original obligation exactly once. If a required canonical scenario would become empty,
hold the conversion until an independently meaningful conversational case is approved for that scenario. Report
the unresolved action gap in the meantime. Refresh the canonical cycle after conversion and mark earlier scores
with different inventories incomparable. A companion failure remains visible as a skill failure even if the
canonical score passes. Require both sets to pass before claiming overall success.

Use observed command outcomes, before/after file state and Git changes as applicable. Machine-decidable checks
control those verdicts even when prose disagrees. Evidence of a wrong or omitted action with complete observation
is a failure. Unsupported execution, absent capture or an unverified environment leaves an explicit gap.
Keep independent cases and controls in fresh workspaces and clean up on completion or interruption. Preserve
existing provider restrictions. Never substitute a read-only success for an unavailable action check.

Review the nine-case diagnose pilot against #159 for valid-grade yield, with/without-skill separation, repeat
agreement, time and tokens. Report denominators, model and host limits and any unmatched comparison. Carry forward
only checks the evidence supports. Compare like cases under the same conditions before claiming a score change.
For #158 retain the reply-ending probes, session continuity, cost and wall-clock comparison and cutover evidence.
Pre-cutover results remain historical.

### Comparable results (#155, #158, #193)

Use the 26 entries in `.github/evals/skills.yaml` at `378ac9be` as the scope inventory. For each skill evaluate
the target revision's inputs. Use the documented Claude Haiku 5.5 subject and Sonnet 5.6 grader as the common
pair (assumed, pending author confirmation). Use a full four-scenario cycle with without-skill controls
(`--baseline none`) for this inventory. A snapshot comparison for a keep decision remains separate. Include
all linked graded action obligations and corresponding controls as companion evidence, separate from canonical
scores. A valid canonical result alone cannot fill a missing action obligation.

Compare actual provider and model identities, grading method, rendered instructions, session and grading isolation,
rubric, control configuration, tool availability and execution mode with the target protocol. Compare skill digest,
bank and subject inputs, fixtures, checks and relevant runtime versions with the target for that case. Require
recorded post-cutover provenance. For different commits or hosts require matching relevant content identities
and recorded equivalent capabilities and isolation checks. Record the basis and both revisions or environments.
Unknown or conflicting values fail reuse. A stamp or repository revision alone is insufficient.

Select the latest complete matching attempt by recorded completion time for each required unit. At finalization
the runner must emit a terminal result identity containing its UTC completion timestamp, unique attempt ID and
digest of the finalized result inventory. Include that public identity alongside the terminal outcome for every
attempt in the index. For a workspace pair use the later of its two terminal times and retain both identities.
For older runs accept an equivalent recorded terminal event bound to the same attempt and finalized inventory.
Never infer completion from a start time, file timestamp or stamp date. Missing terminal evidence leaves a gap.
Retain failed and
superseded attempts. Resolve conflicting ties as gaps. Rerun a whole canonical cycle for a canonical gap and the
affected independent workspace case with its control for a workspace gap. Never combine partial cycles or choose
by score. Report verified results, genuine failures within them and gaps separately. Complete coverage requires
26 valid skill results and no unresolved required evidence. Neither this index nor an expired run authorizes a new
stamp without the original complete cycle required by `metadata/stamp.ts` under `.github/tools/src/evals/`.

### Evidence boundaries and change attribution

Only the runner can write authoritative observations outside the subject's writable area. Bind them to the
attempt and keep keys and grader materials out of subject access. Refuse action grading without isolation.
Send grading material only to an authorized grader. Restrict the public index to reviewed public identifiers,
digests, results, counts and reason codes. Express checks, measurements and equivalence evidence through those
fields. Omit free text, raw output, private identifiers and local paths. Withhold unsafe entries and count the
resulting gap. Corrections receive a fresh identity linked to the superseded record. Preserve the original privately
under existing retention rules and suspend dependent conclusions until rechecked.

For #165, #185 and #203 map each disputed row to the recorded bank, skill or no-change decision, reason,
required maintainer approval and corresponding change or evidence. Include TR-A1d and HC-A4b. An absent decision
requires maintainer resolution. Never infer approval from a merge or an improved score. Keep skill authors blind
to their banks and bank changes separate from skill changes. Pair each changed bank with its subject file and
version bump in the same commit. Report changed scenarios and their runs. Preserve separate measurements across
independent changes. For #168 require verified merge ancestry for stacked and single-PR history checks.

## Success Criteria

1. The index covers #193 and all 13 descendants, including closed regressions and every disputed row. Each missing
   approval, contradictory result or unverified criterion prevents a complete claim.
2. Rendered cases contain only subject material and timely inputs. Missing files or conflicting artifacts stop
   before provider use. Identical forge artifacts stage successfully. Blind migration has independent evidence.
3. Independent cases share no context. Later turns resume correctly. The #158 pilot record includes DOCS-ADV4b,
   EX-H12b and RV-E12b, grader-directed endings, timing, cost and the comparability boundary.
4. A confirmed invalid assertion receives neither pass nor fail and cannot support passing or keep. Valid siblings
   survive. Rejected leak claims are visible. Unavailable prerequisites and actual subject omissions remain distinct.
5. Every development action obligation has observed, independently attributable evidence or an explicit gap.
   Deterministic outcomes prevail. The #159 pilot and controls support the claimed scope of each comparison.
6. Only complete equivalent results count toward 26. Changing a relevant input, omitting controls, crossing the
   cutover or losing required evidence prevents reuse. A genuine failing skill remains counted.
7. No unsafe public field, subject-authored observation or superseded conclusion can establish coverage.
   Corrections preserve lineage. Unsupported isolation refuses action grading.
8. Bank changes have paired files, version and scenario evidence. Valid stacked and single-PR history passes,
   invalid history and unverifiable bases fail, and unmeasured combined changes receive no causal attribution.

## Verification

**End to end.** From the target checkout run `npm ci --ignore-scripts`, `npm run plugin:validate` and
`node .github/tools/src/evals/cli/main.ts check` before paid evaluation. Reconcile the inventory with retained
proof. For each canonical gap run a fresh controlled cycle using the pattern
`node .github/tools/src/evals/cli/main.ts cycle --skill forge --baseline none --claude claude-haiku-5-5`
with the applicable skill and verified grader. Inspect the actual lane and aggregate the resulting run.
On supported hosts run each linked graded heading with the existing `workspace` command and repeat with
`--without-skill` in a separate output directory, following the container example in
[the engine guide](../../../../.github/tools/src/evals/docs/ENGINE.md). Check both scorecards and the runner
observations. Reconcile the redacted PR
index against the independent obligations and issue criteria. Expect either 26 complete results and all criteria
verified or an itemized shortfall. Remove one required observation in a disposable copy and confirm that the
corresponding action and skill lose coverage while unrelated grades survive. Do not publish or stamp as part of
this check.

Use observable outputs at these seams, with existing examples under `.github/tools/src/evals/`:

- **Inputs and sessions (2–3).** Compare rendered packets, receipts, provider call counts and session continuity
  against declared turns using the pattern in `run/grading-evidence.test.ts`. Include missing, late, duplicated
  and conflicting files, grader framing and a later turn from the wrong session. Check the blind report separately.
- **Grading (4).** Exercise matching, absent and wrong-turn quotes, an invalid sibling, all-invalid input,
  missing reads and malformed cards. Check retained grades, reasons, totals and refusal of passing and keep.
  Compare the grader contract in `run/grading-evidence.ts` with the resulting cards and the evaluation reference.
- **Workspaces (5, 7).** Using `workspace/stage-capture-checks.test.ts` and `workspace/integration.test.ts` as
  prior art, compare prose with actual file, command and commit outcomes. Include wrong attempt, absent capture,
  unsupported isolation, subject-authored evidence, cleanup on interruption and the pilot measurement record.
  Trace a mixed and an action-only conversion through both inventories. Reject dropped or duplicated obligations,
  a newly empty canonical scenario and any overall pass after a failed companion check.
- **Reuse and reporting (1, 6–8).** Extend the cases represented in `metadata/stamp.test.ts` and compare
  `digest/digest.ts` inputs with the recorded protocol. Exercise stale and equivalent revisions, missing controls,
  partial attempts, reused IDs, missing terminal identities, reversed start and finish order, conflicting ties,
  genuine failure, expired raw evidence, unsafe fields and linked
  corrections. Check disputed rows and bank diffs against approvals and run evidence. Replay the #168 chained
  merge and single-PR cases with valid, invalid and unverifiable bases. Negative cases must detect removal of
  the corresponding guard.

## Scope Decisions

- **Written by:** `spec` v3.19.0
- **Spec review:** 2026-12-27, 0 findings, 0 resolved, 0 presented, run 2
- The approved intent settles selective reuse, all development banks and observed actions. This extends the
  earlier fidelity effort without changing its approved eleven-bank boundary or reopening closed decisions.
- The user chose a durable redacted PR index with private runs and a common protocol and model pair with
  demonstrable equivalence. No new public CLI or stamp format is assumed.
- Threat-model mitigation (accepted 2026-12-27): limit public evidence to reviewed fields and withhold unsafe entries (composed envelope TM-01).
- Threat-model mitigation (accepted 2026-12-27): isolate runner-owned, attempt-bound action capture and refuse unsupported grading (TM-02).
- Threat-model mitigation (accepted 2026-12-27): link corrections, preserve originals privately and recheck dependent conclusions (TM-03).

**Challenge record:**

1. Target: `spec.md`, evidence retention, comparable results and boundaries for public and private data.
2. Execution: 2026-12-27, two rounds asked and answered, Q1–Q3 and Q4–Q6.
3. Resolutions: the user selected the index (Q1), proven protocol equivalence (Q2), composed review (Q3)
   and all three safeguards above (Q4–Q6).
4. Remaining questions: none.
5. Concerns weighed and set aside: requiring indefinite raw retention (resolved-by-answer Q1) and rejecting
   equivalent hosts solely by identity (resolved-by-answer Q2) would discard independently sufficient evidence.

## Policy Conflicts

n/a: no policy skills declared

## Out of Scope

The intent excludes holdout inspection or edits, unrelated skill changes and weakening assertions for scores.
The index grants no permission to publish private data, change skill behavior, stamp results or merge changes.

## Further Notes

- Lookup at `378ac9be`: the registry contains 25 passing entries and one not-run entry. This is a snapshot of
  recorded statuses. No cycle was executed or qualified during drafting.
- The [evaluation reference](../../../../.github/evals/REFERENCE.md) describes withholding grades on feedback.
  The live grader instructions treat feedback as advisory. This spec distinguishes the report from its verification.
- The [evaluation guide](../../../../.github/evals/README.md) and `cycle/config.ts` supply the proposed model
  pair. The actual lane must be verified. No performance or pass-rate target is inferred from the pilot.

## Divergences

- **2026-12-28, execute wave 12, spec.md delivery** — Non-Claude lanes lacking confirmed delivery receipts may complete ordinary cycle, baseline and dispatch scoring when staging, bindings and digests match, per the user-authorized `run rule` divergence. Claude retains strict confirmed delivery receipts, and `evals stamp` passing, `evals decide` keep and campaign coverage continue refusing unconfirmed lanes. Reconciled: 2026-12-28.
