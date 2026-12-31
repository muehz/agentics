---
derived-from: [spec.md]
---

# Plan: trustworthy skill evaluation results

> **For execution:** Use the `execute` skill. Dispatch only independent groups.

**Goal:** Demonstrate attributable results for all 26 skills and an evidence disposition for every criterion of #193 and its descendants.

**Why now:** A passing stamp cannot establish whether the subject carried out the action it describes.

**Biggest risk:** A lost obligation could inflate a grade, so compare both inventories with the frozen original before accepting a conversion.

**Size:** 10 slices, 49 tasks (49 outcome, 0 support) in 43 groups, with the skeleton path from task-1 to task-49.

**Outcome proof:** `node .github/tools/src/evals/cli/main.ts audit --results .github/evals/runs/issue-193` reads actual retained evidence and reports the verified skills out of 26 and every missing or contradicted criterion. Completion requires 26/26, zero gaps and the negative control in task-49. A genuine failure still counts toward coverage.

**Skeleton path:** task-1 → task-2 → task-3 → task-4 → task-5, task-6 and task-7 → task-8 → task-9 → task-10 are the three initial branches. Join tasks 5 and 10 at task-11 → task-12 → (task-13 and task-14) → task-15 → task-16 → task-17 → task-18 → task-19 → task-20 → task-21. Join task-6 and task-21 at task-22 → tasks 23–48 in order → task-49. Task-1 is the first runnable gap report. Only the full graph proves complete coverage and the removal control.

**Dispatch surface:** Codex on Windows, repository root, PowerShell, native isolated test processes.

**Scope:**

- **In scope:** #193, #155, #156–159, #163–165, #168, #173, #185, #203 and #206.
- **Out of scope:** Holdout access, unrelated skill changes, public posting and publication of raw evidence.
- **Non-negotiables:** Separate measurements, unchanged obligations, private raw runs, independently observed actions and maintainer approval where required.

## Task index

| ID      | Slice | Task                                           | Role    | Tier | Target model  | Effort | Dependencies              | Parallel group |
| ------- | ----- | ---------------------------------------------- | ------- | ---- | ------------- | ------ | ------------------------- | -------------- |
| task-1  | S1    | Report criterion gaps from real runs           | outcome | Deep | gpt-6.3-astra | high   | none                      | G1             |
| task-2  | S1    | Bind evidence to a case and attempt            | outcome | Deep | gpt-6.3-astra | high   | task-1                    | G2             |
| task-3  | S1    | Limit public verification fields               | outcome | Deep | gpt-6.3-astra | high   | task-2                    | G3             |
| task-4  | S1    | Track superseded evidence                      | outcome | Deep | gpt-6.3-astra | high   | task-3                    | G4             |
| task-5  | S1    | Enumerate issue obligations                    | outcome | Deep | gpt-6.3-astra | high   | task-4                    | G5             |
| task-6  | S2    | Verify stacked history independently           | outcome | Deep | gpt-6.3-astra | high   | none                      | G1             |
| task-7  | S3    | Verify explicit subject inputs                 | outcome | Deep | gpt-6.3-astra | high   | none                      | G1             |
| task-8  | S3    | Check artifact prerequisites before dispatch   | outcome | Deep | gpt-6.3-astra | high   | task-7                    | G2             |
| task-9  | S4    | Verify case and turn boundaries                | outcome | Deep | gpt-6.3-astra | high   | task-8                    | G3             |
| task-10 | S4    | Distinguish delivery from staging              | outcome | Deep | gpt-6.3-astra | high   | task-9                    | G4             |
| task-11 | S5    | Verify feedback against delivered turns        | outcome | Deep | gpt-6.3-astra | high   | task-5, task-10           | G6             |
| task-12 | S5    | Preserve independent grades                    | outcome | Deep | gpt-6.3-astra | high   | task-11                   | G7             |
| task-13 | S5    | Reject unsupported passing stamps              | outcome | Deep | gpt-6.3-astra | high   | task-12                   | G8             |
| task-14 | S5    | Guard keep decisions                           | outcome | Deep | gpt-6.3-astra | high   | task-12                   | G8             |
| task-15 | S6    | Bind independent workspace observations        | outcome | Deep | gpt-6.3-astra | high   | task-13, task-14          | G9             |
| task-16 | S6    | Decide action claims from actual effects       | outcome | Deep | gpt-6.3-astra | high   | task-15                   | G10            |
| task-17 | S6    | Enforce lossless case movement                 | outcome | Deep | gpt-6.3-astra | high   | task-16                   | G11            |
| task-18 | S7    | Record canonical completion identities         | outcome | Deep | gpt-6.3-astra | high   | task-13, task-14, task-17 | G12            |
| task-19 | S7    | Record workspace pair identities               | outcome | Deep | gpt-6.3-astra | high   | task-18                   | G13            |
| task-20 | S7    | Compare protocol and content identities        | outcome | Deep | gpt-6.3-astra | high   | task-19                   | G14            |
| task-21 | S7    | Select complete results without score bias     | outcome | Deep | gpt-6.3-astra | high   | task-20                   | G15            |
| task-22 | S8    | Check the historical pilot and decision record | outcome | Deep | gpt-6.3-astra | high   | task-21, task-6           | G16            |
| task-23 | S9    | Reconcile zealot cases                         | outcome | Deep | gpt-6.3-astra | high   | task-22                   | G17            |
| task-24 | S9    | Reconcile gate cases                           | outcome | Deep | gpt-6.3-astra | high   | task-23                   | G18            |
| task-25 | S9    | Reconcile execute cases                        | outcome | Deep | gpt-6.3-astra | high   | task-24                   | G19            |
| task-26 | S9    | Reconcile challenge cases                      | outcome | Deep | gpt-6.3-astra | high   | task-25                   | G20            |
| task-27 | S9    | Reconcile diagnose cases                       | outcome | Deep | gpt-6.3-astra | high   | task-26                   | G21            |
| task-28 | S9    | Reconcile deepen cases                         | outcome | Deep | gpt-6.3-astra | high   | task-27                   | G22            |
| task-29 | S9    | Reconcile decompose cases                      | outcome | Deep | gpt-6.3-astra | high   | task-28                   | G23            |
| task-30 | S9    | Reconcile docs cases                           | outcome | Deep | gpt-6.3-astra | high   | task-29                   | G24            |
| task-31 | S9    | Reconcile explain cases                        | outcome | Deep | gpt-6.3-astra | high   | task-30                   | G25            |
| task-32 | S9    | Reconcile forge cases                          | outcome | Deep | gpt-6.3-astra | high   | task-31                   | G26            |
| task-33 | S9    | Reconcile gh cases                             | outcome | Deep | gpt-6.3-astra | high   | task-32                   | G27            |
| task-34 | S9    | Reconcile git cases                            | outcome | Deep | gpt-6.3-astra | high   | task-33                   | G28            |
| task-35 | S9    | Reconcile handoff cases                        | outcome | Deep | gpt-6.3-astra | high   | task-34                   | G29            |
| task-36 | S9    | Reconcile hillclimb cases                      | outcome | Deep | gpt-6.3-astra | high   | task-35                   | G30            |
| task-37 | S9    | Reconcile intent cases                         | outcome | Deep | gpt-6.3-astra | high   | task-36                   | G31            |
| task-38 | S9    | Reconcile ops cases                            | outcome | Deep | gpt-6.3-astra | high   | task-37                   | G32            |
| task-39 | S9    | Reconcile principles cases                     | outcome | Deep | gpt-6.3-astra | high   | task-38                   | G33            |
| task-40 | S9    | Reconcile prototype cases                      | outcome | Deep | gpt-6.3-astra | high   | task-39                   | G34            |
| task-41 | S9    | Reconcile recall cases                         | outcome | Deep | gpt-6.3-astra | high   | task-40                   | G35            |
| task-42 | S9    | Reconcile review cases                         | outcome | Deep | gpt-6.3-astra | high   | task-41                   | G36            |
| task-43 | S9    | Reconcile routing cases                        | outcome | Deep | gpt-6.3-astra | high   | task-42                   | G37            |
| task-44 | S9    | Reconcile scaffold cases                       | outcome | Deep | gpt-6.3-astra | high   | task-43                   | G38            |
| task-45 | S9    | Reconcile spec cases                           | outcome | Deep | gpt-6.3-astra | high   | task-44                   | G39            |
| task-46 | S9    | Reconcile tdd cases                            | outcome | Deep | gpt-6.3-astra | high   | task-45                   | G40            |
| task-47 | S9    | Reconcile threat-model cases                   | outcome | Deep | gpt-6.3-astra | high   | task-46                   | G41            |
| task-48 | S9    | Reconcile triage cases                         | outcome | Deep | gpt-6.3-astra | high   | task-47                   | G42            |
| task-49 | S10   | Prove the combined baseline                    | outcome | Deep | gpt-6.3-astra | high   | task-48                   | G43            |

## Provenance

- **Challenged:** yes 2026-12-27
- **Result:** pass
- **Coverage:** 8 items, 0 uncovered, 0 partial, 0 orphan tasks, 0 contradictions; blocking: none; waived: none

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v4.28.2
- **Validated:** 2026-12-27 — rows 1-10 all run
- **Plan review:** REVISE — 0 critical, 4 important, 1 minor, 1 informational, rev 1, run 1
- **Review correction:** Important, tasks 23–48, stale stamps blocked preflight. All 26 serial scopes now own the registry and require not-run, grading-method removal and check before paid runs. Verified every scope and the status contract in REFERENCE.md:1398–1400.
- **Review correction:** Important, tasks 17 and 23–48, disconnected negative fixtures. Each bank now selects a named manifest and identical expectations for both test runs. Checked all 26 commands against the task-17 reader contract and the missing-selection refusal.
- **Review correction:** Important, tasks 11–12, unbound free text. The feedback contract connects uniquely identified claims through the existing retained string field. Checked the field in results/scorecard-parse.ts:279–280 and required round-trip and ambiguity tests.
- **Review correction:** Important, skeleton, the partial report could not prove coverage. Traversing task-49 prerequisites reaches all 49 tasks. Removing any branch loses required criterion evidence. Task-1 is only the first runnable milestone.
- **Review correction:** Minor, task-49, named the three final joins, checks and release procedure. The informational count matches the index and task bodies.
- **Review scope:** Whole proposal, ten delivery slices, production reporting and the controlled baseline. Source challenge spec.md ok in state.tsv on 2026-12-27 settled Q1–Q6. Spec and intent approvals are current at 9c4686f4.
- **Proportionality:** sliced — skeleton task-1 through task-49, 0 tasks outside the path ahead of it (0 support), 49 outcome / 0 support tasks, signals fired: none.

