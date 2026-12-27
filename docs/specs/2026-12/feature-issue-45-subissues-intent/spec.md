---
derived-from: [intent.md]
---

# Spec: Reliable flow evidence across reviews and worktrees

- **Change:** Flow reports use exact evidence, measure actual review events, and verify each confirmed order.
- **Why now:** A delayed write can distort review time and a changed order can acquire the user's confirmation.
- **Out of scope:** Durable commit-history checkpoints remain with #13.
- **Ask:** Approve this elevated spec separately so Decompose can plan the work.
- **Risk:** Older reports may change and callers using the old confirmation form must update before proceeding.

## Problem Statement

The [approved intent](intent.md) joins #3, #4, #9, #14, #15, #16 and #35 under #45. A reviewer must be able to
distinguish a fact from quoted output, a review event from its recording, and a local confirmation from a copied row.
Maintain the existing records and timeout while making these distinctions observable on supported hosts.

## Solution

**At a glance**

- **Behavior:** Separate diagnostics from evidence, time reviews at their boundaries and stop dependent work on failed recording.
- **Interfaces:** Add review evidence `returned=`, an order preview in status and an order-only `--expect-entry` guard.
- **Files and modules:** Go flow readers, writers and tests, skill logging guidance, shell conformance and Codex fixtures share the contract.
- **Unchanged:** Preserve the TSV columns, local ledger format, plan approval hash and existing historical records.

### Evidence and membership (#3, #35)

In `hooks/go/internal/flow/evidence.go`, classify the cell by event and target before reading whitespace-delimited
tokens. Split at the first equals sign and match the whole case-sensitive key. Keep values intact, including embedded
equals signs. Parse complete values under the event's documented grammar. Keep whole-cell approval forms
`text=` and legacy `blob=`, entry hashes, multi-value verification fields and free-form notes in their own grammars.

Apply this to status review kind, dispatch, return and blocked seconds, run branch and mode, and commit and patch
lookups in status, trail and audit. Preserve first matching metric, last branch/mode/commit/patch lookup, any
nonempty presence tests and all-value membership checks where those forms permit repetition. Invalid rows retain
existing validation diagnostics and cannot become valid by extracting a substring. Missing keys stay absent.
When an otherwise consequential substring is ignored, identify the row, field and reason on stderr once per field,
without echoing the value or changing exit status for the notice. Apply the same interpretation to old records on
read. Explain this compatibility change in the flow reference. Never rewrite a row to repair its meaning.

For small fixes in the shared unassigned trail, keep the latest matching skip boundary. An explicit other branch
excludes even a matching commit. For unquoted verification, accept the current branch or an independently matching
commit, integrated commit, head or patch ID under the existing unique-prefix and range rules. Invalid unquoted rows
retain only the existing branch or commit tests. Preserve review, enter, and attested commit rules.

A red verification cell beginning with `no-commit`, even malformed, quotes the failure. Ignore the entire cell for
both inclusion and exclusion. No independent identifier exists on such a row today. Leave it unattributed, report
that reason in small-fix audit, and retain separate format diagnostics. A quoted foreign branch cannot disqualify
another independently linked record. A quoted commit cannot establish coverage or suppress missing-evidence findings.

For every fix or red-fix verification row after the active skip, small-fix audit writes one informational line to
stderr with the trail row number, included or excluded, and the decisive reason. Report quoted output first, then
foreign branch, matching branch, matching identifier (name its key), or no independent match, in that precedence.
Do not repeat evidence values. Keep coverage findings and exit codes independent of these membership notices.

### Reviews and write outcomes (#9)

Each caller captures UTC dispatch immediately before submitting a review and UTC return when that result becomes
available, independently per review. Save both with the result through delayed logging and retry. Add exactly one
`returned=` in the same UTC format as `dispatched=` to new review calls, including failed reviews. Keep row time as
write time. Require both on new writes, reject reversed or invalid pairs before append, allow equal times. Historical
readers accept the previous valid form with no return and label its write-time fallback in diagnostics. A present
invalid return never falls back. Omit invalid intervals from latency with a diagnostic. Preserve other valid metrics.

