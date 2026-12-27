---
derived-from: [spec.md]
---

# Plan: Verify Go hooks and release recovery (#124)

> **For execution:** Use the execute skill. Keep independent groups isolated and retain their evidence.

**Goal:** Full validation detects representative decision, recovery, inventory and work regressions, replays each
failure and passes on the restored revision.

**Why now:** Two of six existing targets receive active CI search, and fixed examples leave ordering, recovery and cost
unmeasured.

**Biggest risk:** A check could accept its own incorrect assumption, so every family must catch a deliberate violation
of an independently established expectation.

**Size:** 6 slices, 31 tasks (30 outcome, 1 support) in 13 parallel groups, with the skeleton path from task-1 through
task-30.

**Outcome proof:** Run `npm run test:hooks && npm run test:tools && npm run plugin:validate` in PowerShell 7 at the root
on the combined revision. Require exit 0, passing Go and TypeScript checks for SC1–7, successful seeded replay and no
changed tracked files. Inspect the same revision's full Validate jobs and the qualification evidence below before
declaring the outcome complete. The local command cannot establish hosted performance or weekly coverage.

**Skeleton path:** Complete the following outcome paths in group order. Parentheses denote independent branches. S1 runs
1 → (2, 3). S2 runs 4 → (5, 6) → 7. S3 joins (8, 9) → 10 with 11 and 12 at 13. S4 runs 14 → (15, 16, 17) → 18. Then
(13, 18) → 19 → (20, 21) → 22 → 23. Join (2, 3, 7, 18, 23) → (24, 25) → 26 → 27 → (28, 29) → 30. The first runnable
comparison is task-1. The full local proof requires tasks 1–30, including explicit cmd/hook coverage through test:hooks
on Windows. Only task-31 supports the already runnable proof.

**Dispatch surface:** Codex on Windows with isolated task workspaces and GitHub Actions for hosted checks.

**Scope:**

- **In scope:** All five children under #124, including equivalent gaps in the named components.
- **Out of scope:** New guard policy, publication, release redesign and unrelated subsystems.
- **Non-negotiables:** Synthetic fixtures only, no live release effects, unchanged external representations, frozen
  evaluation inputs.

## Task index

| ID      | Slice | Task                                           | Role    | Tier     | Target model  | Effort | Dependencies                             | Parallel group |
| ------- | ----- | ---------------------------------------------- | ------- | -------- | ------------- | ------ | ---------------------------------------- | -------------- |
| task-1  | S1    | Check equivalent histories                     | outcome | Deep     | gpt-6.3-astra | high   | none                                     | A              |
| task-2  | S1    | Model approval and revocation                  | outcome | Deep     | gpt-6.3-astra | high   | task-1                                   | B              |
| task-3  | S1    | Exercise ledger loading                        | outcome | Standard | gpt-6.3-astra | medium | task-1                                   | B              |
| task-4  | S2    | Isolate release simulations                    | outcome | Deep     | gpt-6.3-astra | high   | none                                     | A              |
| task-5  | S2    | Verify the resume decision table               | outcome | Standard | gpt-6.3-astra | medium | task-4                                   | B              |
| task-6  | S2    | Check interrupted stage effects                | outcome | Deep     | gpt-6.3-astra | high   | task-4                                   | B              |
| task-7  | S2    | Check release workflow transitions             | outcome | Deep     | gpt-6.3-astra | high   | task-5, task-6                           | C              |
| task-8  | S3    | Record literal POSIX vectors                   | outcome | Deep     | gpt-6.3-astra | high   | none                                     | A              |
| task-9  | S3    | Compare PowerShell literals                    | outcome | Deep     | gpt-6.3-astra | high   | none                                     | A              |
| task-10 | S3    | Distinguish opaque cases from harness failures | outcome | Deep     | gpt-6.3-astra | high   | task-8, task-9                           | B              |
| task-11 | S3    | Preserve command guard decisions               | outcome | Standard | gpt-6.3-astra | medium | none                                     | A              |
| task-12 | S3    | Preserve release guard decisions               | outcome | Standard | gpt-6.3-astra | medium | none                                     | A              |
| task-13 | S3    | Require the interpreter matrix                 | outcome | Deep     | gpt-6.3-astra | high   | task-10, task-11, task-12                | C              |
| task-14 | S4    | Inventory closed decisions                     | outcome | Deep     | gpt-6.3-astra | high   | none                                     | A              |
| task-15 | S4    | Constrain outcome construction                 | outcome | Deep     | gpt-6.3-astra | high   | task-14                                  | B              |
| task-16 | S4    | Constrain command severity                     | outcome | Deep     | gpt-6.3-astra | high   | task-14                                  | B              |
| task-17 | S4    | Constrain secret finding severity              | outcome | Deep     | gpt-6.3-astra | high   | task-14                                  | B              |
| task-18 | S4    | Audit remaining construction sites             | outcome | Deep     | gpt-6.3-astra | high   | task-15, task-16, task-17                | C              |
| task-19 | S5    | Record allocation baselines                    | outcome | Standard | gpt-6.3-astra | medium | task-13, task-18                         | D              |
| task-20 | S5    | Count parser visits                            | outcome | Deep     | gpt-6.3-astra | high   | task-19                                  | E              |
| task-21 | S5    | Count scanner work                             | outcome | Deep     | gpt-6.3-astra | high   | task-19                                  | E              |
| task-22 | S5    | Freeze calibrated work limits                  | outcome | Deep     | gpt-6.3-astra | high   | task-20, task-21                         | F              |
| task-23 | S5    | Enforce the uninstrumented CI gate             | outcome | Deep     | gpt-6.3-astra | high   | task-22                                  | G              |
| task-24 | S6    | Isolate settings resolution                    | outcome | Deep     | gpt-6.3-astra | high   | task-2, task-3, task-7, task-18, task-23 | H              |
| task-25 | S6    | Check path-shape stability                     | outcome | Standard | gpt-6.3-astra | medium | task-2, task-3, task-7, task-18, task-23 | H              |
| task-26 | S6    | Exercise grouped pre-tool decisions            | outcome | Deep     | gpt-6.3-astra | high   | task-24, task-25                         | I              |
| task-27 | S6    | Reconcile active targets and shares            | outcome | Standard | gpt-6.3-astra | medium | task-26                                  | J              |
| task-28 | S6    | Run and account for every target               | outcome | Deep     | gpt-6.3-astra | high   | task-27                                  | K              |
| task-29 | S6    | Restrict crash artifact collection             | outcome | Deep     | gpt-6.3-astra | high   | task-27                                  | K              |
| task-30 | S6    | Integrate scheduled receipts and uploads       | outcome | Deep     | gpt-6.3-astra | high   | task-28, task-29                         | L              |
| task-31 | S6    | Qualify combined evidence                      | support | Standard | gpt-6.3-astra | medium | task-30                                  | M              |

---

## Provenance

- **Challenged:** yes 2026-12-27
- **Result:** pass
- **Coverage:** 7 items, 0 uncovered, 0 partial, 0 orphan tasks, 0 contradictions; blocking: none; waived: none

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v4.28.2
- **Validated:** 2026-12-27 — rows 1-10 all run
- **Plan review:** REVISE — 1 critical, 4 important, 1 minor, 0 informational, rev 1, run 1
- **Review correction:** Critical, S4 and S5: assigned missing hooks/SHA256SUMS generation to tasks 18 and 22. Checked
  task-19 follows task-18, the second rebuild precedes combined calibration and both name the hosted diff gate.
- **Review correction:** Important, proof: added full Go and TypeScript runs before plugin validation. Confirmed
  test:hooks includes cmd/hook and all 30 outcome nodes appear on the ordered paths.
- **Review correction:** Important, task-4: excluded the listening fixture. Checked both release client fetch sites
  against the in-memory adapter, socket trap and cleanup.
- **Review correction:** Important, tasks 20–21: traced the prescan, parameter and heredoc owners from script.go and
  added all six paths and the repeated pre-strip control to task-20. The two counter tasks have disjoint files.
- **Review correction:** Important, task-22: checked that the retained escaping allocation is measured on a real scanner
  call, rejected at the frozen limit and restored with equal output.
- **Review correction:** Minor, tasks 29–31: verified the named replay, mutated failure and two restored results are
  specified together. These checks concern the plan. Runtime evidence is due during execution.
- **Review scope:** Entire six-slice proposal against approved spec and intent, including calibrated CI evidence.
- **Proportionality:** pass — skeleton `task-1`→`task-30`, 0 tasks ahead of it (0 support); 30 outcome / 1 support
  tasks; signals fired: none