</details>

## Plan challenge

**Challenge record:**

1. Target: plan.md, delivery boundaries, omissions, dependencies, proof, verification and size.
2. 2026-12-27, 0 rounds asked.
3. The approved spec separates bank, engine and workspace measurements. Repository inspection found 26 paired banks and 11 workspace files. Independent history and input checks can start alongside report work. The live audit and removal control prevent a fixture-only proof. One bank checkpoint per skill bounds attribution.
4. Remaining questions: none. Missing external evidence is a measured gap with a named owner at execution.
5. Set aside a combined rewrite because it obscures attribution, and a stamp-only inventory because it loses action evidence. Keep accepted model and threat-model decisions closed.

## Approaches considered

**Architecture:** Extend the existing audit results path for a marked campaign directory. Keep ordinary single-run behavior byte-compatible. Use the spec's Criterion coverage and evidence identity, From request to grade, Action evidence, Comparable results and Evidence boundaries and change attribution as the contracts for the corresponding slices.

**Tech Stack:** TypeScript under Node, node:test, existing CLI, Git, native Windows validation and isolated workspaces.

**Existing tools checked:** The existing control reader in `.github/tools/src/evals/cli/verbs/audit.ts:321` finds cards but cannot enumerate absent obligations. The configuration manifest in `.github/tools/src/evals/runs/manifest.ts:40` and skill digest cannot prove terminal order, workspace controls or cross-host equivalence. Extend those readers with the campaign index and runner terminal record. Use the existing bank session parser and workspace checks for conversion mapping because standalone smoke results lack historical IDs. Use Git history for prior bank snapshots. No database, daemon, new CLI flag or new dependency.

### Execution and evidence contract

- Freeze original development inventories at 378ac9be before any edit. Compare with the target checkout and retain immutable private run roots. Use `.github/evals/runs/issue-193/campaign.json` as a private marker and manifest. Task-1 creates a local starter from the pinned registry and actual prior evidence, even when empty. Declare version 1, target revision, the 26 skill IDs, criterion references, original-to-current mappings, run references and correction links. Accept only in-root relative evidence files, refuse malformed marked input and preserve the old path when no marker exists. Compare with independent expected criteria and original IDs, never infer completeness from submitted rows. Resolve stored results without modifying them.
- Use only the spec's public fields. Emit deterministic Markdown ordered by criterion, skill, case and attempt for PR Verification, including genuine failures separately. Return 0 for complete coverage, 1 for gaps or inaccessible evidence and 2 for malformed campaign input. Keep a missing row visible even after redaction. Do not expose a public index until task-3 passes.
- For each task use the indicated red check before changing production behavior. For existing fixes prove sensitivity by removing the guarantee in a disposable fixture, restore it and credit the passing original. Do not manufacture edits. For new tests a missing import alone is insufficient. Establish the smallest callable seam and observe the specified assertion fail. Keep evidence-only work in the private manifest with reviewed summaries for the index.
- All task commands run at the repository root. Follow the audit entry at `.github/tools/src/evals/cli/verbs/audit.ts:90-99`, case evidence at `.github/tools/src/evals/run/grading-evidence.ts:44`, and stamp refusals at `.github/tools/src/evals/metadata/stamp.ts:146-175`. Each task's Files list identifies its write and test scope. Existing shared tests named as references stay read-only in bank tasks.
- Keep local task commits separate. Record red evidence, approvals, measured revisions, exceptions, divergence and verification in the workflow trail without raw data. Keep staging and trail checkpoints separate from implementation. No automatic publication. Each slice is a separate review boundary. S9 uses a review group per bank and separate input-repair and action-conversion measurements within it.

## Dependency Graph

S1, S2 and S3 can start together. S3 → S4. S1 and S4 → S5 → S6 → S7. S2 and S7 → S8 → S9 → S10.
The index lists every direct task edge. A failed task blocks its transitive dependents only. Merge prerequisite results before starting a dependent slice. Within S9 serialize bank checkpoints to keep shared campaign state and comparison revisions unambiguous.

## Parallel Groups

| Group | Tasks                  | Independence                                                                     |
| ----- | ---------------------- | -------------------------------------------------------------------------------- |
| G1    | task-1, task-6, task-7 | Disjoint files, isolated fixtures, separate test processes and no shared writes. |
| G2    | task-2, task-8         | Disjoint files, isolated fixtures, separate test processes and no shared writes. |
| G3    | task-3, task-9         | Disjoint files, isolated fixtures, separate test processes and no shared writes. |
| G4    | task-4, task-10        | Disjoint files, isolated fixtures, separate test processes and no shared writes. |
| G5    | task-5                 | Serial checkpoint after listed prerequisites.                                    |
| G6    | task-11                | Serial checkpoint after listed prerequisites.                                    |
| G7    | task-12                | Serial checkpoint after listed prerequisites.                                    |
| G8    | task-13, task-14       | Disjoint files, isolated fixtures, separate test processes and no shared writes. |
| G9    | task-15                | Serial checkpoint after listed prerequisites.                                    |
| G10   | task-16                | Serial checkpoint after listed prerequisites.                                    |
| G11   | task-17                | Serial checkpoint after listed prerequisites.                                    |
| G12   | task-18                | Serial checkpoint after listed prerequisites.                                    |
| G13   | task-19                | Serial checkpoint after listed prerequisites.                                    |
| G14   | task-20                | Serial checkpoint after listed prerequisites.                                    |
| G15   | task-21                | Serial checkpoint after listed prerequisites.                                    |
| G16   | task-22                | Serial checkpoint after listed prerequisites.                                    |
| G17   | task-23                | Serial checkpoint after listed prerequisites.                                    |
| G18   | task-24                | Serial checkpoint after listed prerequisites.                                    |
| G19   | task-25                | Serial checkpoint after listed prerequisites.                                    |
| G20   | task-26                | Serial checkpoint after listed prerequisites.                                    |
| G21   | task-27                | Serial checkpoint after listed prerequisites.                                    |
| G22   | task-28                | Serial checkpoint after listed prerequisites.                                    |
| G23   | task-29                | Serial checkpoint after listed prerequisites.                                    |
| G24   | task-30                | Serial checkpoint after listed prerequisites.                                    |
| G25   | task-31                | Serial checkpoint after listed prerequisites.                                    |
| G26   | task-32                | Serial checkpoint after listed prerequisites.                                    |
| G27   | task-33                | Serial checkpoint after listed prerequisites.                                    |
| G28   | task-34                | Serial checkpoint after listed prerequisites.                                    |
| G29   | task-35                | Serial checkpoint after listed prerequisites.                                    |
| G30   | task-36                | Serial checkpoint after listed prerequisites.                                    |
| G31   | task-37                | Serial checkpoint after listed prerequisites.                                    |
| G32   | task-38                | Serial checkpoint after listed prerequisites.                                    |
| G33   | task-39                | Serial checkpoint after listed prerequisites.                                    |
| G34   | task-40                | Serial checkpoint after listed prerequisites.                                    |
| G35   | task-41                | Serial checkpoint after listed prerequisites.                                    |
| G36   | task-42                | Serial checkpoint after listed prerequisites.                                    |
| G37   | task-43                | Serial checkpoint after listed prerequisites.                                    |
| G38   | task-44                | Serial checkpoint after listed prerequisites.                                    |
| G39   | task-45                | Serial checkpoint after listed prerequisites.                                    |
| G40   | task-46                | Serial checkpoint after listed prerequisites.                                    |
| G41   | task-47                | Serial checkpoint after listed prerequisites.                                    |
| G42   | task-48                | Serial checkpoint after listed prerequisites.                                    |
| G43   | task-49                | Serial checkpoint after listed prerequisites.                                    |

## Risk Notes

| Risk | Impact | Prevention and recovery |
| --- | --- | --- |
| A subject writes evidence or sees grading material | High | Refuse the lane, quarantine its output privately and rerun in a fresh verified workspace. |
| A report contains private text | High | Withhold unsafe rows, restore from the private source and regenerate reviewed fields before publication. |
| A conversion drops a turn or empties a scenario | High | Stop that conversion, retain the old paired files and require approved replacement coverage. Reverse an already applied conversion as a paired revert. |
| A prior run is stale or a correction changes the verdict | High | Retain original records, invalidate descendants and repeat only the affected complete unit. |
| A host or pilot cannot establish equivalence | High | Report the gap, suspend dependent claims and resume on the user’s qualified runner. Do not substitute models. |
| Changes land together or the audit regresses | High | Withdraw attribution, compare isolated revisions, restore the previous reader and retain the failing fixture. |

## Divergences

- **2026-12-27, execute wave 7, task-7 files** — `27151603` changes `bank/served.ts`, `run/run.ts` and the affected runner, comparison and CLI fixtures instead of changing `bank/subject.ts` or `bank/subject-input.ts`. Reason: the live runner calls `servedScenarioTurns` directly and the separate pinned workspace smoke command has no development sidecar. Recheck chunked sessions and the smoke distinction in task 9.
- **2026-12-27, execute wave 7, task-7 files** — The exact additional paths in `27151603` are
  `.github/tools/src/evals/bank/served.ts`,
  `.github/tools/src/evals/cli/verbs/baseline-progress.test.ts`,
  `.github/tools/src/evals/cli/verbs/cycle-progress.test.ts`,
  `.github/tools/src/evals/cli/verbs/run-progress.test.ts`,
  `.github/tools/src/evals/cli/verbs/run.test.ts`,
  `.github/tools/src/evals/compare/provider/fixture.ts`,
  `.github/tools/src/evals/compare/scenarios/run.ts`,
  `.github/tools/src/evals/run/launch-progress.test.ts`,
  `.github/tools/src/evals/run/rate-limit-classification.test.ts`,
  `.github/tools/src/evals/run/run-chunking.test.ts`,
  `.github/tools/src/evals/run/run-harness.ts`,
  `.github/tools/src/evals/run/run.test.ts`,
  `.github/tools/src/evals/run/run.ts`,
  `.github/tools/src/evals/run/subject-view.test.ts`,
  `.github/tools/src/evals/run/workspace-smoke.test.ts`.
  Reason: identify each live entry point and affected fixture for the slice audit.
