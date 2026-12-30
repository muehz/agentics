---
derived-from: none
---

# Verify the evidence behind grader scores

**Goal:** A new skill grade contributes to a verdict only when each of the six scores has a reason and a verifiable citation from that grading attempt.

**Why now:** Decompose revision 5 passed 17 checks and eight assertions, yet scored 3.50. The grader called two explicitly serial tasks concurrent and omitted a reason for the routing score. The engine accepted the response.

**Biggest risk:** A well-formed citation can still support the wrong conclusion. Verify sources mechanically, expose the reasons for review and test interpretation against human-labelled examples. Never award points automatically for reading a file.

**Size:** One delivery with 7 tasks (6 outcome, 1 support) in 7 ordered groups. Tasks 1–6 make up the skeleton path.

**Outcome proof:** `node --test .github/tools/src/evals/run/grader-contract.test.ts` runs the real grading and aggregation paths with local provider doubles. Require exit 0, all named cases executed and no skips. The same passing numbers must be eligible with valid evidence and unscored with one unsupported criterion. Supported assertion outcomes must survive both paths. A well-supported low score must still yield `needs-revision`.

**Skeleton path:** task-1 → task-2 → task-3 → task-4 → task-5 → task-6. Task-7 documents the contract and compares retained runs after the proof works.

**Dispatch surface:** T3 Code on Codex, `gpt-6.3-astra` high for implementation and independent review, no fallback. No live subject or grader in this plan.

**Scope:**

- **In scope:** Separate skill graders for run, cycle and workspace, including control arms, reader and direct-file providers, retries, chunks and reused retained results.
- **Out of scope:** Changes to skills, live banks, observation grading, model selection, thresholds, weights, provider infrastructure, remote branches, publication, qualification or stamps.
- **Non-negotiables:** Leave the Decompose repair and its stop intact. Preserve all captures. No holdout access, paid calls, automatic regrading or new retry budget.

## Task index

| ID | Task | Role | Tier | Target model | Effort | Dependencies | Parallel group |
| --- | --- | --- | --- | --- | --- | --- | --- |
| task-1 | Define six evidence records | outcome | Deep | gpt-6.3-astra | high | none | A |
| task-2 | Bind citations to the actual turn | outcome | Deep | gpt-6.3-astra | high | task-1 | B |
| task-3 | Verify governing sources and reads | outcome | Deep | gpt-6.3-astra | high | task-2 | C |
| task-4 | Preserve evidence through storage and chunks | outcome | Deep | gpt-6.3-astra | high | task-3 | D |
| task-5 | Exclude unsupported scores while preserving assertions | outcome | Deep | gpt-6.3-astra | high | task-4 | E |
| task-6 | Enforce the contract on live grades | outcome | Deep | gpt-6.3-astra | high | task-5 | F |
| task-7 | Document and audit historical behavior | support | Deep | gpt-6.3-astra | high | task-6 | G |

## Provenance

- **Challenged:** yes 2026-12-29
- **Result:** pass
- **Coverage:** n/a — standalone inline request following diagnosis. No sibling spec or intent. Requirements map to tasks below.

<details>
<summary>Provenance record</summary>

- **Written by:** `decompose` v4.28.2
- **Validated:** 2026-12-29, rows 1-10 all run
- **Plan review:** REVISE — 0 critical, 4 important, 1 minor, 1 informational, rev 1, run 1, independent.
- **Review correction:** Important, Constraints. Added the driver, source of the dispatch pin and no-fallback rule. All seven task bindings agree with the index.
- **Review correction:** Important, task-5. Traced the independent pair filter in `runs/configuration-reader.ts` at the execution base. Added direct comparison tests for missing validity, mixed contracts and gaps, including deltas and flags.
- **Review correction:** Important, task-5. Confirmed the current-only stamp check in `metadata/stamp.ts`. A mixed pair blocks comparison, leaving a supported current arm subject to all original stamp rules. No registry write.
- **Review correction:** Important, tasks 2 and 6. Confirmed that provider cleanup precedes grade parsing. Freeze bytes before invoking the grader and check them after cleanup, before publication. Added a test case that removes the stage first.
- **Review correction:** Minor, tasks 1 and 3. Explicit judgement types select which rule citations are required.
- **Plan review finding (presented):** Informational, task-6. Keep provider activation, fixture migration and the regression matrix separately verifiable.
- **Review scope:** All seven tasks and their real execution base.
- **Proportionality:** pass — 6 outcome, 1 support, zero support before proof. Zero unexamined components, zero unmatched defences or undisclosed effects. Required and optional checks separated. No signal fired.

</details>

## Requirements

1. Require exactly one independently checkable rationale per rubric criterion on every new grade. Preserve exact score values and the existing assertion contract.
2. Bind observations and rule citations to evidence the grader actually had for this case, turn, configuration, attempt and chunk. Verify consultation of governing references where telemetry exists.
3. Separate evidence gaps from subject failures. Preserve valid sibling assertions, historical reports, usage and the existing bar. Do not claim that an exact quote proves an interpretation.
4. Reproduce the disputed Decompose findings in offline regressions. Reassess the retained captures without modifying or replacing grades. Keep any fresh model judgment separate and unapproved.