- **Source:** The 2026-12-27 spec challenge at 20:52:37 UTC resolved Q1–Q7. The spec approval at 20:57:47 UTC and intent
  approval are current. The workflow ledger records the plan challenge, review, approval and later execution evidence
  separately.

</details>

## Plan challenge

**Challenge record:**

1. Reviewed plan.md for useful increments, omissions, dependencies, proof, risks and cost.
2. 2026-12-27, 0 rounds asked.
3. The approved spec requires both models, all four safeguards and evidence across all families. Split #117 across flow,
   release and types. Keep the interpreter matrix, budget entry and outcome receipt edits in order because all touch
   validate.yml. Isolate package tests in separate workspaces, then rerun combined validation. Matched hosted
   comparisons and actual weekly evidence close the timing gap.
4. None. Missing hosted results during implementation mean qualification is incomplete.
5. Rejected one delivery per tracker issue because flow and release require distinct proofs. Rejected time-only parsing
   checks and a single green local run because neither establishes the approved limits.

## Approaches considered

**Architecture:** Use package-local generated controls and a separate reference for every decision. The approved spec's
Solution defines fixed interfaces. The build-the-lever principle makes every observation rerunnable, and
model-the-domain separates representable values and legal transitions. Implementation must demonstrate negative
compilation, repeatable results and unchanged tracked state.

**Tech Stack:** Existing Go standard library, Node TypeScript test runner, GitHub Actions, sh, bash and pwsh.

**Existing tools checked:** Flow status tables lack generated receipt histories. Stage fixtures mock requests but do not
independently model retries. Use one small table per domain instead of a new modeling framework. Go test listing
discovers targets while the existing two-step platform receipt cannot establish completeness. Keep the receipt shape and
compute one checked aggregate. Existing benchmarks include setup and cannot count work. Extend current fixtures with
per-call observations instead of a timing service. Reuse interpreter discovery, the test runner and artifact upload. No
new store, service or public protocol.

## Dependency Graph

The index is the direct edge list. A failed task blocks its transitive dependents and combined qualification. S1 through
S4 have no shared writable files. S5 follows S3 and S4. S6 joins every other slice after tasks 2, 3, 7, 18 and 23. Slice
dependencies also define an acyclic review order. The four initial lanes can ship their own checks separately. Lanes and
CI qualification do not authorize a push.

## Parallel Groups

| Group | Tasks                                                              | Can run concurrently because...                                                    |
| ----- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| A     | task-1, task-4, task-8, task-9, task-11, task-12, task-14          | Independent history, release, interpreter, guard and domain fixtures.              |
| B     | task-2, task-3, task-5, task-6, task-10, task-15, task-16, task-17 | Separate test files, types and service instances after their own prerequisites.    |
| C     | task-7, task-13, task-18                                           | Workflow selection, release transition tests and type audit use separate files.    |
| D     | task-19                                                            | Capture raw allocation data before adding counters.                                |
| E     | task-20, task-21                                                   | Independent parser and line scanner counters in distinct files, each tested alone. |
| F     | task-22                                                            | Join both work dimensions before setting any limit.                                |
| G     | task-23                                                            | Wire the passing budget suite after calibration.                                   |
| H     | task-24, task-25                                                   | Independent synthetic settings and host-path fixtures.                             |
| I     | task-26                                                            | Use both fixture guarantees at the grouped boundary.                               |
| J     | task-27                                                            | List targets only after all new packages have their seeds.                         |
| K     | task-28, task-29                                                   | Process outcomes and staging have separate adapters and tests.                     |
| L     | task-30                                                            | Join both adapters in the workflow and receipt checks.                             |
| M     | task-31                                                            | Check the full evidence rules after integration.                                   |

## Risk Notes

| Risk                                                | Impact | Mitigation                                                                                                                |
| --------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------- |
| Replay loses authorization context                  | High   | Compare receipts and logical rows separately. Reproduce from fresh temporary histories.                                   |
| A shell or release test uses ambient state          | High   | Fail isolated sentinel and transport checks before running comparisons. Discard contaminated evidence and rerun isolated. |
| New types alter provider output                     | High   | Compare pre-change snapshots. Revert the affected conversion if the compatibility gate fails.                             |
| Partial fuzz outcomes appear complete               | High   | Require exact inventory agreement and test lost, duplicate, cancelled and failing results. Retain original failures.      |
| Overlapping instrumentation counts a different path | High   | Compare ordinary decisions, seeded controls and counts on the combined revision. Investigate drift before freezing.       |
| Hosted evidence is missing or expensive             | Medium | Retain failed runs, repeat matched pairs only with authorization and block qualification until the evidence is complete.  |

## Standing orders

1. Use a local integration branch only, with no push or PR, and proceed after local verification.

## Divergences

## Documentation impact

| Doc                          | Affected by      | Change needed                                                                       |
| ---------------------------- | ---------------- | ----------------------------------------------------------------------------------- |
| hooks/go/domain-inventory.md | task-14, task-18 | Record closed domains, wire boundaries and justified exceptions.                    |
| hooks/go/work-budgets.md     | task-22          | Record fixtures, measured limits, environment and reviewed recalibration procedure. |
| hooks/go/verification.md     | task-31          | Record replay, evidence collection and interpretation of hosted results.            |

## Manifest checkpoints

Task 18 owns the S4 integration manifest. Task 22 owns the S5 manifest after both traversal changes and before
collecting combined samples. Do not ship intermediate production changes independently. In a clean integration workspace
with pinned Go and the repository make toolchain, run `make -B -C hooks/go build-all` and require exit 0 and six
manifest entries. Inspect and stage only hooks/SHA256SUMS for this generated change alongside the owning task. Repeat
the build, then run `git diff --exit-code -- hooks/ bin/` after staging the intended task files. Require exit 0 with no
output, matching the hosted reproducibility check in .github/workflows/validate.yml:533–541. If the build differs, stop
before dispatching CI and resolve toolchain or source mismatch. Rebuild again on the combined tree. Never commit local
binaries.

## Execution conventions

SC numbers refer to spec.md Success Criteria. Each task applies the spec's Verification controls to its own seam. Start
with a passing or allowed fixture, rejected fixture, boundary case and deliberately broken control. For a test-only
task, run the check first against the broken fixture, then restore it and retain a test proving the checker rejects that
fixture. For production changes first reproduce the missing guarantee against unchanged code. Missing imports, absent
fixtures, unavailable tools and unrelated errors never count as red. Record the specific red and restored evidence, seed
and case identifiers without raw sensitive values. Confirm an existing contract violation before fixing it. Capture a
regression and use a scoped amendment for new files or material scope. A behavior change beyond the approved contract
needs a separate decision.

All commands start at repository root. Go verification requires exit 0 and an ok result for each named package. Node
verification requires exit 0, a positive test count and zero failed tests. Check that the intended cases ran. A skipped
required case cannot pass. Run same-group tasks only in isolated workspaces with their listed prerequisites integrated.
Never share a dirty tree, temporary roots, service fixtures or measurements. For each task the cited reference is prior
art, not a write target unless explicitly listed.

## S1

**Title:** Flow history and approval integrity

**Outcome:** Replay preserves equivalent output and never invents approval authority.

**Scope:** #113 and #117, SC3–4. Flow only.

**Dependencies:** none

**Lane:** yes

### Task 1: Check equivalent histories

**ID:** task-1

**Dependencies:** none

**Parallel group:** A

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — state ordering

**Covers:** spec.md Success Criteria 3, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/flow/history_property_test.go`
- Test: `hooks/go/internal/flow/history_property_test.go`

**Acceptance Criteria:**

- [ ] Use fixed seeds to interleave two branches, deduplicate first occurrences and skip comments, headers and short
      rows.
- [ ] `go test -C hooks/go -count=1 ./internal/flow` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Check equivalent histories</summary>

**Step 1: Write the failing test**

`hooks/go/internal/flow/history_property_test.go` — Reverse a consequential equal-time pair and expect the file-order
result to change. An oracle that sorts ties by content must fail.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/flow/status_test.go:1730` and spec.md Independent decisions and Models and domain boundaries.
Use fixed seeds to interleave two branches, deduplicate first occurrences and skip comments, headers and short rows.
Hold paths, artifacts, time, sessions and receipts fixed. Compare where and status stdout, stderr and exit codes against
a canonical history. Report seed and case.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect exit 0, ok for each named package and the retained control to
reject its broken fixture.

</details>

### Task 2: Model approval and revocation

**ID:** task-2

**Dependencies:** task-1

**Parallel group:** B

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — local authorization