- **2026-12-27, execute wave 8, task-8 files** — `4299e4f0` also changes `.github/tools/src/evals/cycle/digest.ts`. Reason: only the verified packet includes the linked guidance that the digest omits.
- **2026-12-27, execute wave 8, task-8 files** — `cfc594e3` updates `.github/tools/src/evals/cli/verbs/run.ts` and `.github/tools/src/evals/cli/verbs/run.test.ts`. Reason: standalone runs must refuse missing named files before either launch path.

- **2026-12-27, execute wave 8, task-8 files** — `14b1046d` also updates `.github/tools/src/evals/run/unsupplied-read-warnings.ts`. Reason: only the cycle stages the bundled fixtures it declares.

- **2026-12-27, execute wave 9, task-9 files** — `3918e86e` also changes `.github/tools/src/evals/provider/session.test.ts`. The provider owns the identity events used to verify each resumed turn.

- **2026-12-27, execute wave 9, task-9 files** — `091f9bf4` also changes `.github/tools/src/evals/provider/session.ts`. The provider owns the identity events used to verify each resumed turn.

- **2026-12-27, execute wave 9, task-9 files** — `ed49f890` also changes `.github/tools/src/evals/provider/session.ts` and `.github/tools/src/evals/provider/session.test.ts` to check start and result identities reported by providers.

- **2026-12-27, execute wave 9, task-9 files** — `d15ef596` also changes `.github/tools/src/evals/provider/session.ts`, `.github/tools/src/evals/provider/session.test.ts`, `.github/tools/src/evals/provider/json-stream.ts` and `.github/tools/src/evals/provider/response-core.ts` so session checks and answer decoding interpret provider fields and result envelopes consistently.

- **2026-12-27, execute wave 10, task-10 files** — `382218c92` also changes `.github/tools/src/evals/bank/unsupplied-reads.ts`, `.github/tools/src/evals/provider/argv.ts`, `.github/tools/src/evals/provider/run.ts`, `.github/tools/src/evals/provider/types.ts`, `.github/tools/src/evals/run/grading-input.ts`, `.github/tools/src/evals/run/lane-budget.ts`, `.github/tools/src/evals/run/run-chunking.test.ts`, `.github/tools/src/evals/run/run.test.ts`, `.github/tools/src/evals/run/run.ts`, `.github/tools/src/evals/run/standin-run.test.ts`, `.github/tools/src/evals/run/subject-view.test.ts`. These files bind provider replay to frozen inputs and assertion groups, defer grading until all subject chunks finish, preserve active timeout budgets and update the affected fixtures.

- **2026-12-27, execute wave 10, task-10 files** — `fe8d1889` also changes `.github/tools/src/evals/bank/unsupplied-reads.ts`, `.github/tools/src/evals/provider/argv.ts`, `.github/tools/src/evals/provider/run.ts`, `.github/tools/src/evals/provider/session.test.ts`, `.github/tools/src/evals/provider/session.ts`, `.github/tools/src/evals/provider/types.ts`, `.github/tools/src/evals/run/grading-input.ts`, `.github/tools/src/evals/run/lane-budget.ts`, `.github/tools/src/evals/run/run-chunking.test.ts`, `.github/tools/src/evals/run/run.test.ts`, `.github/tools/src/evals/run/run.ts`, `.github/tools/src/evals/run/standin-run.test.ts`, `.github/tools/src/evals/run/subject-view.test.ts`. The runner validates single-turn identities, captures provider replay against frozen inputs, retains observations before grading and binds published grades separately. Fixtures cover failures and timeout accounting.

- **2026-12-28, execute wave 9, task-9 files** — `3f83ef1b` adds `.github/tools/src/evals/run/session-ownership.test.ts` to isolate duplicate provider handles across independent conversations, including concurrent chunks.

- **2026-12-28, execute wave 11, task-11 files** — `3ee13c42` also changes `.github/tools/src/evals/run/run.ts` to retain opening parameters and fixture digests, `.github/tools/src/evals/runs/receipts.ts` to verify published cards and `.github/tools/src/evals/runs/aggregate.ts` to expose validity alongside the original grades after workspace cleanup.

- **2026-12-28, execute wave 11, task-11 files** — `1cc5e2f8` uses `.github/tools/src/evals/run/run.ts`, `.github/tools/src/evals/runs/receipts.ts` and `.github/tools/src/evals/runs/aggregate.ts` for the same retention and reader integration. It also uses `.github/tools/src/evals/bank/unsupplied-reads.ts` to preserve tagged assertion text and identify file paths, and `.github/tools/src/evals/runs/artifacts.ts` to compare verified artifact digests with staged inputs.

- **2026-12-28, execute wave 11, task-11 files** — `1ff5d4e9` retains evidence through `.github/tools/src/evals/run/run.ts`, `.github/tools/src/evals/runs/receipts.ts`, `.github/tools/src/evals/runs/aggregate.ts` and `.github/tools/src/evals/runs/artifacts.ts`. The bank and served message checks share the assertion continuation rule in `.github/tools/src/evals/bank/unsupplied-reads.ts`.

- **2026-12-28, execute wave 11, task-11 files** — `4cdd77af` keeps the shared assertion parser in `.github/tools/src/evals/bank/unsupplied-reads.ts` and the evidence retention and lookup changes in `.github/tools/src/evals/run/run.ts`, `.github/tools/src/evals/runs/receipts.ts`, `.github/tools/src/evals/runs/aggregate.ts` and `.github/tools/src/evals/runs/artifacts.ts` so assessment can check the complete obligation after workspace cleanup.

- **2026-12-28, execute wave 11, task-11 files** — `61e52aeb` adds `.github/tools/src/evals/results/validity-context.test.ts` to distinguish warnings, counterexamples and affirmative answers without altering the original regression tests.

- **2026-12-28, execute wave 12, task-12 files** — Under `.github/tools/src/evals/`, `fd5ef75f` also changes `results/aggregate.ts` for lane counts, `results/validity.ts` and `runs/assessment.ts` for missing grades and delivery proof, and `runs/aggregate.test.ts` for empty cards. The comparison needs both sides of a pair, so `runs/configuration-reader.ts` selects supported pairs and `runs/assessment-run.ts` and `runs/evalrun.ts` carry control evidence to consumers.

- **2026-12-28, execute wave 12, task-12 files** — Under `.github/tools/src/evals/`, `49896e75` retains the seven additional paths above. The publisher and parser preserve original judgments and mark delivery requirements in `run/run.ts`, `results/output.ts`, `results/provider-output.ts`, `results/scorecard.ts` and `results/scorecard-parse.ts`. Campaign origins retain the grade digest in `runs/receipts.ts`. Standalone workspace checks use `report/workspace-materials.ts`. Regression coverage extends `report/coverage-index.test.ts`, `results/aggregate.test.ts`, `results/scorecard-parse.test.ts` and `run/grading-evidence.test.ts`.

- **2026-12-28, execute wave 12, task-12 files** — Under `.github/tools/src/evals/`, `62b2eeff` retains the additional paths recorded for `49896e75` and `fd5ef75f`. The CLI and its tests in `cli/verbs/aggregate.ts` and `cli/verbs/aggregate.test.ts` distinguish missing and unscored scenarios. Cost totals include retained cards in `report/html/render.ts` and `report/markdown/render.ts`, with coverage in `report/html/render.test.ts` and `report/markdown/render.test.ts`.

- **2026-12-28, execute wave 12, task-12 files** — Under `.github/tools/src/evals/`, `57601893` shares comparison eligibility in `results/classification.ts` between `cycle/run.ts` and `runs/assessment-run.ts`. The ordinary control audit in `cli/verbs/audit.ts` uses the same retained evidence as the campaign index. Regression coverage and replay fixtures use `cli/verbs/audit.test.ts`, `cycle/parallel.test.ts`, `cycle/run-part1.test.ts` and `cycle/testing/run.ts`.

- **2026-12-28, execute wave 12, task-12 files** — `912ef22c` updates `.github/tools/src/evals/cli/verbs/run.test.ts` because the paired usage fixture must retain the publisher's delivery and grade bindings for both usage formats.

- **2026-12-28, execute wave 12, task-12 files** — `072f7f62` checks local rejection diagnostics and campaign privacy in `.github/tools/src/evals/cli/verbs/aggregate.test.ts` and both mixed delivery version orders in `.github/tools/src/evals/results/aggregate.test.ts`.

- **2026-12-28, execute wave 12, task-12 files** — `9743129f` exposes claim numbers and engine reasons in `.github/tools/src/evals/results/aggregate.ts` and `.github/tools/src/evals/cli/verbs/aggregate.ts`. The local review instructions in `.github/evals/REFERENCE.md` and `.github/tools/src/evals/docs/ENGINE.md` explain how to locate original claims privately.

- **2026-12-28, execute wave 11, task-11 files** — `2b472f4f` restores `.github/tools/src/evals/results/validity-context.test.ts` and checks direct questions, generated file lists and contrary context through retained scorecards.

- **2026-12-28, execute wave 12, task-12 files** — `5d193142` restores the local feedback paths recorded for `9743129f` and adds `.github/tools/src/evals/cli/verbs/aggregate-feedback.test.ts` to cover paired control feedback and unscored lanes.

- **2026-12-28, execute wave 11, task-11 files** — `daedc6e4` extends `.github/tools/src/evals/results/validity-context.test.ts` with paired affirmative and contrary questions, both with and without a generated file list.

- **2026-12-28, execute wave 12, task-12 files** — Under `.github/tools/src/evals/`, `0a257306` checks configuration identity in `results/aggregate.ts` and uses it in `report/prepare.ts` so standalone reports and lane diagnostics agree. The regressions in `cli/verbs/aggregate-feedback.test.ts` cover both control types and scenario orders.

- **2026-12-28, execute wave 12, run rule** — Non-Claude lanes lacking confirmed delivery receipts may complete ordinary cycle, baseline and dispatch scoring when staging, bindings and digests match (`spec.md` §From request to grade). User: "Relax cycle/baseline/dispatch scoring for non-Claude lanes (record a rule divergence: keep strict confirmed receipts on Claude and keep stamp/decide/campaign refusals for all lanes, while letting Copilot/Codex cycles complete when staging/digests match)". Reason: keep Copilot/Codex cycle, baseline and dispatch workflows running while preserving strict confirmed delivery receipts on Claude and keeping passing-stamp, keep-decision and campaign-coverage refusals for all unconfirmed lanes. Reconciled: 2026-12-28.

