---
derived-from: [spec.md]
---

# Plan: Reliable flow evidence across worktrees and reviews

**Goal:** Flow reports distinguish actual review events, independent branch evidence and locally confirmed orders across
concurrent worktrees.

**Why now:** A delayed or partial write can lead a caller to act on misleading evidence.

**Biggest risk:** A changed order acquires authority, which the preview mutation and receipt checks must catch.

**Size:** 6 slices with 15 tasks (15 outcome, 0 support) in 14 parallel groups, with the skeleton from task-1 and task-3
through task-15.

**Outcome proof:** Run `npm run plugin:validate && go test -C hooks/go -count=1 -json ./...` in PowerShell 7 on the
integrated Windows checkout with Bash and PowerShell available. Require passing native handoff, attribution, receipt and
Codex tests and passing live skill conformance fixtures. Retain the JSON stream with each job. Reject a nonzero exit,
missing event, skip or failure. Require explicit test pass events for TestExactFlowReports, TestSmallFixAttribution,
TestLedgerWorktrees, TestReviewIntervals, TestPartialReceipt, TestOrderPreview, TestOrderGuard, TestFlowHandoff,
TestCodexFlowLogging, TestMeasuredFlowCost in their packages, plus a passing flow package event. Require the new Node
fixtures in the tools run. The handoff must report 18 seconds, refuse the changed order and preserve both writers'
receipts. Require two candidate jobs with flow package elapsed time below 300 seconds each and a measured reduction
against the paired baseline.

**Skeleton path:** task-1 → task-2 alongside task-3, then task-4 → task-5 → task-6 → task-7 → task-8 → task-9 → task-10
→ task-11 → task-12 → task-13 → task-14 → task-15. The first usable report ships in S1. The Windows time bound applies
to the combined proof.

**Dispatch surface:** Codex on Windows with native Go, Git, PowerShell and Git Bash, plus native POSIX CI.

**Scope:**

- **In scope:** #45 with #3, #4, #9, #14, #15, #16 and #35.
- **Out of scope:** #13 and durable commit-history checkpoints.
- **Non-negotiables:** Preserve historical bytes, documented forms, test assertions and timeout. Diagnose observed loss
  before writer changes.

## Task index

| ID      | Slice | Task                                | Role    | Tier     | Target model  | Effort | Dependencies    | Parallel group |
| ------- | ----- | ----------------------------------- | ------- | -------- | ------------- | ------ | --------------- | -------------- |
| task-1  | S1    | Read exact report fields            | outcome | Deep     | gpt-6.3-astra | high   | none            | A              |
| task-2  | S1    | Explain small-fix attribution       | outcome | Deep     | gpt-6.3-astra | high   | task-1          | B              |
| task-3  | S2    | Race independent ledger writers     | outcome | Deep     | gpt-6.3-astra | high   | none            | A              |
| task-4  | S3    | Measure actual review intervals     | outcome | Deep     | gpt-6.3-astra | high   | task-2, task-3  | C              |
| task-5  | S3    | Surface partial receipt failures    | outcome | Deep     | gpt-6.3-astra | high   | task-4, task-3  | D              |
| task-6  | S3    | Capture events at review boundaries | outcome | Standard | gpt-6.3-astra | medium | task-5          | E              |
| task-7  | S3    | Stop callers on failed recording    | outcome | Deep     | gpt-6.3-astra | high   | task-6          | F              |
| task-8  | S4    | Preview canonical standing orders   | outcome | Deep     | gpt-6.3-astra | high   | task-7          | G              |
| task-9  | S4    | Guard order recording               | outcome | Deep     | gpt-6.3-astra | high   | task-8          | H              |
| task-10 | S4    | Carry consent across handoffs       | outcome | Standard | gpt-6.3-astra | medium | task-9          | I              |
| task-11 | S4    | Prove the combined handoff          | outcome | Standard | gpt-6.3-astra | medium | task-10, task-3 | J              |
| task-12 | S5    | Check shell data templates          | outcome | Deep     | gpt-6.3-astra | high   | task-11         | K              |
| task-13 | S5    | Exercise all five logging paths     | outcome | Standard | gpt-6.3-astra | medium | task-12         | L              |
| task-14 | S5    | Verify Codex decisions              | outcome | Standard | gpt-6.3-astra | medium | task-13         | M              |
| task-15 | S6    | Reduce measured Windows test cost   | outcome | Deep     | gpt-6.3-astra | high   | task-14         | N              |

## Provenance

- **Challenged:** yes 2026-12-27
- **Result:** pass
- **Coverage:** 6 items, 0 uncovered, 0 partial, 0 orphan tasks, 0 contradictions; blocking: none; waived: none

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v4.28.2
- **Validated:** 2026-12-27 — rows 1-10 all run
- **Plan review:** REVISE — 2 critical, 2 important, 1 minor, 1 informational, rev 1, run 1
- **Review scope:** All six slices and their delivery dependencies against the approved spec.
- **Proportionality:** sliced — skeleton task-1→task-15 with task-3 alongside task-1, 14 tasks before completion (0
  support), 15 outcome / 0 support tasks, signals fired: none.
- **Review correction:** Critical, S1/S3/S4 omitted native manifests. Tasks 2, 5 and 9 now own rebuild and verification.
  Checked all three paths and Make targets against CONTRIBUTING.md.
- **Review correction:** Critical, verification left stale skill claims. Checked each skill edit task against the record
  checkpoint and the five passing entries in skills.yaml.
- **Review correction:** Important, missing live producers. Matched step-procedures.md to task-6, run-template.md to
  task-10 and propose-and-execute.md to task-13 against the actual examples.
- **Review correction:** Important, hidden successful test names. The proof now retains uncached JSON and requires
  explicit pass events. Matched each name to its task.
- **Review correction:** Replaced the generic documentation row with a path inventory. Counted Windows qualification as
  an outcome because the proof now requires both timed jobs.
- **Source:** The 2026-12-27 spec challenge recorded scan=clear. Both approved sources are current.

</details>

## Plan challenge