**Covers:** spec.md Success Criteria 4, spec.md Success Criteria 3, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/flow/approval_model_test.go`
- Test: `hooks/go/internal/flow/approval_model_test.go`

**Acceptance Criteria:**

- [ ] Drive approve, edit, merge, revoke and reapprove over temporary repositories.
- [ ] `go test -C hooks/go -count=1 ./internal/flow` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Model approval and revocation</summary>

**Step 1: Write the failing test**

`hooks/go/internal/flow/approval_model_test.go` — Omit a receipt after replaying an approval. Reject a model that grants
readiness from a matching hash alone.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/flow/readiness.go:30` and spec.md Independent decisions and Models and domain boundaries.
Drive approve, edit, merge, revoke and reapprove over temporary repositories. Check every prefix against a hand-written
table, including stale content, duplicate physical writes, same-second revocation, latest plan receipt and historical
text confirmation. Replay cleanly before and after each write.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect exit 0, ok for each named package and the retained control to
reject its broken fixture.

</details>

### Task 3: Exercise ledger loading

**ID:** task-3

**Dependencies:** task-1

**Parallel group:** B

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — state loading

**Covers:** spec.md Success Criteria 1, spec.md Success Criteria 3, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/flow/ledger_fuzz_test.go`
- Test: `hooks/go/internal/flow/ledger_fuzz_test.go`

**Acceptance Criteria:**

- [ ] Add FuzzFlowRows with empty, repeated, short and reordered synthetic rows.
- [ ] `go test -C hooks/go -count=1 ./internal/flow` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Exercise ledger loading</summary>

**Step 1: Write the failing test**

`hooks/go/internal/flow/ledger_fuzz_test.go` — A control loses a trailing valid row after a short line. Require a row
mismatch.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/flow/rows.go:22` and spec.md Active fuzzing and replay. Add FuzzFlowRows with empty, repeated,
short and reordered synthetic rows. Compare two isolated loads and the independent logical ordering against physical
observation counts. Include ordinary seed replay and a deterministic regression case.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/flow`. Expect exit 0, ok for each named package and the retained control to
reject its broken fixture.

</details>

## S2

**Title:** Release recovery

**Outcome:** A simulated retry reuses verified effects and stops on inconsistent observations.

**Scope:** #117, SC4. Release commands and workflow conditions only.

**Dependencies:** none

**Lane:** yes

### Task 4: Isolate release simulations

**ID:** task-4

**Dependencies:** none

**Parallel group:** A

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — TM-02

**Covers:** spec.md Success Criteria 4, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/release/commands/model-service.test.ts`
- Create: `.github/tools/src/release/testing/model-service.ts`
- Test: `.github/tools/src/release/commands/model-service.test.ts`

**Acceptance Criteria:**

- [ ] Run the actual stage command with in-memory request handling and zero sockets.
- [ ] `node --test .github/tools/src/release/commands/model-service.test.ts` returns exit 0, positive test count, zero
      failures.

**Steps:**

<details>
<summary>Steps 1-4: Isolate release simulations</summary>

**Step 1: Write the failing test**

`.github/tools/src/release/commands/model-service.test.ts` — Pass an unexpected mock request and a fake credential
marker. Require rejection before dispatch.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/release/commands/model-service.test.ts`. Expect a nonzero result from the specific
control in step 1.

**Step 3: Implement the contract**

Follow `.github/tools/src/release/commands/stage-publish.test.ts:27` and spec.md Models and domain boundaries. Use only
socket-independent constants and assertions from .github/tools/src/release/testing/stage-fixture.ts. Do not call
newStageFixture or startReleaseFake. In an isolated Node test process replace global fetch at
.github/tools/src/release/github.ts:613 and :678 with a strict in-memory request-to-Response adapter before calling the
real stage run entry. Trap socket creation independently. Pass only synthetic environment values and restore test
doubles in cleanup. Do not fall through to a real transport. Exercise a valid request, an unknown request and a blocked
outbound attempt without opening a socket. Make the tested adapter reusable by the remaining model checks.

**Step 4: Verify the restored result**

Run `node --test .github/tools/src/release/commands/model-service.test.ts`. Expect exit 0, positive test count, zero
failures and the retained control to reject its broken fixture.

</details>

### Task 5: Verify the resume decision table

**ID:** task-5

**Dependencies:** task-4

**Parallel group:** B

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — release identity

**Covers:** spec.md Success Criteria 4, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/release/commands/resume-model.test.ts`
- Test: `.github/tools/src/release/commands/resume-model.test.ts`

**Acceptance Criteria:**

- [ ] Drive the actual command on ordinary, unpublished and published heads.
- [ ] `node --test .github/tools/src/release/commands/resume-model.test.ts` returns exit 0, positive test count, zero
      failures.

**Steps:**

<details>
<summary>Steps 1-4: Verify the resume decision table</summary>

**Step 1: Write the failing test**

`.github/tools/src/release/commands/resume-model.test.ts` — Change the expected mode for a published head. Require the
mode mismatch.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/release/commands/resume-model.test.ts`. Expect a nonzero result from the specific
control in step 1.

**Step 3: Implement the contract**

Follow `.github/tools/src/release/commands/resume-check.ts:13` and spec.md Models and domain boundaries. Drive the
actual command on ordinary, unpublished and published heads. Compare analyze, resume, released, tag, exit and warning
results. Include an older unpublished merged tag and interrupted reads. Reconstruct each prefix from clean state.

**Step 4: Verify the restored result**

Run `node --test .github/tools/src/release/commands/resume-model.test.ts`. Expect exit 0, positive test count, zero
failures and the retained control to reject its broken fixture.

</details>

### Task 6: Check interrupted stage effects

**ID:** task-6

**Dependencies:** task-4

**Parallel group:** B

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — release state

**Covers:** spec.md Success Criteria 4, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/release/commands/stage-model.test.ts`
- Test: `.github/tools/src/release/commands/stage-model.test.ts`

**Acceptance Criteria:**

- [ ] Inject interruptions on both sides of each stage service effect using the isolated adapter.
- [ ] `node --test .github/tools/src/release/commands/stage-model.test.ts` returns exit 0, positive test count, zero
      failures.

**Steps:**

<details>
<summary>Steps 1-4: Check interrupted stage effects</summary>

**Step 1: Write the failing test**

`.github/tools/src/release/commands/stage-model.test.ts` — Repeat an already completed simulated draft write. Require a
count mismatch.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/release/commands/stage-model.test.ts`. Expect a nonzero result from the specific
control in step 1.

**Step 3: Implement the contract**

Follow `.github/tools/src/release/commands/stage-publish.test.ts:228` and spec.md Models and domain boundaries. Inject
interruptions on both sides of each stage service effect using the isolated adapter. Retry from observed state and
compare request order, identity, verification, counts and final state with a separate expected trace. Include mismatched
targets and existing verified assets.

**Step 4: Verify the restored result**

Run `node --test .github/tools/src/release/commands/stage-model.test.ts`. Expect exit 0, positive test count, zero
failures and the retained control to reject its broken fixture.

</details>

### Task 7: Check release workflow transitions

**ID:** task-7

**Dependencies:** task-5, task-6

**Parallel group:** C

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — release sequencing

**Covers:** spec.md Success Criteria 4, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/release-transition.test.ts`
- Test: `.github/tools/src/scripts/release-transition.test.ts`

**Acceptance Criteria:**

- [ ] Compare real workflow gates and simulated effect traces with a separate transition table.
- [ ] `node --test .github/tools/src/scripts/release-transition.test.ts` returns exit 0, positive test count, zero
      failures.

**Steps:**

<details>
<summary>Steps 1-4: Check release workflow transitions</summary>

**Step 1: Write the failing test**

`.github/tools/src/scripts/release-transition.test.ts` — Omit the detection dependency in a fixture. Require a rejected
notes transition.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/scripts/release-transition.test.ts`. Expect a nonzero result from the specific
control in step 1.

**Step 3: Implement the contract**

Follow `.github/workflows/release.md:453` and spec.md Models and domain boundaries. Compare real workflow gates and
simulated effect traces with a separate transition table. Cover prepare identity, attestation reuse versus missing
proof, verification before publication, published flag, cancellation, stage failure and all notes prerequisites.
Interrupt before and after simulated effects and assert replay never duplicates completed work.

**Step 4: Verify the restored result**

Run `node --test .github/tools/src/scripts/release-transition.test.ts`. Expect exit 0, positive test count, zero
failures and the retained control to reject its broken fixture.

</details>

## S3

**Title:** Shell agreement and guard invariants

**Outcome:** Interpreter comparisons and seeded wrapper checks catch decision drift.

**Scope:** #112 and #113, SC2. Includes required interpreter selection.

**Dependencies:** none

**Lane:** yes

### Task 8: Record literal POSIX vectors

**ID:** task-8

**Dependencies:** none

**Parallel group:** A

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — TM-01

**Covers:** spec.md Success Criteria 2, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/shellwords/posix_vector_test.go`
- Test: `hooks/go/internal/shellwords/posix_vector_test.go`