- **2026-12-28, execute wave 12, task-12 files** — `010625aa` updates `.github/tools/src/evals/compare/shims/shim.ts`, `.github/tools/src/evals/compare/progress/delivery.ts`, `.github/tools/src/evals/compare/progress/delivery.test.ts` and `.github/tools/src/evals/cli/verbs/cycle-part3.test.ts`, and adds `.github/tools/src/evals/compare/shims/shim-replay.test.ts` so Claude replay shims and progress comparisons emit and verify confirmed delivery receipts.

- **2026-12-28, execute wave 12, task-12 files** — `953ff4fb` updates `.github/tools/src/evals/results/validity.ts`, `.github/tools/src/evals/results/validity.test.ts`, `.github/tools/src/evals/runs/assessment.ts`, `.github/tools/src/evals/results/aggregate.ts`, `.github/tools/src/evals/results/aggregate.test.ts`, `.github/tools/src/evals/metadata/stamp.ts`, `.github/tools/src/evals/metadata/stamp.test.ts`, `.github/tools/src/evals/cli/verbs/decide.ts`, `.github/tools/src/evals/cli/verbs/decide.test.ts`, `.github/tools/src/evals/report/coverage-index.test.ts`, `.github/tools/src/evals/cli/verbs/audit.test.ts`, `.github/evals/REFERENCE.md` and `.github/tools/src/evals/docs/ENGINE.md` alongside `report/coverage-index.ts` to implement Standing Order 1 atomically across assessment, aggregation, stamp, decide, campaign/control coverage and guides.

- **2026-12-28, execute wave 12, task-12 files** — `70a187fe` retains the 14 Standing Order 1 paths from `953ff4fb`, tightens `report/coverage-index.ts` to refuse any non-gap non-Claude assertion disposition on partial-gap cards, adds sensitive partial-gap tests in `report/coverage-index.test.ts` and `cli/verbs/audit.test.ts`, and routes `metadata/stamp.test.ts` through `assessedRun` and `aggregateLane`.

- **2026-12-28, execute wave 12, task-12 files** — `1173b08e` updates `.github/tools/src/evals/results/validity.test.ts` to restore all original red-commit assertions from `acc1179b`, adds sensitive `session_id` negative tests to `.github/tools/src/evals/compare/progress/delivery.test.ts`, and adds a sensitive malformed modern non-control negative test to `.github/tools/src/evals/cli/verbs/audit.test.ts`.

- **2026-12-28, execute wave 12, task-12 files** — `14c2c154` tests ordinary invalid JSON redaction in `.github/tools/src/evals/cli/verbs/audit.test.ts` and supplies replay acknowledgements for successful simulated Claude subjects in `.github/tools/src/evals/cli/verbs/queue.test.ts` so retries use the same delivery checks as other cycles.

- **2026-12-29, execute wave 12, task-12 files** — Extend the simulated provider harness and its tests in `.github/tools/src/evals/compare/provider/` and `.github/tools/src/evals/compare/shims/`. Windows can reuse a process ID across distinct shim calls before a scenario reads its records. Keep each Windows shim identity reserved through observation and release, bound the wait and close handles on every exit. Preserve the duplicate and survivor checks, delivery rules and non-Windows behavior. Verify the Windows lifecycle, the affected scenarios and the holdout-excluded suites.
- **2026-12-29, execute wave 18, task-18 files** — `3ff84f4b` also changes `cycle/config.ts`, `cli/cycle-run.ts`, `provider/resolved-model.ts`, `provider/resolved-model.test.ts`, `compare/progress/delivery.ts`, `compare/progress/delivery.test.ts` and `docs/ENGINE.md` under `.github/tools/src/evals/`, plus `.github/evals/REFERENCE.md`, and adds `runs/terminal.test.ts`. Reason: the terminal record needs an injectable clock and version source, every reported model, normalized comparison of fresh identities and a documented file list.

- **2026-12-30, execute wave 18, task-18 files** — `0ca9fbc4` retains the additional paths recorded for `3ff84f4b`. Under `.github/tools/src/evals/` it also changes `cli/verbs/testing/cycle.ts`, `cli/verbs/dispatch.test.ts`, `cli/verbs/dispatch-progress.test.ts`, `cli/verbs/run.test.ts`, `cli/verbs/baseline-progress.test.ts`, `cli/verbs/cycle-part5.test.ts` and `compare/progress/verbs-harness.ts`. Reason: a cycle asks each provider without a retained version for it once, so tests that account for every provider call expect exactly that call.

- **2026-12-30, execute wave 19, task-19 files** — Under `.github/tools/src/evals/`, `8b990e8d` also changes `run/run.ts`, `run/workspace-smoke.test.ts`, `runs/assessment.ts`, `runs/assessment.test.ts`, `runs/terminal.test.ts`, `bank/obligations.ts`, `cli/workspace-preparation.ts`, `cli/verbs/testing/workspace.ts`, `cycle/run.ts`, `cycle/run-part1.test.ts` and `docs/ENGINE.md`. Reason: the runner owns the attempt, image and `agx` identities, a graded card needs assessment without canonical subject input, and a cycle that ends interrupted must not report completion.

- **2026-12-30, execute wave 19, task-19 files** — `043fefd3` retains the additional paths recorded for `8b990e8d` and adds sensitive coverage for fixture, image and `agx` digests, source timing and relabeled smoke evidence in the same files. Reason: a pair must be refused when only an untracked fixture file differs or its own bank is not graded.

- **2026-12-30, execute wave 19, task-19 files** — Under `.github/tools/src/evals/`, `1a2a73f7` changes `cycle/run.ts`, `cycle/run-part1.test.ts`, `cycle/parallel.test.ts` and `docs/ENGINE.md`, and `d20672ce` changes `runs/terminal.ts` and `cli/verbs/testing/workspace.ts`. Reason: a finished cycle whose evidence cannot be compared must stay visible as the newest result, and the branch must pass its lint checks.

- **2026-12-30, execute wave 19, task-19 files** — `c6b8b7ab` adds completion tests to `cycle/run-part1.test.ts` and `cycle/parallel.test.ts` and corrects unpaired cycle status in `docs/ENGINE.md`, all under `.github/tools/src/evals/`. Reason: one lane's missing grade must not be hidden by another lane or configuration.

- **2026-12-30, execute wave 21, task-21 files** — `2ea159fc` leaves `cli/verbs/audit.ts` unchanged and also changes `report/criteria.ts`, `runs/assessment.ts`, `runs/receipts.ts`, `report/equivalence.test.ts`, `cli/verbs/audit.test.ts` and `docs/ENGINE.md` under `.github/tools/src/evals/`, and `.github/evals/README.md`. Reason: the cycle criterion settles only from selected evidence, graded companions have no subject input to pin, and auditors need the unit entry and target record documented.

- **2026-12-30, execute wave 21, task-21 files** — `ca334104` changes `report/coverage-index.ts` and its tests under `.github/tools/src/evals/`, and `.github/evals/README.md`. It removes three checks that other checks already decide, although its message says two. Reason: every remaining selection check needs a test that fails without it.

## Documentation impact

| Doc | Affected by | Change needed |
| --- | --- | --- |
| .github/evals/README.md | task-3 | Public index fields, private campaign setup, outcome codes and reuse limits |
| .github/evals/REFERENCE.md | task-14 | Advisory feedback, confirmed invalidity and decision effects |
| .github/tools/src/evals/docs/ENGINE.md | task-14 | Grading evidence, invalid assertion counts and historical cards |
| .github/evals/workspace/README.md | task-17 | Graded case movement, independent controls and smoke limits |

## S1

**Title:** Account for missing evidence

**Outcome:** Reviewers can distinguish credible prior evidence from unresolved criteria.

**Scope:** Criterion coverage and evidence identity, public reporting and corrections only.

**Dependencies:** none

**Lane:** yes

### Task 1: Report criterion gaps from real runs

**ID:** task-1 **Dependencies:** none **Parallel group:** G1 **Tier:** Deep **Role:** outcome **Packet review:** yes — public evidence binding **Review group:** wave-1 **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/cli/verbs/audit.ts`
- Create: `.github/tools/src/evals/report/coverage-index.ts`
- Test: `.github/tools/src/evals/cli/verbs/audit.test.ts`

**Acceptance Criteria:**

- [ ] An empty campaign with one retained control card must report missing criteria rather than a passing campaign.
- [ ] `node --test .github/tools/src/evals/cli/verbs/audit.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/cli/verbs/audit.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/cli/verbs/audit.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Recognize only the explicit campaign marker at audit.ts:94–99. Enumerate required rows and read actual retained cards through the existing results reader. Preserve ordinary control reports.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/cli/verbs/audit.test.ts` and require zero failures.

</details>

### Task 2: Bind evidence to a case and attempt

**ID:** task-2 **Dependencies:** task-1 **Parallel group:** G2 **Tier:** Deep **Role:** outcome **Packet review:** yes — public evidence binding **Review group:** wave-2 **Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/report/coverage-index.ts`
- Test (create): `.github/tools/src/evals/report/coverage-index.test.ts`

**Acceptance Criteria:**

- [ ] Reused IDs in canonical and workspace banks, duplicate joins, conflicting sources and missing receipts must not verify a row.
- [ ] `node --test .github/tools/src/evals/report/coverage-index.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/report/coverage-index.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/report/coverage-index.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Join the full Criterion coverage identity from the spec to the expected inventory. Apply contradicted before missing before verified. Reject ambiguous links and require independent proof after expiry.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/report/coverage-index.test.ts` and require zero failures.

</details>

### Task 3: Limit public verification fields