## Plan challenge

**Challenge record:**

1. Checked execution base, branch ownership, validity versus score, evidence visibility, compatibility, provider cost and rollback.
2. 2026-12-29, zero rounds asked. The user requested planning after the grader diagnosis. Earlier decisions retain engine verdicts and paid limits.
3. Proposed default for approval is a shared live grading contract and an offline historical assessment. No new score for an old run.
4. One consolidated change. Validation, source binding and reporting must land together. A prompt-only release could still admit the demonstrated error. No open design question blocks drafting.
5. Rejected a Decompose-specific scoring exception and a blanket read of the entire skill tree. Both would distort cross-skill comparisons. Independent review handles claims that require judgment.

## Approaches considered

**Evidence and scope.** The three saved Decompose happy workspaces at `8ee48ed0`, `c4d02191` and `1eb47f7a` reproduced 3.33, 3.67 and 3.50. The same bank and rubric were served. In the last run the grader read the skill entry point but neither the template nor its reviewer instructions. The staged plan explicitly serialized groups A and B. Turn 2 status included a plan hash even though the new flow rows were missing. An existing draft without approval normally shows blocked readiness. These are distinct findings. The timestamp around a file listing did not establish the duration of the review. No evidence establishes a corrected score.

**Execution base.** Author this proposal separately from the paused skill plan. Execute on a separate local `fix/grader-evidence` branch from verified local main `1580aaffe62443a0959522947987f3470f34dc74`. It contains the sibling-assertion validity work in `3170e86d` absent from the measured checkout. Carry only this plan and its ledger to that checkout, verify exact content and approval hashes there and bind this folder before implementation. Keep the original branch, its work folder and all unrelated changes intact. Reconcile intervening changes to grading, assertion validity or action evidence before editing. Return scope changes for approval. All engine paths below refer to the execution base.

**Architecture.** Add a closed live response field for criterion evidence. Freeze the in-memory sources before the grader runs. After the provider releases its stage, check the reply against those sources and the matching attempt log before publishing the result. Record an engine-owned, versioned assessment on the private card and let the existing aggregate exclude unsupported scenarios. No new service, scorer or store.

**Tech Stack:** TypeScript under Node, the existing provider JSON schemas, grade decoder, packet reader, retained scorecards and `node:test`.

**Existing tools checked:** `.github/tools/src/evals/run/grading-evidence.ts` asks for one cited reason per criterion. `.github/tools/src/evals/results/schema.ts` accepts one nonblank narrative and `.github/tools/src/evals/results/scorecard-parse.ts` checks nonempty evidence. The live parser accepted a generic sentence but rejected an empty field or missing score. Reuse `Criteria`, strict JSON parsing, staged byte maps, reader coverage, chunk identities and the unscored path. Assertion validity addresses individual bank items. It cannot attest to rubric reasons. The observation citation schema belongs to a different transcript format. Leave it alone.

**Principles applied:** `skills/principles/references/fix-root-causes.md` directs the change to the shared grade boundary where generic evidence got through. `skills/principles/references/prove-it-works.md` requires a counterexample through the real run and report path, including a failing negative control when the check is removed.

### Live contract for tasks 1–6

- Keep the narrative `evidence`, scores, assertion text, feedback and identity fields. Add required `criterion_evidence` to new grader replies only. Use the exact six keys from `results/scorecard.ts`. Each entry declares a basis of `rubric`, `bank`, `skill` or `unresolved`, a nonblank reason, an observation and a list of rule citations. Use `skill` for any judgement that depends on an instruction, even when other rules also apply. An observation identifies the actual case, turn and staged source with a short exact quote. When the assertion is absence, cite the observable record that establishes the omission, such as a complete tool inventory. Silence alone cannot prove absence.
- Use exact packet-relative identifiers from the current in-memory evidence map. For responses require a quote from the actual reply on the named turn. Split by the runner's known case and turn boundaries, never by model-authored delimiters. Use workspace outputs only as final-state evidence for the matching workspace. A final diff cannot establish intermediate order. Commands, receipts and dispatches need matching recorded events. Reject blanks, unknown fields, duplicate keys or sources outside the allowed context. Never open a model-supplied path.
- Require a rubric passage on every supported entry. A `bank` judgement also cites the actual assertion or instruction. A `skill` judgement also cites the governing skill or linked reference passage. An `unresolved` entry states the missing proof and creates a gap. No free-text keyword classification. Require a source for the applicable standard in each entry. A rubric or bank citation can justify a rubric or task judgment. It cannot replace skill guidance for a skill-rule claim. Baselines lacking a skill cannot be faulted for failing to follow one. Explain ambiguous or inaccessible rules as unresolved. Keep mandatory rubric citations distinct from the subject evidence. A validator can check these declarations and their provenance. Whether the cited passage actually entails the reason remains a human review question.
- Reader-backed grades require the grader's own successful complete page receipts for each cited file, the target when present and the target-owned references served to the subject for this graded unit. Check the full staged digest and page count against that attempt. Do not require unrelated packet files. Direct-file graders must provide matching excerpts. Record that page-level reading was unobserved and never invent a receipt.
- For a parseable, otherwise valid grade with a missing or invalid criterion record, retain the raw output, scores and independent assertion evidence. Mark the scenario unscored with a specific reason. Never replace a bad score with zero, reweight five criteria or classify this as subject failure. Existing malformed JSON, score, inventory, transport and delivery errors keep their current handling. If no usable card arrived, there are no sibling grades to recover.
- Give the runner sole ownership of `rubric_check` v1 on new retained cards. Store the validated criterion records or explicit gaps with their source identities and reason codes. Keep private quotations and grader prose out of public diagnostics. Preserve the delivery version, assertion assessment and cost accounting separately. Old unmarked captures use their original rules. Omission of the new response field during a live run must never select legacy handling.