**Acceptance Criteria:**

- [ ] Run only reviewed inert recorder fixtures under explicit sh and bash paths.
- [ ] `go test -C hooks/go -count=1 ./internal/shellwords` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Record literal POSIX vectors</summary>

**Step 1: Write the failing test**

`hooks/go/internal/shellwords/posix_vector_test.go` — Alter a recorded empty argument and require the comparison to
identify its index.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/shellwords`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/hookutil/hookutiltest/interpreter.go:36` and spec.md Independent decisions. Run only reviewed
inert recorder fixtures under explicit sh and bash paths. Preserve order, empty values, escaping, quotes, continuations
and multiple commands. Compare literal vectors with Parse. Disable profiles, isolate environment and cwd, and prove
harmless ambient sentinels never run.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/shellwords`. Expect exit 0, ok for each named package and the retained
control to reject its broken fixture.

</details>

### Task 9: Compare PowerShell literals

**ID:** task-9

**Dependencies:** none

**Parallel group:** A

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — TM-01

**Covers:** spec.md Success Criteria 2, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/shellwords/pwsh_vector_test.go`
- Test: `hooks/go/internal/shellwords/pwsh_vector_test.go`

**Acceptance Criteria:**

- [ ] Use an explicit no-profile pwsh invocation with fixed ParseInput logic and inert fixture data.
- [ ] `go test -C hooks/go -count=1 ./internal/shellwords` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Compare PowerShell literals</summary>

**Step 1: Write the failing test**

`hooks/go/internal/shellwords/pwsh_vector_test.go` — Replace a literal AST argument with a different value. Expect a
vector mismatch.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/shellwords`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/shellwords/words.go:410` and spec.md Independent decisions. Use an explicit no-profile pwsh
invocation with fixed ParseInput logic and inert fixture data. Check ordered literal arguments, multiline text, quoting,
empty values and parse errors without evaluating fixture text. Test the isolated recorder identity and ambient sentinels
independently.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/shellwords`. Expect exit 0, ok for each named package and the retained
control to reject its broken fixture.

</details>

### Task 10: Distinguish opaque cases from harness failures

**ID:** task-10

**Dependencies:** task-8, task-9

**Parallel group:** B

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — provider decision

**Covers:** spec.md Success Criteria 2, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/go/cmd/hook/opaque_contract_test.go`
- Test: `hooks/go/cmd/hook/opaque_contract_test.go`

**Acceptance Criteria:**

- [ ] Exercise grouped guards with reviewed parse-only examples.
- [ ] `go test -C hooks/go -count=1 ./cmd/hook` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Distinguish opaque cases from harness failures</summary>

**Step 1: Write the failing test**

`hooks/go/cmd/hook/opaque_contract_test.go` — Label a supported literal opaque or simulate a missing required recorder.
Neither may count as agreement.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./cmd/hook`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/cmd/hook/outcome_proof_test.go:29` and spec.md Independent decisions. Exercise grouped guards with
reviewed parse-only examples. Check POSIX syntax and PowerShell diagnostics only. Require opacity and denial when no
complete independent vector exists, transparency for known literals, explicit optional skips and hard errors for missing
required tools. Never execute generated text.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./cmd/hook`. Expect exit 0, ok for each named package and the retained control to
reject its broken fixture.

</details>

### Task 11: Preserve command guard decisions

**ID:** task-11

**Dependencies:** none

**Parallel group:** A

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — guard semantics

**Covers:** spec.md Success Criteria 2, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/commandguard/wrapper_property_test.go`
- Test: `hooks/go/internal/commandguard/wrapper_property_test.go`

**Acceptance Criteria:**

- [ ] Use seeded standard-library combinations of existing inert labeled cases with sudo, env, conjunction, sequence,
      subshell and literal bash wrappers where applicable.
- [ ] `go test -C hooks/go -count=1 ./internal/commandguard` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Preserve command guard decisions</summary>

**Step 1: Write the failing test**

`hooks/go/internal/commandguard/wrapper_property_test.go` — Flip one expected denial while retaining an allowed control.
Require a seed-indexed failure.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/commandguard`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/commandguard/commandguard_test.go:1` and spec.md Independent decisions. Use seeded
standard-library combinations of existing inert labeled cases with sudo, env, conjunction, sequence, subshell and
literal bash wrappers where applicable. Compare decisions without executing commands. Record seed and case index and
replay twice.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/commandguard`. Expect exit 0, ok for each named package and the retained
control to reject its broken fixture.

</details>

### Task 12: Preserve release guard decisions

**ID:** task-12

**Dependencies:** none

**Parallel group:** A

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — guard semantics

**Covers:** spec.md Success Criteria 2, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/releaseguard/wrapper_property_test.go`
- Test: `hooks/go/internal/releaseguard/wrapper_property_test.go`

**Acceptance Criteria:**

- [ ] Generate the same six applicable wrapper families over independently labeled releaseguard fixtures.
- [ ] `go test -C hooks/go -count=1 ./internal/releaseguard` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Preserve release guard decisions</summary>

**Step 1: Write the failing test**

`hooks/go/internal/releaseguard/wrapper_property_test.go` — Remove an expected denial in the simulated decision trace.
Require the exact case to fail.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/releaseguard`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/releaseguard/releaseguard_test.go:1` and spec.md Independent decisions. Generate the same six
applicable wrapper families over independently labeled releaseguard fixtures. Exercise both allowed and denied controls
and a boundary case. Compare decisions on repeated seeds without executing commands or contacting a service.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/releaseguard`. Expect exit 0, ok for each named package and the retained
control to reject its broken fixture.

</details>

### Task 13: Require the interpreter matrix

**ID:** task-13

**Dependencies:** task-10, task-11, task-12

**Parallel group:** C

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — platform coverage

**Covers:** spec.md Success Criteria 2, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/ci-interpreters.test.ts`
- Modify: `.github/workflows/validate.yml`
- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Test: `.github/tools/src/scripts/ci-interpreters.test.ts`

**Acceptance Criteria:**

- [ ] Require sh, bash and pwsh in the Ubuntu Go tests leg and preserve existing requirements elsewhere.
- [ ] `node --test .github/tools/src/scripts/ci-interpreters.test.ts .github/tools/src/scripts/ci-workflow.test.ts`
      returns exit 0, positive test count, zero failures.

**Steps:**

<details>
<summary>Steps 1-4: Require the interpreter matrix</summary>

**Step 1: Write the failing test**

`.github/tools/src/scripts/ci-interpreters.test.ts` — Remove pwsh from required Go coverage in a workflow fixture.
Expect a missing-interpreter failure.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/scripts/ci-interpreters.test.ts .github/tools/src/scripts/ci-workflow.test.ts`.
Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `.github/workflows/validate.yml:512` and spec.md Independent decisions. Require sh, bash and pwsh in the Ubuntu
Go tests leg and preserve existing requirements elsewhere. Check required absence fails, optional absence reports a skip
and all three vector suites actually participate. Keep existing platform selection. Update the existing workflow
interpreter table and missing-tool controls at job scope.

**Step 4: Verify the restored result**

Run `node --test .github/tools/src/scripts/ci-interpreters.test.ts .github/tools/src/scripts/ci-workflow.test.ts`.
Expect exit 0, positive test count, zero failures and the retained control to reject its broken fixture.

</details>

## S4

**Title:** Closed hook domains

**Outcome:** Invalid domain mixing fails while provider and log representations remain stable.

**Scope:** #117, SC5. Capture the contract before migrating its owners.

**Dependencies:** none

**Lane:** yes

### Task 14: Inventory closed decisions

**ID:** task-14

**Dependencies:** none

**Parallel group:** A

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — domain boundaries

**Covers:** spec.md Success Criteria 5, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/contract/domain_inventory_test.go`
- Create: `hooks/go/domain-inventory.md`
- Test: `hooks/go/internal/contract/domain_inventory_test.go`

**Acceptance Criteria:**

- [ ] Enumerate closed decision fields and construction sites across affected packages with Go syntax inspection and a
      reviewed inventory.
- [ ] `go test -C hooks/go -count=1 ./internal/contract` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Inventory closed decisions</summary>

**Step 1: Write the failing test**