**Challenge record:**

1. Reviewed plan.md for delivery, dependencies, verification, scope and cost.
2. 2026-12-27, 0 rounds asked.
3. The six success criteria require distinct report, concurrency, timing, consent, shell and performance checks. The
   approved spec supplies both audit modes. Shared callers serialize changes after the two independent lanes. The real
   CLI tests exercise the proof and pinned native measurements decide optimization.
4. None.
5. A bound plan hides small-fix selection, so test it separately. Retain a shared append file unless loss is reproduced.
   Avoid a second parser or new checkpoint store.

## Approaches considered

**Architecture:** Follow the spec's Solution sections. Boundary discipline keeps parsing in the Go reader and argument
validation at the CLI. Pure membership and interval calculations consume classified fields without reinterpreting raw
text. Keep ledger internals private.

**Tech Stack:** Go flow and hook packages, Node test runner, TypeScript conformance, Git worktrees, Bash and PowerShell.

**Existing tools checked:** Extend evidence.go tokens, entries.go canonical hashes and log.go validation. A plan digest
omits orders and a write timestamp cannot reconstruct dispatch latency. Use the existing process harness and local
ledger instead of adding a manager or store. Reuse skill-shell-data for templates and native hook envelopes for policy.

## Dependency Graph

S1 and S2 are independent. Join before S3 changes the shared flow package and recovery guidance. S4 uses S3 refusal
handling. S5 tests the resulting caller forms. S6 measures the combined suite. Follow the index edges. A failed task
holds all descendants, leaving unrelated work available. Each slice is a review and delivery checkpoint, with caller and
CLI changes released together inside it.

## Parallel Groups

| Group | Tasks          | Isolation or prerequisite                                                       |
| ----- | -------------- | ------------------------------------------------------------------------------- |
| A     | task-1, task-3 | Separate checkouts and disposable clones, disjoint edits and separate test runs |
| B     | task-2         | After task-1                                                                    |
| C     | task-4         | After task-2, task-3                                                            |
| D     | task-5         | After task-4, task-3                                                            |
| E     | task-6         | After task-5                                                                    |
| F     | task-7         | After task-6                                                                    |
| G     | task-8         | After task-7                                                                    |
| H     | task-9         | After task-8                                                                    |
| I     | task-10        | After task-9                                                                    |
| J     | task-11        | After task-10, task-3                                                           |
| K     | task-12        | After task-11                                                                   |
| L     | task-13        | After task-12                                                                   |
| M     | task-14        | After task-13                                                                   |
| N     | task-15        | After task-14                                                                   |

## Risk Notes

| Risk                     | Impact | Recovery                                                                                                           |
| ------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------ |
| Wrong membership         | High   | Compare branch reasons and historical files, revert reader edits if attribution changes outside the contract.      |
| Lost or partial receipt  | High   | Stop dependents, preserve state, inspect common directory and attestations and retry only with verified authority. |
| Stale order              | High   | Re-present current entries and reconfirm only affected pending work.                                               |
| Missing review endpoint  | High   | Preserve event times at dispatch and return. Do not fabricate a timestamp or rerun a finished review.              |
| Unsafe argument handling | High   | Withdraw affected examples and rerun benign controls on both shells.                                               |
| Windows variance         | Medium | Keep failed samples, match runner settings and repeat both jobs without weakening checks.                          |

## Divergences

- **2026-12-27, execute wave 2, task-2 files** — Commit `6ab33fb7` also updates
  `hooks/go/internal/flow/perf_regression_test.go`. Reason: the shared audit helper now requires this caller to
  specify its exact decision line. The Git cost assertion is unchanged. Reconciled: 2026-12-27.
- **2026-12-28, execute wave 4, task-5 files** — Commit `43b63e12` also updates
  `hooks/go/internal/flow/contract_table_test.go`. Three existing cases expected silent success after a missing
  receipt. The revised packet preserves their state and ledger checks and requires an explicit partial-write error.
- **2026-12-28, execute wave 4, task-5 files** — Commit `645bf376` updates
  `hooks/go/internal/flow/approval_model_test.go` from #343 to distinguish partial writes from guard refusals.
  The replay still checks the same state, ledger and readiness outcomes.
- **2026-12-28, execute wave 3, task-4 files** — Commit `97e8a2ff` updates
  `hooks/SHA256SUMS` to match the corrected historical review reader.
- **2026-12-28, execute wave 5, task-6 files** — Commit `a8e57d92` updates
  `skills/execute/references/wave-execution.md` to include the missing return time in prose.
- **2026-12-28, execute wave 6, task-7 files** — Commit `b8d148fa` updates
  `skills/execute/references/run-template.md` so failed writes stop dependent shell actions.
- **2026-12-28, execute wave 6, task-7 files** — Commit `2823c3f9` updates
  `skills/execute/references/aggregate-wave-review.md` to stop verification on review or waiver failure.
- **2026-12-28, execute wave 9, task-10 files** — Commit `2cb3255f` also updates `skills/execute/SKILL.md`,
  `skills/execute/references/when-to-pause.md` and `skills/execute/references/flow-approval-and-audit.md`.
  The mid-run rule and linked order contract must require confirmation of the preview before dependent work.
- **2026-12-28, execute wave 11, task-12 files** — Commit `04b1167b` corrects 27 examples alongside the rule because
  the existing conformance test checks the entire skills tree. It includes the affected task-13 templates in
  intent, spec, decompose, execute and gate plus `skills/intent/references/brief.md`,
  `skills/decompose/references/approval.md` and `skills/decompose/references/coverage-check.md`.
- **2026-12-28, execute wave 13, task-14 files** — Commit `eff3f8f4` documents the observed Windows Codex refusal in
  `skills/execute/references/flow-commands.md` so readers know the limits of the PowerShell examples.
- **2026-12-28, execute wave 11, task-12 files** — Commit `0ff07e41` also updates
  `skills/spec/references/draft.md`. The inline scan waiver was one of four decision templates identified at Gate.