## Dependency Graph

task-1 → task-2 → task-3 → task-4 → task-5 → task-6 → task-7. No dependencies on the held Decompose task. No lanes. Use one review group, `grader`, for the integrated contract. A failed prerequisite holds every following task.

## Parallel Groups

| Group | Task | Why it runs alone |
| --- | --- | --- |
| A | task-1 | Defines the evidence format and examples. |
| B | task-2 | Uses that format to bind evidence. |
| C | task-3 | Uses the bound sources to verify reader coverage. |
| D | task-4 | Persists the resulting assessment. |
| E | task-5 | Consumes the persisted assessment in reports. |
| F | task-6 | Activates the contract after all consumers can read it. |
| G | task-7 | Checks the completed behavior against retained evidence. |

## Risk Notes

| Risk | Impact | Mitigation and recovery |
| --- | --- | --- |
| A new live reply silently enters the historical path | High | Require an assessment at publication and exercise a missing-field case. Stop publication of an unassessed new card. |
| A later turn, other arm or failed retry supplies proof | High | Create an attempt-local source map. Reject wrong identity, digest, page or time scope. Keep originals and mark the gap. |
| Good assertions disappear with one bad reason | High | Count supported assertions before excluding a scenario. Keep raw captures. Check mixed and all-gap reports. |
| New schema strains provider limits | Medium | Test actual generated schemas and provider adapters. Preserve existing size caps. Stop on incompatibility or truncation and report the provider. |
| Valid quotes support a false interpretation | High | Compare with human-labelled positive and negative examples before any future qualification. Do not substitute a text matcher for judgment. |

## Standing orders

1. Use `gpt-6.3-astra` at high effort with no fallback for implementation and review. No paid evaluation, automatic regrade, holdout access, publication or merge.

## Divergences

None.

- **2026-12-29, execute wave 6, task-6 files** — Migrated the two live grader doubles in `.github/tools/src/evals/cycle/run-part1.test.ts` and `.github/tools/src/evals/results/chunk-aggregate.test.ts` with commit `f78f2143`. Reason: `npm run test:evals` showed incomplete results in both callers because they independently construct responses. Both focused suites passed after the fixture change. Retained controls and production scope are unchanged. Reconciled: 2026-12-29.

- **2026-12-29, execute wave 6, task-6 files** — Recorded the six approved fixture appendix paths changed by `f78f2143`: `.github/tools/src/evals/cli/verbs/run-progress.test.ts`, `.github/tools/src/evals/cli/verbs/run.test.ts`, `.github/tools/src/evals/cli/verbs/testing/cycle.ts`, `.github/tools/src/evals/cli/verbs/testing/workspace.ts`, `.github/tools/src/evals/compare/provider/responders.ts`, `.github/tools/src/evals/compare/shims/shim.ts`. Reason: the scope audit reads the task file list separately from the fixture appendix. Reconciled: 2026-12-29.

- **2026-12-29, execute wave 5, task-5 files** — Guarded `.github/tools/src/evals/report/previous.ts` and added regressions in `.github/tools/src/evals/report/previous.test.ts` in commit b77a30c5. Reason: The previous-run view computes raw deltas separately. Four cases reproduced unsupported comparisons. All 49 tests passed after correction. Reconciled: 2026-12-29.

- **2026-12-29, execute wave 6, task-6 files** — Updated only the remaining live fixture builders in `.github/tools/src/evals/cli/verbs/aggregate-feedback.test.ts`, `.github/tools/src/evals/cli/verbs/aggregate.test.ts`, `.github/tools/src/evals/cycle/parallel.test.ts`, `.github/tools/src/evals/cli/verbs/testing/cycle.ts` in commit cdee585b. Reason: The full engine suite exposed 20 missing-evidence failures across three test doubles. All 96 cases passed after migration. Reconciled: 2026-12-29.

- **2026-12-29, execute wave 5, task-5 files** — Aligned the historical comparator in `.github/tools/src/evals/baseline/baseline.ts`, `.github/tools/src/evals/baseline/baseline.test.ts`, `.github/tools/src/evals/baseline/card.ts`, `.github/tools/src/evals/baseline/compare.ts`, `.github/tools/src/evals/baseline/compare.test.ts`, `.github/tools/src/evals/results/scorecard-parse.ts` in commit 7b7b5bbc. Reason: Quality review identified a separate baseline card reader. Four mixed and gap cases reproduced unsupported comparisons before correction. Reconciled: 2026-12-29.