`hooks/go/internal/contract/domain_inventory_test.go` — Omit a known closed choice from the inventory and expect its
source location.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/contract`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/contract/outcome.go:19` and spec.md Models and domain boundaries. Enumerate closed decision
fields and construction sites across affected packages with Go syntax inspection and a reviewed inventory. Distinguish
wire strings, open labels and already typed values. Record exceptions and reasons, provider snapshots, rank and
invalid-value expectations before edits. Unclassified candidates fail the check.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/contract`. Expect exit 0, ok for each named package and the retained
control to reject its broken fixture.

</details>

### Task 15: Constrain outcome construction

**ID:** task-15

**Dependencies:** task-14

**Parallel group:** B

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — provider compatibility

**Covers:** spec.md Success Criteria 5, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/contract/outcome_test.go`
- Modify: `hooks/go/internal/contract/outcome.go`
- Test: `hooks/go/internal/contract/outcome_test.go`

**Acceptance Criteria:**

- [ ] Give the five kinds distinct internal typed values and controlled conversions.
- [ ] `go test -C hooks/go -count=1 ./internal/contract ./internal/provider ./internal/checkrun` returns exit 0, ok for
      each named package.

**Steps:**

<details>
<summary>Steps 1-4: Constrain outcome construction</summary>

**Step 1: Write the failing test**

`hooks/go/internal/contract/outcome_test.go` — An internal outcome built from an arbitrary string must fail isolated
compilation for a type error. Confirm its valid counterpart compiles.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/contract ./internal/provider ./internal/checkrun`. Expect a nonzero result
from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/contract/outcome.go:25` and spec.md Models and domain boundaries. Give the five kinds distinct
internal typed values and controlled conversions. Preserve the public string view, payloads, invalid zero value and
unknown rejection. Compare provider output and fold behavior with inventory snapshots.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/contract ./internal/provider ./internal/checkrun`. Expect exit 0, ok for
each named package and the retained control to reject its broken fixture.

</details>

### Task 16: Constrain command severity

**ID:** task-16

**Dependencies:** task-14

**Parallel group:** B

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — decision ranking

**Covers:** spec.md Success Criteria 5, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/commandguard/severity_test.go`
- Modify: `hooks/go/internal/commandguard/severity.go`
- Modify: `hooks/go/internal/commandguard/rules.go`
- Modify: `hooks/go/internal/commandguard/patterns.go`
- Modify: `hooks/go/internal/commandguard/reporting.go`
- Modify: `hooks/go/internal/commandguard/commandguard.go`
- Modify: `hooks/go/internal/commandguard/mcp.go`
- Modify: `hooks/go/internal/commandguard/rules_test.go`
- Modify: `hooks/go/internal/commandguard/commandguard_test.go`
- Modify: `hooks/go/internal/commandguard/mcp_test.go`
- Modify: `hooks/go/internal/commandguard/guardlog_test.go`
- Modify: `hooks/go/internal/commandguard/destructive_test.go`
- Modify: `hooks/go/internal/commandguard/hookedit_shell_test.go`
- Modify: `hooks/go/internal/commandguard/sql_test.go`
- Modify: `hooks/go/internal/commandguard/workflow_settings_test.go`
- Test: `hooks/go/internal/commandguard/severity_test.go`

**Acceptance Criteria:**

- [ ] Type command severity through registry, pattern, matching and reporting paths.
- [ ] `go test -C hooks/go -count=1 ./internal/commandguard` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Constrain command severity</summary>

**Step 1: Write the failing test**

`hooks/go/internal/commandguard/severity_test.go` — Show that a mixed-domain assignment currently compiles and make that
test fail until rejected for the intended type reason.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/commandguard`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/commandguard/severity.go:18` and spec.md Models and domain boundaries. Type command severity
through registry, pattern, matching and reporting paths. Reject invalid inputs where converted. Retain advisory
behavior, ranking, first winner for ties and log strings. Check valid compilation alongside the isolated invalid
fixture.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/commandguard`. Expect exit 0, ok for each named package and the retained
control to reject its broken fixture.

</details>

### Task 17: Constrain secret finding severity

**ID:** task-17

**Dependencies:** task-14

**Parallel group:** B

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — sensitive output

**Covers:** spec.md Success Criteria 5, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/secretsguard/secretsguard_test.go`
- Modify: `hooks/go/internal/secretsguard/paths.go`
- Modify: `hooks/go/internal/secretsguard/secretsguard.go`
- Test: `hooks/go/internal/secretsguard/secretsguard_test.go`

**Acceptance Criteria:**

- [ ] Constrain finding, credential and pattern severity with explicit conversion at the incoming pattern boundary.
- [ ] `go test -C hooks/go -count=1 ./internal/secretsguard` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Constrain secret finding severity</summary>

**Step 1: Write the failing test**

`hooks/go/internal/secretsguard/secretsguard_test.go` — Mix a foreign kind with a local finding and expect only the
invalid compilation fixture to fail.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/secretsguard`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/secretsguard/paths.go:21` and spec.md Models and domain boundaries. Constrain finding,
credential and pattern severity with explicit conversion at the incoming pattern boundary. Preserve sort order, log
labels and redacted output. Exercise unknown labels and compare snapshots with only synthetic values.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/secretsguard`. Expect exit 0, ok for each named package and the retained
control to reject its broken fixture.

</details>

### Task 18: Audit remaining construction sites

**ID:** task-18

**Dependencies:** task-15, task-16, task-17

**Parallel group:** C

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — type enforcement

**Covers:** spec.md Success Criteria 5, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/contract/domain_inventory_test.go`
- Modify: `hooks/go/domain-inventory.md`
- Modify: `hooks/SHA256SUMS`
- Test: `hooks/go/internal/contract/domain_inventory_test.go`

**Acceptance Criteria:**

- [ ] Reconcile all entries against typed implementations and justified exceptions.
- [ ] `go test -C hooks/go -count=1 ./internal/contract` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Audit remaining construction sites</summary>

**Step 1: Write the failing test**

`hooks/go/internal/contract/domain_inventory_test.go` — Leave one inventory decision unresolved. Require the inventory
gate to identify it.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/contract`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/contract/outcome.go:32` and spec.md Models and domain boundaries. Reconcile all entries
against typed implementations and justified exceptions. Assert zero unsafe unclassified sites. If the audit finds
another unsafe domain, stop this gate and add its exact inventory paths and mixed-type control via a scoped plan
amendment before delivery. Do not accept an exception for a required conversion.

Run the S4 manifest checkpoint before task-19. A stale manifest must fail the comparison on the first production delta.
Retain the clean rebuild evidence.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/contract`. Expect exit 0, ok for each named package and the retained
control to reject its broken fixture.

</details>

## S5

**Title:** Portable work limits

**Outcome:** All three Go test platforms enforce frozen allocation and work ceilings.

**Scope:** #116, SC6. Integrate after S3 and S4 to serialize workflow and manifest edits.

**Dependencies:** S3, S4

### Task 19: Record allocation baselines

**ID:** task-19

**Dependencies:** task-13, task-18

**Parallel group:** D

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — platform baselines

**Covers:** spec.md Success Criteria 6, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/shellwords/budget_fixture_test.go`
- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Modify: `.github/workflows/validate.yml`
- Test: `hooks/go/internal/shellwords/budget_fixture_test.go`

**Acceptance Criteria:**

- [ ] Recreate the three approved input families at 16, 32 and 64 KiB.
- [ ] `go test -C hooks/go -count=1 ./internal/shellwords && node --test .github/tools/src/scripts/ci-workflow.test.ts`
      returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Record allocation baselines</summary>

**Step 1: Write the failing test**

`hooks/go/internal/shellwords/budget_fixture_test.go` — Use a fixture returning no invocations and require the fixture
integrity assertion to fail.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/shellwords && node --test .github/tools/src/scripts/ci-workflow.test.ts`.
Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/shellwords/script_scan_bench_test.go:15` and spec.md Deterministic work and CI cost. Recreate
the three approved input families at 16, 32 and 64 KiB. Verify actual lengths, expected vectors and scan results.
Capture ten warmed AllocsPerRun repetitions in each of five clean processes per Go platform before instrumentation. Keep
immutable raw samples tied to revision and toolchain. Expose raw samples in ordinary verbose test output for collection
by the existing platform matrix. Add a calibration-only uninstrumented test step in the full matrix with five separate
Go invocations and verbose output. Explicitly collect the pre-change samples before merging tasks 20 and 21. Keep the
step available for the combined rerun before task 22 freezes the results.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/shellwords && node --test .github/tools/src/scripts/ci-workflow.test.ts`.
Expect exit 0, ok for each named package and the retained control to reject its broken fixture.

</details>

### Task 20: Count parser visits

**ID:** task-20

**Dependencies:** task-19

**Parallel group:** E

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — parser accounting

**Covers:** spec.md Success Criteria 6, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/shellwords/parser_work_test.go`
- Modify: `hooks/go/internal/shellwords/words.go`
- Modify: `hooks/go/internal/shellwords/script.go`
- Modify: `hooks/go/internal/shellwords/script_limits.go`
- Modify: `hooks/go/internal/shellwords/script_line.go`
- Modify: `hooks/go/internal/shellwords/script_args.go`
- Modify: `hooks/go/internal/shellwords/heredoc.go`
- Modify: `hooks/go/internal/shellwords/heredoc_view.go`
- Test: `hooks/go/internal/shellwords/parser_work_test.go`