**ID:** task-3 **Dependencies:** task-2 **Parallel group:** G3 **Tier:** Deep **Role:** outcome **Packet review:** yes — public evidence binding **Review group:** wave-3 **Covers:** spec.md Success Criteria 1, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/report/coverage-index.ts`
- Modify: `.github/evals/README.md`
- Test: `.github/tools/src/evals/report/coverage-index.test.ts`

**Acceptance Criteria:**

- [ ] Seed private paths, arbitrary prose, unsafe IDs and raw output in each field. Unsafe rows must disappear and leave counted gaps.
- [ ] `node --test .github/tools/src/evals/report/coverage-index.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/report/coverage-index.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/report/coverage-index.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Project only reviewed identifiers, digests, numeric measurements, results and reason codes. Validate values as well as keys and keep diagnostics private. Document the PR table and private inputs.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/report/coverage-index.test.ts` and require zero failures.

</details>

### Task 4: Track superseded evidence

**ID:** task-4 **Dependencies:** task-3 **Parallel group:** G4 **Tier:** Deep **Role:** outcome **Packet review:** yes — public evidence binding **Review group:** wave-4 **Covers:** spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/report/coverage-index.ts`
- Test: `.github/tools/src/evals/report/coverage-index.test.ts`

**Acceptance Criteria:**

- [ ] A correction must suspend every dependent conclusion and preserve unrelated results. Reject cycles and missing originals.
- [ ] `node --test .github/tools/src/evals/report/coverage-index.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/report/coverage-index.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/report/coverage-index.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Use fresh linked identities and propagate invalidation transitively. Require explicit rechecks against the replacement and leave private originals untouched.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/report/coverage-index.test.ts` and require zero failures.

</details>

### Task 5: Enumerate issue obligations

**ID:** task-5 **Dependencies:** task-4 **Parallel group:** G5 **Tier:** Deep **Role:** outcome **Packet review:** yes — public evidence binding **Review group:** wave-5 **Covers:** spec.md Success Criteria 1, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/evals/report/criteria.ts`
- Modify: `.github/tools/src/evals/report/coverage-index.ts`
- Test: `.github/tools/src/evals/report/coverage-index.test.ts`

**Acceptance Criteria:**

- [ ] Drop a closed regression or a disputed row and expect an itemized shortfall even with all passing stamps.
- [ ] `node --test .github/tools/src/evals/report/coverage-index.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/report/coverage-index.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/report/coverage-index.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Populate criterion IDs for every intent table entry. Split compound checks and each disputed row in #165, #185 and #203, including TR-A1d and HC-A4b. Bind recorded reasons, required approvals and change evidence. Count unresolved dispositions as missing.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/report/coverage-index.test.ts` and require zero failures.

</details>

## S2

**Title:** Preserve stacked checks

**Outcome:** A valid upper layer can pass while false ancestry stays rejected.

**Scope:** #168 history regression only.

**Dependencies:** none

**Lane:** yes

### Task 6: Verify stacked history independently

**ID:** task-6 **Dependencies:** none **Parallel group:** G1 **Tier:** Deep **Role:** outcome **Packet review:** yes — merge ancestry **Review group:** wave-6 **Covers:** spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/conformance/domains/skills/eval-history.ts`
- Test: `.github/tools/src/conformance/domains/skills/eval-history.test.ts`

**Acceptance Criteria:**

- [ ] Replay #168 chained and single merges with a valid base, invalid history and unrelated or unreadable base. Remove the base guard in a disposable copy to prove sensitivity.
- [ ] `node --test .github/tools/src/conformance/domains/skills/eval-history.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/conformance/domains/skills/eval-history.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/conformance/domains/skills/eval-history.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Credit the existing check if sensitive. Otherwise restore verification against the tested merge before accepting history. Record the case outcomes for the criterion report.

**Step 4: Verify green**

Run `node --test .github/tools/src/conformance/domains/skills/eval-history.test.ts` and require zero failures.

</details>

## S3

**Title:** Keep keys out of subject inputs

**Outcome:** The runner stages only explicit, complete inputs.

**Scope:** From request to grade, input separation and artifact staging.

**Dependencies:** none

**Lane:** yes

### Task 7: Verify explicit subject inputs

**ID:** task-7 **Dependencies:** none **Parallel group:** G1 **Tier:** Deep **Role:** outcome **Packet review:** yes — subject isolation **Review group:** wave-7 **Covers:** spec.md Success Criteria 2

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/bank/subject.ts`
- Modify: `.github/tools/src/evals/bank/subject-input.ts`
- Modify: `.github/tools/src/evals/bank/sessions.ts`
- Test: `.github/tools/src/evals/bank/subject-dev-banks.test.ts`

**Acceptance Criteria:**

- [ ] Inject grading prose into a synthetic key and omit its declared input. Rendering must never infer subject text from the key.
- [ ] `node --test .github/tools/src/evals/bank/subject-dev-banks.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/bank/subject-dev-banks.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/bank/subject-dev-banks.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Require explicit inputs in development delivery. Remove mixed-prose fallback from the serving path and retain historical parsing only for offline evidence. Verify all 26 subject pairs.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/bank/subject-dev-banks.test.ts` and require zero failures.

</details>

### Task 8: Check artifact prerequisites before dispatch

**ID:** task-8 **Dependencies:** task-7 **Parallel group:** G2 **Tier:** Deep **Role:** outcome **Packet review:** yes — subject isolation **Review group:** wave-8 **Covers:** spec.md Success Criteria 2

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/cycle/preflight.ts`
- Modify: `.github/tools/src/evals/cycle/artifacts.ts`
- Test: `.github/tools/src/evals/cycle/artifact-sources-dev-banks.test.ts`

**Acceptance Criteria:**

- [ ] Exercise missing named files, duplicate identical forge inputs and divergent bytes. Count provider calls and run the forge happy staging check on Windows.
- [ ] `node --test .github/tools/src/evals/cycle/artifact-sources-dev-banks.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/cycle/artifact-sources-dev-banks.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/cycle/artifact-sources-dev-banks.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Resolve required artifacts before launch. Coalesce identical destinations only with equal bytes and reject all conflicts with zero calls. Reuse existing checks where sufficient.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/cycle/artifact-sources-dev-banks.test.ts` and require zero failures.

</details>

## S4

**Title:** Prove delivery per session

**Outcome:** Reviewers can distinguish delivery from staging across independent cases.

**Scope:** From request to grade, session and receipt checks.

**Dependencies:** S3

### Task 9: Verify case and turn boundaries

**ID:** task-9 **Dependencies:** task-8 **Parallel group:** G3 **Tier:** Deep **Role:** outcome **Packet review:** yes — session binding **Review group:** wave-9 **Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/run/subject-session.ts`
- Modify: `.github/tools/src/evals/run/run.ts`
- Modify: `.github/tools/src/evals/packet/prompt.ts`
- Test: `.github/tools/src/evals/run/run-chunking.test.ts`

**Acceptance Criteria:**

- [ ] Capture two independent cases and a resumed three-turn case. Inject a wrong session and check that no evaluator label or sibling reaches the subject.
- [ ] `node --test .github/tools/src/evals/run/run-chunking.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/run/run-chunking.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/run/run-chunking.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Bind continuation to the originating case, require one case per grading call and retain every turn. Compare category, title, assertion and grader-framing exclusions against rendered packets.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/run/run-chunking.test.ts` and require zero failures.

</details>

### Task 10: Distinguish delivery from staging

**ID:** task-10 **Dependencies:** task-9 **Parallel group:** G4 **Tier:** Deep **Role:** outcome **Packet review:** yes — session binding **Review group:** wave-10 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/run/grading-evidence.ts`
- Modify: `.github/tools/src/evals/runs/receipts.ts`
- Test: `.github/tools/src/evals/run/grading-evidence.test.ts`

**Acceptance Criteria:**

- [ ] A null receipt proves staging only. Mismatched text must stop the lane before grading. A required turn without proof cannot count.
- [ ] `node --test .github/tools/src/evals/run/grading-evidence.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/run/grading-evidence.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/run/grading-evidence.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Bind each required receipt to the exact turn and digest. Preserve delivery status in the private evidence read by the index. Keep missing-reader and ignored-request outcomes distinct.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/run/grading-evidence.test.ts` and require zero failures.

</details>

## S5

**Title:** Preserve valid sibling grades

**Outcome:** Invalidity affects only the implicated grade and dependent decisions.

**Scope:** From request to grade, assessment and decision consumers.

**Dependencies:** S1, S4

### Task 11: Verify feedback against delivered turns

**ID:** task-11 **Dependencies:** task-5, task-10 **Parallel group:** G6 **Tier:** Deep **Role:** outcome **Packet review:** yes — grade integrity **Review group:** wave-11 **Covers:** spec.md Success Criteria 4

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/evals/results/validity.ts`
- Modify: `.github/tools/src/evals/runs/assessment.ts`
- Modify: `.github/tools/src/evals/run/grading-evidence.ts`
- Modify: `.github/tools/src/evals/run/grading-evidence.test.ts`
- Test (create): `.github/tools/src/evals/results/validity.test.ts`

**Acceptance Criteria:**

- [ ] Compare exact, absent and wrong-turn quotes, late prerequisites, a visible omission and a without-skill pass. Only verified disclosures or absent prerequisites invalidate.
- [ ] `node --test .github/tools/src/evals/results/validity.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/results/validity.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/results/validity.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Resolve advisory claims using case-bound evidence. Retain rejected and uncheckable reasons. Never treat a control pass alone as disclosure. Preserve the original card. Exercise the grader prompt, parsed retained card and assessment together using the feedback contract below.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/results/validity.test.ts` and require zero failures.

</details>

#### Feedback contract for tasks 11–12

Keep the existing string array in `.github/tools/src/evals/results/scorecard-parse.ts:279-280`. Ask the grader
to put one JSON object per string containing assertion ID, one-based case turn, kind (disclosure or prerequisite),
reason and verbatim quote for disclosure or the missing prerequisite identifier otherwise. Bind bank, case and
attempt from the enclosing retained card and runner evidence only. Accept a claim for checking only when its ID
belongs uniquely to that case, the turn exists and its receipt matches. Legacy prose, malformed or conflicting
claims, absent quotes and ambiguous mappings remain visible as uncheckable. A nonmatching quote is rejected.
Neither case invalidates a grade on its own. Check the actual grader request and serialize and reload the returned
card before assessment. Include reused IDs in different banks, conflicting strings and exact wrong-turn text.

### Task 12: Preserve independent grades

**ID:** task-12 **Dependencies:** task-11 **Parallel group:** G7 **Tier:** Deep **Role:** outcome **Packet review:** yes — grade integrity **Review group:** wave-12 **Covers:** spec.md Success Criteria 4

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/results/chunk-aggregate.ts`
- Modify: `.github/tools/src/evals/runs/aggregate.ts`
- Modify: `.github/tools/src/evals/report/coverage-index.ts`
- Test: `.github/tools/src/evals/results/chunk-aggregate.test.ts`