- **2026-12-29, execute gate correction, task-2 files** — Added `.github/tools/src/evals/run/empty-inventory.test.ts` in commit 8b7f8507. Reason: Direct checks for explicitly empty command and dispatch records were missing. Reconciled: 2026-12-29.

- **2026-12-29, execute gate correction, task-4 files** — Added `.github/tools/src/evals/run/gap-identity.test.ts` and strengthened the exact source, coverage and live contract expectations in commit bd5d8762. Reason: Gate found that the private gap lost its source. Distinct inputs produced identical failures. Reconciled: 2026-12-29.

- **2026-12-29, execute gate correction, task-4 files** — Added `.github/tools/src/evals/results/gap-source.test.ts` in commit 135942e5. Reason: The private source rules needed individual rejection controls with valid prefixes and UTF-8 byte boundaries. Reconciled: 2026-12-29.

- **2026-12-29, execute gate correction, task-8 files** — User approved the diagnosed Windows repair after task-7. Group H, support, Deep, gpt-6.3-astra high with no fallback. Confine changes to `hooks/go/internal/conformance/compatibility.go`, `hooks/go/internal/conformance/compatibility_process_windows.go`, `hooks/go/internal/conformance/compatibility_process_unix.go`, `hooks/go/internal/conformance/compatibility_process_windows_test.go`, `hooks/go/internal/conformance/module.go` and `hooks/go/internal/conformance/platform_tests_test.go`. Contain Windows compatibility descendants in a Job Object before execution, terminate the tree on cancellation and release handles on every path. Preserve command quoting, streams, timeout semantics, Unix process groups and the existing late-write assertion. Retain the failing test name and useful diagnostics when later output exceeds the 40-line Windows module summary, keeping output bounded. Reproduce the cancellation failure and a buried failure before repair. Run targeted tests repeatedly, check cross-platform builds and rerun branch validation without waiving failures. Force unavailable taskkill with the helper's environment preserved, check started and no late write, and exercise failed setup without leaving a suspended process. Verify a named failure followed by 47 lines and a 40-line cap. Run `go test -C hooks/go -count=3 -run 'TestCompatibility|TestHostTestsWindows' ./internal/conformance`, then `go test -C hooks/go -c -o <scratch> ./internal/conformance` with GOOS linux and darwin, GOARCH amd64 and CGO_ENABLED 0. Account for Go closing the initial thread handle before resuming a suspended process. Reconciled: 2026-12-29.

- **2026-12-29, execute gate correction, task-8 files** — Add `hooks/go/internal/conformance/compatibility_pipe_windows_test.go` for the reviewed cancellation case where the launcher exits and a descendant retains an output pipe. Require the same no-late-write guarantee through pipe drain. Preserve prior test files. Run the new regression on the first implementation and repeat with the corrected Windows runner as part of the focused command above. Reconciled: 2026-12-29.

## Documentation impact

Update `.github/tools/src/evals/docs/ENGINE.md` and `.github/tools/src/evals/docs/CONTRACT.md` for the live response requirements, evidence gaps, legacy compatibility and the limits of automated checks.

## Tasks

All paths are repository-relative. In each task, add the failing test first, run the listed command to observe the named failure, implement the minimum change and rerun. Require exit 0, the named cases executed and no unexpected skips. For every rejection, temporarily disable only its check in the isolated execution checkout, observe the negative test fail for the intended reason, restore it and rerun. Never commit a disabled check. Keep verification and public-safety review separate from each local commit.

### Task 1: Define six evidence records

**ID:** task-1 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** yes — provider response and schema compatibility **Review group:** grader **Covers:** Requirements 1, 3

**Target model:** `gpt-6.3-astra`

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/evals/results/criterion-evidence.ts`, `.github/tools/src/evals/results/criterion-evidence.test.ts`.
- Modify: `.github/tools/src/evals/results/schema.ts`.
- Reference: `.github/tools/src/evals/results/scorecard.ts`, `.github/tools/src/evals/results/output.ts`, `.github/tools/src/evals/run/grading-evidence.ts`.
- Test: `.github/tools/src/evals/results/criterion-evidence.test.ts`, `.github/tools/src/evals/results/schema.test.ts`.

**Reproduction:** The same parser accepted one generic sentence and rejected empty evidence. A single paragraph cannot establish coverage of the six keys.

**Acceptance Criteria:**

- [ ] All six entries validate separately. A missing reason, bare narrative or unknown key produces an attributable gap. Duplicated JSON keys still fail strict decoding. The new schema does not affect observation, assertion tiers or retained output.

**Steps:**

<details>
<summary>Prove the correction for task 1</summary>

1. Test a complete six-key response and a generic paragraph. Omit routing, duplicate a key, add a seventh, supply blank reasons or splice an assertion citation into a criterion. Reject the exact defect. Preserve the existing failure for malformed score values.
2. Define a closed provider schema and validator derived from the engine criterion list. Keep the legacy schema available until activation. Use strict parsing before key folding. Each entry has `basis`, `reason`, one `observation` with case, turn, source and quote, and `rules` with typed rubric, bank or guidance citations. Require at least one rule. Include an explicit unresolved outcome for unavailable proof.
3. Run `node --test .github/tools/src/evals/results/criterion-evidence.test.ts .github/tools/src/evals/results/schema.test.ts`. Require exit 0 after the initial failure and verify the negative control above.

</details>

### Task 2: Bind citations to the actual turn

**ID:** task-2 **Dependencies:** task-1 **Parallel group:** B **Tier:** Deep **Role:** outcome **Packet review:** yes — case identity and grading visibility **Review group:** grader **Covers:** Requirements 1, 2

**Target model:** `gpt-6.3-astra`

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/evals/run/criterion-sources.ts`, `.github/tools/src/evals/run/criterion-sources.test.ts`.
- Modify: `.github/tools/src/evals/run/grading-evidence.ts`, `.github/tools/src/evals/run/run.ts`.
- Reference: `.github/tools/src/evals/run/grading-input.ts`, `.github/tools/src/evals/run/subject-session.ts`.
- Test: `.github/tools/src/evals/run/criterion-sources.test.ts`, `.github/tools/src/evals/run/grading-evidence.test.ts`, `.github/tools/src/evals/run/subject-view.test.ts`.