**Acceptance Criteria:**

- [ ] Thread optional invocation-local observation through parser forks, tokenization, nested commands and rescans.
- [ ] `go test -C hooks/go -count=1 ./internal/shellwords` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Count parser visits</summary>

**Step 1: Write the failing test**

`hooks/go/internal/shellwords/parser_work_test.go` — An extra traversal with unchanged output must raise a visit count.
Confirm the control fails with counters disconnected.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/shellwords`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/shellwords/words.go:467` and spec.md Deterministic work and CI cost. Thread optional
invocation-local observation through parser forks, tokenization, nested commands and rescans. Count visits and submitted
bytes independently. Compare ordinary and observed vectors and check no shared mutable counters under concurrent calls.

Start counting before body stripping. Follow script.go:302 through script_limits.go:42, script_line.go:55,
heredoc.go:170, heredoc_view.go:54 and script_args.go:328. Include whole-input prescan, raw body traversal, parameter
scans and nested visits. Repeat one pre-strip pass in a control with unchanged output. Require a work excess even when
the stripped command is tiny. Task 21 owns only the independent text scanner.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/shellwords`. Expect exit 0, ok for each named package and the retained
control to reject its broken fixture.

</details>

### Task 21: Count scanner work

**ID:** task-21

**Dependencies:** task-19

**Parallel group:** E

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — scanner accounting

**Covers:** spec.md Success Criteria 6, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/shellwords/scanner_work_test.go`
- Modify: `hooks/go/internal/shellwords/script_pinned.go`
- Test: `hooks/go/internal/shellwords/scanner_work_test.go`

**Acceptance Criteria:**

- [ ] Observe initial, continuation and repeated scans including inner visits, per invocation.
- [ ] `go test -C hooks/go -count=1 ./internal/shellwords` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Count scanner work</summary>

**Step 1: Write the failing test**

`hooks/go/internal/shellwords/scanner_work_test.go` — Resubmit one line in a controlled traversal. Require a byte and
line count mismatch even without allocation growth.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/shellwords`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/shellwords/script_pinned.go:409` and spec.md Deterministic work and CI cost. Observe initial,
continuation and repeated scans including inner visits, per invocation. Test stable results, zero overhead in the
disabled path by allocation comparison, and equal decisions with measurement enabled.

Keep scanner instrumentation local to script_pinned.go. Confirm the combined task-20 path sees each prescan and body
pass separately before calibration.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/shellwords`. Expect exit 0, ok for each named package and the retained
control to reject its broken fixture.

</details>

### Task 22: Freeze calibrated work limits

**ID:** task-22

**Dependencies:** task-20, task-21

**Parallel group:** F

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — cross-platform gate

**Covers:** spec.md Success Criteria 6, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/shellwords/budget_limits_test.go`
- Create: `hooks/go/internal/shellwords/testdata/work-budgets.json`
- Create: `hooks/go/work-budgets.md`
- Modify: `hooks/SHA256SUMS`
- Test: `hooks/go/internal/shellwords/budget_limits_test.go`

**Acceptance Criteria:**

- [ ] Collect five independent ten-repetition samples per platform on combined code.
- [ ] `go test -C hooks/go -count=1 ./internal/shellwords` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Freeze calibrated work limits</summary>

**Step 1: Write the failing test**

`hooks/go/internal/shellwords/budget_limits_test.go` — With synthetic samples, reject a missing platform, unstable work,
a one-unit excess and a nonzero allocation against zero.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/shellwords`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/shellwords/perf_regression_test.go:524` and spec.md Deterministic work and CI cost. Collect
five independent ten-repetition samples per platform on combined code. Require parity with pre-change controls and
investigate regressions before freezing. Bind per-case ceilings to the approved maximum and rounding rules. Preserve
work maxima without slack. Check exact boundary passes and forbid CI self-updates. Document procedure, toolchain,
headroom and review evidence. Use the task-19 calibration step in the normal tests matrix on a calibration revision to
gather samples before checking in ceilings. Require uninstrumented sampling on Ubuntu as well.

Before collecting the combined samples above, complete the S5 manifest checkpoint. Test the real warmed measurement with
an escaping allocation on every invocation of the zero-allocation direct scan fixture. Retain the value through the
measurement, compare unchanged scanner decisions, require a positive measured delta and rejection by the frozen zero
ceiling. Restore the ordinary scan and require zero again. If platform calibration shows a nonzero ceiling, retain
enough escaping allocations to exceed the actual limit by at least one and verify the restored measurement passes. Never
substitute fabricated measurements for this check.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/shellwords`. Expect exit 0, ok for each named package and the retained
control to reject its broken fixture.

</details>

### Task 23: Enforce the uninstrumented CI gate

**ID:** task-23

**Dependencies:** task-22

**Parallel group:** G

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — platform runner

**Covers:** spec.md Success Criteria 6, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/scripts/ci-hooks-test.test.ts`
- Modify: `.github/tools/src/scripts/ci-hooks-test.ts`
- Modify: `.github/workflows/validate.yml`
- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Test: `.github/tools/src/scripts/ci-hooks-test.test.ts`

**Acceptance Criteria:**

- [ ] Run the budget suite once without coverage or race on every tests platform, enforce nonempty matching results and
      propagate errors.
- [ ] `node --test .github/tools/src/scripts/ci-hooks-test.test.ts .github/tools/src/scripts/ci-workflow.test.ts`
      returns exit 0, positive test count, zero failures.

**Steps:**

<details>
<summary>Steps 1-4: Enforce the uninstrumented CI gate</summary>

**Step 1: Write the failing test**

`.github/tools/src/scripts/ci-hooks-test.test.ts` — Simulate a missing or skipped budget run and expect the tests leg to
fail.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/scripts/ci-hooks-test.test.ts .github/tools/src/scripts/ci-workflow.test.ts`. Expect
a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `.github/tools/src/scripts/ci-hooks-test.ts:80` and spec.md Deterministic work and CI cost. Run the budget suite
once without coverage or race on every tests platform, enforce nonempty matching results and propagate errors. Keep
Ubuntu coverage, floor and race paths. Verify exact flags and job selection with captured invocations. Remove the
temporary calibration-only workflow step after retaining both datasets.

**Step 4: Verify the restored result**

Run `node --test .github/tools/src/scripts/ci-hooks-test.test.ts .github/tools/src/scripts/ci-workflow.test.ts`. Expect
exit 0, positive test count, zero failures and the retained control to reject its broken fixture.

</details>

## S6

**Title:** Fuzz coverage and combined qualification

**Outcome:** Every selected target is accounted for, failures replay safely and CI cost is bounded.

**Scope:** #111 and #124, SC1, SC6–7. Combine all slices and verify the approved stop.

**Dependencies:** S1, S2, S3, S4, S5

### Task 24: Isolate settings resolution

**ID:** task-24

**Dependencies:** task-2, task-3, task-7, task-18, task-23

**Parallel group:** H

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — TM-04

**Covers:** spec.md Success Criteria 1, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/settings/settings_fuzz_test.go`
- Test: `hooks/go/internal/settings/settings_fuzz_test.go`

**Acceptance Criteria:**

- [ ] Add FuzzSettings on fixed synthetic home and workspace fixtures.
- [ ] `go test -C hooks/go -count=1 ./internal/settings` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Isolate settings resolution</summary>

**Step 1: Write the failing test**

`hooks/go/internal/settings/settings_fuzz_test.go` — Vary an ambient sentinel and require identical results. Change the
synthetic setting and require a different expected decision.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/settings`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/settings/load.go:45` and spec.md Active fuzzing and replay, Deterministic work and CI cost and
Verification isolation. Add FuzzSettings on fixed synthetic home and workspace fixtures. Cover empty, invalid and valid
settings with repeated isolated resolutions. Prevent fallback to ambient configuration and replay the marker control
without printing input.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/settings`. Expect exit 0, ok for each named package and the retained
control to reject its broken fixture.

</details>

### Task 25: Check path-shape stability

**ID:** task-25

**Dependencies:** task-2, task-3, task-7, task-18, task-23

**Parallel group:** H

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — host semantics

**Covers:** spec.md Success Criteria 1, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/pathshape/path_fuzz_test.go`
- Test: `hooks/go/internal/pathshape/path_fuzz_test.go`