- **2026-12-29, execute wave 14, task-15 files** — Commit `a29dd217` updates
  `hooks/go/internal/flow/status_test.go` in place of `hooks/go/internal/flow/harness_test.go`. Profiling found
  43 Git launches per boundary history in `boundRepo`. Batching the revisions after approval keeps the shared
  fixture and other tests unchanged. The remapped packet passed review before implementation.
- **2026-12-29, execute wave 14, task-15 files** — Commit `5c79fb0c` also updates
  `hooks/go/internal/flow/flow_handoff_test.go` and uses `hooks/go/internal/flow/harness_test.go` for the
  requested task-11 review correction. The handoff test now controls the clock during order recording so a
  second boundary cannot cause a spurious receipt mismatch. Reconciled: 2026-12-29.

## Documentation impact

| Doc                                                    | Affected by                      | Change needed                                                                                                                    |
| ------------------------------------------------------ | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| skills/execute/references/flow-approval-and-audit.md   | task-2, task-5                   | Explain small-fix attribution, Surface partial receipt failures                                                                  |
| skills/decompose/references/step-procedures.md         | task-6, task-10                  | Capture events at review boundaries, Carry consent across handoffs                                                               |
| skills/spec/references/draft-writing.md                | task-6, task-13                  | Capture events at review boundaries, Exercise all five logging paths                                                             |
| skills/decompose/references/save-and-stage.md          | task-6, task-10, task-13         | Capture events at review boundaries, Carry consent across handoffs, Exercise all five logging paths                              |
| skills/decompose/references/worked-examples.md         | task-6                           | Capture events at review boundaries                                                                                              |
| skills/execute/references/aggregate-wave-review.md     | task-6                           | Capture events at review boundaries                                                                                              |
| skills/execute/references/controller-example.md        | task-6                           | Capture events at review boundaries                                                                                              |
| skills/execute/references/run-template.md              | task-6, task-10, task-13         | Capture events at review boundaries, Carry consent across handoffs, Exercise all five logging paths                              |
| skills/execute/references/plan-divergence-and-trail.md | task-6, task-10                  | Capture events at review boundaries, Carry consent across handoffs                                                               |
| skills/execute/references/fix-entry.md                 | task-6                           | Capture events at review boundaries                                                                                              |
| skills/execute/references/flow-evidence.md             | task-6, task-10                  | Capture events at review boundaries, Carry consent across handoffs                                                               |
| skills/execute/references/flow-commands.md             | task-6, task-7, task-10, task-12 | Capture events at review boundaries, Stop callers on failed recording, Carry consent across handoffs, Check shell data templates |
| skills/intent/SKILL.md                                 | task-7, task-13                  | Stop callers on failed recording, Exercise all five logging paths                                                                |
| skills/spec/SKILL.md                                   | task-7, task-13                  | Stop callers on failed recording, Exercise all five logging paths                                                                |
| skills/decompose/SKILL.md                              | task-7, task-13                  | Stop callers on failed recording, Exercise all five logging paths                                                                |
| skills/execute/SKILL.md                                | task-7, task-13                  | Stop callers on failed recording, Exercise all five logging paths                                                                |
| skills/gate/SKILL.md                                   | task-7, task-13                  | Stop callers on failed recording, Exercise all five logging paths                                                                |
| skills/intent/references/brief.md                      | task-7                           | Stop callers on failed recording                                                                                                 |
| skills/gate/references/emission.md                     | task-7, task-13                  | Stop callers on failed recording, Exercise all five logging paths                                                                |
| skills/decompose/references/approval.md                | task-10                          | Carry consent across handoffs                                                                                                    |
| skills/decompose/references/plan-template.md           | task-10                          | Carry consent across handoffs                                                                                                    |
| skills/decompose/references/chain-provenance.md        | task-10                          | Carry consent across handoffs                                                                                                    |
| skills/execute/references/standing-orders.md           | task-10                          | Carry consent across handoffs                                                                                                    |
| skills/gate/references/branch/propose-and-execute.md   | task-13                          | Exercise all five logging paths                                                                                                  |
| skills/intent/references/capture-procedures.md         | task-13                          | Exercise all five logging paths                                                                                                  |

## S1