**Reproduction:** A genuine phrase from another turn could be used to justify a decision before the relevant information arrived.

**Acceptance Criteria:**

- [ ] The same quote is accepted in the correct source and refused under a wrong turn, chunk, retry, case or arm. A workspace record without reliable turn attribution supports only final-state claims. Subject prompts and fixture inputs are byte-identical to the pre-change baseline.

**Steps:**

<details>
<summary>Prove the correction for task 2</summary>

1. Use two cases, two turns and a repeated phrase. Check an invented quote, a later instruction, a reply containing a fake turn delimiter, a mismatched command and a final snapshot offered as an earlier observation. Require a distinct source or scope error.
2. Carry per-turn final reply bytes from the runner alongside the existing subject cases. Before calling the provider, retain a bounded immutable source map of the exact buffers passed to grading. Keep this in memory only until the attempt is assessed. Do not extend the temporary directory lifetime. Reuse the existing receipt and command records. Limit quotes to the identified passage and exact text. Treat a missing link as a gap. Keep paths opaque and scoped to the current attempt. Do not log raw passages.
3. Run `node --test .github/tools/src/evals/run/criterion-sources.test.ts .github/tools/src/evals/run/grading-evidence.test.ts .github/tools/src/evals/run/subject-view.test.ts`. Require exit 0 after the initial failure and verify the negative control above.

</details>

### Task 3: Verify governing sources and reads

**ID:** task-3 **Dependencies:** task-2 **Parallel group:** C **Tier:** Deep **Role:** outcome **Packet review:** yes — separate subject and grader receipts **Review group:** grader **Covers:** Requirements 2, 4

**Target model:** `gpt-6.3-astra`

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/evals/run/grader-coverage.ts`, `.github/tools/src/evals/run/grader-coverage.test.ts`.
- Modify: `.github/tools/src/evals/run/grading-evidence.ts`.
- Reference: `.github/tools/src/evals/reader/coverage.ts`, `.github/tools/src/evals/reader/delivery.ts`, `.github/tools/src/evals/run/grading-input.ts`.
- Test: `.github/tools/src/evals/run/grader-coverage.test.ts`, `.github/tools/src/evals/reader/coverage.test.ts`, `.github/tools/src/evals/run/grading-evidence.test.ts`.

**Reproduction:** The grader challenged the plan template after reading only the skill entry point. The subject had read the template. Its receipts cannot establish grader access.

**Acceptance Criteria:**

- [ ] An unread relevant template blocks a reader-backed grade. An unrelated reference is unnecessary. A direct-file grade needs matching passages and clearly reports that page reads are unobserved. No reference requirement leaks into an absence control.

**Steps:**

<details>
<summary>Prove the correction for task 3</summary>

1. Test full and partial pages, wrong file digest, previous attempt only, subject-only read, listed but unread file, a rule cited from the wrong source and a baseline without guidance. Include a valid direct-file case.
2. Build the applicable path set from the frozen target, subject-served owned references and declared citations. Present the applicable source list to the grader. Use the grader log from this attempt with existing page checks and expected file digests. Treat unavailable, partial and contradictory telemetry separately. Verify exact rule excerpts even on non-reader providers. Distinguish advice from required behavior in the prompt.
3. Run `node --test .github/tools/src/evals/run/grader-coverage.test.ts .github/tools/src/evals/reader/coverage.test.ts .github/tools/src/evals/run/grading-evidence.test.ts`. Require exit 0 after the initial failure and verify the negative control above.

</details>

### Task 4: Preserve evidence through storage and chunks

**ID:** task-4 **Dependencies:** task-3 **Parallel group:** D **Tier:** Deep **Role:** outcome **Packet review:** yes — private evidence and historical compatibility **Review group:** grader **Covers:** Requirements 1, 3

**Target model:** `gpt-6.3-astra`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/results/scorecard.ts`, `.github/tools/src/evals/results/scorecard-parse.ts`, `.github/tools/src/evals/results/chunk-aggregate.ts`.
- Reference: `.github/tools/src/evals/runs/receipts.ts`, `.github/tools/src/evals/results/validity.ts`.
- Test: `.github/tools/src/evals/results/scorecard.test.ts`, `.github/tools/src/evals/results/scorecard-parse.test.ts`, `.github/tools/src/evals/results/chunk-aggregate.test.ts`.