In `status --metrics`, sum return minus dispatch per review in seconds, including overlap in each interval. Continue
summing caller-reported blocked seconds separately. A pair spanning seconds 0–10 and 4–12 contributes 18 seconds
even if both rows are written at second 30. Update usage, the shared reference, spec, decompose and execute review
instructions, examples and every other live producer together.

Across the five phases, check the native exit status immediately. On refusal show the phase, target and actionable
helper error. Stop work that relies on that row, including staging it as completed, handing off or dispatching a
dependent task. Correct the cause and verify the record before resuming. If the result is uncertain, inspect state
and local confirmation first. Preserve a completed review rather than dispatching it again.

Distinguish a pre-write refusal from partial persistence. If a required local receipt cannot be written after state
append, return nonzero with a distinct partial-write diagnostic naming the missing receipt, including a required
plan-source receipt. Leave the existing row intact. A copied or unconfirmed row grants no new authority. Inspect
status and the relevant audit before retry. Restore access to the common directory and repeat only the affected
recording under its normal guard and evidence requirements. Obtain fresh confirmation if the original reviewed
identity or consent cannot be established. Never hand-edit the ledger or infer consent from a missing receipt.

### Standing orders (#16)

Plan text hashing omits standing orders. Use the existing numbered entry and canonical entry hash from `entries.go`.
Add `agx flow status --orders` to display each number, its `entry=<hash>` and full canonical text from one plan
snapshot, in order, with continuations visibly indented. An empty section yields no entries. An unreadable or missing
plan fails explicitly. Ordinary status remains concise. Show the complete relevant entries to the user and retain
their number and digest before asking. Never refresh a digest silently after consent.

For `flow log <phase> order <n> ok <why> auto <next>`, require `--expect-entry <hash>`. Reject missing, repeated,
malformed or mismatched expectations, unavailable entries and use on another event as invalid input (exit 2).
Read and compare the numbered entry once and use that same entry for the stored hash. On mismatch, write neither
row nor receipt, identify the number and direct the caller to preview again and confirm the changed text. Keep
`--expect-blob` for artifact approval and `--entry` for divergence. Preserve the existing order row and local receipt
shape and recognition of earlier attested identical content. Brief orders remain covered by brief approval.

Decompose uses the preview for the plan offer. Execute uses it at intake and for additions mid-run. Record only
confirmed entries. Check the live list against the presented list and local status before relying on it. A changed
or newly added entry needs confirmation before dependent work. If an entry moves before logging, refresh the
presentation and obtain confirmation at its new position. Keep already recorded unchanged entries. A later edit
cannot transfer a receipt to different text, even if it occurred after the guarded read. No batch rollback.

### Ledger and Windows performance (#4, #14)

Keep the shared common-directory append strategy unless a reproduced failure identifies a cause. Exercise separate
native processes with distinct branch worktrees of one clone, separate state files and a shared start barrier.
Require overlapping writer lifetimes and verify the shared directory identity, successful exits, complete parseable
rows and the exact expected multiset of receipts after both exit. Do not assert ordering. Diagnose missing records
by comparing the worktree's common directory, state row, target, hash, local receipt and write diagnostics. Document
the recovery rule above. Capture the host, revision and loss pattern before considering a writer change.

On Windows compare uncached, isolated flow tests with the flow package in the full hooks suite at one baseline SHA.
Record package and test elapsed times, toolchain, runner, parallelism and job identifiers. Select the measured
bottleneck, reduce its cost and repeat under comparable conditions. Preserve assertions, real process and worktree
coverage and the existing timeout. Qualify with two representative uncached full-suite Windows jobs at the same
candidate SHA, each with flow package time strictly below 300 seconds. Keep failures and reruns visible.

### Logging examples (#15)

In the shared flow reference and intent, spec, decompose, execute and gate examples, keep command structure fixed.
Pass branch and decision text through already populated data variables as distinct arguments. Use quoted expansions
in Bash and native argument arrays in PowerShell. Do not interpolate user data into shell source or re-evaluate it.
Audit `skill-shell-data` in the skills conformance domain against live examples and existing reviewed exemptions.
Cover missed dynamic templates without exempting an entire skill. Compare supported invocations with documented
Codex pre-tool decisions and preserve the policy. Report a disagreement as a failed check.