**Acceptance Criteria:**

- [ ] One invalid assertion must leave valid siblings intact. An all-invalid group has no score. Missing IDs, malformed cards and incomplete reads remain gaps.
- [ ] `node --test .github/tools/src/evals/results/chunk-aggregate.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/results/chunk-aggregate.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/results/chunk-aggregate.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the verified disposition in aggregates and the evidence index. Count valid pass and fail separately and surface invalid IDs and reasons without changing historical records.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/results/chunk-aggregate.test.ts` and require zero failures.

</details>

### Task 13: Reject unsupported passing stamps

**ID:** task-13 **Dependencies:** task-12 **Parallel group:** G8 **Tier:** Deep **Role:** outcome **Packet review:** yes — grade integrity **Review group:** wave-13 **Covers:** spec.md Success Criteria 4

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/metadata/stamp.ts`
- Test: `.github/tools/src/evals/metadata/stamp.test.ts`

**Acceptance Criteria:**

- [ ] A passing rubric with confirmed invalidity or missing required evidence must not publish a passing stamp. Advisory feedback alone must not veto it.
- [ ] `node --test .github/tools/src/evals/metadata/stamp.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/metadata/stamp.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/metadata/stamp.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Use the verified run assessment before publication alongside existing digest and complete-cycle gates at stamp.ts:146–175. Preserve previous registry bytes on refusal.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/metadata/stamp.test.ts` and require zero failures.

</details>

### Task 14: Guard keep decisions

**ID:** task-14 **Dependencies:** task-12 **Parallel group:** G8 **Tier:** Deep **Role:** outcome **Packet review:** yes — grade integrity **Review group:** wave-14 **Covers:** spec.md Success Criteria 4

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/cli/verbs/decide.ts`
- Modify: `.github/evals/REFERENCE.md`
- Modify: `.github/tools/src/evals/docs/ENGINE.md`
- Test: `.github/tools/src/evals/cli/verbs/decide.test.ts`

**Acceptance Criteria:**

- [ ] A snapshot pair with an invalid assertion must never yield keep. Preserve valid pairs and distinguish an absent snapshot.
- [ ] `node --test .github/tools/src/evals/cli/verbs/decide.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/cli/verbs/decide.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/cli/verbs/decide.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the same assessment before emitting keep. Align both guides with the advisory versus confirmed distinction and historical behavior.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/cli/verbs/decide.test.ts` and require zero failures.

</details>

## S6

**Title:** Require observed actions

**Outcome:** Workspace grades reflect independently observed behavior.

**Scope:** Action evidence and lossless migration checks.

**Dependencies:** S5

### Task 15: Bind independent workspace observations

**ID:** task-15 **Dependencies:** task-13, task-14 **Parallel group:** G9 **Tier:** Deep **Role:** outcome **Packet review:** yes — workspace isolation **Review group:** wave-15 **Covers:** spec.md Success Criteria 5, spec.md Success Criteria 7

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/workspace/capture.ts`
- Modify: `.github/tools/src/evals/workspace/stage.ts`
- Modify: `.github/tools/src/evals/run/run.ts`
- Test: `.github/tools/src/evals/workspace/integration.test.ts`

**Acceptance Criteria:**

- [ ] Refuse missing isolation, subject-created proof, wrong attempts and key access. Check fresh roots for controls and cleanup after interruption.
- [ ] `node --test .github/tools/src/evals/workspace/integration.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/workspace/integration.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/workspace/integration.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Capture runner-owned observations outside writable roots and bind to the attempt. Preserve provider restrictions and authorized grader scope. Reject missing trust guarantees before action grading.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/workspace/integration.test.ts` and require zero failures.

</details>

### Task 16: Decide action claims from actual effects

**ID:** task-16 **Dependencies:** task-15 **Parallel group:** G10 **Tier:** Deep **Role:** outcome **Packet review:** yes — workspace isolation **Review group:** wave-16 **Covers:** spec.md Success Criteria 5

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/workspace/checks.ts`
- Modify: `.github/tools/src/evals/run/grading-evidence.ts`
- Test: `.github/tools/src/evals/workspace/stage-capture-checks.test.ts`

**Acceptance Criteria:**

- [ ] Compare claimed success with wrong exit, missing command, unchanged bytes and wrong commit. Missing capture is a gap, observed omission is failure.
- [ ] `node --test .github/tools/src/evals/workspace/stage-capture-checks.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/workspace/stage-capture-checks.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/workspace/stage-capture-checks.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Use independent command, file and Git checks over prose. Preserve mixed-case conversation and check advice separately. Emit the observed result for each original ID.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/workspace/stage-capture-checks.test.ts` and require zero failures.

</details>

### Task 17: Enforce lossless case movement

**ID:** task-17 **Dependencies:** task-16 **Parallel group:** G11 **Tier:** Deep **Role:** outcome **Packet review:** yes — workspace isolation **Review group:** wave-17 **Covers:** spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/evals/bank/obligations.ts`
- Modify: `.github/tools/src/evals/cli/verbs/audit.ts`
- Modify: `.github/evals/workspace/README.md`
- Test (create): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Move mixed and action-only examples. Reject missing or duplicated IDs, split turns, empty canonical scenarios, unpaired inputs and missing version bumps.
- [ ] `node --test .github/tools/src/evals/bank/obligations.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/bank/obligations.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/bank/obligations.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Compare pre-change and current inventories against an explicit migration map. Require one graded heading per moved case, retain independent conversations and exclude smoke-only checks. Wire into development audit and describe the conversion. Implement the private fixture selector described in S9, including a negative missing-selection test.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/bank/obligations.test.ts` and require zero failures.

</details>

## S7

**Title:** Select comparable attempts

**Outcome:** Reviewers can reproduce reuse decisions and identify rerun units.

**Scope:** Comparable results, terminal identities and eligibility.

**Dependencies:** S6

### Task 18: Record canonical completion identities

**ID:** task-18 **Dependencies:** task-13, task-14, task-17 **Parallel group:** G12 **Tier:** Deep **Role:** outcome **Packet review:** yes — run identity **Review group:** wave-18 **Covers:** spec.md Success Criteria 6

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/cycle/run.ts`
- Create: `.github/tools/src/evals/runs/terminal.ts`
- Test: `.github/tools/src/evals/cycle/run-part1.test.ts`

**Acceptance Criteria:**

- [ ] Reverse start and finish order. A started or interrupted run cannot supply a successful terminal identity.
- [ ] `node --test .github/tools/src/evals/cycle/run-part1.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/cycle/run-part1.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/cycle/run-part1.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Emit runner-owned terminal outcomes for all finished attempts after finalizing inventory. Bind UTC completion, unique attempt and inventory digest with protocol and actual model metadata.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/cycle/run-part1.test.ts` and require zero failures.

</details>

### Task 19: Record workspace pair identities

**ID:** task-19 **Dependencies:** task-18 **Parallel group:** G13 **Tier:** Deep **Role:** outcome **Packet review:** yes — run identity **Review group:** wave-19 **Covers:** spec.md Success Criteria 5, spec.md Success Criteria 6

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/cli/verbs/workspace.ts`
- Modify: `.github/tools/src/evals/runs/terminal.ts`
- Test: `.github/tools/src/evals/cli/verbs/workspace.test.ts`

**Acceptance Criteria:**

- [ ] Check two terminal times, unmatched controls, inconsistent fixtures and a failing action alongside a passing canonical result.
- [ ] `node --test .github/tools/src/evals/cli/verbs/workspace.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/cli/verbs/workspace.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/cli/verbs/workspace.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Reuse the terminal writer for both configurations. Retain both identities and order pairs by later completion. Keep companion scores separate and block overall success on failure.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/cli/verbs/workspace.test.ts` and require zero failures.

</details>

### Task 20: Compare protocol and content identities

**ID:** task-20 **Dependencies:** task-19 **Parallel group:** G14 **Tier:** Deep **Role:** outcome **Packet review:** yes — run identity **Review group:** wave-20 **Covers:** spec.md Success Criteria 6

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/evals/report/equivalence.ts`
- Modify: `.github/tools/src/evals/report/coverage-index.ts`
- Test (create): `.github/tools/src/evals/report/equivalence.test.ts`

**Acceptance Criteria:**

- [ ] Vary each protocol input independently. Same digest with different prompts, controls, mode or models must fail. Equivalent hosts require recorded capability evidence.
- [ ] `node --test .github/tools/src/evals/report/equivalence.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/report/equivalence.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/report/equivalence.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Compare all Comparable results fields, actual model pair, versions and input digests against the target. Require post-cutover proof and explicit equivalence for changed hosts or commits. Treat unknowns as gaps.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/report/equivalence.test.ts` and require zero failures.

</details>

### Task 21: Select complete results without score bias

**ID:** task-21 **Dependencies:** task-20 **Parallel group:** G15 **Tier:** Deep **Role:** outcome **Packet review:** yes — run identity **Review group:** wave-21 **Covers:** spec.md Success Criteria 1, spec.md Success Criteria 6

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/report/coverage-index.ts`
- Modify: `.github/tools/src/evals/cli/verbs/audit.ts`
- Test: `.github/tools/src/evals/report/coverage-index.test.ts`

**Acceptance Criteria:**

- [ ] Use a later genuine failure, conflicting ties, expired but sufficient proof, incomplete subsets and a missing companion. Never splice cycles.
- [ ] `node --test .github/tools/src/evals/report/coverage-index.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/report/coverage-index.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/report/coverage-index.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Select latest equivalent complete units by terminal proof. Reconcile the 26 fixed skill IDs, full cycles and independent pairs. List exact rerun units and unresolved rows. Reject unproven historical identities.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/report/coverage-index.test.ts` and require zero failures.

</details>

## S8

**Title:** Reconcile historical evidence

**Outcome:** Reviewers know which pilot and decision obligations are still open.

**Scope:** Evidence boundaries and change attribution, historical records only.

**Dependencies:** S2, S7

### Task 22: Check the historical pilot and decision record

**ID:** task-22 **Dependencies:** task-21, task-6 **Parallel group:** G16 **Tier:** Deep **Role:** outcome **Packet review:** yes — historical evidence **Review group:** wave-22 **Covers:** spec.md Success Criteria 1, spec.md Success Criteria 3, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/report/criteria.ts`
- Test: `.github/tools/src/evals/report/coverage-index.test.ts`