**Reproduction:** The existing merged evidence is truncated narrative. Deriving completeness from that string would lose individual chunk findings.

**Acceptance Criteria:**

- [ ] Legacy bytes round-trip unchanged. Fresh cards preserve six dispositions per graded unit, including every chunk. One unsupported unit cannot disappear at merge. Over-limit input reports an explicit error.

**Steps:**

<details>
<summary>Prove the correction for task 4</summary>

1. Round-trip a valid assessment and a gap, mix good and bad chunks, permute their order, truncate the narrative, and replay a historical unmarked card. Test unknown versions and a partially marked merge.
2. Add the private, optional-on-read `rubric_check` field with strict version decoding and deterministic serialization. Preserve each unit’s identity and gap codes independent of merged narrative truncation. Keep full citations in original private chunk cards. Use bounded summaries on parents. Reject incompatible versions, never silently downgrade. Preserve existing byte limits and delivery digests.
3. Run `node --test .github/tools/src/evals/results/scorecard.test.ts .github/tools/src/evals/results/scorecard-parse.test.ts .github/tools/src/evals/results/chunk-aggregate.test.ts`. Require exit 0 after the initial failure and verify the negative control above.

</details>

### Task 5: Exclude unsupported scores while preserving assertions

**ID:** task-5 **Dependencies:** task-4 **Parallel group:** E **Tier:** Deep **Role:** outcome **Packet review:** yes — publication and comparison eligibility **Review group:** grader **Covers:** Requirements 3, 4

**Target model:** `gpt-6.3-astra`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/results/aggregate.ts`, `.github/tools/src/evals/results/classification.ts`, `.github/tools/src/evals/runs/aggregate.ts`, `.github/tools/src/evals/runs/configuration-reader.ts`.
- Reference: `.github/tools/src/evals/results/bar.ts`, `.github/tools/src/evals/results/validity.ts`, `.github/tools/src/evals/runs/assessment.ts`, `.github/tools/src/evals/metadata/stamp.ts`, `.github/tools/src/evals/results/comparison.ts`, `.github/tools/src/evals/runs/assessment-run.ts`, `.github/tools/src/evals/cycle/run.ts`.
- Test: `.github/tools/src/evals/results/aggregate.test.ts`, `.github/tools/src/evals/results/classification.test.ts`, `.github/tools/src/evals/runs/aggregate.test.ts`, `.github/tools/src/evals/metadata/stamp.test.ts`, `.github/tools/src/evals/runs/configuration-reader.test.ts`.

**Reproduction:** A score can currently pass the threshold even when its rationale omits whole criteria.

**Acceptance Criteria:**

- [ ] Supported low scores still fail the unchanged bar. A gap cannot improve a verdict by dropping a scenario, produce a complete pair or permit stamping. No grader prose is added to public diagnostics. For a supported current arm with a legacy control, require no complete pair, delta or comparison flags. Existing current-only stamp checks in a test double must give exactly the same outcome as for a supported current arm with a matching control. No live stamps.

**Steps:**

<details>
<summary>Prove the correction for task 5</summary>

1. Pair an otherwise high-scoring unsupported scenario with a fully supported sibling and mix passing, failing and disputed assertions. Include all-gap, low but supported, legacy-only and cross-contract comparisons.
2. Count valid assertions before excluding the affected scenario from rubric means. Use the existing unscored and error path, with a separate rubric gap code and criterion name. Keep assertion feedback independent. Block unsupported or mixed-contract pairs at both comparison eligibility and raw configuration filtering, including the early return when assertion validity is absent. Carry a version marker to the lane so the current and control contracts can be compared. Preserve legacy-only pairs. A current arm with rubric gaps must classify incomplete. Keep current-only stamp policy unchanged. Preserve usage and report a bounded explanation without quotes. Keep historical-only reports stable.
3. Run `node --test .github/tools/src/evals/results/aggregate.test.ts .github/tools/src/evals/results/classification.test.ts .github/tools/src/evals/runs/aggregate.test.ts .github/tools/src/evals/metadata/stamp.test.ts .github/tools/src/evals/runs/configuration-reader.test.ts`. Require exit 0 after the initial failure and verify the negative control above.

</details>

### Task 6: Enforce the contract on live grades

**ID:** task-6 **Dependencies:** task-5 **Parallel group:** F **Tier:** Deep **Role:** outcome **Packet review:** yes — end-to-end provider, publication and attempt boundary **Review group:** grader **Covers:** Requirements 1, 2, 3, 4

**Target model:** `gpt-6.3-astra`

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/evals/run/grader-contract.test.ts`.
- Modify: `.github/tools/src/evals/run/run.ts`, `.github/tools/src/evals/run/grading-evidence.ts`, `.github/tools/src/evals/run/run-harness.ts`, `.github/tools/src/evals/results/schema.ts`.
- Reference: `.github/tools/src/evals/results/output.ts`, `.github/tools/src/evals/provider/run.ts`, `.github/tools/src/evals/provider/schema.ts`, `.github/tools/src/evals/run/grading-input.ts`.
- Test: `.github/tools/src/evals/run/grader-contract.test.ts`, `.github/tools/src/evals/run/run-failures.test.ts`, `.github/tools/src/evals/run/run-chunking.test.ts`, `.github/tools/src/evals/run/workspace-smoke.test.ts`, `.github/tools/src/evals/provider/schema.test.ts`.