**Acceptance Criteria:**

- [ ] Add FuzzPathShape for empty, native, foreign and mixed separators.
- [ ] `go test -C hooks/go -count=1 ./internal/pathshape` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Check path-shape stability</summary>

**Step 1: Write the failing test**

`hooks/go/internal/pathshape/path_fuzz_test.go` — Change one expected classification under a simulated host and require
an indexed seed mismatch.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./internal/pathshape`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/internal/pathshape/pathshape.go:38` and spec.md Active fuzzing and replay, Deterministic work and CI
cost and Verification isolation. Add FuzzPathShape for empty, native, foreign and mixed separators. Compare repeat calls
on explicit host values against independently labeled examples, with no filesystem reads. Fail on panic or
nondeterminism.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./internal/pathshape`. Expect exit 0, ok for each named package and the retained
control to reject its broken fixture.

</details>

### Task 26: Exercise grouped pre-tool decisions

**ID:** task-26

**Dependencies:** task-24, task-25

**Parallel group:** I

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — provider boundary

**Covers:** spec.md Success Criteria 1, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/go/cmd/hook/grouped_fuzz_test.go`
- Test: `hooks/go/cmd/hook/grouped_fuzz_test.go`

**Acceptance Criteria:**

- [ ] Add FuzzGroupedPreTool through the real grouped entry using isolated controlled dependencies.
- [ ] `go test -C hooks/go -count=1 ./cmd/hook` returns exit 0, ok for each named package.

**Steps:**

<details>
<summary>Steps 1-4: Exercise grouped pre-tool decisions</summary>

**Step 1: Write the failing test**

`hooks/go/cmd/hook/grouped_fuzz_test.go` — Replace a denial with a pass or include the synthetic marker in the result.
Require the named assertion without raw payload output.

**Step 2: Verify the failure**

Run `go test -C hooks/go -count=1 ./cmd/hook`. Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `hooks/go/cmd/hook/outcome_proof_test.go:29` and spec.md Active fuzzing and replay, Deterministic work and CI
cost and Verification isolation. Add FuzzGroupedPreTool through the real grouped entry using isolated controlled
dependencies. Exercise valid, empty, malformed and invalid-field envelopes, distinguish single-check errors and deny
defaults, repeat normalized outcomes and check secret non-echo. Never dispatch payload commands.

**Step 4: Verify the restored result**

Run `go test -C hooks/go -count=1 ./cmd/hook`. Expect exit 0, ok for each named package and the retained control to
reject its broken fixture.

</details>

### Task 27: Reconcile active targets and shares

**ID:** task-27

**Dependencies:** task-26

**Parallel group:** J

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — target inventory

**Covers:** spec.md Success Criteria 1, spec.md Success Criteria 6, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/ci-fuzz.test.ts`
- Create: `.github/tools/src/scripts/ci-fuzz.ts`
- Test: `.github/tools/src/scripts/ci-fuzz.test.ts`

**Acceptance Criteria:**

- [ ] Discover package-qualified Go fuzz names via Go listing.
- [ ] `node --test .github/tools/src/scripts/ci-fuzz.test.ts` returns exit 0, positive test count, zero failures.

**Steps:**

<details>
<summary>Steps 1-4: Reconcile active targets and shares</summary>

**Step 1: Write the failing test**

`.github/tools/src/scripts/ci-fuzz.test.ts` — Remove a discovered target, repeat one or assign zero time. Require
inventory or budget failure.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/scripts/ci-fuzz.test.ts`. Expect a nonzero result from the specific control in
step 1.

**Step 3: Implement the contract**

Follow `.github/workflows/validate.yml:577` and spec.md Active fuzzing and replay, Deterministic work and CI cost and
Verification isolation. Discover package-qualified Go fuzz names via Go listing. Include the original six and all four
new targets. Sort and allocate integer milliseconds per the spec. Test equal and uneven splits, empty inventory, both
calendar budgets, duplicate names across packages and deterministic order.

**Step 4: Verify the restored result**

Run `node --test .github/tools/src/scripts/ci-fuzz.test.ts`. Expect exit 0, positive test count, zero failures and the
retained control to reject its broken fixture.

</details>

### Task 28: Run and account for every target

**ID:** task-28

**Dependencies:** task-27

**Parallel group:** K

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — CI execution

**Covers:** spec.md Success Criteria 6, spec.md Success Criteria 1, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/scripts/ci-fuzz.test.ts`
- Modify: `.github/tools/src/scripts/ci-fuzz.ts`
- Test: `.github/tools/src/scripts/ci-fuzz.test.ts`

**Acceptance Criteria:**

- [ ] Run each exact package and name once with its share, preserving failures.
- [ ] `node --test .github/tools/src/scripts/ci-fuzz.test.ts` returns exit 0, positive test count, zero failures.

**Steps:**

<details>
<summary>Steps 1-4: Run and account for every target</summary>

**Step 1: Write the failing test**

`.github/tools/src/scripts/ci-fuzz.test.ts` — Simulate a skipped target and a failed process followed by success.
Neither may turn the aggregate green.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/scripts/ci-fuzz.test.ts`. Expect a nonzero result from the specific control in
step 1.

**Step 3: Implement the contract**

Follow `.github/workflows/validate.yml:579` and spec.md Active fuzzing and replay, Deterministic work and CI cost and
Verification isolation. Run each exact package and name once with its share, preserving failures. Distinguish build,
startup, requested search and total duration. Emit complete per-target results with package, corpus ID and safe replay
command. Check fake process arguments and controlled outcomes without using private inputs.

**Step 4: Verify the restored result**

Run `node --test .github/tools/src/scripts/ci-fuzz.test.ts`. Expect exit 0, positive test count, zero failures and the
retained control to reject its broken fixture.

</details>

### Task 29: Restrict crash artifact collection

**ID:** task-29

**Dependencies:** task-27

**Parallel group:** K

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — TM-03

**Covers:** spec.md Success Criteria 1, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/ci-crashers.test.ts`
- Create: `.github/tools/src/scripts/ci-crashers.ts`
- Test: `.github/tools/src/scripts/ci-crashers.test.ts`

**Acceptance Criteria:**

- [ ] Capture the pre-run corpus inventory and accept only fresh regular synthetic crash inputs from the expected
      package and target into an empty run-specific directory.
- [ ] `node --test .github/tools/src/scripts/ci-crashers.test.ts` returns exit 0, positive test count, zero failures.

**Steps:**

<details>
<summary>Steps 1-4: Restrict crash artifact collection</summary>

**Step 1: Write the failing test**

`.github/tools/src/scripts/ci-crashers.test.ts` — Introduce a pre-existing file, link, unexpected file and synthetic log
marker in isolated controls. Require rejection before export.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/scripts/ci-crashers.test.ts`. Expect a nonzero result from the specific control in
step 1.

**Step 3: Implement the contract**

Follow `.github/workflows/validate.yml:589` and spec.md Active fuzzing and replay, Deterministic work and CI cost and
Verification isolation. Capture the pre-run corpus inventory and accept only fresh regular synthetic crash inputs from
the expected package and target into an empty run-specific directory. Preserve replay paths and sanitize diagnostics.
Verify collection failure never hides a target failure and replay an accepted synthetic specimen.

Add a named Node test called SyntheticReplay. In a disposable fixture use a fresh synthetic Go corpus file named
replay124 for FuzzFlowRows with one valid row plus a duplicate header. Pass it through the real collector, restore the
relative corpus path in a temporary module copy, and run the exact replay below. Test-only mutation drops the valid row.
Restore the copied reader before both clean replays. Never modify the original module.

**Step 4: Verify the restored result**

Run `node --test .github/tools/src/scripts/ci-crashers.test.ts`. Expect exit 0, positive test count, zero failures and
the retained control to reject its broken fixture.

</details>

### Task 30: Integrate scheduled receipts and uploads

**ID:** task-30

**Dependencies:** task-28, task-29

**Parallel group:** L

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — CI evidence