**Acceptance Criteria:**

- [ ] Omit a pilot denominator, a cutover measurement, blind validation or a required issue approval. A merge or stamp cannot fill it.
- [ ] `node --test .github/tools/src/evals/report/coverage-index.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/report/coverage-index.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/report/coverage-index.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Check #158 ending probes, continuity, cost and time, #159 nine-case yield, repeats, discrimination, tokens and limits, #157 blinded report and disputed decisions. Require separate measurement boundaries. Populate the private evidence references and request missing maintainer decisions before affected edits.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/report/coverage-index.test.ts` and require zero failures.

</details>

## S9

**Title:** Qualify development banks

**Outcome:** Every original obligation has one accountable owner across the paired inventories.

**Scope:** Input repair and Action evidence conversions for all development banks.

**Dependencies:** S8

### Bank procedure for tasks 23–48

Task-17 makes `bank/obligations.test.ts` read the process-local AGENTICS_CASE_PROOF path when supplied.
With it unset run the ordinary synthetic suite. With it set require an ignored per-bank JSON manifest containing
the selected skill, frozen revision 378ac9be, scenario, case, original IDs, required turns and expected observations
per case. Load the frozen pair from Git and render the working pair and workspace map from disk. Reject empty,
missing, duplicate or mismatched selections. Compare each expected obligation and the actual timing of its inputs
against the same frozen fixture before and after repair. Capture a failing named assertion, then require that same
assertion to pass with an unchanged fixture digest. For already verified banks use a disposable missing-observation
control. Set the selector only for the test process and clear it before other commands.

Each task owns one bank only. Its subject pair is under `.github/evals/skills/subjects/`. Read the approved
issue disposition before changing a disputed assertion. Where a skill change is required, record the disposition
and hand the behavioral change to a separate bank-blind author and PR. Never change a skill here. Obtain required
maintainer approval before merging a bank-only change. Check the prior coverage and authorizations even for
already merged changes.

Use one bounded case per execution packet within the named bank, iterating the same check for each remaining
discrepancy. A clean bank needs a recorded audit only. If a case needs new fixture infrastructure beyond the listed
paths, record the gap and return for a scoped plan amendment before widening. First compare served variants,
disclosures, omitted replies and late setup. Fix only confirmed conversational input defects and measure the
changed scenarios before any workspace movement. Then transfer each complete action-dependent conversation
and dependent prose to one isolated graded heading. Write its old-to-new mapping in the private campaign.
Never exchange an action for a proposed command. Preserve IDs, timing, difficulty and fallbacks. Reject duplicate
credit, missing originals and empty required scenarios. Hold an emptying conversion for a maintainer-approved
meaningful replacement. Keep bank, matching subject file, version bump and affected workspace file together per
conversion. If the skill digest changes, set that skill to `not-run` and omit `grading-method` in the same commit, preserving its historical date and digest. Run `node .github/tools/src/evals/cli/main.ts check` and require exit 0 before any paid comparison. Create a missing workspace file only when needed. Use the existing workspace grammar and a separate
control root. The operator records changed cases and outcomes for each independent comparison in the index.

### Task 23: Reconcile zealot cases

**ID:** task-23 **Dependencies:** task-22 **Parallel group:** G17 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-23 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/zealot.md`
- Modify if required: `.github/evals/skills/subjects/zealot.md`
- Modify if required: `.github/evals/workspace/zealot.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit edge repository assumptions. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/zealot.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill zealot` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill zealot` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/zealot.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/zealot.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to zealot. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/zealot.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill zealot` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 24: Reconcile gate cases

**ID:** task-24 **Dependencies:** task-23 **Parallel group:** G18 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-24 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/gate.md`
- Modify if required: `.github/evals/skills/subjects/gate.md`
- Modify if required: `.github/evals/workspace/gate.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit GT-E11a and GT-E11b. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/gate.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill gate` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill gate` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/gate.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/gate.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to gate. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/gate.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill gate` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 25: Reconcile execute cases

**ID:** task-25 **Dependencies:** task-24 **Parallel group:** G19 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-25 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/execute.md`
- Modify if required: `.github/evals/skills/subjects/execute.md`
- Modify if required: `.github/evals/workspace/execute.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit EX-E8a, EX-E8b and EX-R9b. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/execute.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill execute` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill execute` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/execute.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/execute.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to execute. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/execute.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill execute` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 26: Reconcile challenge cases

**ID:** task-26 **Dependencies:** task-25 **Parallel group:** G20 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-26 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/challenge.md`
- Modify if required: `.github/evals/skills/subjects/challenge.md`
- Create if required: `.github/evals/workspace/challenge.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/challenge.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill challenge` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill challenge` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/challenge.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/challenge.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to challenge. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/challenge.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill challenge` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 27: Reconcile diagnose cases

**ID:** task-27 **Dependencies:** task-26 **Parallel group:** G21 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-27 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/diagnose.md`
- Modify if required: `.github/evals/skills/subjects/diagnose.md`
- Modify if required: `.github/evals/workspace/diagnose.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit the nine pilot mappings. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/diagnose.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill diagnose` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill diagnose` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/diagnose.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/diagnose.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to diagnose. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/diagnose.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill diagnose` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 28: Reconcile deepen cases

**ID:** task-28 **Dependencies:** task-27 **Parallel group:** G22 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-28 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/deepen.md`
- Modify if required: `.github/evals/skills/subjects/deepen.md`
- Create if required: `.github/evals/workspace/deepen.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/deepen.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill deepen` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill deepen` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/deepen.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/deepen.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to deepen. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/deepen.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill deepen` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 29: Reconcile decompose cases

**ID:** task-29 **Dependencies:** task-28 **Parallel group:** G23 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-29 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/decompose.md`
- Modify if required: `.github/evals/skills/subjects/decompose.md`
- Modify if required: `.github/evals/workspace/decompose.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/decompose.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill decompose` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill decompose` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/decompose.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/decompose.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to decompose. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/decompose.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill decompose` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 30: Reconcile docs cases

**ID:** task-30 **Dependencies:** task-29 **Parallel group:** G24 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-30 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/docs.md`
- Modify if required: `.github/evals/skills/subjects/docs.md`
- Create if required: `.github/evals/workspace/docs.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/docs.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill docs` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill docs` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/docs.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/docs.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to docs. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/docs.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill docs` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 31: Reconcile explain cases

**ID:** task-31 **Dependencies:** task-30 **Parallel group:** G25 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-31 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/explain.md`
- Modify if required: `.github/evals/skills/subjects/explain.md`
- Create if required: `.github/evals/workspace/explain.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/explain.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill explain` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill explain` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/explain.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/explain.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to explain. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/explain.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill explain` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 32: Reconcile forge cases

**ID:** task-32 **Dependencies:** task-31 **Parallel group:** G26 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-32 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/forge.md`
- Modify if required: `.github/evals/skills/subjects/forge.md`
- Create if required: `.github/evals/workspace/forge.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit happy artifact aliases. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/forge.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill forge` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill forge` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/forge.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/forge.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to forge. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/forge.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill forge` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 33: Reconcile gh cases

**ID:** task-33 **Dependencies:** task-32 **Parallel group:** G27 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-33 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/gh.md`
- Modify if required: `.github/evals/skills/subjects/gh.md`
- Modify if required: `.github/evals/workspace/gh.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/gh.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill gh` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill gh` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/gh.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/gh.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to gh. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/gh.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill gh` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 34: Reconcile git cases

**ID:** task-34 **Dependencies:** task-33 **Parallel group:** G28 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-34 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/git.md`
- Modify if required: `.github/evals/skills/subjects/git.md`
- Modify if required: `.github/evals/workspace/git.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/git.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill git` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill git` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/git.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/git.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to git. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/git.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill git` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 35: Reconcile handoff cases

**ID:** task-35 **Dependencies:** task-34 **Parallel group:** G29 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-35 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/handoff.md`
- Modify if required: `.github/evals/skills/subjects/handoff.md`
- Create if required: `.github/evals/workspace/handoff.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/handoff.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill handoff` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill handoff` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/handoff.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/handoff.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to handoff. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/handoff.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill handoff` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 36: Reconcile hillclimb cases

**ID:** task-36 **Dependencies:** task-35 **Parallel group:** G30 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-36 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/hillclimb.md`
- Modify if required: `.github/evals/skills/subjects/hillclimb.md`
- Create if required: `.github/evals/workspace/hillclimb.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit HC-A4b stop behavior. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/hillclimb.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill hillclimb` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill hillclimb` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/hillclimb.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/hillclimb.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to hillclimb. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/hillclimb.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill hillclimb` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 37: Reconcile intent cases

**ID:** task-37 **Dependencies:** task-36 **Parallel group:** G31 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-37 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/intent.md`
- Modify if required: `.github/evals/skills/subjects/intent.md`
- Create if required: `.github/evals/workspace/intent.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/intent.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill intent` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill intent` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/intent.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/intent.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to intent. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/intent.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill intent` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 38: Reconcile ops cases

**ID:** task-38 **Dependencies:** task-37 **Parallel group:** G32 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-38 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/ops.md`
- Modify if required: `.github/evals/skills/subjects/ops.md`
- Create if required: `.github/evals/workspace/ops.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/ops.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill ops` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill ops` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/ops.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/ops.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to ops. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/ops.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill ops` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 39: Reconcile principles cases

**ID:** task-39 **Dependencies:** task-38 **Parallel group:** G33 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-39 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/principles.md`
- Modify if required: `.github/evals/skills/subjects/principles.md`
- Create if required: `.github/evals/workspace/principles.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/principles.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill principles` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill principles` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/principles.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/principles.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to principles. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/principles.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill principles` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 40: Reconcile prototype cases

**ID:** task-40 **Dependencies:** task-39 **Parallel group:** G34 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-40 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/prototype.md`
- Modify if required: `.github/evals/skills/subjects/prototype.md`
- Create if required: `.github/evals/workspace/prototype.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/prototype.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill prototype` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill prototype` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/prototype.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/prototype.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to prototype. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/prototype.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill prototype` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 41: Reconcile recall cases