## Success Criteria

1. Exact keys alone determine reports. Old documented forms still work, changed interpretations are explained,
   and quoted identifiers affect neither membership nor coverage in either direction. Each candidate verification
   has a diagnostic explaining its inclusion or exclusion, even when all fields are exact and unquoted.
2. Deferred, failed and overlapping reviews use their real intervals. Legacy estimates are identifiable. Invalid
   inputs fail before append and a refused or partially recorded checkpoint cannot advance dependent work.
3. Each new order receipt matches the preview. Changed or missing entries produce actionable refusals with no
   confirmation. Existing valid receipts and brief approvals remain usable.
4. Two or more concurrent writers preserve every expected receipt on Windows and at least one POSIX host.
5. The pinned baseline identifies the bottleneck and two qualifying Windows jobs meet the unchanged budget above.
6. Both shells deliver literal values in all five phases. Unsafe templates fail conformance and supported examples
   receive the documented Codex decision.

## Verification

Run a disposable two-worktree flow through preview, confirmation, overlapping reviews, deferred logging, status
with metrics and audit. Change one order between display and recording, then correct it through fresh confirmation.
Expect no receipt for the refused change, no premature handoff, complete independent receipts and 18 seconds for
the example pair. Separately, on an unbound branch with an active small-fix skip, confirm that `flow where` exits 5.
Run `agx flow audit --base <base-sha>` without a folder. Require inclusion for a matching branch, exclusion for a
foreign branch even with a matching commit, and exclusion for quoted output naming either branch. Check the row
and reason for each decision. Compare state and ledger before and after both reports to prove reads preserve history.

- **1.** Extend Go evidence, status and audit end-to-end fixtures with longer keys, nested values, repeated keys,
  legacy approvals, malformed quotes, same and foreign branches, unique and ambiguous commits and missing coverage.
  Assert stdout, diagnostics, exit codes and unchanged input bytes.
- **2.** Use controlled clocks and the Go log harness for delayed and equal times, invalid and missing returns,
  old rows and retries. Exercise callers with refusal, state failure, ledger failure and plan-source failure.
  Observe the next action and verify recovery with the original event times.
- **3.** Extend entry, log and ledger tests for preview fidelity, all invalid guard forms, reorder, edit, deletion,
  duplicate text, changed entries after writing, absent receipts and briefs. Exercise each of the three skill paths
  with one successful entry followed by a refusal and verify only confirmed work proceeds.
- **4–5.** Retain the process regression alongside ledger tests. Run it on both host families. Attach baseline,
  isolated comparison and two candidate job records with SHA, job link, elapsed times and unchanged test settings.
- **6.** Extend `shell-data.test.ts` with benign positive and negative controls. Run live examples in both shells
  with spaces, quotes, dollar signs and punctuation. Compare captured arguments and Codex decisions with policy.
  Evaluate affected skills against frozen banks and retain observed stop and resume behavior.

## Scope Decisions

- **Written by:** `spec` v3.19.0
- **Spec review:** 2026-12-27, 0 findings, 0 resolved, 0 presented, run 2
- The user chose independent membership evidence and stricter historical reporting without rewriting old rows.
- Preserve the existing row and receipt formats. Reuse canonical entry identity because plan approval excludes orders.
- **Assumed, pending author confirmation:** Use `status --orders` and `--expect-entry`, require `returned=` for new
  reviews, label old estimates, and return nonzero on partial receipt failure. Use two full Windows jobs for qualification.

## Policy Conflicts

n/a: no policy skills declared

## Out of Scope

Durable flow checkpoints for commit history (#13) are excluded by the user.

## Further Notes

Inspection of Go flow status, audit, entries, hash, log and ledger showed write-time latency, quoted membership,
separate entry hashes and best-effort receipt writes. The shared shell rule is `skill-shell-data`. No cross-host
timings, concurrency outcomes or implementation results are claimed by this draft.