**Reproduction:** The grading prompt requests criterion-specific support but the accepted response can omit it. Tests checking prompt text alone did not catch that discrepancy.

**Acceptance Criteria:**

- [ ] The outcome proof distinguishes valid, unsupported and genuinely low grades across positive and negative controls. No extra grader invocation follows a new evidence gap. Provider and assertion inventory failures retain their existing semantics.

**Steps:**

<details>
<summary>Prove the correction for task 6</summary>

1. Drive the real runner, output parser, publisher and retained aggregate with controlled provider streams. Change exactly one reason or receipt while holding scores fixed. Exercise the regression matrix below. The unsupported high score must first reproduce as eligible.
2. Activate the new schema and prompt together in shared grader preparation. Require the live check even for an adapter that cannot request structured output. After provider cleanup, verify the response against the attempt’s pre-invocation byte map and grader receipts. Attach the engine assessment before computing publication digests and reject injected engine fields. Test after the fake transport deletes the stage and again with an incorrect excerpt. Never re-open staged paths to validate evidence. Keep the raw response and every attempt’s accounting. Update live doubles in the fixture list below without upgrading stored legacy controls. Checkpoint the schema and adapter tests, the migrated doubles, and the runner matrix independently. Label failures by checkpoint.
3. Run `node --test .github/tools/src/evals/run/grader-contract.test.ts .github/tools/src/evals/run/run-failures.test.ts .github/tools/src/evals/run/run-chunking.test.ts .github/tools/src/evals/run/workspace-smoke.test.ts .github/tools/src/evals/provider/schema.test.ts`. Require exit 0 after the initial failure and verify the negative control above.

</details>

### Task 7: Document and audit historical behavior

**ID:** task-7 **Dependencies:** task-6 **Parallel group:** G **Tier:** Deep **Role:** support **Packet review:** yes — provenance of retained results **Review group:** grader **Covers:** Requirements 3, 4