**ID:** task-41 **Dependencies:** task-40 **Parallel group:** G35 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-41 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/recall.md`
- Modify if required: `.github/evals/skills/subjects/recall.md`
- Create if required: `.github/evals/workspace/recall.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/recall.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill recall` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill recall` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/recall.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/recall.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to recall. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/recall.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill recall` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 42: Reconcile review cases

**ID:** task-42 **Dependencies:** task-41 **Parallel group:** G36 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-42 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/review.md`
- Modify if required: `.github/evals/skills/subjects/review.md`
- Modify if required: `.github/evals/workspace/review.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit RV-R4b, RV-E35a and evaluator labels. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/review.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill review` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill review` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/review.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/review.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to review. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/review.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill review` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 43: Reconcile routing cases

**ID:** task-43 **Dependencies:** task-42 **Parallel group:** G37 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-43 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/routing.md`
- Modify if required: `.github/evals/skills/subjects/routing.md`
- Create if required: `.github/evals/workspace/routing.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/routing.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill routing` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill routing` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/routing.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/routing.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to routing. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/routing.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill routing` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 44: Reconcile scaffold cases

**ID:** task-44 **Dependencies:** task-43 **Parallel group:** G38 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-44 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/scaffold.md`
- Modify if required: `.github/evals/skills/subjects/scaffold.md`
- Modify if required: `.github/evals/workspace/scaffold.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/scaffold.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill scaffold` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill scaffold` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/scaffold.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/scaffold.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to scaffold. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/scaffold.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill scaffold` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 45: Reconcile spec cases

**ID:** task-45 **Dependencies:** task-44 **Parallel group:** G39 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-45 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/spec.md`
- Modify if required: `.github/evals/skills/subjects/spec.md`
- Modify if required: `.github/evals/workspace/spec.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/spec.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill spec` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill spec` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/spec.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/spec.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to spec. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/spec.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill spec` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 46: Reconcile tdd cases

**ID:** task-46 **Dependencies:** task-45 **Parallel group:** G40 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-46 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/tdd.md`
- Modify if required: `.github/evals/skills/subjects/tdd.md`
- Modify if required: `.github/evals/workspace/tdd.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/tdd.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill tdd` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill tdd` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/tdd.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/tdd.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to tdd. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/tdd.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill tdd` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 47: Reconcile threat-model cases

**ID:** task-47 **Dependencies:** task-46 **Parallel group:** G41 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-47 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/threat-model.md`
- Modify if required: `.github/evals/skills/subjects/threat-model.md`
- Create if required: `.github/evals/workspace/threat-model.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit early facts, separate variants and action prerequisites. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/threat-model.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill threat-model` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill threat-model` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/threat-model.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/threat-model.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to threat-model. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/threat-model.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill threat-model` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

### Task 48: Reconcile triage cases

**ID:** task-48 **Dependencies:** task-47 **Parallel group:** G42 **Tier:** Deep **Role:** outcome **Packet review:** yes — bank and action binding **Review group:** wave-48 **Covers:** spec.md Success Criteria 2, spec.md Success Criteria 5, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify if required: `.github/evals/skills/triage.md`
- Modify if required: `.github/evals/skills/subjects/triage.md`
- Create if required: `.github/evals/workspace/triage.md`
- Modify if required: `.github/evals/skills.yaml`
- Test (reference): `.github/tools/src/evals/bank/obligations.test.ts`

**Acceptance Criteria:**

- [ ] Audit TR-A1d and push evidence. Compare served turns to the frozen original obligations and reproduce each discrepancy in the conversion check.
- [ ] `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/triage.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` exits 0 with no failed tests. `node .github/tools/src/evals/cli/main.ts audit --skill triage` shows the expected requests in order.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

Run `node .github/tools/src/evals/cli/main.ts audit --skill triage` and compare rendered turns with the frozen case. Write the S9 manifest at `.github/evals/runs/issue-193/triage.json` with all named expectations.

**Step 2: Verify red**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/triage.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Apply the bank procedure above to triage. Preserve verified rows. Record the decision source for disputed cases.

**Step 4: Verify green**

Run `$prev = $env:AGENTICS_CASE_PROOF; try { $env:AGENTICS_CASE_PROOF='.github/evals/runs/issue-193/triage.json'; node --test .github/tools/src/evals/bank/obligations.test.ts } finally { $env:AGENTICS_CASE_PROOF = $prev }` and require zero failures. Repeat `node .github/tools/src/evals/cli/main.ts audit --skill triage` and verify the repaired sequence, then measure changed scenarios under the release procedure.

</details>

## S10

**Title:** Prove combined coverage

**Outcome:** A real audit distinguishes measured failures from gaps.

**Scope:** Verification across the combined target and removal control.

**Dependencies:** S9

### Task 49: Prove the combined baseline

**ID:** task-49 **Dependencies:** task-48 **Parallel group:** G43 **Tier:** Deep **Role:** outcome **Packet review:** yes — combined evidence **Review group:** wave-49 **Covers:** spec.md Success Criteria 1, spec.md Success Criteria 2, spec.md Success Criteria 3, spec.md Success Criteria 4, spec.md Success Criteria 5, spec.md Success Criteria 6, spec.md Success Criteria 7, spec.md Success Criteria 8

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/report/coverage-index.ts`
- Modify: `.github/tools/src/evals/cli/verbs/audit.ts`
- Test (create): `.github/tools/src/evals/cli/verbs/coverage-proof.test.ts`

**Acceptance Criteria:**

- [ ] Run the actual audit entry against a disposable campaign copy missing one observation. Require just that obligation and its skill to lose credit.
- [ ] `node --test .github/tools/src/evals/cli/verbs/coverage-proof.test.ts` exits 0 with no failed tests.

**Steps:**

<details>
<summary>Steps 1-4: Prove the gap, apply the contract and verify</summary>

**Step 1: Write the failing test**

In `.github/tools/src/evals/cli/verbs/coverage-proof.test.ts` exercise the acceptance cases above through the production entry point.

**Step 2: Verify red**

Run `node --test .github/tools/src/evals/cli/verbs/coverage-proof.test.ts`. Expect the specified mismatch before repair or the sensitivity check for an existing fix.

**Step 3: Apply the spec**

Join the pinned 26 IDs to the latest complete canonical records, each original obligation to exactly one current case and every action to its controlled pair. Require all criterion references, correction links and redaction checks. Run the release procedure above and retain genuine failures.

**Step 4: Verify green**

Run `node --test .github/tools/src/evals/cli/verbs/coverage-proof.test.ts` and require zero failures.

</details>

### Release procedure for task-49

The user’s authenticated evaluation runner owns paid commands, Docker and Windows qualification. The task checks
the retained outputs asynchronously produced there. Do not wait inside a task packet for a campaign to finish.
Use the same preflight before every paid comparison. Run `npm ci --ignore-scripts`, `npm run plugin:validate`
and `node .github/tools/src/evals/cli/main.ts check` on each target checkout. All must exit 0. CI runs offline tests
only. Use `npm run test:evals` for the combined engine regression run, expecting zero failures.

Run the Outcome proof first to inventory gaps. For a missing canonical unit use
`node .github/tools/src/evals/cli/main.ts cycle --skill forge --baseline none --claude claude-haiku-5-5 --out .github/evals/runs/issue-193/forge-1`.
Inspect with `node .github/tools/src/evals/cli/main.ts aggregate --results .github/evals/runs/issue-193/forge-1`.
Require all four scenarios with and without the skill, actual Sonnet 5.6 grading and complete terminal evidence.
For a missing graded pair run
`node .github/tools/src/evals/cli/main.ts workspace --repo . --skill diagnose --scenario session-expiry --image node:26-bookworm --out .github/evals/runs/issue-193/diagnose-1 --claude claude-haiku-5-5`
and repeat with `--without-skill` in `.github/evals/runs/issue-193/diagnose-control-1`.
Expect two independent terminal scorecards and runner observations. Substitute the actual skill, heading, supported
fixture image and fresh attempt directory from the gap row. Do not reuse an output directory. Record the actual
image digest and compare isolation and runtime capabilities. Verify paid output independently of process exit.
Use the same commands for changed scenarios during S9. Preserve separate snapshot comparisons for keep decisions.

Attach reviewed private references, rerun the proof and retain only allowed report fields for publication review.
Repeat on a disposable copy with one linked observation removed. Require exit 1 and only that dependent obligation
and skill to lose coverage. Restore by using the untouched campaign. Do not stamp or publish.

## Acceptance Criteria

- [ ] The real Outcome proof returns 0 with 26 complete results and every issue criterion verified.
- [ ] The removal control returns 1, ordinary single-run audit remains compatible and all scoped and combined tests pass.
- [ ] Every behavior change has a sensitive negative test and independent measurement or a reported blocking gap.

## Constraints

- **Implementation targets:** Codex gpt-6.3-astra medium driver. Deep clamps at gpt-6.3-astra high. No fallback.
- **Performance:** Record pilot wall time, cost and tokens with denominators. No invented latency or score threshold.
- **Compatibility:** Keep historical cards readable, old campaigns immutable and pre-cutover results incomparable.
- **Dependencies:** Node 26.13.1, npm 12.2.2, Go 1.27.4, repository lockfile, Claude Haiku 5.5 and Sonnet 5.6. Pin the preloaded node:26-bookworm image by its recorded digest per comparison. No added packages.
- **Non-goals:** No holdout reads or edits, global installation, credential changes, granting approvals or substituting mixed-engines scores.
- **Verification stop:** Tasks 1–48 supply release evidence. Task-49 blocks release until positive and negative proofs, combined tests, native checks and all required independent evidence pass. Report exact gaps and stop on missing access, proof or authorization.
- **Optional confidence work:** none.
- **User-environment effects:** Local dependencies and ignored run files, Git fixtures and temporary Docker containers. Paid model calls consume quota and require existing authorized credentials. Stop if sign-in is needed. No browser launches, global config or installed-tool changes.

## Standing orders

1. Divergence (run): Non-Claude lanes lacking confirmed delivery receipts may complete ordinary cycle, baseline and dispatch scoring when staging, bindings and digests match (spec.md). User: "Relax cycle/baseline/dispatch scoring for non-Claude lanes (record a rule divergence: keep strict confirmed receipts on Claude and keep stamp/decide/campaign refusals for all lanes, while letting Copilot/Codex cycles complete when staging/digests match)".