**Title:** Exact reports and small-fix diagnostics (#3, #35)

**Outcome:** Users can explain historical report changes and audit attribution.

**Scope:** spec.md, Evidence and membership — Exact reports and small-fix diagnostics (#3, #35).

**Dependencies:** none

**Lane:** yes

### Task 1: Read exact report fields

**ID:** task-1 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** yes —
historical evidence interpretation **Covers:** spec.md Success Criteria 1 **Reproduction:** Nested keys affect reports.

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/flow/evidence.go`
- Modify: `hooks/go/internal/flow/status.go`
- Modify: `hooks/go/internal/flow/trail.go`
- Modify: `hooks/go/internal/flow/audit.go`
- Modify: `hooks/go/internal/flow/evidence_test.go`
- Modify: `hooks/go/internal/flow/status_test.go`
- Modify: `hooks/go/internal/flow/audit_test.go`

**Acceptance Criteria:**

- [ ] Only valid whole fields influence reports. Ignored substrings are explained and input bytes stay identical.
- [ ] `go test -C hooks/go -count=1 ./internal/flow` passes with the new cases exercised.

**Steps:**

<details>
<summary>Steps 1-4: Read exact report fields</summary>

**Step 1: Write the failing test**

Use `TestExactFlowReports`. Compare exact, longer and embedded keys, empty values and repeated fields in status and
audit. Assert whole approval forms, notes and legacy values survive unchanged.

**Step 2: Run test to verify it fails**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect the new assertion or negative control to fail for the
behavior above.

**Step 3: Write minimal implementation**

Replace text searches with event-aware tokens, retaining first metric, last scalar, presence and all-value rules. Warn
once per affected row and key on stderr without echoing values or changing exit status. Follow spec.md, Evidence and
membership, and `hooks/go/internal/flow/evidence.go:243`.

**Step 4: Run test to verify it passes**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect exit 0 and the acceptance observations above.

</details>

### Task 2: Explain small-fix attribution

**ID:** task-2 **Dependencies:** task-1 **Parallel group:** B **Tier:** Deep **Role:** outcome **Packet review:** yes —
branch attribution **Covers:** spec.md Success Criteria 1 **Reproduction:** Quoted output places a row.

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/SHA256SUMS`
- Modify: `.github/evals/skills.yaml`
- Modify: `hooks/go/internal/flow/audit.go`
- Modify: `hooks/go/internal/flow/audit_e2e_test.go`
- Modify: `hooks/go/internal/flow/audit_test.go`
- Modify: `skills/execute/references/flow-approval-and-audit.md`

**Acceptance Criteria:**

- [ ] Quoted text never places or vetoes a row. Foreign branch beats matching commit. Missing coverage and invalid rows
      remain visible.
- [ ] `go test -C hooks/go -count=1 ./internal/flow` passes with the new cases exercised.

**Steps:**

<details>
<summary>Steps 1-4: Explain small-fix attribution</summary>

**Step 1: Write the failing test**

Use `TestSmallFixAttribution`. Use an unbound branch with an active skip and where exit 5. Audit without a folder
against a real base. Pair same and foreign branches with exact, ambiguous and quoted commits, malformed quotes, head,
integrated and patch IDs.

**Step 2: Run test to verify it fails**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect the new assertion or negative control to fail for the
behavior above.

**Step 3: Write minimal implementation**

Remove quoted membership reads. Emit one inclusion decision per candidate using spec precedence. Retain invalid-row
checks, latest skip, attestation and coverage rules. Document changed historical reports. Follow spec.md, Evidence and
membership, and `hooks/go/internal/flow/audit.go:425`.

**Step 4: Run test to verify it passes**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect exit 0 and the acceptance observations above.

Run the manifest checkpoint below after production changes and before full validation.

Apply the skill record checkpoint below before delivery.

</details>

## S2

**Title:** Concurrent worktree receipts (#4)

**Outcome:** Maintainers detect lost receipts on both host families.

**Scope:** spec.md, Ledger and Windows performance — Concurrent worktree receipts (#4).

**Dependencies:** none

**Lane:** yes

### Task 3: Race independent ledger writers

**ID:** task-3 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** yes —
native process isolation **Covers:** spec.md Success Criteria 4

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/flow/ledger_worktrees_test.go`
- Reference: `hooks/go/internal/flow/ledger.go`
- Reference: `hooks/go/internal/flow/harness_test.go`

**Acceptance Criteria:**

- [ ] Windows and POSIX observe every expected receipt exactly once. Preserve failure evidence and diagnose any loss
      before proposing a writer change.
- [ ] `go test -C hooks/go -count=1 -v -run ^TestLedgerWorktrees$ ./internal/flow` passes with the new cases exercised.

**Steps:**

<details>
<summary>Steps 1-4: Race independent ledger writers</summary>

**Step 1: Write the failing test**

Use `TestLedgerWorktrees`. Create two linked worktrees with different state files and a verified common directory. First
withhold a known receipt and require the comparison to catch it.

**Step 2: Run test to verify it fails**

Run `go test -C hooks/go -count=1 -v -run ^TestLedgerWorktrees$ ./internal/flow`. Expect the new assertion or negative
control to fail for the behavior above.

**Step 3: Write minimal implementation**

Name the regression TestLedgerWorktrees. Use two native helper processes and a ready barrier, distinct guarded approvals
and bounded cleanup. Check overlapping lifetimes, both exits and complete unordered receipt multiplicity. Restore both
writers. Follow spec.md, Ledger and Windows performance, and `hooks/go/internal/flow/harness_test.go:61`.

**Step 4: Run test to verify it passes**

Run `go test -C hooks/go -count=1 -v -run ^TestLedgerWorktrees$ ./internal/flow`. Expect exit 0 and the acceptance
observations above. Collect native results under Constraints.

</details>

## S3

**Title:** Review latency and write recovery (#9, #4)

**Outcome:** Callers measure actual review events and stop after recording failures.

**Scope:** spec.md, Reviews and write outcomes — Review latency and write recovery (#9, #4).

**Dependencies:** S1, S2

### Task 4: Measure actual review intervals

**ID:** task-4 **Dependencies:** task-2, task-3 **Parallel group:** C **Tier:** Deep **Role:** outcome **Packet
review:** yes — time evidence contract **Covers:** spec.md Success Criteria 2 **Reproduction:** Late recording inflates
elapsed time.

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/flow/evidence.go`
- Modify: `hooks/go/internal/flow/status.go`
- Modify: `hooks/go/internal/flow/usage.go`
- Modify: `hooks/go/internal/flow/log.go`
- Modify: `hooks/go/internal/flow/evidence_test.go`
- Modify: `hooks/go/internal/flow/status_test.go`
- Modify: `hooks/go/internal/flow/log_test.go`
- Modify: `hooks/go/internal/flow/mutation_test.go`
- Modify: `hooks/go/internal/flow/contract_forms_test.go`

**Acceptance Criteria:**

- [ ] Latency is 18 seconds. Only valid old rows estimate from write time. Invalid new pairs append nothing.
- [ ] `go test -C hooks/go -count=1 ./internal/flow` passes with the new cases exercised.

**Steps:**

<details>
<summary>Steps 1-4: Measure actual review intervals</summary>

**Step 1: Write the failing test**

Use `TestReviewIntervals`. Delay reviews spanning seconds 0–10 and 4–12 until second 30. Exercise failed and equal
intervals, reversed, duplicate, malformed and absent endpoints and a historical row.

**Step 2: Run test to verify it fails**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect the new assertion or negative control to fail for the
behavior above.

**Step 3: Write minimal implementation**

Separate new write validation from stored grammar. Require one returned time on writes. Compute latency per valid pair,
mark legacy fallback, omit corrupt intervals and preserve blocked totals. Update help and producer fixtures. Follow
spec.md, Reviews and write outcomes, and `hooks/go/internal/flow/status.go:307`.

**Step 4: Run test to verify it passes**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect exit 0 and the acceptance observations above.

</details>

### Task 5: Surface partial receipt failures

**ID:** task-5 **Dependencies:** task-4, task-3 **Parallel group:** D **Tier:** Deep **Role:** outcome **Packet
review:** yes — local authority after partial writes **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 4
**Reproduction:** Receipt errors can return success.

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/SHA256SUMS`
- Modify: `.github/evals/skills.yaml`
- Modify: `hooks/go/internal/flow/log.go`
- Modify: `hooks/go/internal/flow/ledger.go`
- Modify: `hooks/go/internal/flow/ledger_test.go`
- Modify: `hooks/go/internal/flow/log_test.go`
- Modify: `skills/execute/references/flow-approval-and-audit.md`

**Acceptance Criteria:**

- [ ] No failed attempt advances authority. Existing rows remain intact and a guarded retry restores confirmation
      without manually editing history.
- [ ] `go test -C hooks/go -count=1 ./internal/flow` passes with the new cases exercised.

**Steps:**

<details>
<summary>Steps 1-4: Surface partial receipt failures</summary>

**Step 1: Write the failing test**

Use `TestPartialReceipt`. Make state, common directory, ordinary receipt and required plan-source receipt writes fail
separately. Include a copied row and a retry.

**Step 2: Run test to verify it fails**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect the new assertion or negative control to fail for the
behavior above.

**Step 3: Write minimal implementation**

Distinguish pre-write refusal from a committed row missing a required receipt. Return nonzero naming the missing part.
Document comparison of directory, target, hash and receipt plus guarded recovery. Follow spec.md, Reviews and write
outcomes, and `hooks/go/internal/flow/log.go:350`.

**Step 4: Run test to verify it passes**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect exit 0 and the acceptance observations above.

Run the manifest checkpoint below after production changes and before full validation.

Apply the skill record checkpoint below before delivery.

</details>

### Task 6: Capture events at review boundaries

**ID:** task-6 **Dependencies:** task-5 **Parallel group:** E **Tier:** Standard **Role:** outcome **Packet review:**
yes — event handoff **Covers:** spec.md Success Criteria 2

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills.yaml`
- Modify: `skills/decompose/references/step-procedures.md`
- Modify: `skills/spec/references/draft-writing.md`
- Modify: `skills/decompose/references/save-and-stage.md`
- Modify: `skills/decompose/references/worked-examples.md`
- Modify: `skills/execute/references/aggregate-wave-review.md`
- Modify: `skills/execute/references/controller-example.md`
- Modify: `skills/execute/references/run-template.md`
- Modify: `skills/execute/references/plan-divergence-and-trail.md`
- Modify: `skills/execute/references/fix-entry.md`
- Modify: `skills/execute/references/flow-evidence.md`
- Modify: `skills/execute/references/flow-commands.md`
- Create: `.github/tools/src/conformance/domains/skills/review-events.test.ts`

**Acceptance Criteria:**

- [ ] All live producers retain original event times and blocked seconds on retry. No review is dispatched twice.
- [ ] `node --test .github/tools/src/conformance/domains/skills/review-events.test.ts` passes with the new cases
      exercised.

**Steps:**

<details>
<summary>Steps 1-4: Capture events at review boundaries</summary>

**Step 1: Write the failing test**

Check each live review template against the new grammar and replay deferred parallel returns and failed reviews.

**Step 2: Run test to verify it fails**

Run `node --test .github/tools/src/conformance/domains/skills/review-events.test.ts`. Expect the new assertion or
negative control to fail for the behavior above.

**Step 3: Write minimal implementation**

Capture per-review UTC dispatch and completion at their events. Carry both through retries. Update examples, metrics and
required fields. Inventory remaining producers with git grep for dispatched= under skills. Follow spec.md, Reviews and
write outcomes, and `hooks/go/internal/flow/usage.go:56`.

**Step 4: Run test to verify it passes**

Run `node --test .github/tools/src/conformance/domains/skills/review-events.test.ts`. Expect exit 0 and the acceptance
observations above.

Apply the skill record checkpoint below before delivery.

</details>

### Task 7: Stop callers on failed recording

**ID:** task-7 **Dependencies:** task-6 **Parallel group:** F **Tier:** Deep **Role:** outcome **Packet review:** yes —
recording failure boundary **Covers:** spec.md Success Criteria 2

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills.yaml`
- Modify: `skills/intent/SKILL.md`
- Modify: `skills/spec/SKILL.md`
- Modify: `skills/decompose/SKILL.md`
- Modify: `skills/execute/SKILL.md`
- Modify: `skills/gate/SKILL.md`
- Modify: `skills/intent/references/brief.md`
- Modify: `skills/gate/references/emission.md`
- Modify: `skills/execute/references/flow-commands.md`
- Create: `.github/tools/src/conformance/domains/skills/flow-refusal.test.ts`

**Acceptance Criteria:**

- [ ] Each phase stops and resumes only after the required record exists. Uncertain consent requires fresh confirmation.
- [ ] `node --test .github/tools/src/conformance/domains/skills/flow-refusal.test.ts` passes with the new cases
      exercised.

**Steps:**

<details>
<summary>Steps 1-4: Stop callers on failed recording</summary>

**Step 1: Write the failing test**

Give each phase a refusal and a row without the required receipt. Require its next dependent action to be absent.

**Step 2: Run test to verify it fails**

Run `node --test .github/tools/src/conformance/domains/skills/flow-refusal.test.ts`. Expect the new assertion or
negative control to fail for the behavior above.

**Step 3: Write minimal implementation**

Specify immediate native exit checks, actionable phase and target errors, status and audit inspection before retry and
confirmed recovery before staging as complete, dispatch or handoff. Follow spec.md, Reviews and write outcomes, and
`hooks/go/internal/flow/log.go:350`.

**Step 4: Run test to verify it passes**

Run `node --test .github/tools/src/conformance/domains/skills/flow-refusal.test.ts`. Expect exit 0 and the acceptance
observations above.

Apply the skill record checkpoint below before delivery.

</details>

## S4

**Title:** Reviewed order identity (#16)

**Outcome:** Users confirm the exact order that execution relies on.

**Scope:** spec.md, Standing orders — Reviewed order identity (#16).

**Dependencies:** S3

### Task 8: Preview canonical standing orders

**ID:** task-8 **Dependencies:** task-7 **Parallel group:** G **Tier:** Deep **Role:** outcome **Packet review:** yes —
order identity **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/flow/status.go`
- Modify: `hooks/go/internal/flow/entries.go`
- Modify: `hooks/go/internal/flow/usage.go`
- Modify: `hooks/go/internal/flow/entries_test.go`
- Modify: `hooks/go/internal/flow/status_test.go`

**Acceptance Criteria:**

- [ ] Preview matches canonical entries exactly. Empty sections print no entries and unavailable plans fail.
- [ ] `go test -C hooks/go -count=1 ./internal/flow` passes with the new cases exercised.

**Steps:**

<details>
<summary>Steps 1-4: Preview canonical standing orders</summary>

**Step 1: Write the failing test**

Use `TestOrderPreview`. Compare multiline, reordered, duplicate and empty orders, unreadable and missing plans and
ordinary status.

**Step 2: Run test to verify it fails**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect the new assertion or negative control to fail for the
behavior above.

**Step 3: Write minimal implementation**

Add status --orders using one plan snapshot for numbers, entry hashes and full indented text. Keep ordinary status and
brief semantics. Follow spec.md, Standing orders, and `hooks/go/internal/flow/entries.go:47`.

**Step 4: Run test to verify it passes**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect exit 0 and the acceptance observations above.

</details>

### Task 9: Guard order recording

**ID:** task-9 **Dependencies:** task-8 **Parallel group:** H **Tier:** Deep **Role:** outcome **Packet review:** yes —
consent binding **Covers:** spec.md Success Criteria 3 **Reproduction:** Changed text can be recorded after
presentation.

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/SHA256SUMS`
- Modify: `hooks/go/internal/flow/log.go`
- Modify: `hooks/go/internal/flow/usage.go`
- Modify: `hooks/go/internal/flow/log_test.go`
- Modify: `hooks/go/internal/flow/cells_test.go`
- Modify: `hooks/go/internal/flow/contract_table_test.go`
- Modify: `hooks/go/internal/flow/ledger_test.go`
- Modify: `hooks/go/internal/flow/trail_test.go`

**Acceptance Criteria:**

- [ ] Invalid calls exit 2 with preview guidance and no append. Only confirmed text receives a receipt. Later edits do
      not inherit it.
- [ ] `go test -C hooks/go -count=1 ./internal/flow` passes with the new cases exercised.

**Steps:**

<details>
<summary>Steps 1-4: Guard order recording</summary>

**Step 1: Write the failing test**

Use `TestOrderGuard`. Change, delete or move an entry after preview. Try missing, malformed, repeated and misplaced
flags and a valid retry.

**Step 2: Run test to verify it fails**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect the new assertion or negative control to fail for the
behavior above.

**Step 3: Write minimal implementation**

Require --expect-entry only for numbered auto order writes. Compare and persist the same snapshot entry. Preserve
divergence and approval flags and existing local receipt lookup. Follow spec.md, Standing orders, and
`hooks/go/internal/flow/log.go:260`.

**Step 4: Run test to verify it passes**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect exit 0 and the acceptance observations above.

Run the manifest checkpoint below after production changes and before full validation.

</details>

### Task 10: Carry consent across handoffs

**ID:** task-10 **Dependencies:** task-9 **Parallel group:** I **Tier:** Standard **Role:** outcome **Packet review:**
yes — authority across phases **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills.yaml`
- Modify: `skills/execute/references/run-template.md`
- Modify: `skills/decompose/references/approval.md`
- Modify: `skills/decompose/references/save-and-stage.md`
- Modify: `skills/decompose/references/step-procedures.md`
- Modify: `skills/decompose/references/plan-template.md`
- Modify: `skills/decompose/references/chain-provenance.md`
- Modify: `skills/execute/references/standing-orders.md`
- Modify: `skills/execute/references/plan-divergence-and-trail.md`
- Modify: `skills/execute/references/flow-commands.md`
- Modify: `skills/execute/references/flow-evidence.md`
- Create: `.github/tools/src/conformance/domains/skills/order-preview.test.ts`

**Acceptance Criteria:**

- [ ] No silent refresh, rollback of valid confirmations or dependent work on a changed order.
- [ ] `node --test .github/tools/src/conformance/domains/skills/order-preview.test.ts` passes with the new cases
      exercised.

**Steps:**

<details>
<summary>Steps 1-4: Carry consent across handoffs</summary>

**Step 1: Write the failing test**

Exercise decompose, execute intake and mid-run additions with a successful entry followed by refusal, including a move
after presentation.

**Step 2: Run test to verify it fails**

Run `node --test .github/tools/src/conformance/domains/skills/order-preview.test.ts`. Expect the new assertion or
negative control to fail for the behavior above.

**Step 3: Write minimal implementation**

Retain each displayed number and digest through consent. Require fresh presentation for changed or moved pending orders
and check live list and receipts before reliance. Keep confirmed identical entries and brief behavior. Follow spec.md,
Standing orders, and `hooks/go/internal/flow/entries.go:47`.

**Step 4: Run test to verify it passes**

Run `node --test .github/tools/src/conformance/domains/skills/order-preview.test.ts`. Expect exit 0 and the acceptance
observations above.

Apply the skill record checkpoint below before delivery.

</details>

### Task 11: Prove the combined handoff

**ID:** task-11 **Dependencies:** task-10, task-3 **Parallel group:** J **Tier:** Standard **Role:** outcome **Packet
review:** yes — cross-worktree state **Covers:** spec.md Success Criteria 3, spec.md Success Criteria 1, spec.md Success
Criteria 2, spec.md Success Criteria 4

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/flow/flow_handoff_test.go`
- Reference: `hooks/go/internal/flow/ledger_worktrees_test.go`
- Reference: `hooks/go/internal/flow/audit_e2e_test.go`

**Acceptance Criteria:**

- [ ] The refused order has no receipt, fresh consent succeeds, latency is 18 seconds and audit explains each branch
      decision.
- [ ] `go test -C hooks/go -count=1 ./internal/flow` passes with the new cases exercised.

**Steps:**

<details>
<summary>Steps 1-4: Prove the combined handoff</summary>

**Step 1: Write the failing test**

Use `TestFlowHandoff`. Use real disposable worktrees and a changed order. First demonstrate the negative control detects
an absent receipt.

**Step 2: Run test to verify it fails**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect the new assertion or negative control to fail for the
behavior above.

**Step 3: Write minimal implementation**

Exercise the complete spec Verification journey with native flow calls, delayed event pairs and independent receipts.
Run the separate unbound audit control from task-2. Compare state and ledger bytes across reports. Follow spec.md,
Standing orders, and `hooks/go/internal/flow/harness_test.go:61`.

**Step 4: Run test to verify it passes**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect exit 0 and the acceptance observations above.

</details>

## S5

**Title:** Shell-safe flow calls (#15)

**Outcome:** All five phases convey literal values under both shells and Codex policy.

**Scope:** spec.md, Logging examples — Shell-safe flow calls (#15).

**Dependencies:** S4

### Task 12: Check shell data templates

**ID:** task-12 **Dependencies:** task-11 **Parallel group:** K **Tier:** Deep **Role:** outcome **Packet review:** yes
— shell data boundary **Covers:** spec.md Success Criteria 6

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills.yaml`
- Modify: `.github/tools/src/conformance/domains/skills/shell-data.ts`
- Modify: `.github/tools/src/conformance/domains/skills/shell-data.test.ts`
- Reference: `.github/tools/src/conformance/skill-shell-reviewed.json`
- Modify: `skills/execute/references/flow-commands.md`

**Acceptance Criteria:**

- [ ] Unsafe interpolation is caught without blocking literal arguments or granting blanket exclusions.
- [ ] `node --test .github/tools/src/conformance/domains/skills/shell-data.test.ts` passes with the new cases exercised.

**Steps:**

<details>
<summary>Steps 1-4: Check shell data templates</summary>

**Step 1: Write the failing test**

Pair benign unsafe source interpolation with fixed Bash arguments and PowerShell arrays. Check reviewed exemptions and
live examples.

**Step 2: Run test to verify it fails**

Run `node --test .github/tools/src/conformance/domains/skills/shell-data.test.ts`. Expect the new assertion or negative
control to fail for the behavior above.

**Step 3: Write minimal implementation**

Document one shared rule. Close demonstrated rule misses only, preserve narrow exemptions and require safe controls to
pass. Follow spec.md, Logging examples, and `hooks/go/internal/flow/evidence.go:243`.

**Step 4: Run test to verify it passes**

Run `node --test .github/tools/src/conformance/domains/skills/shell-data.test.ts`. Expect exit 0 and the acceptance
observations above.

Apply the skill record checkpoint below before delivery.

</details>

### Task 13: Exercise all five logging paths

**ID:** task-13 **Dependencies:** task-12 **Parallel group:** L **Tier:** Standard **Role:** outcome **Packet review:**
yes — shell portability **Covers:** spec.md Success Criteria 6

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills.yaml`
- Modify: `skills/gate/references/branch/propose-and-execute.md`
- Modify: `skills/intent/SKILL.md`
- Modify: `skills/spec/SKILL.md`
- Modify: `skills/decompose/SKILL.md`
- Modify: `skills/execute/SKILL.md`
- Modify: `skills/gate/SKILL.md`
- Modify: `skills/intent/references/capture-procedures.md`
- Modify: `skills/spec/references/draft-writing.md`
- Modify: `skills/decompose/references/save-and-stage.md`
- Modify: `skills/execute/references/run-template.md`
- Modify: `skills/gate/references/emission.md`
- Create: `.github/tools/src/conformance/domains/skills/flow-shell.test.ts`

**Acceptance Criteria:**

- [ ] Each example conveys the exact original values as separate arguments without re-evaluation on hosts with both
      shells.
- [ ] `node --test .github/tools/src/conformance/domains/skills/flow-shell.test.ts` passes with the new cases exercised.

**Steps:**

<details>
<summary>Steps 1-4: Exercise all five logging paths</summary>

**Step 1: Write the failing test**

Run extracted live examples with spaces, quotes, dollar signs and punctuation against an argument recorder in Bash and
PowerShell.

**Step 2: Run test to verify it fails**

Run `node --test .github/tools/src/conformance/domains/skills/flow-shell.test.ts`. Expect the new assertion or negative
control to fail for the behavior above.

**Step 3: Write minimal implementation**

Use populated data variables, quoted Bash expansions and PowerShell native arrays. Audit all five skill trees with
skill-shell-data and fix affected examples at their source. Follow spec.md, Logging examples, and
`hooks/go/internal/flow/log.go:215`.

**Step 4: Run test to verify it passes**

Run `node --test .github/tools/src/conformance/domains/skills/flow-shell.test.ts`. Expect exit 0 and the acceptance
observations above.

Apply the skill record checkpoint below before delivery.

</details>

### Task 14: Verify Codex decisions

**ID:** task-14 **Dependencies:** task-13 **Parallel group:** M **Tier:** Standard **Role:** outcome **Packet review:**
yes — Codex policy boundary **Covers:** spec.md Success Criteria 6

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/hooks/flow_logging_test.go`
- Reference: `hooks/go/internal/hooks/events_test.go`
- Reference: `hooks/hooks.codex.json`

**Acceptance Criteria:**

- [ ] Every supported decision agrees with documented policy and the inverted control fails.
- [ ] `go test -C hooks/go -count=1 ./internal/hooks` passes with the new cases exercised.

**Steps:**

<details>
<summary>Steps 1-4: Verify Codex decisions</summary>

**Step 1: Write the failing test**

Use `TestCodexFlowLogging`. Replay the supported shell cases in Codex pre-tool envelopes through the registered hook.
Deliberately invert one expected decision to prove sensitivity.

**Step 2: Run test to verify it fails**

Run `go test -C hooks/go -count=1 ./internal/hooks`. Expect the new assertion or negative control to fail for the
behavior above.

**Step 3: Write minimal implementation**

Restore policy-derived expectations and compare actual decisions on both shells. Report mismatches for resolution
without changing policy. Follow spec.md, Logging examples, and `hooks/go/internal/flow/usage.go:3`.

**Step 4: Run test to verify it passes**

Run `go test -C hooks/go -count=1 ./internal/hooks`. Expect exit 0 and the acceptance observations above.

</details>

## S6

**Title:** Windows runtime qualification (#14)

**Outcome:** Windows meets the measured flow budget with assertions intact.

**Scope:** spec.md, Ledger and Windows performance — Windows runtime qualification (#14).

**Dependencies:** S5

### Task 15: Reduce measured Windows test cost

**ID:** task-15 **Dependencies:** task-14 **Parallel group:** N **Tier:** Deep **Role:** outcome **Packet review:** yes
— Windows native timing **Covers:** spec.md Success Criteria 5

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/flow/perf_regression_test.go`
- Modify: `hooks/go/internal/flow/harness_test.go`
- Reference: `hooks/go/internal/flow/ledger_worktrees_test.go`

**Acceptance Criteria:**

- [ ] Focused comparison improves and the two full Windows jobs meet the qualification rule below. Retain every attempt.
- [ ] `go test -C hooks/go -count=1 -run Test -json ./internal/flow` passes with the new cases exercised.

**Steps:**

<details>
<summary>Steps 1-4: Reduce measured Windows test cost</summary>

**Step 1: Write the failing test**

Use `TestMeasuredFlowCost`. Collect the pinned Windows baseline described below. Identify the dominant fixture cost and
demonstrate a failing operation-count or elapsed-cost comparison against that baseline.

**Step 2: Run test to verify it fails**

Run `go test -C hooks/go -count=1 -run Test -json ./internal/flow`. Expect the new assertion or negative control to fail
for the behavior above.

**Step 3: Write minimal implementation**

Reduce only demonstrated redundant work in the measured fixture. Keep process boundaries, assertions, timeout and
isolation intact. If the hotspot lies elsewhere, remap the exact paths and review before editing. Follow spec.md, Ledger
and Windows performance, and `hooks/go/internal/flow/harness_test.go:61`.

**Step 4: Run test to verify it passes**

Run `go test -C hooks/go -count=1 -run Test -json ./internal/flow`. Expect exit 0 and the acceptance observations above.
Collect native results under Constraints.

</details>

## Acceptance Criteria

- [ ] Criteria 1–6 pass on combined content, including both audit modes in spec Verification.
- [ ] Existing tests and new negative controls pass after restoring the intended behavior.
- [ ] Native job and skill evidence below is complete. Missing evidence keeps the relevant slice open.

## Constraints

- **Manifest checkpoint:** At S1, S3 and S4 run `make -C hooks/go build-all` then `make -C hooks/go verify` with the
  pinned Go version in a Make-capable runner. Require both exits zero and six matching runtime hashes. Commit only the
  generated manifest alongside the task edits, exclude binaries and repeat after rebase.
- **Skill record checkpoint:** For each affected skill in tasks 2, 5, 6, 7, 10, 12 and 13, invalidate stale passing
  claims in `.github/evals/skills.yaml` at the first content change. Set eval-status to not-run, remove grading-method
  and keep last-evaluated, eval-digest and historical evidence unchanged. Recheck after each edit with
  `node .github/tools/src/evals/cli/main.ts check` and require exit 0. Only a maintainer may stamp passing after
  reviewing a complete matching cycle.
- **Negative controls:** Disable each new rejection check in isolation, require its distinctive assertion to fail, then
  restore it and rerun. Never commit a disabled check.

- **Implementation targets:** Codex gpt-6.3-astra medium drives Standard tasks. Deep uses the same top model at high
  effort. No fallbacks. Keep each target on retry.
- **Performance:** Windows CI pins one baseline SHA before optimization. Run
  `go test -C hooks/go -count=1 -json ./internal/flow` and `go test -C hooks/go -count=1 -json ./...`. Require passing
  package events and compare test and package elapsed times. Repeat both at the candidate SHA and retain two
  representative full-suite jobs at that SHA with flow below 300 seconds each. Record job links, SHAs, toolchain,
  runner, parallelism, failures and reruns. CI time is separate from task editing time.
- **Compatibility:** Keep TSV and receipt formats, brief approval and legacy reads. Run task-3 on Windows and POSIX CI.
  Require an explicit PASS for TestLedgerWorktrees.
- **Dependencies:** Node 26.13.1, npm 12.2.2 and Go 1.27.4 with locked dependencies. Use existing Git and shell
  installations. No new packages.
- **Non-goals:** No durable commit-history checkpoint design, holdout access, timeout increase or policy relaxation.
- **Verification stop:** Require task-1 through task-15 evidence and `npm run plugin:validate` exiting 0. On an
  authenticated evaluation runner run
  `node .github/tools/src/evals/cli/main.ts cycle --skill <name> --baseline <snapshot-root> --claude claude-haiku-5-5 --out <run-dir>`
  for intent, spec, decompose, execute and gate. Use the pre-change snapshot and separate fresh output directories.
  Require complete passing frozen-bank evidence and trace checks for event timing, consent, refusal and resumption. If
  banks lack a case, retain a targeted coding-tool replay showing the exact action and absence of dependent work. Keep
  banks frozen and report gaps. No publication is authorized.
- **Optional confidence work:** none.
- **User-environment effects:** Local dependency install and disposable Git clones, temporary test files and native
  processes. Authenticated CI and provider runs need existing access and consume quota. Do not change global
  configuration, installed plugins or user profiles.