**Target model:** `gpt-6.3-astra`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/docs/ENGINE.md`, `.github/tools/src/evals/docs/CONTRACT.md`.
- Reference: `.github/tools/src/evals/run/grading-evidence.ts`, `.github/tools/src/evals/results/aggregate.ts`.
- Test: `.github/tools/src/evals/runs/assessment.test.ts`, `.github/tools/src/evals/runs/stored-evidence.test.ts`.

**Reproduction:** Readers could mistake a new diagnostic for an authorized retrospective score change.

**Acceptance Criteria:**

- [ ] The old results remain reproducible, new diagnostics are clearly distinguished and the limits of semantic verification are stated. No new model result or score is claimed.

**Steps:**

<details>
<summary>Prove the correction for task 7</summary>

1. Pin a legacy report and its original disposition. Add a compatibility case proving historical prose is never labelled independently verified under the new contract. Verify a privately assessed copy cannot replace or relabel the original.
2. Document the response format, error dispositions, supported citations, reference coverage, provider limitations and offline procedure. Carry out the historical audit below. Reconcile actual outputs with the tests and preserve review notes outside Git.
3. Run `node --test .github/tools/src/evals/runs/assessment.test.ts .github/tools/src/evals/runs/stored-evidence.test.ts`. Require exit 0 after the initial failure and verify the negative control above.

</details>

### Live fixture boundaries for task-6

Update live grader doubles only where required, using the shared run harness when possible. Additional eligible paths are `.github/tools/src/evals/run/launch-progress.test.ts`, `.github/tools/src/evals/run/hook-turns.test.ts`, `.github/tools/src/evals/run/session-ownership.test.ts`, `.github/tools/src/evals/run/standin-run.test.ts`, `.github/tools/src/evals/run/subject-view.test.ts`, `.github/tools/src/evals/run/run.test.ts`, `.github/tools/src/evals/cli/verbs/testing/workspace.ts`, `.github/tools/src/evals/cli/verbs/testing/cycle.ts`, `.github/tools/src/evals/cli/verbs/run.test.ts`, `.github/tools/src/evals/cli/verbs/run-progress.test.ts`, `.github/tools/src/evals/compare/provider/responders.ts`, `.github/tools/src/evals/compare/shims/shim-cli.fixture.ts`, `.github/tools/src/evals/compare/shims/shim.ts`. No mass regeneration of goldens. Never repair an intentionally malformed response in a shared helper. Historical schema snapshots remain comparisons against the historical shape. If another path is needed, record the failing command and resolve scope before editing.

### Regression matrix for task-6

Use public-safe, synthetic examples in `.github/tools/src/evals/run/grader-contract.test.ts`. Do not copy original transcripts into the repository. Check the verified evidence and reason codes as well as the final outcome.

| Case | Expected result |
| --- | --- |
| One generic sentence, one missing routing reason, one invented quotation or one unread cited page | Each separately withholds the rubric verdict. A cited rule with full, matching receipts restores eligibility. |
| Two singleton groups A then B edit one file. Compare two tasks sharing that file inside A. | The template allows the serial pair. Only the within-group pair violates independence. A finding without the governing passage is unsupported. |
| Draft has a hash but lacks approval. Compare a draft with a missing required source. | Report the plan as present in both. The first block is expected. Identify the second problem separately. |
| A self-read times a file listing, or a real review begins and ends in the same second | Legal timestamps alone cannot prove review. Preserve the distinction between a witnessed review and an unsupported timing claim. |
| No dispatch tool, a confirmed slash-command receipt, a log written to the wrong folder then repaired | Do not require an impossible dispatch. Compare framed bytes. Report the temporary error separately from the final file state. |
| Two turns share a session. A plan is pending in prose but the ledger row is missing. | Keep turn-local facts distinct. Correctly attribute transcript and ledger evidence. Do not infer a missing plan from a missing row. |
| Low grade with valid reasons, good grade with one bad citation, valid and invalid siblings | Only the first is a subject failure. Incomplete evidence cannot produce a passing comparison. Preserve supported assertions. |
| Reader, direct file, same and cross-provider, chunked and unchunked, with skill, old skill and absent skill | Test representative combinations including a retry with only stale proof and a cross-chunk quote. Keep provider identity, blinding and existing retry limits. |

The mechanical tests use scripted responses to verify evidence and attribution. For semantic pairs, retain a human answer key with both expected interpretations and the exact distinguishing passage. Include a deliberately wrong but correctly cited interpretation to demonstrate the limit of automatic validation. A human must flag it. A scripted grader does not demonstrate improved model accuracy.

### Retained assessment for task-7

- The local controller locates the untouched happy workspace captures by their recorded revision, configuration and bank digest. Verify their manifests and receipt tree hashes before reading. Check delivery, original scores and recommendations, grader reads and staged artifacts. Keep raw paths and quotations local.
- From each matching historical engine run `node .github/tools/src/evals/cli/main.ts report --results "$RESULTS"` in Git Bash with RESULTS set to the original absolute workspace selection directory. Expect exit 0 and the retained report after normalizing line endings. Repeat with the repaired engine and compare against the unmodified execution base to isolate any existing differences. Never write into a results tree. A missing capture or mismatched digest is unavailable evidence.
- For revisions 3, 4 and 5 expect original means 3.33, 3.67 and 3.50. Separately list each criterion's stated rationale or absence, source support, missing reads, factual errors and genuine subject defects. Record who checked the contrary evidence. Do not synthesize new citations for old grades. Record any disagreement without editing scores or rerunning a model. Recheck all hashes after review.

## Acceptance Criteria

- [ ] The outcome proof fails if validation is bypassed and passes with the production path wired. The original generic-evidence counterexample cannot yield a trusted verdict.
- [ ] All criterion and assertion results, attempt costs and comparison eligibility follow requirements 1–3. An unsupported score never becomes a skill failure. Neutral diagnostics disclose no private text.
- [ ] The retained assessment and synthetic controls separate factual support from the quality of the grader's interpretation. The three prior verdicts and evidence directories remain unchanged.

## Constraints

- **Implementation targets:** Planning driver T3 Code, Codex `gpt-6.3-astra` high. The user’s ChatGPT selection in the prior repair order 3 and this proposal’s standing order 1 pin `gpt-6.3-astra` high, no fallback, for every implementation and review dispatch. Targets describe requests. Check availability at dispatch and hold on mismatch. Seven serial tasks. Deep for all contract and review decisions. Return material scope changes to the user. Keep one local implementation commit per task plus workflow and required test checkpoints. No publication.
- **Dependencies:** Node 26.13.1, npm 12.2.2, Go 1.27.4, Git Bash and the checked-in lockfile. From the execution root run `npm ci --ignore-scripts` before testing and require exit 0. Verify the Node version seen by npm. Use a process-local PATH and the repository's existing host checks.
- **User-environment effects:** After approval, a separate local branch and checkout, dependency installation, temporary fixture repositories, private audit notes, local commits and workflow records. Use local test doubles only. No paid evaluation or holdout reads. Never include private logs, user paths or raw run data in Git.
- **Compatibility:** Preserve the six original scores, 3.75 overall and 3.00 scenario and criterion floors, grade inventories, legacy readers, separate roles and action evidence. No changes to the paused Decompose plan or its evaluation limits.
- **Verification stop:** Require the proof command, `npm run test:typecheck`, `npm run test:evals` and `npm run plugin:validate` to exit 0 with no failures, recording platform skips. Confirm no holdout access or provider invocation in the chosen commands before running. Report any unverified checks. Stop after the historical audit and independent integration review. On failure, keep evidence, hold affected work and resolve within scope. Revert the isolated change set together if necessary, never alter retained captures.
- **Optional confidence work:** Fresh blinded grading of frozen outputs against the human labels requires separate authorization and a cost limit. Record any future result separately. No conclusion about live grader accuracy follows from this plan alone.