**Covers:** spec.md Success Criteria 1, spec.md Success Criteria 6, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/scripts/ci-platforms.test.ts`
- Modify: `.github/tools/src/scripts/ci-platforms.ts`
- Modify: `.github/tools/src/scripts/ci-summary.test.ts`
- Modify: `.github/workflows/validate.yml`
- Modify: `.github/tools/src/scripts/ci-fuzz.ts`
- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Test: `.github/tools/src/scripts/ci-platforms.test.ts`

**Acceptance Criteria:**

- [ ] Replace the two-step assumption with a checked aggregate of all target outcomes.
- [ ] `node --test .github/tools/src/scripts/ci-platforms.test.ts .github/tools/src/scripts/ci-summary.test.ts .github/tools/src/scripts/ci-workflow.test.ts`
      returns exit 0, positive test count, zero failures.

**Steps:**

<details>
<summary>Steps 1-4: Integrate scheduled receipts and uploads</summary>

**Step 1: Write the failing test**

`.github/tools/src/scripts/ci-platforms.test.ts` — Omit one result in a scheduled fixture and require receipt and
summary failure.

**Step 2: Verify the failure**

Run
`node --test .github/tools/src/scripts/ci-platforms.test.ts .github/tools/src/scripts/ci-summary.test.ts .github/tools/src/scripts/ci-workflow.test.ts`.
Expect a nonzero result from the specific control in step 1.

**Step 3: Implement the contract**

Follow `.github/tools/src/scripts/ci-platforms.ts:358` and spec.md Active fuzzing and replay, Deterministic work and CI
cost and Verification isolation. Replace the two-step assumption with a checked aggregate of all target outcomes. Feed
the same aggregate to the workflow and receipt checker. Exercise failure upload from isolated staging, PR selection,
weekly scheduling and missing or unexpected outcomes through summary tests. Preserve unrelated platform contracts.
Replace pinned two-command expectations, outcome IDs, upload path and corresponding negative workflow fixtures in
ci-workflow.test.ts.

**Step 4: Verify the restored result**

Run
`node --test .github/tools/src/scripts/ci-platforms.test.ts .github/tools/src/scripts/ci-summary.test.ts .github/tools/src/scripts/ci-workflow.test.ts`.
Expect exit 0, positive test count, zero failures and the retained control to reject its broken fixture.

</details>

### Task 31: Qualify combined evidence

**ID:** task-31

**Dependencies:** task-30

**Parallel group:** M

**Tier:** Standard

**Role:** support

**Packet review:** yes — hosted qualification

**Covers:** spec.md Success Criteria 7, spec.md Success Criteria 6

**Target model:** gpt-6.3-astra

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/ci-qualification.test.ts`
- Create: `hooks/go/verification.md`
- Test: `.github/tools/src/scripts/ci-qualification.test.ts`

**Acceptance Criteria:**

- [ ] Use existing job metadata in an offline test fixture to demonstrate the comparison and failure rules.
- [ ] `node --test .github/tools/src/scripts/ci-qualification.test.ts` returns exit 0, positive test count, zero
      failures.

**Steps:**

<details>
<summary>Steps 1-4: Qualify combined evidence</summary>

**Step 1: Write the failing test**

`.github/tools/src/scripts/ci-qualification.test.ts` — Reject an incomplete pair set, mismatched environments, an excess
median and a weekly timeout. Require the exact threshold to pass.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/scripts/ci-qualification.test.ts`. Expect a nonzero result from the specific control
in step 1.

**Step 3: Implement the contract**

Follow `.github/tools/src/scripts/ci-platforms.ts:257` and spec.md Active fuzzing and replay, Deterministic work and CI
cost and Verification isolation. Use existing job metadata in an offline test fixture to demonstrate the comparison and
failure rules. Document replay and collection commands. Apply the same checks to the final revision and hosted records
at the verification stop. Keep failed attempts visible and mark unavailable evidence inconclusive. The local fixture
test proves the decision rule only.

**Step 4: Verify the restored result**

Run `node --test .github/tools/src/scripts/ci-qualification.test.ts`. Expect exit 0, positive test count, zero failures
and the retained control to reject its broken fixture.

</details>

## Acceptance Criteria

- [ ] SC1–7 all pass and each negative control fails for the specified reason before restoration.
- [ ] On the combined candidate, run `npm run test:hooks`, `npm run test:tools` and `npm run plugin:validate`. All
      exit 0. Inspect every named test and seed and replay a retained synthetic failure twice in isolated temporary
      state.
- [ ] CI runs full Validate with all areas, including the three required interpreters on Ubuntu, platform tests and
      actual reported outcomes. No original failure is erased by artifact handling.
- [ ] Retain the candidate SHA, commands, observed versus expected results, tool versions, environment, raw samples,
      links to jobs and receipts, restored controls and a clean tracked diff. No real requests, secret data or release
      effects.

## Constraints

- **Implementation targets:** Planning driver gpt-6.3-astra medium on Codex. Standard inherits medium. Deep uses the
  top-clamped same model at high effort. These are requested bindings only. No fallbacks.
- **Performance:** Apply spec.md Deterministic work and CI cost. Five independent runs with ten warmed repetitions each
  per platform. Freeze the ceiling of 1.10 times the maximum allocation count, zero preserved. No slack for work. Active
  search totals 60 seconds outside schedule and 600 seconds weekly.
- **Compatibility:** Preserve public strings and invalid zero semantics. No changes to flow storage, providers or
  publication behavior. No holdout access.
- **Dependencies:** Use Go 1.27.4, Node 26.13.1 and npm 12.2.2 with `npm ci --ignore-scripts` (exit 0). No additional
  packages. Use current pinned actions in .github/workflows/validate.yml. Capture host interpreter versions. The
  approved spec requires the platform interpreters, not a new distribution.
- **Non-goals:** No deployment, publication, platform expansion or unrelated policy changes.
- **Verification stop:** Tasks 1–30 supply required checks. Task 31 supplies the comparison fixture and evidence
  procedure. Require all acceptance checks, full green combined validation and actual external results below. No release
  is authorized.
- **Optional confidence work:** none.
- **User-environment effects:** Local dependencies, compiler caches and isolated test roots only. No ambient
  configuration changes, authentication prompts, browser launches or global installs. Hosted checks belong to CI after
  separately authorized publication.

### Combined replay

Task 31 requires the task-29 control on the candidate. Run
`node --test --test-name-pattern=SyntheticReplay .github/tools/src/scripts/ci-crashers.test.ts`. The test runs `go test
-C hooks/go -count=1 -v -run '^FuzzFlowRows$/^replay124

CI performs the long-running checks. Each task's focused verification is local. Do not block an agent turn waiting for a
schedule. Use the existing manual full matrix on an authorized calibration branch for raw samples, then verify the
frozen values at the final revision. An Ubuntu non-coverage invocation is required even though the ordinary suite
collects coverage. Use the same fixture definitions and toolchain before and after instrumentation. No platform may
silently inherit a local limit.

Compare three successful matched pairs of Ubuntu PR fuzz jobs, including all target searches, by runner image,
toolchain, selection and cache policy. Compare completion minus start, excluding queue time. Record failed attempts
separately. Candidate median must be at most base median plus 30 seconds. Require an actual successful weekly run within
45 minutes and a complete platform receipt. A simulated receipt is useful for testing the checker only. Use the
scheduled revision's tree identity to establish equivalence to the candidate or requalify after any relevant change. A
missing scheduled run, missing platform or absent publication authorization leaves the corresponding evidence pending.
Report local readiness and hosted qualification separately. ./internal/flow` at its disposable repository root. Require
nonzero status and a logical-row mismatch for the mutated reader. Restore the copied source and rerun the same command
twice. Require both named subtest passes, identical logical rows and exit 0. A missing subtest fails the Node check.
Expect one selected passing Node test, no failures and no tracked changes. This supplements the retained artifact from
full CI.

### Hosted evidence boundary

CI performs the long-running checks. Each task's focused verification is local. Do not block an agent turn waiting for a
schedule. Use the existing manual full matrix on an authorized calibration branch for raw samples, then verify the
frozen values at the final revision. An Ubuntu non-coverage invocation is required even though the ordinary suite
collects coverage. Use the same fixture definitions and toolchain before and after instrumentation. No platform may
silently inherit a local limit.

Compare three successful matched pairs of Ubuntu PR fuzz jobs, including all target searches, by runner image,
toolchain, selection and cache policy. Compare completion minus start, excluding queue time. Record failed attempts
separately. Candidate median must be at most base median plus 30 seconds. Require an actual successful weekly run within
45 minutes and a complete platform receipt. A simulated receipt is useful for testing the checker only. Use the
scheduled revision's tree identity to establish equivalence to the candidate or requalify after any relevant change. A
missing scheduled run, missing platform or absent publication authorization leaves the corresponding evidence pending.
Report local readiness and hosted qualification separately.
