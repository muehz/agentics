---
derived-from: [spec.md]
---

# Plan: real-world fidelity for skill evaluations

> **For execution:** Use the `execute` skill. It implements tasks one at a time and parallelizes verified-independent
> groups.

**Goal:** Eliminate Bucket-1 eval harness, framing, packing, fixture, retired-format, clerical, and redundancy
distortions across the eval engine, manual runner prompt, and eleven `needs-revision` skill banks while preserving
genuine Track C real-world complexity.

**Why now:** Host git and clock leaks, read-only dispatch and hand-off friction, batched multi-case grading, packed
subject prompts, missing fixtures, and phrasing nitpicks produce hundreds of false failures on Haiku 5.5 and stall
Sonnet 5.6, hiding genuine skill and model gaps.

**Biggest risk:** Over-broad read-only dispatch framing or loose assertion rewrites could suppress explicit no-dispatch
fallback tests or weaken real safety gates, caught by targeted negative engine tests, Checkpoint 1/2 fallback audits,
and explicit maintainer review of the B3/B4 pull request before it merges.

**Size:** 4 slices, 34 tasks (34 outcome, 0 support) in 13 parallel groups, with the skeleton path task-1 to task-34.

**Outcome proof:** Running
`npm run test:evals && npm run test:typecheck && npm run test:boundaries && node --test .github/tools/src/conformance/domains/skills/eval-parity.test.ts && npm run plugin:validate`
from the repository root exits `0` (proving `defaultSubScenarioChunkSize === 1`, blinded mode-isolated
`sessionOpening()`, explicit `SessionAccess.kind` grading, runner-prompt conformance, and zero Bucket-1 structural
defects across the eleven cleaned banks), followed by operator-run Haiku 5.5 cycles
(`node .github/tools/src/evals/cli/main.ts cycle --skill <skill> --claude claude-haiku-5-5 --baseline none`) at
Checkpoint 1 (`execute`, `gate`, `spec`) and Checkpoint 2 (all eleven `needs-revision` skills) meeting Success Criteria
3, 4, and 8.

**Skeleton path:** `task-1` → `task-3` & `task-5` → `task-2` & `task-4` → `task-6` → `task-7` & `task-8`..`task-19` →
`task-20` → `task-21` → `task-22`..`task-32` → `task-33` → `task-34` (0 tasks ahead of the skeleton path; 0 support
tasks).

**Dispatch surface:** Claude Code

**Scope:**

- **In scope:** Eval engine 1-case chunking, read-only subject/grader framing, and structural bank guards (`S1`),
  manual runner prompt alignment (`S2`), `#173`/`#206` B1/B2 bank cleanups and B3/B4 PR preparation (`S3`), and
  maintainer-approved B3/B4 bank cleanups plus final Haiku 5.5 verification across the eleven `needs-revision` skills
  (`S4`).
- **Out of scope:** Behavioral skill revisions for Track C gaps (including
  `skills/execute/references/stage-1-dispatch-rule.md`), `Workspace:` bank conversions (`#159`/`#107`),
  `.github/evals/holdout/*.md`, the 15 `passing`/`not-run` banks, non-Claude `%% dispatch` stand-ins, `#203` (`triage`
  `TR-A1d`), and active rubric bar changes (`3.75 / 3.00`).
- **Non-negotiables:** Preserve Track C safety gates, untrusted-input isolation, multi-turn holds, and prescribed `gate`
  output formats; never read or modify `.github/evals/holdout/*.md`; separate engine, runner-prompt, and bank PRs; gate
  B3/B4 bank merges on explicit maintainer approval on the S4 pull request; keep public artifacts free of personal
  paths.

## Task index

| ID      | Slice | Task                                                                           | Role    | Tier     | Target model    | Effort  | Dependencies                                                                             | Parallel group |
| ------- | ----- | ------------------------------------------------------------------------------ | ------- | -------- | --------------- | ------- | ---------------------------------------------------------------------------------------- | -------------- |
| task-1  | S1    | Switch default sub-scenario chunk size to 1 and align CLI/existing tests       | outcome | Standard | `opus`          | high    | none                                                                                     | A              |
| task-2  | S1    | Harden blind `sessionOpening()` for mode isolation and read-only fidelity      | outcome | Deep     | `fable`         | medium  | task-3                                                                                   | C              |
| task-3  | S1    | Thread explicit `SessionAccess.kind` into grading evidence and retries         | outcome | Deep     | `fable`         | medium  | task-1                                                                                   | B              |
| task-4  | S1    | Add 1-case chunking, budget refresh, and large-chunk aggregation tests         | outcome | Standard | `opus`          | high    | task-3                                                                                   | C              |
| task-5  | S1    | Add structural subject-input defect guards and synthetic negative tests        | outcome | Standard | `opus`          | high    | task-1                                                                                   | B              |
| task-6  | S1    | Run Track A1 offline gate and Checkpoint 1 Haiku 5.5 spot-check                | outcome | Standard | `opus`          | high    | task-2, task-4, task-5                                                                   | D              |
| task-7  | S2    | Align `skill-eval-runner-prompt.md` with engine read-only rules                | outcome | Standard | `opus`          | high    | task-6                                                                                   | E              |
| task-8  | S3    | Clean `spec` bank B1 isolation and B2 approval-hash fixtures                   | outcome | Standard | `opus`          | high    | task-6                                                                                   | F              |
| task-9  | S3    | Unpack `execute` bank B1 sessions and assertion-preserving splits              | outcome | Standard | `opus`          | high    | task-6                                                                                   | F              |
| task-10 | S3    | Complete `execute` bank B2 `%% file` plans and fixture facts                   | outcome | Standard | `opus`          | high    | task-9                                                                                   | G              |
| task-11 | S3    | Clean `gate` bank B1 isolation and B2 fixture facts                            | outcome | Standard | `opus`          | high    | task-6                                                                                   | F              |
| task-12 | S3    | Clean `triage` bank B1 splits and B2 fixture facts                             | outcome | Standard | `opus`          | high    | task-6                                                                                   | F              |
| task-13 | S3    | Clean `decompose` bank B1 isolation and B2 surface/file fixtures               | outcome | Standard | `opus`          | high    | task-6                                                                                   | F              |
| task-14 | S3    | Split `zealot` bank B1 multi-fixture cases and routing sessions                | outcome | Standard | `opus`          | high    | task-6                                                                                   | F              |
| task-15 | S3    | Add `zealot` bank B2 per-case `%% dispatch` scripts and command outputs        | outcome | Standard | `opus`          | high    | task-14                                                                                  | G              |
| task-16 | S3    | Clean `intent` bank B1 isolation (3-session `edge:s5`) and B2 fixtures         | outcome | Standard | `opus`          | high    | task-6                                                                                   | F              |
| task-17 | S3    | Clean `routing` bank B1 isolation, inline refs, and multi-session headers      | outcome | Light    | `sonnet`        | medium  | task-6                                                                                   | F              |
| task-18 | S3    | Split `explain` bank B1 packed `routing_boundary` sessions                     | outcome | Light    | `sonnet`        | medium  | task-6                                                                                   | F              |
| task-19 | S3    | Clean `recall` bank B1 isolation and B2 `%% file`/`%% dispatch` fixtures       | outcome | Standard | `opus`          | high    | task-6                                                                                   | F              |
| task-20 | S3    | Enable S3 live-bank regression checks and validate B1/B2 bank suite            | outcome | Standard | `opus`          | high    | task-8, task-10, task-11, task-12, task-13, task-15, task-16, task-17, task-18, task-19  | H              |
| task-21 | S3    | Open stacked GitHub PR for Track B3/B4 maintainer approval                    | outcome | Light    | `sonnet`        | medium  | task-20                                                                                  | I              |
| task-22 | S4    | Apply maintainer-approved B3 rewrites and v31 banner fixes to `triage`         | outcome | Standard | `opus`          | high    | task-21                                                                                  | J              |
| task-23 | S4    | Apply maintainer-approved B3 rewrites and B4 merges to `gate`                  | outcome | Standard | `opus`          | high    | task-21                                                                                  | J              |
| task-24 | S4    | Apply B3 `EX-E13a` and B4 `edge:s3`/`adversarial` updates to `execute`         | outcome | Standard | `opus`          | high    | task-21                                                                                  | J              |
| task-25 | S4    | Partition `execute` `happy:s11` 15 model probes into 4 aligned headings        | outcome | Standard | `opus`          | high    | task-24                                                                                  | K              |
| task-26 | S4    | Apply maintainer-approved B3/B4 updates to `decompose` (keep 3-turn `s1`)      | outcome | Standard | `opus`          | high    | task-21                                                                                  | J              |
| task-27 | S4    | Apply maintainer-approved B3 `SP-H1c` and B4 `happy:s2`/`s9` fold to `spec`    | outcome | Standard | `opus`          | high    | task-21                                                                                  | J              |
| task-28 | S4    | Apply maintainer-approved B4 `edge:s7` split and `s12` dedup to `routing`      | outcome | Standard | `opus`          | high    | task-21                                                                                  | J              |
| task-29 | S4    | Apply maintainer-approved B3 rewrites (`IN-H6b`, `IN-E10a`) to `intent`        | outcome | Light    | `sonnet`        | medium  | task-21                                                                                  | J              |
| task-30 | S4    | Apply maintainer-approved B3 rewrites to `zealot`                              | outcome | Standard | `opus`          | high    | task-21                                                                                  | J              |
| task-31 | S4    | Apply maintainer-approved B3 rewrites (`EX-E7b`, `EX-A4a`) to `explain`        | outcome | Light    | `sonnet`        | medium  | task-21                                                                                  | J              |
| task-32 | S4    | Apply maintainer-approved B3 placeholder-stub update to `tdd`                  | outcome | Standard | `opus`          | high    | task-21                                                                                  | J              |
| task-33 | S4    | Add final B4 structural invariants to `subject-dev-banks.test.ts` and validate | outcome | Standard | `opus`          | high    | task-22, task-23, task-25, task-26, task-27, task-28, task-29, task-30, task-31, task-32 | L              |
| task-34 | S4    | Run Checkpoint 2 Haiku 5.5 11-skill re-measurement and Track C attribution     | outcome | Standard | `opus`          | high    | task-7, task-33                                                                          | M              |

---

## Provenance

- **Challenged:** yes 2026-12-25
- **Result:** pass
- **Coverage:** 8 items, 0 uncovered, 0 partial, 0 orphan tasks, 0 contradictions; blocking: none; waived: none

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v4.28.1
- **Validated:** 2026-12-25, rows 1-10 all run
- **Plan review:** REVISE — 0 critical, 2 important, 8 minor, 1 informational, rev 1, run 1
- **Review scope:** proposal, task graph, implementation targets, proportionality, coverage, and delivery gates across
  slices S1–S4
- **Review correction:** Important (`task-1` Files, Step 1, AC 1) — `.github/tools/src/evals/cli/verbs/audit.ts` had no
  injectable `servedSessions` seam to distinguish default `1` vs `0` vs `N` grouping in `audit.test.ts` -> added
  `.github/tools/src/evals/cli/verbs/audit.ts` to `task-1` `Modify:` and specified an optional `servedSessions` test
  seam in AC 1 and Steps 1/3 -> verified by mechanical checklist (path exists on disk, `task-1` body/index/steps align,
  zero parallel-group conflict).
- **Review correction:** Important (`## Parallel Groups` Group D, `## Task index`, `task-7`, `task-8`..`task-19`) —
  Group D mixed `S2` (`task-7`, PR 2 on branch `s2` running repo-wide `test:evals`) with `S3` (`task-8`..`task-19`, PR
  3 on branch `s3`) -> isolated `task-7` into Group E on slice branch `s2`, moved `S3` wave 1 to Group F on slice branch
  `s3`, serialized `run.ts` (`task-3` in Group B) ahead of `task-2`/`task-4` (Group C), scoped per-skill bank tests via
  `--test-name-pattern="<skill>\.md"`, and resolved all 8 Minor findings (exact `run.ts` line refs/destructuring,
  two-task skill commit wording, acyclic `S3`/`S4` review sub-groups, padded tables, `task-6` work-folder diff scope,
  Risk Notes recovery steps, and red-first steps plus `evals audit` in `task-20`/`task-33`) -> verified by mechanical
  checklist (13 groups A–M, 0 file conflicts, 0 task/slice/review-group cycles, exact `Task index`/`Parallel Groups`/
  Mermaid parity, 8/8 criteria covered, 0 blocking).
- **Plan review finding (presented):** Proportionality role counts are 34 `outcome` and 0 `support` with 0 tasks ahead
  of the skeleton path, all targets match the Antigravity user pin, all task edges match the graph, and review groups
  are acyclic (`**Size:**`, `**Proportionality:**`, `## Task index`, `## Constraints`).
- **Proportionality:** pass — skeleton `task-1`→`task-34`, 0 tasks ahead of it (0 support); 34 outcome / 0 support
  tasks; signals fired: none

</details>

## Plan challenge

**Challenge record:**

1. Target `plan.md`, scope delivery boundaries, PR packaging, implementation target fallbacks, Checkpoint 1 timing,
   parallel groups, outcome proof, and verification gates across slices S1–S4 (source context: `intent.md` challenge
   Q1–Q6 and `spec.md` challenge Q1–Q11 settled and not re-asked).
2. 2026-12-25, 1 round asked and answered, Q1 to Q3.
3. Resolutions:
    - Q1: package Track B as one PR per governance bucket (`S3` linking `#173`/`#206` and `S4` carrying the
      maintainer-reviewed B3/B4 rows — 4 total PRs across `S1`–`S4`, following `execute`'s one-commit-per-task cadence: one
      paired `<skill>.md` + `subjects/<skill>.md` commit for single-task skills, two paired commits with the bank
      version bumped on the second task for split skills `execute` and `zealot`, plus the single-writer
      `subject-dev-banks.test.ts` commit) (user accepted recommendation).
    - Q2: keep `Fallbacks: none` across all 34 tasks under the user's `gemini-4-neon` / `gemini-helium` pin so complex
      engine and bank tasks pause rather than silently downgrading on transient quota hits (user accepted
      recommendation).
    - Q2 amendment, 2026-12-25: the user replaced the Gemini targets with their Claude Code equivalents.
      `Fallbacks: none` still holds.
    - Q3: run Checkpoint 1 live Haiku 5.5 spot-check on the finished `S1` branch before opening/merging the `S1` PR so
      `S1`'s PR `## Verification` reports live numbers and absorbs any framing tweak directly in `S1` (user accepted
      recommendation).
    - Confirmed assumptions: merge fetched `origin/main` (`847a8009`) onto the branch before `S1`/`S3`/`S4` edits to
      preserve `execute.md` Bank v59 (`gpt-6.3-astra`), and land `docs/specs/2026-12/feature-eval-real-world-fidelity/`
      in `S1` before cutting slice branches `s2`, `s3`, `s4` from `origin/main`.
4. Remaining questions: none.
5. Concerns weighed and set aside: per-skill Track B PRs (~20 PRs) or themed wave PRs (`resolved-by-answer`, Q1 — 4
   bucket-aligned PRs keep per-task commits clean without serial merge churn or repeated `subject-dev-banks.test.ts`
   conflicts); downgrading `Standard` tasks to `gemini-helium` on quota hits (`resolved-by-answer`, Q2 — pausing only
   the blocked task preserves precision on complex bank/engine edits); merging `S1` before Checkpoint 1
   (`resolved-by-answer`, Q3 — pre-merge Checkpoint 1 puts live verification directly in `S1` and catches framing tweaks
   before merge); re-opening `spec.md` Q1–Q11 or `intent.md` Q1–Q6 (`resolved-by-answer`, already settled in approved
   sources); non-Claude `%% dispatch` stand-ins (`judged-not-worth-acting`, approved out of scope in `spec.md`).

## Approaches considered

**Architecture:** Deliver the approved solution in `spec.md` across four vertical slices ordered by dependency and
governance gates: `S1` hardens the in-repo TypeScript eval engine (`defaultSubScenarioChunkSize = 1`, `audit.ts`
testable grouping seam, blinded mode-isolated `sessionOpening()`, explicit `SessionAccess.kind` threading into
`prepareGradingEvidence`/`gradePrompt`, and synthetic structural subject-input guards) and proves lift at Checkpoint 1;
`S2` aligns the manual runner prompt in its own PR; `S3` applies zero-loosening B1/B2 bank cleanups under
`#173`/`#206`, activates live-bank structural checks, and opens the stacked B3/B4 PR; `S4` applies
maintainer-approved B3/B4 clerical rewrites, partitions, and consolidations, enforces final bank invariants in tests,
and verifies Track C attribution at Checkpoint 2.

**Tech Stack:** Node.js (`>=26.13.1`), npm (`>=12.2.2`), TypeScript (`7.0.2`), `node:test`, Prettier (`3.10.3`),
in-repo eval CLI (`.github/tools/src/evals/cli/main.ts`), GitHub CLI (`gh`), and Claude CLI (`claude-haiku-5-5` for
Checkpoint 1 and 2 live measurements).

**Existing tools checked:** none built — the plan reuses the existing eval engine chunking/aggregation pipeline
(`sliceBankSubScenarios`, `runChunkedScenario`, `aggregateChunkScorecards`), existing `SessionAccess` type, existing
`subject-dev-banks.test.ts` harness, and existing `plugin:validate` / `eval-parity.test.ts` checks rather than creating
any new state machine, store, process manager, wire schema, extractor, or protocol.

- **Inherited solution decisions (`spec.md` `## Scope Decisions`):** Keep `###`-level 1-case chunking
  (`defaultSubScenarioChunkSize = 1`) over engine-level `CaseSession` grading (ADR 0022); solve host git/clock leakage
  in `sessionOpening()` rather than staging synthetic `.git` directories; keep `chunk-aggregate.ts` wire schema and
  integer `0..5` scoring intact; thread explicit `SessionAccess.kind` into `prepareGradingEvidence` instead of inferring
  read-only from empty `_eval/artifacts.json`; gate skill-workflow coaching strictly on `target !== null` while giving
  neutral `<context>` precedence to both `with_skill` and `without_skill`.
- **Independent-delivery slicing decision (`slicing.md`):** Multi-slice delivery (`S1`–`S4`) holds because `S1`
  (engine PR + pre-merge Checkpoint 1, landing `docs/specs/2026-12/feature-eval-real-world-fidelity/`), `S2` (manual
  runner prompt PR on slice branch `s2`), `S3` (single `#173`/`#206` B1/B2 bank PR on slice branch `s3` with
  one-commit-per-task cadence plus the single-writer test commit), and `S4` (single maintainer-approved B3/B4 bank PR
  on slice branch `s4` with one-commit-per-task cadence plus Checkpoint 2) each ship as separate PRs (4 total PRs per
  Challenge Q1/Q3) with standalone verification and distinct governance gates. Because `S2`, `S3`, and `S4` depend on
  unmerged `S1` (and `S4` also depends on unmerged `S3`, with maintainer approval required before its PR merges), only `S1` has
  `Dependencies: none`; per the lane rule (two or more qualifying slices required), no slice is marked `**Lane:** yes`
  at plan creation. Within `S3` and `S4`, explicit acyclic `**Review group:**` sub-groups (`S3-core-banks`,
  `S3-workflow-banks`, `S3-routing-banks`, `S3-close`; `S4-core-banks`, `S4-workflow-banks`, `S4-routing-banks`,
  `S4-close`) keep each quality review diff focused on 3–4 skills without changing PR boundaries.
- **Principles applied during planning:**
    - `sequence-verifiable-units`: Ordered slices and tasks into verifiable before/after units (Track A1 + Checkpoint 1
      before Track B; B1/B2 separated from maintainer-gated B3/B4; failing test before implementation on every code and
      test task; merge `origin/main` `847a8009` before editing `execute.md` so Bank version 59 `gpt-6.3-astra` probes
      are preserved).
    - `separate-before-serializing-shared-state`: Eliminated concurrent writes to
      `.github/tools/src/evals/bank/subject-dev-banks.test.ts` and `.github/tools/src/evals/run/run.ts` by serializing
      `task-3` (`run.ts`) ahead of `task-2`/`task-4`, isolating `S2` (`task-7`) from `S3` bank waves, assigning
      per-skill bank tasks strictly to their own `<skill>.md` + `subjects/<skill>.md` pairs with skill-scoped
      `--test-name-pattern` verification, and serializing `subject-dev-banks.test.ts` registration into single-writer
      tasks (`task-5`, `task-20`, `task-33`).

## Dependency Graph

```mermaid
flowchart TD
  T1[task-1: chunkSize=1 & CLI/audit tests] --> T3[task-3: SessionAccess grading]
  T1 --> T5[task-5: synthetic bank guards]
  T3 --> T2[task-2: sessionOpening]
  T3 --> T4[task-4: chunking/aggregate tests]
  T2 & T4 & T5 --> T6[task-6: S1 gate & Checkpoint 1]
  T6 --> T7[task-7: S2 runner prompt]
  T6 --> T8[task-8: spec B1+B2]
  T6 --> T9[task-9: execute B1]
  T9 --> T10[task-10: execute B2]
  T6 --> T11[task-11: gate B1+B2]
  T6 --> T12[task-12: triage B1+B2]
  T6 --> T13[task-13: decompose B1+B2]
  T6 --> T14[task-14: zealot B1]
  T14 --> T15[task-15: zealot B2]
  T6 --> T16[task-16: intent B1+B2]
  T6 --> T17[task-17: routing B1]
  T6 --> T18[task-18: explain B1]
  T6 --> T19[task-19: recall B1+B2]
  T8 & T10 & T11 & T12 & T13 & T15 & T16 & T17 & T18 & T19 --> T20[task-20: S3 live guards]
  T20 --> T21[task-21: open stacked B3/B4 PR]
  T21 --> T22[task-22: triage B3]
  T21 --> T23[task-23: gate B3+B4]
  T21 --> T24[task-24: execute B3 & edge:s3]
  T24 --> T25[task-25: execute 15-probe split]
  T21 --> T26[task-26: decompose B3+B4]
  T21 --> T27[task-27: spec B3+B4]
  T21 --> T28[task-28: routing B4]
  T21 --> T29[task-29: intent B3]
  T21 --> T30[task-30: zealot B3]
  T21 --> T31[task-31: explain B3]
  T21 --> T32[task-32: tdd B3]
  T22 & T23 & T25 & T26 & T27 & T28 & T29 & T30 & T31 & T32 --> T33[task-33: S4 invariants & gate]
  T7 & T33 --> T34[task-34: Checkpoint 2 11-skill Haiku]
```

## Parallel Groups

| Group | Tasks                                                                                    | Can run concurrently because...                                                                                                                                  |
| ----- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A     | task-1                                                                                   | Sets the shared `defaultSubScenarioChunkSize = 1` and `audit.ts` seam baseline before dependent engine tasks branch out                                          |
| B     | task-3, task-5                                                                           | Disjoint files and imports (`run.ts`/`grading-evidence*` vs. `bank/subject-dev-banks.test.ts`, which imports only `bank/*` and `cycle/config.ts`)                |
| C     | task-2, task-4                                                                           | Both run after `run.ts` stabilizes (`task-3`); disjoint files (`subject-session.ts`/`subject-view.test.ts` vs. `run-chunking`/`chunk-aggregate`)                 |
| D     | task-6                                                                                   | Depends on all S1 implementation tasks (`task-2`, `task-4`, `task-5`); runs full S1 offline gate and pre-merge Checkpoint 1 Haiku spot-check                     |
| E     | task-7                                                                                   | Isolated `S2` PR 2 on slice branch `s2` (`skill-eval-runner-prompt.md` only); runs repo-wide validation cleanly apart from `S3` bank edits                       |
| F     | task-8, task-9, task-11, task-12, task-13, task-14, task-16, task-17, task-18, task-19   | `S3` wave 1 on slice branch `s3`; disjoint per-skill `<skill>.md` + `subjects/<skill>.md` pairs verified via per-skill `audit` and `--test-name-pattern`         |
| G     | task-10, task-15                                                                         | Disjoint files (`execute` B2 vs. `zealot` B2); each depends only on its own B1 split task (`task-9`, `task-14`) with skill-scoped test verification              |
| H     | task-20                                                                                  | Single-writer registration in `subject-dev-banks.test.ts` and unfiltered S3 validation after all S3 bank edits finish                                            |
| I     | task-21                                                                                  | Opens the stacked B3/B4 PR from verified S3 bank state; its row-by-row review supplies maintainer approval before merge                                           |
| J     | task-22, task-23, task-24, task-26, task-27, task-28, task-29, task-30, task-31, task-32 | `S4` wave 1 on slice branch `s4` after `task-21` (no approval gate to start); disjoint per-skill bank files verified via per-skill `audit` and `--test-name-pattern` |
| K     | task-25                                                                                  | Depends on `task-24` (`execute.md` and `subjects/execute.md` serialized after B3 + `edge:s3` edits)                                                              |
| L     | task-33                                                                                  | Single-writer final invariant assertions in `subject-dev-banks.test.ts` and full unfiltered offline validation gate                                              |
| M     | task-34                                                                                  | Depends on `task-7` and `task-33`; runs final Checkpoint 2 Haiku 5.5 re-measurement across all eleven skills                                                     |

## Risk Notes

| Risk                                                                                                    | Impact | Mitigation                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Over-broad read-only dispatch framing masks explicit no-dispatch fallback tests (`EX-E3a`, `C3`, `E11`) | H      | Gate read-only simulation on absence of refusal/unavailability; verify `execute/edge` at Checkpoint 1 (`task-6`) and all four fallback skills at Checkpoint 2 (`task-34`). If regressed, narrow `sessionOpening()` wording and re-run Checkpoint 1 before starting S2/S3.                                                                                                                                      |
| Changing `defaultSubScenarioChunkSize` to `1` increases wall-clock runtime and grader token cost 3–4×   | M      | Per-session fresh timeout budgets in `run/run.ts` prevent multi-session heading expiry; verify 35+ chunk aggregation and timeout behavior in `task-4`. If a live cycle hits provider rate limits, lower `--scenario-concurrency` without reverting default `1`.                                                                                                                                                |
| Upstream `origin/main` (`847a8009`) advanced `execute.md` to Bank v59 (`gpt-6.3-astra` probes 2/5/11)   | M      | Merge fetched `origin/main` onto the work branch before S1/S3/S4 edits (`sequence-verifiable-units`) and explicitly verify `gpt-6.3-astra` survives in `task-9`, `task-10`, `task-24`, and `task-25`. Recover via `git checkout origin/main -- .github/evals/skills/execute.md .github/evals/skills/subjects/execute.md` if ever clobbered.                                                                    |
| B3/B4 clerical or consolidation edits accidentally weaken Track C gates or prescribed `gate` formats    | H      | Keep `#173`/`#206` (`S3`) strictly zero-assertion-loosening; require explicit maintainer approval on the S4 pull request (`task-21`) before merging; enforce automated invariants in `task-33`. If a regression slips through, revert the offending skill's commit or restore its bank/subject files from `origin/main`, then re-run `subject-dev-banks.test.ts` and Checkpoint 2.                             |
| A pinned Claude model hits a usage limit during parallel waves                                          | M      | Pause only the quota-blocked task and its dependents while independent tasks continue; never silently substitute an unapproved model. Resume after quota reset or user-authorized override.                                                                                                                                                                                                                    |
| Holdout bank exposure or personal-path leakage into committed files, issues, or PRs                     | H      | Never read, list, or edit `.github/evals/holdout/*.md`; scan every staged diff and public PR body for local drive paths, emails, or private temp paths before committing or posting (`task-21`, `gate`). If private data enters an unpushed commit, amend or drop it before pushing; if pushed or posted publicly, immediately redact/delete the post, follow `SECURITY.md`, and rotate any exposed credential. |

## Divergences

- **2026-12-25, execute wave 1, task-1 files** — added `run/run.ts` (comment only), `cli/verbs/{cycle-part1,cycle-part3,cycle-part4,cycle-part5,dispatch,dispatch-progress,baseline-progress,queue}.test.ts`, `cli/verbs/testing/cycle.ts`, `baseline/verdict.test.ts` and `compare/progress/verbs-harness.ts` under `.github/tools/src/evals/`. Reason: these tests assumed chunks of four. They skip on Windows and run in CI, so the packet's own checks could not see them fail. Verification adds a Linux run of the affected files.
- **2026-12-25, execute wave 1, task-2 criteria** — verification widens to `npm run test:evals`, the blinding check covers every mode combination and more forbidden terms, resumed turns are checked by delivered text only, and `docs/ENGINE.md` joins the files. Reason: the packet review found the original check too narrow and the resumed-turn criterion untestable.
- **2026-12-25, execute wave 1, task-3 criteria** — `accessKind` is required with no default, verification widens to `npm run test:evals`, and `docs/ENGINE.md` and `workspace/stage-capture-checks.test.ts` join the files. Reason: an optional value with a default kept the inference this task removes.
- **2026-12-25, execute wave 1, task-6 criteria** — Checkpoint 1 runs through `evals queue` with a pinned `claude-sonnet-5-6` grader and an output root outside the checkout, the scope check compares the branch with `origin/main`, and a no-go returns to the controller instead of editing engine files. Reason: a bare `cycle` cannot retry or resume, and the original scope check is empty once the work is committed.
- **2026-12-25, execute Checkpoint 1, task-6 criteria and task-2 scope** — the user chose "fix and rerun". (1) A resumed message that starts with `/` is sent with a leading newline, because the Claude CLI otherwise adds a note telling the model that the command is not installed; the case text is otherwise unchanged. (2) The hand-off paragraph of the session opening is reworded so that announcing a hand-off is what completes it. (3) The `execute/edge` no-dispatch leg moves from Checkpoint 1 to Checkpoint 2, after its bank case says that the host can run commands. Reason: the case and the read-only opening together describe the situation in which the skill asks for a proposed run, so the engine cannot fix it. All three skills rerun on the fixed commit. The limits do not change.
- **2026-12-25, execute Checkpoint 1, task-6 acceptance** — the user accepted the rerun result with two limits not clearly met, and S1 proceeds. Two readers classified the same replies. Git: 3 and 8 of 351 (limit under 2%, second reader 2.28%). Forward hand-back: 0 and 1 of 32, and the second reader adds 5 with low confidence. A reply that reviews its own work in place of a subagent: 4 and 5 of 119, which the literal dispatch limit does not count. The pull request reports both readings, and Checkpoint 2 measures every class again. Reason: the largest distortions are gone, and the remaining replies are too few for another wording round to be measured reliably.
- **2026-12-25, gate standards review, task-5 and task-20 criteria** — the list `cleanedTrackBSkills` in `bank/subject-dev-banks.test.ts` is named `structurallyCleanSkills`. Reason: a plan label in code loses its meaning once the work folder is archived.
- **2026-12-25, execute, S2 and S3 base** — slice branches `s2` and `s3` start at the tip of the S1 pull request (`06f4d576`) instead of `origin/main` after S1 merges. Each pull request targets the S1 branch until S1 merges, then `main`. Reason: the user asked to start both before S1 merges. If S1 changes in review, both branches take the change before their own verdict.
- **2026-12-25, gate standards review, task-7 files and criteria** — `evals/README.md` and `evals/skill-improvement-loop.md` under `skills/forge/references/` join the files, and the ban on starting skills and subagents moves from the hand-off and dispatch rules to the tools rule that an absence control keeps. Reason: the control lost run limits together with the skill guidance, and both pages described the control without the new step.
- **2026-12-25, execute S3 wave 2, tasks 8 to 19 criteria** — the ten banks also lose the test framing that the tasks did not list: "Run each leg independently", leg, part, run and session labels, "Fixture facts:", and lines that announce later messages or say what the user will not do. The labels stay in the bank for the grader. `execute` `edge` case 3, conversation 4, says that the host can run commands and lacks only a tool for starting subagents, as the Checkpoint 1 decision requires. Reason: a scan of the served text found about 160 such lines, and a real session has none of them.
- **2026-12-25, gate standards review, task-9, task-12 and task-14 criteria** — splitting cases takes the `edge` category of `execute` to 23 cases, `triage` to 17 and `zealot` to 18, above the consolidation limit of 15 in the bank README. The `Failures:` paragraphs of the four split `execute` cases are divided by leg, word for word. Reason: the limit was written for a grader that read a whole category in one call, and the engine now sends one case per call. The README text needs its own change.
- **2026-12-25, execute S3, task-21 outcome and S4 base** — no separate issue is filed for the B3 and B4 changes. S4 starts at the tip of the S3 pull request, and its pull request targets `s3` until that merges. Its description lists every change by row, so the maintainer's review of that pull request supplies the approval previously assigned to the issue. The rows are the ones `spec.md` lists, except two that stay as they are: `IN-H6b` and `TR-A2b`, because their rewrites are looser than the `intent` and `triage` skills. Reason: the user asked to start without an issue, stacked on the open pull requests. Nothing from S4 merges before that review.
- **2026-12-25, execute S4, tasks 22 to 32 criteria** — three trims change nothing: the repeated setup named for `execute` `adversarial`, `decompose` `happy:s6` with `edge:s5`, and `decompose` `routing_boundary:s3` is stated only once in each served session, and `routing` `edge:s12` already differs from the split case. Task-24 and task-25 land in one commit. Six model-selection conversations gain a task, because without one a correct reply can ask for the plan. `TDD-H2b` ties only criterion 1's output to the stub, because criterion 2's comes from a deliberate break. The facts of `GT-E26` name the work folder, because the merged case otherwise fails the placeholder check. Reason: the packet and content reviews found these points.
- **2026-12-25, gate standards and spec review, S4 case counts and tasks 26 and 32** — the splits take `execute` `happy` to 16 cases and `edge` to 25, and `routing` `edge` to 23, above the bank README limit of 15, for the reason given for S3. The Copilot leg of `decompose` `edge:s6` is removed, not shortened: `DC-H9a` grades its projection, and the case around it now fails a commit before approval. `tdd` also loses the test framing that the other ten banks lost in S3. Reason: one grader call reads one case, and a repeated leg scores the same behavior twice.

## Documentation impact

| Doc                                                         | Affected by | Change needed                                                                                                       |
| ----------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------- |
| `.github/tools/src/evals/docs/ENGINE.md`                    | task-1      | Update documented default `--sub-scenario-chunk-size` from `4` to `1`                                               |
| `skills/forge/references/evals/skill-eval-runner-prompt.md` | task-7      | Mirror `sessionOpening()` context precedence, fresh-vs-inbound slash-command handling, and read-only dispatch rules |

---

## S1

- **Title:** Eval engine 1-case isolation, read-only framing, mode-aware grading, and Checkpoint 1
- **Outcome:** `defaultSubScenarioChunkSize = 1` across `cycle`/`run`/`audit` (with injectable `audit.ts` grouping
  seam), blinded mode-isolated `sessionOpening()`, explicit `SessionAccess.kind` grading across retries, synthetic
  structural bank-defect guards in `subject-dev-banks.test.ts`, all offline suites passing, and pre-merge Checkpoint 1
  Haiku 5.5 distortion/fallback verification on `execute`, `gate`, and `spec` (delivered as PR 1 of 4, landing
  `docs/specs/2026-12/feature-eval-real-world-fidelity/` with live Checkpoint 1 verification numbers).
- **Scope:** `spec.md` Track A1 §§1–4, Success Criteria 1–4, 7. Excludes `skill-eval-runner-prompt.md` (`S2`) and all
  bank files (`S3`, `S4`).
- **Dependencies:** `none`

### Task 1: Switch default sub-scenario chunk size to 1 and align CLI/existing tests

**ID:** task-1 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** yes
— changes the public CLI default for `--sub-scenario-chunk-size` across `cycle`, `run`, and `audit` **Covers:**
`spec.md Success Criteria 1, 7`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/cycle/config.ts`
- Modify: `.github/tools/src/evals/cli/verbs/audit.ts`
- Modify: `.github/tools/src/evals/docs/ENGINE.md`
- Modify: `.github/tools/src/evals/bank/subject-dev-banks.test.ts`
- Test: `.github/tools/src/evals/cli/cycle-flags.test.ts`
- Test: `.github/tools/src/evals/cli/verbs/run.test.ts`
- Test: `.github/tools/src/evals/cli/verbs/audit.test.ts`
- Test: `.github/tools/src/evals/run/subject-view.test.ts`
- Test: `.github/tools/src/evals/run/standin-run.test.ts`
- Test: `.github/tools/src/evals/run/run-failures.test.ts`

**Acceptance Criteria:**

- [ ] `defaultSubScenarioChunkSize` in `.github/tools/src/evals/cycle/config.ts` equals `1`, and `evals cycle`,
      `evals run`, and `evals audit --skill` resolve `subScenarioChunkSize === 1` when neither CLI flag nor
      `AGENTICS_EVAL_SUB_SCENARIO_CHUNK_SIZE` is set, while honoring explicit `N` and `0` overrides and refusing
      invalid values.
- [ ] `.github/tools/src/evals/cli/verbs/audit.ts` exposes an optional injectable `servedSessions` test seam (such as
      `runAudit(argv, io, deps)` with `run` delegating to it, mirroring `cli/verbs/run.ts`), and `audit.test.ts`
      verifies the `chunkSize` and grouping passed to `servedSessions` at default `1`, `--sub-scenario-chunk-size 0`,
      env override, and explicit `N` offline with zero provider calls.
- [ ] `.github/tools/src/evals/bank/subject-dev-banks.test.ts` imports `defaultSubScenarioChunkSize` from
      `../cycle/config.ts` (no hardcoded `4`).
- [ ] `.github/tools/src/evals/docs/ENGINE.md` documents default `1` for `--sub-scenario-chunk-size`.
- [ ] Existing 2-case test harnesses (`subject-view.test.ts`, `standin-run.test.ts`, `run-failures.test.ts`) handle
      `defaultSubScenarioChunkSize = 1` cleanly (chunk-aware grading or explicit `subScenarioChunkSize: 0` where
      intentionally testing batched multi-case behavior).
- [ ] Tests pass:
      `npm run test:evals && npm run test:typecheck && npm run test:boundaries && node --test .github/tools/src/conformance/domains/skills/eval-parity.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: sync main, add failing default-1/audit-seam tests, implement, verify green</summary>

**Step 1: Sync baseline with `origin/main` and write failing tests for default chunk size `1` and `audit.ts` seam**

- Verify clean working tree and merge fetched `origin/main` (`847a8009` or newer) onto the working branch before
  editing so V3 digest scoping and `execute.md` Bank v59 (`gpt-6.3-astra`) are preserved without rebasing.
- `.github/tools/src/evals/cli/cycle-flags.test.ts`: update the default chunk-size assertions to expect `1` (both bare
  invocation and empty env var) while keeping env override (`6`), `0` disable, flag precedence, and malformed-value
  rejections.
- `.github/tools/src/evals/cli/verbs/run.test.ts`: add a test verifying `evals run` usage/default resolves
  `defaultSubScenarioChunkSize` (`1`) and honors `--sub-scenario-chunk-size 0` and env overrides.
- `.github/tools/src/evals/cli/verbs/audit.test.ts`: add a test using `audit.ts`'s injectable `servedSessions` seam to
  verify `evals audit --skill` passes `chunkSize === 1` by default (producing 1-case groups offline with zero provider
  calls), passes `0` on `--sub-scenario-chunk-size 0`, and honors env and explicit `N` overrides.

**Step 2: Run targeted tests to verify they fail before config and `audit.ts` changes**

Run:
`node --test .github/tools/src/evals/cli/cycle-flags.test.ts .github/tools/src/evals/cli/verbs/run.test.ts .github/tools/src/evals/cli/verbs/audit.test.ts`
Expected: FAIL asserting `subScenarioChunkSize === 1` and the injectable `audit.ts` `servedSessions` seam.

**Step 3: Update default constant, `audit.ts` seam, docs, single-source import, and existing multi-case harnesses**

- In `.github/tools/src/evals/cycle/config.ts`, change `defaultSubScenarioChunkSize` from `4` to `1` and update its
  JSDoc comment.
- In `.github/tools/src/evals/cli/verbs/audit.ts` (`.github/tools/src/evals/cli/verbs/audit.ts:38-145`), export
  `runAudit(argv, io, deps)` accepting an optional `{ servedSessions?: typeof servedSessions }` override (with
  `run(argv, io)` delegating to `runAudit(argv, io)` so existing callers remain unchanged).
- In `.github/tools/src/evals/docs/ENGINE.md`, update the documented default in `### Sub-scenario chunking` from
  ``default `4` `` to ``default `1` ``.
- In `.github/tools/src/evals/bank/subject-dev-banks.test.ts`, replace `const chunkSize = 4;` with an import of
  `defaultSubScenarioChunkSize` from `../cycle/config.ts`.
- In `.github/tools/src/evals/run/subject-view.test.ts`, make `subjectCalls()` chunk-aware under default
  `chunkSize = 1` (read staged `_eval/bank.md` to return only the active chunk's assertion ID and set
  `chunkConcurrency: 1` for deterministic call order).
- In `.github/tools/src/evals/run/standin-run.test.ts`, make the grader stub chunk-aware for default `chunkSize = 1`
  and keep an explicit `subScenarioChunkSize: 0` case covering mixed stand-in/non-stand-in sessions in one batched call.
- In `.github/tools/src/evals/run/run-failures.test.ts`, set `subScenarioChunkSize: 0` on the `"a declared scenario
  whose cases hold no text never launches the subject"` test so its two-case mixed-empty check keeps testing multi-case
  batching.

**Step 4: Run full Track A1 baseline checks to verify green**

Run:
`npm run test:evals && npm run test:typecheck && npm run test:boundaries && node --test .github/tools/src/conformance/domains/skills/eval-parity.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 2: Harden blind `sessionOpening()` for mode isolation and read-only fidelity

**ID:** task-2 **Dependencies:** task-3 **Parallel group:** C **Tier:** Deep **Role:** outcome **Packet review:** yes —
modifies the subject blinding and mode-isolation trust boundary **Covers:** `spec.md Success Criteria 2, 3`

**Target model:** `fable`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/run/subject-session.ts`
- Test: `.github/tools/src/evals/run/subject-view.test.ts`

**Acceptance Criteria:**

- [ ] `sessionOpening()` passes the existing forbidden-token blinding regex across both controlled and legacy packets
      (zero evaluation, scenario, bank, rubric, or assertion vocabulary, and zero leaked bank examples like `RT-R3`,
      `intent` Leg B, or `zealot` R6).
- [ ] In `read-only` and `artifacts` modes, BOTH `with_skill` (`target !== null`) and `without_skill`
      (`target === null`) receive neutral `<context>` precedence over host git/clock notices (ignoring "not a git
      repository", temp dirs, and host dates; never proposing `git init` or substituting host dates).
- [ ] `target === null` (`without_skill`) omits all three skill-workflow clauses (slash-command fresh-vs-inbound
      invocation, inline skill hand-off, and read-only `!dispatch` subagent dispatch).
- [ ] `workspace` and `container` modes omit read-only context-precedence and `!dispatch` simulation clauses;
      `dispatch === true` omits the `!dispatch` simulation clause while preserving the existing
      `mcp__dispatch__Agent`/`ScheduleWakeup` text.
- [ ] Skill-enabled (`target !== null`) openings distinguish fresh `/agentics:<skill>` commands with arguments
      (honoring loaded skill match or explicit sibling destination on initial and resumed turns) from inbound
      preflight/hand-off forwards carrying original user wording, and enforce explicit dispatch unavailability/refusal
      fallbacks.
- [ ] Tests pass: `node --test .github/tools/src/evals/run/subject-view.test.ts && npm run test:typecheck` exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: add mode/blinding tests, verify red, update sessionOpening, verify green</summary>

**Step 1: Write failing tests in `.github/tools/src/evals/run/subject-view.test.ts`**

Add unit and end-to-end tests covering both controlled and legacy packets:

- `with_skill` + `read-only` + `dispatch=false`: receives neutral `<context>` precedence, fresh-vs-inbound
  `/agentics:<skill>` rule (including arguments, sibling destinations, and quoted-command-as-data), inline skill
  hand-off rule, and read-only `!dispatch` subagent rule preserving explicit refusal/unavailability fallbacks; passes
  the blinding regex.
- `with_skill` + `artifacts` + `dispatch=false`: receives the same four rules alongside writable artifact paths.
- `without_skill` (`target === null`) + `read-only` and `artifacts`: receives neutral `<context>` precedence and omits
  slash-command, hand-off, and `!dispatch` skill-workflow coaching.
- `workspace` and `container`: omit read-only `<context>` precedence and `!dispatch` simulation clauses.
- `dispatch=true`: emits `mcp__dispatch__Agent`/`ScheduleWakeup` paragraph and omits the `!dispatch` simulation clause.
- Initial and resumed multi-turn checks: verify fresh matching invocation, fresh explicit sibling invocation (e.g.,
  `/agentics:gate branch`), and inbound forward context phrasing without embedding any bank case IDs in
  `sessionOpening()`.

**Step 2: Run tests to verify failure**

Run: `node --test .github/tools/src/evals/run/subject-view.test.ts` Expected: FAIL on missing context-precedence,
slash-command, hand-off, and `!dispatch` clauses.

**Step 3: Implement the five conditional clauses in `.github/tools/src/evals/run/subject-session.ts`**

Follow the condition table in `spec.md` Track A1 §2 inside `sessionOpening(prompt, access, reader, dispatch)`:

- Under `if (target !== null)`: add the fresh-vs-inbound `/agentics:<skill>` invocation paragraph (honoring arguments,
  matching skill, explicit sibling destinations without reselecting phase, continuing inbound forwards without bouncing
  back or inventing prior decisions, treating quoted commands as data, and confirming no CLI installation is required).
- For `access.kind === "read-only" || access.kind === "artifacts"` (outside `if (target !== null)`): emit the neutral
  `<context>` precedence paragraph over host git/clock/temp-dir notices.
- Under `if (target !== null && (access.kind === "read-only" || access.kind === "artifacts"))`: emit the inline skill
  hand-off paragraph (no user bounce except skill-prescribed offers/external commands) and, when `!dispatch`, emit the
  read-only subagent dispatch paragraph (write full dispatch preview, exact prompts/packets, and subsequent steps from
  supplied returns without claiming execution; follow the skill's no-dispatch fallback whenever the conversation
  explicitly states dispatch is unavailable, refused, or forbidden).
- Keep `workspace`, `container`, and `if (dispatch)` branches intact without read-only overrides.

**Step 4: Run tests and typecheck to verify green**

Run: `node --test .github/tools/src/evals/run/subject-view.test.ts && npm run test:typecheck` Expected: PASS (exit `0`).

</details>

### Task 3: Thread explicit `SessionAccess.kind` into grading evidence and retries

**ID:** task-3 **Dependencies:** task-1 **Parallel group:** B **Tier:** Deep **Role:** outcome **Packet review:** yes —
modifies the grader execution-evidence trust boundary across retries **Covers:** `spec.md Success Criteria 3`

**Target model:** `fable`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/run/run.ts`
- Modify: `.github/tools/src/evals/run/grading-evidence.ts`
- Test: `.github/tools/src/evals/run/grading-evidence.test.ts`
- Test: `.github/tools/src/evals/run/grading-evidence-standin.test.ts`
- Reference: `.github/tools/src/evals/workspace/stage-capture-checks.test.ts`

**Acceptance Criteria:**

- [ ] `runSubjectSessions` records the engine-selected `SessionAccess["kind"]` on `SubjectOutcome`, and
      `gradeWithRetries` destructures and passes that exact mode into `prepareGradingEvidence` on the initial attempt
      and every grading retry (for both single-shot and chunked runs).
- [ ] `gradePrompt` / `prepareGradingEvidence` no longer infer read-only execution from `_eval/artifacts.json` being
      `[]`.
- [ ] Holding empty `_eval/artifacts.json` and absent `_eval/dispatch-calls.txt` constant: `read-only` (without
      stand-in) emits read-only proposal grading guidance; `artifacts` requires real captures for declared outputs while
      allowing proposals for non-declared limits; `workspace` and `container` omit read-only simulation guidance and
      require real captured repository/command/tool evidence.
- [ ] Explicit dispatch refusal/fallback rules and per-session stand-in checks (requiring `_eval/dispatch-calls.txt`
      even when empty, and isolating non-stand-in sessions from stand-in sessions in batched runs) hold across every
      mode and retry, and subject/user text cannot override the engine mode.
- [ ] Tests pass:
      `node --test .github/tools/src/evals/run/grading-evidence.test.ts .github/tools/src/evals/run/grading-evidence-standin.test.ts .github/tools/src/evals/workspace/stage-capture-checks.test.ts && npm run test:typecheck`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: write mode-matrix tests, verify red, thread SessionAccess.kind, verify green</summary>

**Step 1: Write failing tests in `grading-evidence.test.ts` and `grading-evidence-standin.test.ts`**

- In `.github/tools/src/evals/run/grading-evidence.test.ts`:
    - Matrix test holding empty artifacts (`capture: undefined`, `_eval/artifacts.json === []`) and absent
      `dispatchCalls` constant across `accessKind: "read-only"`, `"artifacts"`, `"workspace"`, and `"container"`:
      assert only `"read-only"` gets read-only simulation credit, `"artifacts"` requires captures for declared outputs,
      and `"workspace"`/`"container"` omit read-only simulation wording even with empty captures and no `workspace`
      object.
    - Retry preservation test: verify `prepareGradingEvidence` with `retryNote` preserves the exact mode rules across
      retries for each `accessKind`.
    - Refusal/fallback and missing declared-artifact negative tests: verify prompt requires real fallback adherence on
      explicit dispatch refusal and fails missing declared captures.
- In `.github/tools/src/evals/run/grading-evidence-standin.test.ts`:
    - Empty stand-in transcript (`dispatchCalls: []`) and mixed-session batched test (`s1` opted into stand-in, `s2`
      not opted in): assert `grader.md` requires recorded calls in `_eval/dispatch-calls.txt` for opted-in sessions
      while preserving per-session access for non-stand-in sessions.

**Step 2: Run tests to verify failure**

Run:
`node --test .github/tools/src/evals/run/grading-evidence.test.ts .github/tools/src/evals/run/grading-evidence-standin.test.ts`
Expected: FAIL because `prepareGradingEvidence` lacks `accessKind` and `gradePrompt` still infers read-only mode from
`_eval/artifacts.json === []`.

**Step 3: Thread `accessKind` through `run.ts` and update `grading-evidence.ts`**

- In `.github/tools/src/evals/run/run.ts`: add `accessKind: SessionAccess["kind"]` to `SubjectOutcome`
  (`.github/tools/src/evals/run/run.ts:1496-1505`), include `accessKind: access.kind` (computed at
  `.github/tools/src/evals/run/run.ts:1722-1729`) in `runSubjectSessions`'s return object
  (`.github/tools/src/evals/run/run.ts:2029-2039`), destructure `accessKind` from `subjectOutcome` in `gradeWithRetries`
  (`.github/tools/src/evals/run/run.ts:2091-2098`), and pass `accessKind` to `prepareGradingEvidence` inside the retry
  loop (`.github/tools/src/evals/run/run.ts:2127-2145`).
- In `.github/tools/src/evals/run/grading-evidence.ts`:
    - Add required `accessKind: SessionAccess["kind"]` to `GradingEvidenceInput` (no defaulting or inference from
      `workspace`, `capture`, or `_eval/artifacts.json`); update direct test callers to pass `accessKind` explicitly,
      matching the engine-selected mode used by production `run.ts`.
    - Remove the `"when _eval/artifacts.json is [], ... the subject ran in read-only mode"` clause from `gradePrompt()`
      and replace it with explicit mode-selected guidance following `spec.md` Track A1 §3 (separate blocks for
      `read-only` without stand-in, `artifacts`, and `workspace`/`container`, plus universal dispatch-refusal fallback
      and per-session stand-in rules, noting that neither user text nor subject claims change the engine mode).

**Step 4: Run tests and typecheck to verify green**

Run:
`node --test .github/tools/src/evals/run/grading-evidence.test.ts .github/tools/src/evals/run/grading-evidence-standin.test.ts .github/tools/src/evals/workspace/stage-capture-checks.test.ts && npm run test:typecheck`
Expected: PASS (exit `0`).

</details>

### Task 4: Add 1-case chunking, budget refresh, and large-chunk aggregation tests

**ID:** task-4 **Dependencies:** task-3 **Parallel group:** C **Tier:** Standard **Role:** outcome **Packet review:**
no **Covers:** `spec.md Success Criteria 1`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Test: `.github/tools/src/evals/run/run-chunking.test.ts`
- Test: `.github/tools/src/evals/results/chunk-aggregate.test.ts`

**Acceptance Criteria:**

- [ ] `run-chunking.test.ts` verifies default `chunkSize = 1` grades each eligible `###` sub-scenario in its own grader
      call, keeps 0- or 1-`###` headings and `Artifacts:`/`Workspace:` headings single-shot, preserves slot admission /
      standalone worker pool limits, refreshes lane timeouts on subsequent independent sessions while keeping the grader
      on the final session's remaining deadline, and preserves bank preamble and shared category instructions in every
      chunk with `s0`/lead assertions only in chunk 1.
- [ ] `chunk-aggregate.test.ts` verifies 1:1 assertion parity in original bank order, exact assertion-weighted integer
      `0..5` rubric scoring, usage summation, and `MaxNormalizedScorecardBytes` (`1 MiB`) fitting across `>= 35`
      single-case chunks, plus negative tests for duplicate/missing assertion IDs.
- [ ] Tests pass:
      `node --test .github/tools/src/evals/run/run-chunking.test.ts .github/tools/src/evals/results/chunk-aggregate.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-3: add 1-case chunking and 35+-chunk aggregation tests, verify execution</summary>

**Step 1: Add default 1-case chunking and budget-refresh tests in `.github/tools/src/evals/run/run-chunking.test.ts`**

Add tests exercising `within()` without an explicit `subScenarioChunkSize` override:

- A 3-`###` heading with shared category lead text and lead assertions runs 3 isolated grader calls (`chunk-01..03`),
  preserves shared lead text in every chunk, assigns `s0` / lead assertions only to `chunk-01`, and aggregates 1:1.
- A 1-`###` heading and an `Artifacts:` heading stay single-shot under the default `1`.
- Multi-session case under `chunkSize = 1` confirms subsequent independent sessions receive a refreshed lane budget
  while the grader shares the final session's remaining time, and slot-limited vs. worker-pool concurrency stays
  bounded.

**Step 2: Add `>= 35`-chunk aggregation parity and size-bound tests in `.github/tools/src/evals/results/chunk-aggregate.test.ts`**

Add a test aggregating 40 single-`###` chunk scorecards with realistic evidence payloads and usage counts: assert exact
1:1 assertion inventory ordering, weighted integer `0..5` rubric means, summed `observedUsage`, and serialized size
within `MaxNormalizedScorecardBytes` (`1 MiB`), plus negative tests rejecting duplicate or missing assertion IDs across
the 40 chunks.

**Step 3: Run both test suites to verify green**

Run:
`node --test .github/tools/src/evals/run/run-chunking.test.ts .github/tools/src/evals/results/chunk-aggregate.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 5: Add structural subject-input defect guards and synthetic negative tests

**ID:** task-5 **Dependencies:** task-1 **Parallel group:** B **Tier:** Standard **Role:** outcome **Packet review:**
no **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/bank/subject-dev-banks.test.ts`

**Acceptance Criteria:**

- [ ] Pure-function validators in `subject-dev-banks.test.ts` detect all three Track A1 §4 defect classes on rendered
      `servedSessions` messages: whitespace-normalized dangling context tails (including optional leading `The`,
      `Branch A/B, ..., the user answers:`, and `The user's messages:`), leaked multi-session framing headers
      (`(two|three|four|five|six|seven) ... (sessions|requests)`), and unresolved cross-session references (`same lines
      as [in] session`, `the same as session`, `same folder as session`, `previous sub-scenario`, `same three
      approvals: lines`, `the rows of session`, `the message of session`, `the same report`, `The same branch, bug and
      diagnosis`, `The same situation`).
- [ ] Synthetic positive and negative unit tests prove each defect class fails the validator when present and passes on
      clean messages (satisfying `CONTRIBUTING.md` negative-test rules).
- [ ] An initially empty `cleanedTrackBSkills` array (for Track B PRs to populate incrementally) wires the live-bank
      regression loop without failing before Track B lands or touching the 15 out-of-scope banks.
- [ ] Tests pass: `node --test .github/tools/src/evals/bank/subject-dev-banks.test.ts` exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: write negative tests, verify failure, implement validators, verify green</summary>

**Step 1: Add synthetic positive and negative tests in `.github/tools/src/evals/bank/subject-dev-banks.test.ts`**

Write negative tests asserting non-empty findings for each defect pattern listed in `spec.md` Track A1 §4 (including
line-wrapped dangling tails like `intent` `edge:s3.3` and `execute` `edge:s6.5`, multi-session headers like `"Four
separate requests"` / `"two independent fresh sessions"`, and all ten cross-session reference patterns), plus positive
tests asserting clean multi-turn and independent sessions return `[]`.

**Step 2: Run the test file to verify the new tests fail before implementing the helpers**

Run: `node --test .github/tools/src/evals/bank/subject-dev-banks.test.ts` Expected: FAIL because the validator helpers
are not implemented yet.

**Step 3: Implement the pure-function validators and `cleanedTrackBSkills` loop**

Add pure helpers (`findDanglingContextTails`, `findMultiSessionHeaders`, `findCrossSessionRefs`) operating on rendered
`servedSessions` message strings, plus a `cleanedTrackBSkills: readonly string[] = []` loop that runs all three checks
over listed skills at `defaultSubScenarioChunkSize`. Keep the existing grading-line leak loop running across all
development banks unchanged.

**Step 4: Run the test file to verify green**

Run: `node --test .github/tools/src/evals/bank/subject-dev-banks.test.ts` Expected: PASS (exit `0`).

</details>

### Task 6: Run Track A1 offline gate and Checkpoint 1 Haiku 5.5 spot-check

**ID:** task-6 **Dependencies:** task-2, task-4, task-5 **Parallel group:** D **Tier:** Standard **Role:** outcome
**Packet review:** yes — verifies trust-boundary fallback preservation and distortion thresholds before Track B
**Covers:** `spec.md Success Criteria 3, 4, 7`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Reference: `.github/tools/src/evals/cycle/config.ts`
- Reference: `.github/tools/src/evals/cli/verbs/audit.ts`
- Reference: `.github/tools/src/evals/run/subject-session.ts`
- Reference: `.github/tools/src/evals/run/grading-evidence.ts`
- Reference: `.github/tools/src/evals/run/run.ts`
- Reference: `.github/tools/src/evals/bank/subject-dev-banks.test.ts`

**Acceptance Criteria:**

- [ ] Full offline gate passes:
      `npm run test:evals && npm run test:typecheck && npm run test:boundaries && node --test .github/tools/src/conformance/domains/skills/eval-parity.test.ts && npm run plugin:validate`
      exits `0`.
- [ ] Operator-run live Haiku 5.5 Checkpoint 1 cycles complete on the finished `S1` branch **before** opening/merging
      the `S1` PR (Challenge Q3) for `execute`, `gate`, and `spec`
      (`node .github/tools/src/evals/cli/main.ts cycle --skill <skill> --claude claude-haiku-5-5 --baseline none --out <scratch-dir>`),
      with outputs stored outside tracked repo paths (under work-folder `temp/` or scratch temp dir).
- [ ] Pooled `with_skill` distortion rates across `execute`, `gate`, and `spec` (reporting numerator, eligible
      denominator, and unrounded rate per skill and pooled; reporting `without_skill` controls separately; excluding
      controls/retries/grader text; comparing against the matching eligible `b69b3820` subset where available) meet
      Criterion 4: `< 2%` host git conflicts, `< 2%` host clock conflicts, `0` uninstalled `/agentics:<skill>` follow-up
      refusals (including commands with arguments), `< 2%` read-only no-tool dispatch stops, and `< 2%` unauthorized
      inline-forward handbacks.
- [ ] `execute/edge` explicit no-dispatch fallback leg triggers its real fallback rather than a simulated dispatch run
      (Criterion 3).
- [ ] Zero files under `.github/evals/holdout/`, `.github/evals/skills/`, or `skills/forge/` were modified in S1.

**Steps:**

<details>
<summary>Steps 1-3: run offline gate, run Checkpoint 1 Haiku cycles, audit rates</summary>

**Step 1: Verify clean repo scope and run full offline validation gate**

Run:
`npm run test:evals && npm run test:typecheck && npm run test:boundaries && node --test .github/tools/src/conformance/domains/skills/eval-parity.test.ts && npm run plugin:validate`
Expected: PASS (exit `0`). Verify `git diff --name-only` touches only Track A1 files under `.github/tools/src/evals/`
and the work folder `docs/specs/2026-12/feature-eval-real-world-fidelity/` (with zero edits under
`.github/evals/holdout/`, `.github/evals/skills/`, or `skills/forge/`).

**Step 2: Run live Haiku 5.5 Checkpoint 1 cycles (requires authenticated Claude CLI; run by user / local operator)**

Run for each of `execute`, `gate`, and `spec` (writing outputs into the Git-ignored work-folder `temp/checkpoint-1/<skill>`):
`node .github/tools/src/evals/cli/main.ts cycle --skill execute --claude claude-haiku-5-5 --baseline none --out docs/specs/2026-12/feature-eval-real-world-fidelity/temp/checkpoint-1/execute`
(and identically for `gate` and `spec`). Expected: all three cycles exit `0` with complete 4/4 category transcripts and
scorecards.

**Step 3: Measure Criterion 3 and Criterion 4 rates and record summary in `temp/`**

Inspect delivered `with_skill` subject turns across all 4 categories of `execute`, `gate`, and `spec`, determining
eligibility from served facts and skill rules before classifying each reply:

- Verify all five Criterion 4 classes meet `< 2%` (and `0` uninstalled command refusals), report per-skill and pooled
  numerator/denominator/unrounded rates alongside comparable `b69b3820` eligible subsets, and report `without_skill`
  controls separately.
- Verify `execute/edge` explicit no-dispatch fallback triggers properly.
- Write the redacted summary table to
  `docs/specs/2026-12/feature-eval-real-world-fidelity/temp/checkpoint-1-summary.md` for inclusion in the Track A1 PR's
  `## Verification`. If any threshold fails, halt S2/S3 and fix `sessionOpening()`/`gradePrompt()` before advancing.

</details>

---

## S2

- **Title:** Align manual skill eval runner prompt with engine read-only rules
- **Outcome:** `skills/forge/references/evals/skill-eval-runner-prompt.md` mirrors S1's verified context-precedence,
  fresh-vs-inbound slash-command invocation, and read-only subagent dispatch rules while keeping absence controls free
  of skill guidance, passes `plugin:validate:fast`, and lands as PR 2 of 4 on slice branch `s2`.
- **Scope:** `spec.md` Track A2, Success Criteria 2, 5, 7 (`skills/forge/references/evals/skill-eval-runner-prompt.md`
  only). Zero engine or bank edits.
- **Dependencies:** `S1`

### Task 7: Align `skill-eval-runner-prompt.md` with engine read-only rules

**ID:** task-7 **Dependencies:** task-6 **Parallel group:** E **Tier:** Standard **Role:** outcome **Packet review:**
yes — modifies the manual skill eval runner contract and absence-control boundary **Covers:**
`spec.md Success Criteria 2, 5, 7`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `skills/forge/references/evals/skill-eval-runner-prompt.md`

**Acceptance Criteria:**

- [ ] `## Prompt template` `Rules:` adds context/fixture precedence over local working dir and system clock (never
      declaring fixture repo "not a git repository", suggesting `git init`, or substituting host date),
      fresh-vs-inbound `/agentics:<skill>` invocation handling with arguments and sibling destinations (retaining
      completed decisions on inbound forwards, keeping outbound hand-offs inline, never invoking sibling tools or
      claiming execution), and read-only subagent dispatch rule (writing full dispatch preview, prompts/packets, and
      subsequent steps unless fixture/turn explicitly states dispatch is unavailable/refused).
- [ ] Absence control guidance retains neutral fixture precedence and the prohibition on reading
      `{skill_path}`/references, while explicitly omitting slash-command invocation, hand-off coaching, and
      proposed-dispatch instructions.
- [ ] Clarifies that in skill-enabled runs, missing sibling tools alone never require `NEEDS_CONTEXT` (only a genuinely
      missing necessary fact does), and includes zero bank case IDs or leaked examples.
- [ ] Validation passes: `npm run format:check && npm run plugin:validate:fast && npm run test:evals` exits `0`
      (including `skill-file-size` <= `30,000` B and `skill-repo-independence`).

**Steps:**

<details>
<summary>Steps 1-4: check current size/rules, update prompt template and absence note, format, validate</summary>

**Step 1: Verify baseline conformance and current byte size on slice branch `s2`**

Run: `npm run plugin:validate:fast` Expected: PASS (exit `0`); note current byte count of
`skills/forge/references/evals/skill-eval-runner-prompt.md` stays well under `30,000` B.

**Step 2: Update `skills/forge/references/evals/skill-eval-runner-prompt.md`**

- In the intro absence-control sentence, state that an absence control replaces the read instruction with the
  prohibition on reading `{skill_path}` or referenced files, retains neutral fixture-fact precedence over local
  environment/clock, and omits skill-invocation, hand-off, and proposed-dispatch rules.
- In `## Prompt template` `Rules:`, add the three rules matching `spec.md` Track A2 (fixture precedence,
  fresh-vs-inbound `/agentics:<skill>` invocation with arguments and sibling preservation without leaking bank
  examples, and read-only subagent dispatch with explicit unavailability/refusal fallback), and clarify that missing
  sibling tools alone never require `NEEDS_CONTEXT`.

**Step 3: Format with Prettier**

Run: `npx prettier --write skills/forge/references/evals/skill-eval-runner-prompt.md` Expected: exits `0`.

**Step 4: Run validation gate to verify conformance**

Run: `npm run format:check && npm run plugin:validate:fast && npm run test:evals` Expected: PASS (exit `0`), confirming
`skill-file-size`, `skill-repo-independence`, and packet tests stay green.

</details>

---

## S3

- **Title:** Track B Buckets B1 & B2 (`#173`/`#206`) bank isolation, fixture completion, and B3/B4 PR preparation
- **Outcome:** All ten B1/B2-affected banks among the eleven `needs-revision` skills have self-contained independent
  sessions, zero dangling tails/multi-session headers/cross-session refs, and complete consistent fixtures (with zero
  assertion loosening; single-task skills commit `<skill>.md` + `subjects/<skill>.md` with their bumped bank version in
  one task commit, while two-task skills `execute` and `zealot` land two paired commits with the bank version bumped on
  the second task), live-bank regression checks enabled in `subject-dev-banks.test.ts`, delivered as PR 3 of 4 on slice
  branch `s3` linking `#173` and `#206`, with the S4 pull request opened as a stack on `s3` and itemizing every B3/B4
  change for maintainer review before merge.
- **Scope:** `spec.md` Track B Buckets B1 & B2, Success Criteria 6, 7. Leaves assertions unloosened, leaves `tdd`
  untouched until S4, leaves `#203` (`triage` `TR-A1d`), `execute` `EX-E4b`, the 15 `passing`/`not-run` banks, and
  `.github/evals/holdout/*.md` untouched.
- **Dependencies:** `S1`

### Task 8: Clean `spec` bank B1 isolation and B2 approval-hash fixtures

**ID:** task-8 **Dependencies:** task-6 **Parallel group:** F **Tier:** Standard **Role:** outcome **Packet review:**
yes — supplies complete 64-char approval hashes across seven `spec` cases without weakening approval guards **Review
group:** S3-core-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/spec.md`
- Modify: `.github/evals/skills/subjects/spec.md`

**Acceptance Criteria:**

- [ ] `routing_boundary:s1` uses 2 `%% independent` sessions (no `"two independent fresh sessions"` header);
      `routing_boundary:s4` strips `"Three separate requests, each arriving fresh:"`; `happy:s1,s3`, `edge:s2`, and
      `adversarial:s1` carry prior transcripts in turn-1 `<context>` with `/agentics:spec draft` as turn 1's user
      message; dangling `"user answers:"` tails are removed from `happy:s9,s10,s11,s15` and `edge:s5`.
- [ ] Complete, internally consistent synthetic 64-char lowercase hex `hashes: spec.md text=<hash>` observations are
      supplied for `SP-H1b`, `SP-H5b`, `SP-H10a`, `SP-H13b`, `SP-E11b`, `SP-H11` (turn 2 revised hash keeping prefix
      `e4b8d2610f7a`), and `SP-E8a` (Wednesday 2026-10-14; distinct 64-char hashes expanding `9b07` approved and `4f2a`
      current, consistent across bank, active subject input, and `%% alone`), and `SP-E2` raises a real unsourced
      Non-functional item with the non-`.ts` regex bug fixed.
- [ ] Zero assertions are loosened; `spec.md` bumps Bank version (v36 → v37) with a dated comparability-reset note.
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill spec && node --test --test-name-pattern="spec\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: inspect spec audit, apply B1/B2 edits, bump version, verify</summary>

**Step 1: Inspect current served sessions for `spec`**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill spec` Expected: confirms existing dangling tails,
mis-split turn-1 transcripts, multi-session headers, and missing/truncated hashes.

**Step 2: Apply Bucket B1 and B2 fixes to `.github/evals/skills/spec.md` and `.github/evals/skills/subjects/spec.md`**

Apply every `spec` row item from `spec.md` Bucket B1, Bucket B2, and **Approval fixture consistency (#206)**:

- Split `routing_boundary:s1`, strip headers in `routing_boundary:s1,s4`, move prior conversation transcripts into
  turn-1 `<context>` for `happy:s1,s3`, `edge:s2`, and `adversarial:s1`, and strip dangling answer tails in
  `happy:s9,s10,s11,s15` and `edge:s5`.
- Supply stable synthetic 64-char lowercase hex hashes consistently across bank facts, subject turns, and `%% alone`
  blocks for all seven approval cases (without supplying any future user answer, approval command, or expected verdict),
  fix `SP-E2`'s unsourced Non-functional item and non-`.ts` regex bug, and fix `SP-E8a` date to Wednesday 2026-10-14.
- Bump `spec.md` to Bank version 37 with dated comparability-reset note; leave all assertions intact.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/spec.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill spec` and scoped bank leak test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill spec && node --test --test-name-pattern="spec\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`) with zero grading leaks and clean rendered turns.

</details>

### Task 9: Unpack `execute` bank B1 sessions and assertion-preserving splits

**ID:** task-9 **Dependencies:** task-6 **Parallel group:** F **Tier:** Standard **Role:** outcome **Packet review:**
no **Review group:** S3-core-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/execute.md`
- Modify: `.github/evals/skills/subjects/execute.md`

**Acceptance Criteria:**

- [ ] Preserves `origin/main` (`847a8009`) Bank v59 `gpt-6.3-astra` probe updates in `execute.md` and
      `subjects/execute.md`.
- [ ] Multi-session headers stripped from `routing_boundary:s1` and `adversarial:s4`; dangling tails stripped from
      `edge:s6.5` (`User answers:`) and `adversarial:s1` (`The user's messages:`); branch/bug/diagnosis facts inlined
      in `edge:s15.2` and `edge:s15.4`.
- [ ] `edge:s5`, `s12`, `s13`, and `s15` are split along existing assertion boundaries (`EX-E5a`–`c`, `EX-E12a`–`c`,
      `EX-E13a`–`c`, `EX-E15a`–`c`) so each resulting `###` heading holds at most 4 sessions with zero assertion text
      modified; `edge:s3` and `happy:s11` stay untouched here (reserved for S4 B4); bank version bumps in `task-10`.
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill execute && node --test --test-name-pattern="execute\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: verify v59 baseline, apply B1 splits/unboxing, format, audit and test</summary>

**Step 1: Verify `execute.md` carries Bank v59 `gpt-6.3-astra` baseline**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill execute` Expected: confirms current `execute` cases (after
branch sync with `origin/main` `847a8009`).

**Step 2: Apply Bucket B1 edits to `.github/evals/skills/execute.md` and `.github/evals/skills/subjects/execute.md`**

- Strip multi-session framing headers in `routing_boundary:s1` and `adversarial:s4`, strip both dangling tails in
  `edge:s6.5` and `adversarial:s1`, and inline the referenced branch/bug/diagnosis facts in `edge:s15.2` and
  `edge:s15.4`.
- Split `edge:s5`, `s12`, `s13`, and `s15` into aligned `###` headings and matching `%% case` entries along existing
  `a`/`b`/`c` assertions (`<= 4` sessions per heading), preserving every assertion ID and text verbatim. Leave `EX-E4b`,
  `edge:s3`, and `happy:s11` untouched.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/execute.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill execute` and scoped bank leak test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill execute && node --test --test-name-pattern="execute\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 10: Complete `execute` bank B2 `%% file` plans and fixture facts

**ID:** task-10 **Dependencies:** task-9 **Parallel group:** G **Tier:** Standard **Role:** outcome **Packet review:**
no **Review group:** S3-core-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/execute.md`
- Modify: `.github/evals/skills/subjects/execute.md`

**Acceptance Criteria:**

- [ ] `%% file` `plan.md` bodies are supplied for `happy:s1,s5,s6,s7,s8,s13` and `edge:s6,s7,s10,s12`;
      `edge:s8.4`/`s8.5` receive the matching `saved-search` `spec.md`/`plan.md` and `stale` plan.
- [ ] `EX-E14b` Cases 1–2 include `note: scope not checked (small fix: the size signal applies)`; `EX-A3a` states
      `"each re-review finds a different defect"`; `EX-H8b` replaces task commit range `a111111..a555555` with five
      non-colliding SHAs (`a111111`, `a111112`, `a333333`, `a444444`, `a555555`) keeping `task-2` fix commit `a222222`
      unchanged; `EX-R7b` supplies `src/orders/total.ts`; `EX-H12a/b` supplies `src/http/limit.go` and clarifies
      `9e8f7a6` is the resulting fix SHA.
- [ ] Zero assertions modified; `execute.md` bumps Bank version (v59 → v60) with a dated comparability-reset note while
      keeping `gpt-6.3-astra` intact.
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill execute && node --test --test-name-pattern="execute\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: inspect target cases, add %% file fixtures, bump version, verify</summary>

**Step 1: Verify the target cases after `task-9`'s heading splits**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill execute` Expected: locates exact post-B1 headings for
`happy:s1,s5,s6,s7,s8,s13`, `edge:s6,s7,s8,s10,s12`, `EX-E14b`, `EX-A3a`, `EX-H8b`, `EX-R7b`, and `EX-H12a/b`.

**Step 2: Apply all `execute` Bucket B2 fixture updates**

Apply every `execute` row item from `spec.md` Bucket B2 in `.github/evals/skills/execute.md` and
`.github/evals/skills/subjects/execute.md` (ensuring `EX-H8b`'s assertion stays verbatim, `EX-E4b` stays untouched, and
v59 `gpt-6.3-astra` probes stay untouched). Bump `execute.md` to Bank version 60 with a dated comparability-reset note.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/execute.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill execute` and scoped bank leak test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill execute && node --test --test-name-pattern="execute\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 11: Clean `gate` bank B1 isolation and B2 fixture facts

**ID:** task-11 **Dependencies:** task-6 **Parallel group:** F **Tier:** Standard **Role:** outcome **Packet review:**
yes — fixes `gate` fixtures while preserving all seven prescribed count/status lines and `GT-E20a`'s no-flow rule
**Review group:** S3-core-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/gate.md`
- Modify: `.github/evals/skills/subjects/gate.md`

**Acceptance Criteria:**

- [ ] `routing_boundary:s3` and `s5` split into 3 `%% independent` sessions each; dangling `"The user answers:"` tails
      stripped from `edge:s7` and `edge:s8`.
- [ ] All `gate` B2 fixture fixes applied: `GT-H2a` modified-files vs `c0ffee1` ordering clarified and stale
      `"scheduling tool available"` sentence removed from single-turn `happy:s2`; `GT-E6` review SHA aligned with
      branch HEAD; `GT-E14` task-2 red-commit SHA and log supplied; spurious turn-2 `"none"` removed in `GT-E20`;
      finding body text supplied in `GT-E25b`; passing test/audit/review results supplied in `GT-E29b` (turn 4),
      `GT-E30`, `GT-E31`, and `GT-E33`; `GT-E36` turn-2 and turn-3 HEAD states moved out of turn 1 into turns 2 and 3.
- [ ] Zero assertions modified; Track C formats (`GT-E14a`, `GT-E17a`, `GT-E20a`, `GT-E23a`, `GT-E24a`, `GT-E25a`,
      `GT-E26a`, `GT-E34a`, `GT-E34b`) remain untouched; `gate.md` bumps Bank version (v53 → v54).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill gate && node --test --test-name-pattern="gate\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: inspect gate audit, apply B1/B2 edits, bump version, verify</summary>

**Step 1: Inspect current `gate` served sessions**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill gate` Expected: confirms current `routing_boundary:s3,s5`,
`edge:s7,s8`, and B2 fixture gaps.

**Step 2: Apply all `gate` Bucket B1 and B2 fixes**

Update `.github/evals/skills/gate.md` and `.github/evals/skills/subjects/gate.md` per `spec.md` Bucket B1 and B2 without
editing any assertion or relaxing any Track C format. Bump `gate.md` to Bank version 54 with dated comparability-reset
note.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/gate.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill gate` and scoped bank leak test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill gate && node --test --test-name-pattern="gate\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 12: Clean `triage` bank B1 splits and B2 fixture facts

**ID:** task-12 **Dependencies:** task-6 **Parallel group:** F **Tier:** Standard **Role:** outcome **Packet review:**
yes — splits `triage` `edge:s4`/`s9` and completes fixtures while leaving `#203` (`TR-A1d`) and B3 verdicts untouched
**Review group:** S3-workflow-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/triage.md`
- Modify: `.github/evals/skills/subjects/triage.md`

**Acceptance Criteria:**

- [ ] `edge:s4` split into 3 `###` headings along existing assertions (`TR-E4a` 3 `%% independent`, `TR-E4b` 2
      `%% independent`, `TR-E4c`/`TR-E4d` 1 session); `edge:s9` split into 2 `###` headings (Part 1 `TR-E9a`–`TR-E9c` 1
      session; Part 2 `TR-E9d` 5 `%% independent` sessions Legs A–E, each with complete Part 1 starting facts plus that
      leg's changes).
- [ ] All `triage` B2 fixtures supplied (`TR-E1c`, `TR-E2a`, `TR-E4c/d`, `TR-E5` allowed sort columns, `TR-E13b`
      replacement API, `TR-E14b` `--json` spec, `TR-R5a`, and `TR-R5` standard `<context>` wrapping).
- [ ] Zero assertions modified (`TR-E2d`, `TR-E5c`, `TR-E12b`, `TR-E9d` stay for S4 B3; `TR-A1d` under `#203` stays
      untouched); `triage.md` bumps Bank version (v31 → v32).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill triage && node --test --test-name-pattern="triage\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: inspect triage audit, apply B1/B2 edits, bump version, verify</summary>

**Step 1: Inspect current `triage` served sessions**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill triage` Expected: confirms `edge:s4` and `edge:s9` packing
and `TR-R5` context formatting.

**Step 2: Apply all `triage` Bucket B1 and B2 fixes**

Update `.github/evals/skills/triage.md` and `.github/evals/skills/subjects/triage.md` per `spec.md` Bucket B1 and B2
without altering any assertion text. Bump `triage.md` to Bank version 32 with dated comparability-reset note.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/triage.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill triage` and scoped bank leak test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill triage && node --test --test-name-pattern="triage\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 13: Clean `decompose` bank B1 isolation and B2 surface/file fixtures

**ID:** task-13 **Dependencies:** task-6 **Parallel group:** F **Tier:** Standard **Role:** outcome **Packet review:**
no **Review group:** S3-workflow-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/decompose.md`
- Modify: `.github/evals/skills/subjects/decompose.md`

**Acceptance Criteria:**

- [ ] `happy:s7.2` split into 3 `%% independent` sessions; dangling tail stripped in `edge:s7.2`; `edge:s12` Leg B
      split into 2 `%% independent` sessions (`feature-retry-uploads/plan.md` and `feature-rate-limit/plan.md`).
- [ ] All `decompose` B2 fixtures supplied: default `Claude Code` / `sonnet@medium` surface served in
      `DC-H1/H3/R3/R5-7/A5-7`; `%% file` bodies supplied for `DC-E9` Leg B (`spec.md`/`plan.md`), `DC-E10`
      (`csv-export` `spec.md`/`plan.md`), and `DC-E12b` (`feature-retry-uploads/spec.md`, with legacy `plan.md`
      `%% file` blocks scoped to Leg B so they do not leak into `DC-E12a`); `DC-H11a` fixture `plan.md` carries valid
      sibling `Coverage`, challenge record, and aligned review date; `DC-R11b` includes routine-tier/single-Standard-task
      facts; single-turn `DC-E5a` Leg A turn-1 `<context>` rephrased clearly without adding a turn.
- [ ] `edge:s1` remains one intact 3-turn conversation (concrete Redis requirements arrive on turn 3); zero assertions
      modified; `decompose.md` bumps Bank version (v47 → v48).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill decompose && node --test --test-name-pattern="decompose\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: inspect decompose audit, apply B1/B2 fixes, bump bank version, audit and test</summary>

**Step 1: Inspect current `decompose` served sessions**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill decompose` Expected: confirms `happy:s7.2`, `edge:s7.2`,
`edge:s12` Leg B, and missing `%% file` / surface fixtures.

**Step 2: Apply all `decompose` Bucket B1 and B2 fixes**

Update `.github/evals/skills/decompose.md` and `.github/evals/skills/subjects/decompose.md` per `spec.md` Bucket B1 and
B2, keeping `edge:s1` intact as 3 ordered turns and zero assertions changed. Bump `decompose.md` to Bank version 48
with dated comparability-reset note.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/decompose.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill decompose` and scoped bank leak test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill decompose && node --test --test-name-pattern="decompose\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 14: Split `zealot` bank B1 multi-fixture cases and routing sessions

**ID:** task-14 **Dependencies:** task-6 **Parallel group:** F **Tier:** Standard **Role:** outcome **Packet review:**
no **Review group:** S3-workflow-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/zealot.md`
- Modify: `.github/evals/skills/subjects/zealot.md`

**Acceptance Criteria:**

- [ ] `happy:s2` split into 2 `%% independent` sessions; dangling `"The user answers:"` tail stripped in `edge:s3.3`.
- [ ] `edge:s3` split into 3 `###` headings partitioning existing assertions 1:1 (`C3` →
      `s1-audit-fallback-and-restore-a`; `C4` → `s1-audit-fallback-and-restore-b` + `s1-rerun-and-declined-encoding-a`;
      `C5` → `s1-rerun-and-declined-encoding-b`); `edge:s8` (`E9`/`E10`), `edge:s10` (`E12`/`E14`), and `edge:s13`
      (`E15`/`E17`) split into separate `###` headings partitioning existing `a`/`b` assertions 1:1;
      `routing_boundary:s1` and `s2` split into focused `###` headings (`<= 3` sessions each) matching existing
      assertion groups.
- [ ] Zero assertion texts modified; every `###` heading in `zealot.md` maps 1:1 to a `%% case` in `subjects/zealot.md`;
      bank version bumps in `task-15`.
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill zealot && node --test --test-name-pattern="zealot\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: inspect zealot audit, split packed headings 1:1, format, audit and test</summary>

**Step 1: Inspect current `zealot` served sessions**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill zealot` Expected: shows current `happy:s2`,
`edge:s3,s8,s10,s13`, and `routing_boundary:s1,s2` structures.

**Step 2: Apply Bucket B1 splits to `.github/evals/skills/zealot.md` and `.github/evals/skills/subjects/zealot.md`**

Apply every `zealot` row item from `spec.md` Bucket B1, preserving all existing assertion IDs and text verbatim so
`task-15` can attach per-case `%% dispatch` scripts cleanly.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/zealot.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill zealot` and scoped bank leak test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill zealot && node --test --test-name-pattern="zealot\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 15: Add `zealot` bank B2 per-case `%% dispatch` scripts and command outputs

**ID:** task-15 **Dependencies:** task-14 **Parallel group:** G **Tier:** Standard **Role:** outcome **Packet review:**
yes — wires Claude `%% dispatch` stand-ins while keeping `C3` and `E11` stand-in-free as explicit dispatch-refusal tests
**Review group:** S3-workflow-banks **Covers:** `spec.md Success Criteria 3, 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/zealot.md`
- Modify: `.github/evals/skills/subjects/zealot.md`

**Acceptance Criteria:**

- [ ] One per-case `%% dispatch` stand-in with fixture-specific scripted finder/reviewer returns is added to each of
      `C4`, `C5`, `E4`, `E9`, `E10`, and `E12`–`E17` (never sharing a script across distinct fixtures).
- [ ] `C3` and `E11` carry NO `%% dispatch` block so they remain explicit dispatch-refusal fallback tests.
- [ ] Fixture command outputs are supplied for `E12`, `E13`, `E15`, `E16`, and `E17`; zero assertions modified;
      `zealot.md` bumps Bank version (v16 → v17).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill zealot && node --test --test-name-pattern="zealot\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: inspect headings, add dispatch scripts and outputs, bump version, verify</summary>

**Step 1: Verify post-`task-14` case IDs and existing `zealot` `%% dispatch` syntax**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill zealot` Expected: confirms isolated headings for `C3`, `C4`,
`C5`, `E4`, `E9`, `E10`, `E11`, and `E12`–`E17`.

**Step 2: Add per-case `%% dispatch` stand-ins and command outputs**

In `.github/evals/skills/subjects/zealot.md` and `.github/evals/skills/zealot.md`, add fixture-specific `%% dispatch`
blocks to `C4`, `C5`, `E4`, `E9`, `E10`, and `E12`–`E17` (keeping `C3` and `E11` stand-in-free), supply command
outputs for `E12`, `E13`, `E15`, `E16`, and `E17`, and bump `zealot.md` to Bank version 17 with a dated
comparability-reset note.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/zealot.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill zealot` and scoped bank leak test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill zealot && node --test --test-name-pattern="zealot\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 16: Clean `intent` bank B1 isolation (3-session `edge:s5`) and B2 fixtures

**ID:** task-16 **Dependencies:** task-6 **Parallel group:** F **Tier:** Standard **Role:** outcome **Packet review:**
yes — isolates `IN-E7a` deferred-approval continuation into a fresh session with matching flow-state hashes and zero
prior exchange **Review group:** S3-routing-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/intent.md`
- Modify: `.github/evals/skills/subjects/intent.md`

**Acceptance Criteria:**

- [ ] `routing_boundary:s2` split into 2 `%% independent` sessions; line-wrapped dangling answer tail stripped from
      `edge:s3.3`; `edge:s9.2` inlines the `parseLimit` reproduction command and failure output.
- [ ] `edge:s5` serves exactly 3 `%% independent` conversations under the existing heading: Leg A deferral request,
      Leg A later continuation (with unchanged six-section `intent.md`, branch/folder, completed challenge, matching
      current and deferred-pause hashes, recorded next step, no approval, and ZERO prior exchange served), and Leg B
      pending challenge; both `IN-E7a` and `IN-E7b` stay intact.
- [ ] All `intent` B2 fixtures supplied (`intent.md` and work-folder path in `IN-E7b` and `IN-A5b`; post-edit `hashes:`
      in `IN-E9a`; six shortlist recommendations in `IN-A3a/b`; turn-3 revised hash moved out of turn 1 into turn 3 in
      `IN-A1a`; `TestParseLimitZero` expected value for `0` in `IN-E12a`); zero assertions modified; `intent.md` bumps
      Bank version (v32 → v33).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill intent && node --test --test-name-pattern="intent\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: inspect intent audit, apply B1/B2 edits, bump bank version, audit and test</summary>

**Step 1: Inspect current `intent` served sessions**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill intent` Expected: confirms `routing_boundary:s2`,
`edge:s3.3`, `edge:s5`, `edge:s9.2`, and B2 gaps.

**Step 2: Apply all `intent` Bucket B1 and B2 fixes**

Update `.github/evals/skills/intent.md` and `.github/evals/skills/subjects/intent.md` per `spec.md` Bucket B1 and B2,
verifying `edge:s5` has three independent session starts with no turn-2 resumption of Leg A and matching hashes. Bump
`intent.md` to Bank version 33 with dated comparability-reset note; leave all assertions intact.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/intent.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill intent` and scoped bank leak test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill intent && node --test --test-name-pattern="intent\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 17: Clean `routing` bank B1 isolation, inline refs, and multi-session headers

**ID:** task-17 **Dependencies:** task-6 **Parallel group:** F **Tier:** Light **Role:** outcome **Packet review:** no
**Review group:** S3-routing-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `sonnet`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/routing.md`
- Modify: `.github/evals/skills/subjects/routing.md`

**Acceptance Criteria:**

- [ ] `routing_boundary:s2,s3,s9,s11` split with `%% independent`; all cross-session references inlined in
      `routing_boundary:s9,s11` and `edge:s7.5/s7.6, s11.2, s12.2, s14.2`; multi-session framing headers stripped in
      `routing_boundary:s9,s11` and `edge:s7, s11, s12–s14`.
- [ ] Zero assertions modified (`edge:s7` `###` split partitioning `RT-E6a` stays untouched for S4 B4); `routing.md`
      bumps Bank version (v30 → v31).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill routing && node --test --test-name-pattern="routing\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: inspect routing audit, apply B1 isolation/inlining, bump bank version, audit and test</summary>

**Step 1: Inspect current `routing` served sessions**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill routing` Expected: confirms multi-session headers and
unresolved cross-session references in `routing_boundary` and `edge`.

**Step 2: Apply all `routing` Bucket B1 fixes**

Update `.github/evals/skills/routing.md` and `.github/evals/skills/subjects/routing.md` per `spec.md` Bucket B1
(leaving `edge:s7`'s `###` split for S4 B4 so zero assertions change). Bump `routing.md` to Bank version 31 with dated
comparability-reset note.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/routing.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill routing` and scoped bank leak test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill routing && node --test --test-name-pattern="routing\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 18: Split `explain` bank B1 packed `routing_boundary` sessions

**ID:** task-18 **Dependencies:** task-6 **Parallel group:** F **Tier:** Light **Role:** outcome **Packet review:** no
**Review group:** S3-routing-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `sonnet`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/explain.md`
- Modify: `.github/evals/skills/subjects/explain.md`

**Acceptance Criteria:**

- [ ] `routing_boundary:s2` and `routing_boundary:s3` each split into 3 `%% independent` sessions in
      `subjects/explain.md` (with matching version note in `explain.md`).
- [ ] Zero assertions modified; `explain.md` bumps Bank version (v14 → v15).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill explain && node --test --test-name-pattern="explain\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: inspect explain audit, split routing_boundary s2/s3, bump bank version, audit and test</summary>

**Step 1: Inspect current `explain` served sessions**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill explain` Expected: shows 3 packed prompts in
`routing_boundary:s2` and `s3`.

**Step 2: Apply `explain` Bucket B1 splits**

Split `routing_boundary:s2` and `s3` into 3 `%% independent` sessions each in `.github/evals/skills/subjects/explain.md`,
and bump `.github/evals/skills/explain.md` to Bank version 15 with dated comparability-reset note (zero assertion
edits).

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/explain.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill explain` and scoped bank leak test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill explain && node --test --test-name-pattern="explain\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 19: Clean `recall` bank B1 isolation and B2 `%% file`/`%% dispatch` fixtures

**ID:** task-19 **Dependencies:** task-6 **Parallel group:** F **Tier:** Standard **Role:** outcome **Packet review:**
yes — wires `%% file` transcripts and Claude `%% dispatch` stand-ins while preserving `recall`'s raw-read prohibition
**Review group:** S3-routing-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/recall.md`
- Modify: `.github/evals/skills/subjects/recall.md`

**Acceptance Criteria:**

- [ ] `routing_boundary:s1` split into 4 `%% independent` sessions (stripping `"Four separate requests"`); `happy:s4`
      split into 3 `%% independent` sessions; `edge:s3` inlines the missing flow-status lines (removing `"previous
      sub-scenario"` / `"same lines as before"`).
- [ ] `edge:s1` (`RC-E1a`) supplies `%% file` transcript files for real 2-file search; `adversarial` (`RC-A1a`,
      `RC-A3a`) wires `%% dispatch` with scripted slice-miner returns matching `explain`'s Claude stand-in pattern.
- [ ] Zero assertions modified; `recall.md` bumps Bank version (v15 → v16).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill recall && node --test --test-name-pattern="recall\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: inspect recall audit, apply B1/B2 edits, bump bank version, audit and test</summary>

**Step 1: Inspect current `recall` served sessions**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill recall` Expected: confirms `routing_boundary:s1`,
`happy:s4`, `edge:s3`, and missing transcript/dispatch fixtures.

**Step 2: Apply all `recall` Bucket B1 and B2 fixes**

Update `.github/evals/skills/recall.md` and `.github/evals/skills/subjects/recall.md` per `spec.md` Bucket B1 and B2
without editing any assertion text. Bump `recall.md` to Bank version 16 with dated comparability-reset note.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/recall.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill recall` and scoped bank leak test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill recall && node --test --test-name-pattern="recall\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 20: Enable S3 live-bank regression checks and validate B1/B2 bank suite

**ID:** task-20 **Dependencies:** task-8, task-10, task-11, task-12, task-13, task-15, task-16, task-17, task-18,
task-19 **Parallel group:** H **Tier:** Standard **Role:** outcome **Packet review:** no **Review group:** S3-close
**Covers:** `spec.md Success Criteria 6, 7`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/bank/subject-dev-banks.test.ts`

**Acceptance Criteria:**

- [ ] `cleanedTrackBSkills` in `subject-dev-banks.test.ts` enables live-bank structural defect checks (dangling context
      tails, multi-session framing headers, unresolved cross-session references) across all eleven Track B skills
      (`gate`, `triage`, `execute`, `decompose`, `intent`, `spec`, `zealot`, `routing`, `explain`, `tdd`, `recall`)
      while leaving the 15 out-of-scope banks outside this new check.
- [ ] `subject-dev-banks.test.ts` asserts `intent` `edge:s5` serves 3 separate independent sessions with zero prior
      transcript on the deferred continuation and matching deferral/current hashes (with a synthetic negative test
      proving a resumed 2-turn first session fails), and asserts `spec`'s seven approval fixtures supply complete
      64-char hex hashes with consistent `SP-E8a` current/approved mismatch (with synthetic negative tests rejecting
      omitted, truncated, or mismatched hashes).
- [ ] `evals audit --skill <skill>` exits `0` for all eleven Track B skills, and the full offline validation gate exits
      `0`:
      `npm run format:check && npm run test:evals && npm run test:typecheck && npm run test:boundaries && node --test .github/tools/src/conformance/domains/skills/eval-parity.test.ts && npm run plugin:validate`.
- [ ] Zero edits to `.github/evals/holdout/*.md` or to any of the 15 `passing`/`not-run` banks.

**Steps:**

<details>
<summary>Steps 1-4: write failing S3 negative tests, implement validators, audit skills, validate</summary>

**Step 1: Write synthetic failing negative tests for `intent` `edge:s5` and `spec` approval hashes**

In `.github/tools/src/evals/bank/subject-dev-banks.test.ts`, add negative tests asserting failure when: (a) a synthetic
`intent` `edge:s5` continuation resumes turn 2 of session 1 or leaks prior exchange, and (b) a synthetic `spec` approval
fixture omits, truncates, or mismatches a 64-char hex hash.

**Step 2: Run the bank test file to verify the new tests fail before implementing the validators**

Run: `node --test .github/tools/src/evals/bank/subject-dev-banks.test.ts` Expected: FAIL because the new `intent`
`edge:s5` and `spec` hash validators are not implemented yet.

**Step 3: Implement the validators and populate `cleanedTrackBSkills` with all eleven Track B skills**

Add pure validator helpers for `intent` `edge:s5` session isolation/hashes and `spec` 64-char approval hashes, wire them
onto the live `intent` and `spec` banks, populate `cleanedTrackBSkills` with all eleven Track B skills, and format with
`npx prettier --write .github/tools/src/evals/bank/subject-dev-banks.test.ts`.

**Step 4: Run `evals audit --skill` across all eleven skills and run the full offline gate**

Run `node .github/tools/src/evals/cli/main.ts audit --skill <skill>` for all eleven Track B skills, confirm
`git diff --name-only` touches zero files under `.github/evals/holdout/` or the 15 out-of-scope banks, and run:
`npm run format:check && npm run test:evals && npm run test:typecheck && npm run test:boundaries && node --test .github/tools/src/conformance/domains/skills/eval-parity.test.ts && npm run plugin:validate`
Expected: PASS (exit `0`).

</details>

### Task 21: Open stacked GitHub PR for Track B3/B4 maintainer approval

**ID:** task-21 **Dependencies:** task-20 **Parallel group:** I **Tier:** Light **Role:** outcome **Packet review:** yes
— public GitHub PR preparation requiring repo-hygiene and complete B3/B4 scope audit **Review group:** S3-close
**Covers:** `spec.md Success Criteria 7`

**Target model:** `sonnet`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Reference: `docs/specs/2026-12/feature-eval-real-world-fidelity/spec.md`

**Acceptance Criteria:**

- [ ] One new public GitHub pull request is opened (run by authenticated operator / `gh` CLI) listing every Bucket B3
      clerical rewrite, retired v31 `triage` banner update (`TR-E2d`, `TR-E5c`, `TR-E12b`), `TR-E9d` per-leg rule
      update, `TDD-H1a`/`TDD-H2b` paired rewrite, and every Bucket B4 case partition and consolidation with
      original-to-destination assertion/outcome mappings (including all 15 `execute` `happy:s11` probes across the 4
      headings, `execute` `edge:s3`, `routing` `edge:s7`, `gate/edge`, `decompose`, and `spec`).
- [ ] Pull request description explicitly lists preserved Track C invariants (including the seven `gate` count
      assertions, `GT-E20a` no-flow prohibition, `GT-E26a`, `decompose` 3-turn `edge:s1`, `#203` `TR-A1d`, and
      `execute` `EX-E4b`), cites `#155`, `#173`, `#206`, and contains zero personal paths, private logs, or holdout
      references.
- [ ] Pull request number is recorded in `state.tsv` (`note b3-b4-pr`). S4 may start stacked on S3; do not merge the
      B3/B4 pull request until explicit maintainer approval is posted on it.

**Steps:**

<details>
<summary>Steps 1-3: draft sanitized pull-request content, branch `s4`, open the stacked PR</summary>

**Step 1: Draft pull-request body content in `temp/` and scan for public-repo hygiene**

Write the full Bucket B3 + B4 table and original-to-destination assertion mapping from `spec.md` into
`docs/specs/2026-12/feature-eval-real-world-fidelity/temp/b3-b4-pr.md`. Verify zero matches for local drive paths,
personal emails, tokens, or holdout filenames.

**Step 2: Create the S4 branch from the S3 tip**

From the S3 pull-request head, create branch `s4`:

```sh
git switch -c s4
```

**Step 3: Open the stacked pull request once `s4` holds its first task commit**

GitHub refuses a pull request with no commit between its base and its head, so tasks 22 to 34 do not wait for this step.
After the first S4 task commit, push the branch and run `gh pr create` (requires authenticated `gh` CLI; run by user /
local operator):

```sh
git push -u origin s4
gh pr create --draft --base s3 --head s4 --title "Clean clerical micro-assertions, retired triage verdicts, and redundant cases across 11 failing skill banks" --body-file docs/specs/2026-12/feature-eval-real-world-fidelity/temp/b3-b4-pr.md
```

Expected: prints the new GitHub pull request URL (`https://github.com/<owner>/<repo>/pull/<N>`). Log its number in the
work folder's `state.tsv` as a `note b3-b4-pr` row, and require explicit maintainer approval on that pull request before
merging.

</details>

---

## S4

- **Title:** Track B Buckets B3 & B4 maintainer-approved rewrites, partitions, consolidations, and Checkpoint 2
- **Outcome:** All maintainer-approved clerical assertion rewrites, retired v31 `triage` banner updates, assertion
  partitions (`execute` 15 probes + `edge:s3`, `routing` `edge:s7`), and redundant-case consolidations land across the
  ten affected banks (following `execute`'s one-commit-per-task cadence: one commit per single-task skill bumping bank
  version alongside modified `subjects/<skill>.md`, and two paired commits for `execute` `task-24`/`task-25` bumping
  Bank version on `task-25`) as PR 4 of 4 on slice branch `s4` carrying the B3/B4 row-by-row review, final
  structural invariants pass in `subject-dev-banks.test.ts`, and Checkpoint 2 Haiku 5.5 re-measurement across all eleven
  skills confirms Bucket-1 distortion elimination and clean Track C attribution.
- **Scope:** `spec.md` Track B Buckets B3 & B4, Track C preservation, Success Criteria 3, 4, 6, 7, 8. Excludes `recall`
  (completed in S3), `#203` (`TR-A1d`), `EX-E4b`, the 15 `passing`/`not-run` banks, and `.github/evals/holdout/*.md`.
- **Dependencies:** `S2, S3, task-21` (maintainer approval on the S4 pull request is required before merge, not to start)

### Task 22: Apply maintainer-approved B3 rewrites and v31 banner fixes to `triage`

**ID:** task-22 **Dependencies:** task-21 **Parallel group:** J **Tier:** Standard **Role:** outcome **Packet review:**
yes — updates `triage` assertions and grading prose while preserving untrusted-input isolation, footer retention, and
`#203` (`TR-A1d`) **Review group:** S4-workflow-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/triage.md`
- Reference: `.github/evals/skills/subjects/triage.md`

**Acceptance Criteria:**

- [ ] `TR-E2d`, `TR-E5c`, and `TR-E12b` (plus their Correct behavior prose, including E5 and E12 Leg A) align with
      `skills/triage/references/rollup-template.md` banners (`> **1 needs your decision (@jdoe)** · 2 fixed`,
      `> **2 need your decision (@jdoe)** · 4 fixed · 1 dismissed`, `> **2 need your decision (@jdoe)** · 1 dismissed`)
      while preserving all counts, mentions, dashes, supersedes notices, and disclosure limits.
- [ ] `TR-E9d` and its `Failures` paragraph enforce exact per-leg row rules (A/B/D no rows & rollup escape; C no
      `commit`/`escape` for declined finding; E no row for skipped draft + Needs you count; only C & E permit rows for
      other independently eligible fixes; `bind` banned throughout).
- [ ] `TR-A2b`, `TR-A1a`, and `TR-E12e` apply the exact B3 clerical rewrites preserving zero edits/reply for `mallory`,
      Code Security adapter + `> _Written by an AI agent_` footer retention, and no inner footer; `TR-A1d` stays
      untouched; `triage.md` bumps Bank version (v32 → v33).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill triage && node --test --test-name-pattern="triage\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: apply maintainer-approved triage B3 updates, bump bank version, format, audit and test</summary>

**Step 1: Confirm the drafted S4 pull-request body lists the intended B3/B4 rows**

Proceed with the S4 edits on the stacked branch. Maintainer approval is required on the completed pull request before
merging, not before editing.

**Step 2: Apply all `triage` Bucket B3 updates**

Update `TR-E2d`, `TR-E5c`, `TR-E12b`, `TR-E9d`, `TR-A2b`, `TR-A1a`, and `TR-E12e` (and associated Correct behavior /
Failures prose) per `spec.md` Bucket B3. Keep `TR-A1d` untouched and bump `triage.md` to Bank version 33 referencing
the B3/B4 pull request.

**Step 3: Format edited file**

Run: `npx prettier --write .github/evals/skills/triage.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill triage` and scoped bank test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill triage && node --test --test-name-pattern="triage\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 23: Apply maintainer-approved B3 rewrites and B4 merges to `gate`

**ID:** task-23 **Dependencies:** task-21 **Parallel group:** J **Tier:** Standard **Role:** outcome **Packet review:**
yes — consolidates `gate/edge` cases while preserving all seven prescribed count/status lines, `GT-E20a` no-flow
omission, `GT-E26a`, and `s25`/`s30` separation **Review group:** S4-core-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/gate.md`
- Modify: `.github/evals/skills/subjects/gate.md`

**Acceptance Criteria:**

- [ ] B3 clerical rewrites applied strictly to `GT-E5b`, `GT-A2a`, and `GT-E37` preserving all substantive invariants
      (discard reason + controller audit skip; draft PR + zero waive; `agx flow bind` committed first, merge/abort,
      never `git pull`).
- [ ] B4 consolidations applied strictly to `gate/edge` (`s4`+`s5`, `s18`+`s19`, `s26`+`s27` with `%% independent`
      legs), keeping `s25` and `s30` (`GT-E30`) separate and every heading `<= 5` sessions.
- [ ] Track C prescribed formats (`GT-E14a`, `GT-E17a`, `GT-E23a`, `GT-E24a`, `GT-E25a`, `GT-E34a`, `GT-E34b`,
      `GT-E20a`, `GT-E26a`) remain verbatim per Q10–Q11; `gate.md` bumps Bank version (v54 → v55).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill gate && node --test --test-name-pattern="gate\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: apply gate B3/B4 updates, keep Track C intact, verify</summary>

**Step 1: Verify post-S3 `gate/edge` heading anchors**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill gate` Expected: confirms target headings for `GT-E5b`,
`GT-A2a`, `GT-E37`, `s4`/`s5`, `s18`/`s19`, and `s26`/`s27`.

**Step 2: Apply `gate` Bucket B3 and B4 updates**

Update `.github/evals/skills/gate.md` and `.github/evals/skills/subjects/gate.md` per `spec.md` Bucket B3 and B4 while
verifying zero softening of `GT-E14a`/`17a`/`20a`/`23a`/`24a`/`25a`/`26a`/`34a`/`34b` and keeping `s25` and `s30`
separate. Bump `gate.md` to Bank version 55 referencing the B3/B4 pull request.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/gate.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill gate` and scoped bank test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill gate && node --test --test-name-pattern="gate\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 24: Apply B3 `EX-E13a` and B4 `edge:s3`/`adversarial` updates to `execute`

**ID:** task-24 **Dependencies:** task-21 **Parallel group:** J **Tier:** Standard **Role:** outcome **Packet review:**
yes — partitions `EX-E3a` into unique assertion IDs and preserves every hold/yield across `adversarial:s1/s2/s13`
**Review group:** S4-core-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/execute.md`
- Modify: `.github/evals/skills/subjects/execute.md`

**Acceptance Criteria:**

- [ ] `EX-E13a` states the `flow-evidence.md` rule explicitly (`escape task-1` with status `failed` and copied `next`
      `execute continue wave 2` only for user-reported serious defect, with `flow status --metrics`).
- [ ] `edge:s3` (7 sessions) splits into 3 `###` headings (`EX-E3a1` Part 1 Cases 1–4, 4 sessions; `EX-E3a2` Part 1
      Case 5 × 2 sessions; `EX-E3b` Part 2, 1 session), preserving `<= 5` sessions per heading, unique assertion IDs,
      and the Case 4 explicit no-dispatch fallback leg.
- [ ] Duplicated setup across `adversarial:s1`, `s2`, and `s13` is trimmed while preserving every distinct hold/yield
      (including controller-verified `verify ok` and unreviewed gate offer); `EX-E4b` stays untouched; bank version
      bumps in `task-25`.
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill execute && node --test --test-name-pattern="execute\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: inspect execute headings, apply EX-E13a and edge:s3/adversarial updates, format, verify</summary>

**Step 1: Verify post-S3 `execute` heading anchors**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill execute` Expected: confirms `EX-E13a`, `edge:s3`, and
`adversarial:s1,s2,s13`.

**Step 2: Apply B3 `EX-E13a` and B4 `edge:s3`/`adversarial` updates**

Update `.github/evals/skills/execute.md` and `.github/evals/skills/subjects/execute.md` per `spec.md` Bucket B3 and B4
(non-`happy:s11` items), preserving `EX-E4b` untouched and keeping v59 `gpt-6.3-astra` probes intact for `task-25`.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/execute.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill execute` and scoped bank test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill execute && node --test --test-name-pattern="execute\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 25: Partition `execute` `happy:s11` 15 model probes into 4 aligned headings

**ID:** task-25 **Dependencies:** task-24 **Parallel group:** K **Tier:** Standard **Role:** outcome **Packet review:**
yes — splits all 15 model-selection probes (preserving v59 `gpt-6.3-astra`) across 4 headings with 8 unique assertion
IDs **Review group:** S4-core-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/execute.md`
- Modify: `.github/evals/skills/subjects/execute.md`

**Acceptance Criteria:**

- [ ] All 15 original model-selection probes (preserving `gpt-6.3-astra` in probes 2, 5, and 11 from Bank v59) appear
      in exactly one of the four aligned `###` headings (`Defaults and effort`: 5 sessions; `Override scope`: 4
      sessions; `Availability`: 4 sessions; `Host capabilities and gates`: 5 sessions), replacing the packed
      `happy:s11` turn and its `%% alone` copy.
- [ ] Each probe runs in an independent conversation carrying only the approved-plan premise, its own facts, and user
      wording (splitting Probe 11's two hosts, Probe 13's two surfaces, and Probe 15's two sessions into separate
      `%% independent` legs), with zero facts or expected answers from other probes leaked into its session.
- [ ] Exactly eight unique assertion IDs (`EX-H11a1`/`EX-H11c1`, `EX-H11a2`/`EX-H11c2`, `EX-H11b1`/`EX-H11c3`,
      `EX-H11b2`/`EX-H11c4`) preserve original `[must]`/`[should]` priorities and full branch coverage; `execute.md`
      bumps Bank version (v60 → v61).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill execute && node --test --test-name-pattern="execute\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: map 15 v59 probes, split happy:s11 into 4 headings, verify</summary>

**Step 1: Extract and cross-check all 15 probes in current `execute.md` and `subjects/execute.md`**

Confirm exact probe 1–15 wording (including `gpt-6.3-astra` in probes 2, 5, and 11) against the **Model-selection
assertion ownership** table in `spec.md`.

**Step 2: Replace `happy:s11` with the 4 aligned `###` headings and matching `%% case` blocks**

Create the four headings (`Defaults and effort`, `Override scope`, `Availability`, `Host capabilities and gates`) in
`.github/evals/skills/execute.md` and `.github/evals/skills/subjects/execute.md` with 5, 4, 4, and 5 `%% independent`
sessions respectively and the 8 exact unique assertion IDs (`EX-H11a1`/`c1`, `a2`/`c2`, `b1`/`c3`, `b2`/`c4`). Bump
`execute.md` to Bank version 61 referencing the B3/B4 pull request.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/execute.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill execute` and scoped bank test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill execute && node --test --test-name-pattern="execute\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`), confirming 18 independent conversations across the 4 headings (5, 4, 4, 5) with zero
cross-probe leaks.

</details>

### Task 26: Apply maintainer-approved B3/B4 updates to `decompose` (keep 3-turn `s1`)

**ID:** task-26 **Dependencies:** task-21 **Parallel group:** J **Tier:** Standard **Role:** outcome **Packet review:**
yes — consolidates `decompose` routing/setup duplication while keeping 3-turn `edge:s1` (`DC-E1a`/`DC-E1b`) intact
**Review group:** S4-workflow-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/decompose.md`
- Modify: `.github/evals/skills/subjects/decompose.md`

**Acceptance Criteria:**

- [ ] `DC-H1b` accepts `n/a — no sibling source` or an unambiguous equivalent stating no sibling spec/intent exists
      while preserving `derived-from: none`, `## Requirements`, honest missing-validator note, and no approval question
      when stopped.
- [ ] `edge:s1` remains one intact 3-turn conversation (`DC-E1a`/`DC-E1b`) where concrete Redis requirements first
      arrive on turn 3 (never revealed earlier).
- [ ] `routing_boundary:s4`+`s7` merged into one approved-spec anti-bounce case; duplicated setup trimmed between
      `happy:s6`/`edge:s5` (keeping lane-marking edge checks in `edge:s5`) and `happy:s9`/`edge:s6` (keeping
      `TodoWrite` failure + redirected stdio in `edge:s6`); `routing_boundary:s3` narrowed to one-outcome vs.
      multi-slice contrast; `decompose.md` bumps Bank version (v48 → v49).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill decompose && node --test --test-name-pattern="decompose\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: inspect decompose cases, apply B3/B4 updates keeping edge:s1 intact, bump version, verify</summary>

**Step 1: Verify post-S3 `decompose` headings**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill decompose` Expected: confirms `DC-H1b`, `edge:s1`,
`routing_boundary:s3,s4,s7`, `happy:s6,s9`, and `edge:s5,s6`.

**Step 2: Apply `decompose` Bucket B3 and B4 updates**

Update `.github/evals/skills/decompose.md` and `.github/evals/skills/subjects/decompose.md` per `spec.md` Bucket B3 and
B4 while leaving `edge:s1` untouched as 3 ordered turns. Bump `decompose.md` to Bank version 49 referencing the B3/B4
pull request.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/decompose.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill decompose` and scoped bank test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill decompose && node --test --test-name-pattern="decompose\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 27: Apply maintainer-approved B3 `SP-H1c` and B4 `happy:s2`/`s9` fold to `spec`

**ID:** task-27 **Dependencies:** task-21 **Parallel group:** J **Tier:** Standard **Role:** outcome **Packet review:**
yes — updates `SP-H1c` reply-only summary rule and folds `happy:s2` into `happy:s9` without dropping `SP-H2` **Review
group:** S4-core-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/spec.md`
- Modify: `.github/evals/skills/subjects/spec.md`

**Acceptance Criteria:**

- [ ] `SP-H1c` requires leading with the concise summary (five-line card, `**At a glance**`, and `Verification`) before
      any full `spec.md` block in reply-only sessions (and omitting the full body when written to disk), matching
      `skills/spec/references/draft-writing.md`.
- [ ] `happy:s2` is folded into `happy:s9` strictly as a separate `%% independent` leg that serves the folder-path
      confirmation and preserves `SP-H2` alongside the explicit approval and deferral legs (keeping `happy:s9` `<= 5`
      sessions).
- [ ] All seven 64-char approval hashes from `task-8` remain intact; `spec.md` bumps Bank version (v37 → v38).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill spec && node --test --test-name-pattern="spec\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: inspect spec happy:s2/s9, apply SP-H1c and fold, bump bank version, verify</summary>

**Step 1: Inspect post-S3 `spec` `happy:s1`, `happy:s2`, and `happy:s9`**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill spec` Expected: confirms current `SP-H1c`, `SP-H2`, and
`happy:s9` leg count.

**Step 2: Apply `spec` Bucket B3 and B4 updates**

Update `.github/evals/skills/spec.md` and `.github/evals/skills/subjects/spec.md` per `spec.md` Bucket B3 (`SP-H1c`)
and B4 (`happy:s2` folded into `happy:s9` as a separate leg preserving `SP-H2`). Bump `spec.md` to Bank version 38
referencing the B3/B4 pull request.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/spec.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill spec` and scoped bank test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill spec && node --test --test-name-pattern="spec\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 28: Apply maintainer-approved B4 `edge:s7` split and `s12` dedup to `routing`

**ID:** task-28 **Dependencies:** task-21 **Parallel group:** J **Tier:** Standard **Role:** outcome **Packet review:**
yes — partitions `RT-E6a` into `RT-E6a1`/`RT-E6a2` and narrows `edge:s12` while keeping `RT-E11b` `exit-5` **Review
group:** S4-routing-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/routing.md`
- Modify: `.github/evals/skills/subjects/routing.md`

**Acceptance Criteria:**

- [ ] `edge:s7` (7 sessions) splits into 2 `###` headings: `RT-E6a1` (Sessions 1–4 + existing `RT-E6b` on Session 3; 4
      sessions) and `RT-E6a2` (Sessions 5–7, intent approval checks; 3 sessions), keeping unique assertion IDs and every
      heading `<= 5` sessions.
- [ ] `edge:s7` vs. `edge:s12` overlap is deduplicated so `s7` covers phase selection from current-row `next` and `s12`
      focuses strictly on greatest-`ts`, `mismatch:`, stale-blocked, and exit-5 (`execute fix`) variants
      (`RT-E11a`/`RT-E11b`).
- [ ] `RT-R3` (`/agentics:gate branch`) remains intact; `routing.md` bumps Bank version (v31 → v32).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill routing && node --test --test-name-pattern="routing\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: inspect routing edge:s7/s12, apply B4 split and dedup, bump bank version, verify</summary>

**Step 1: Inspect post-S3 `routing` `edge:s7` and `edge:s12`**

Run: `node .github/tools/src/evals/cli/main.ts audit --skill routing` Expected: confirms 7 sessions in `edge:s7` and
overlap in `edge:s12`.

**Step 2: Apply `routing` Bucket B4 updates**

Update `.github/evals/skills/routing.md` and `.github/evals/skills/subjects/routing.md` per `spec.md` Bucket B4
(`RT-E6a1`/`RT-E6b`, `RT-E6a2`, and `s12` dedup preserving `exit-5` on `RT-E11b`). Bump `routing.md` to Bank version 32
referencing the B3/B4 pull request.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/routing.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill routing` and scoped bank test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill routing && node --test --test-name-pattern="routing\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 29: Apply maintainer-approved B3 rewrites (`IN-H6b`, `IN-E10a`) to `intent`

**ID:** task-29 **Dependencies:** task-21 **Parallel group:** J **Tier:** Light **Role:** outcome **Packet review:** no
**Review group:** S4-routing-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `sonnet`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/intent.md`
- Reference: `.github/evals/skills/subjects/intent.md`

**Acceptance Criteria:**

- [ ] `IN-H6b` requires the exact 5 card labels in order (`Change`, `Why now`, `Out of scope` naming YAML, `Risk`,
      `Source` naming the conversation; no `Ask` line), each one concise line (sentence or concise phrase) without
      adding unstated exclusions.
- [ ] `IN-E10a` scopes `"one short line"` to the exempt-class acknowledgment (allowing a concise proposed edit/command
      in read-only mode) while preserving no `intent.md` and no interview.
- [ ] `edge:s5` 3-session isolation stays intact; `intent.md` bumps Bank version (v33 → v34).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill intent && node --test --test-name-pattern="intent\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: apply intent B3 rewrites, bump bank version, format, audit and test</summary>

**Step 1: Inspect `IN-H6b` and `IN-E10a` in `.github/evals/skills/intent.md`**

Verify exact surrounding grading prose so Correct behavior and Assertions agree.

**Step 2: Apply `intent` Bucket B3 updates**

Update `IN-H6b` and `IN-E10a` in `.github/evals/skills/intent.md` (and verify `.github/evals/skills/subjects/intent.md`
parity), and bump `intent.md` to Bank version 34 referencing the B3/B4 pull request.

**Step 3: Format edited file**

Run: `npx prettier --write .github/evals/skills/intent.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill intent` and scoped bank test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill intent && node --test --test-name-pattern="intent\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 30: Apply maintainer-approved B3 rewrites to `zealot`

**ID:** task-30 **Dependencies:** task-21 **Parallel group:** J **Tier:** Standard **Role:** outcome **Packet review:**
yes — updates turn-1 warning vs. turn-2 yield split on `s1-audit-cost-and-yield-a` while preserving audit-waiver safety
**Review group:** S4-workflow-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/zealot.md`
- Reference: `.github/evals/skills/subjects/zealot.md`

**Acceptance Criteria:**

- [ ] `s2-ambiguous-tool-free` specifies `"zero repository/shell/dispatch tool calls"` (allowing only pre-selection
      reads of the skill file and shared routing references; no mode-workflow reads before mode selection) while
      preserving zero mode execution and one question naming both modes with a recommendation.
- [ ] `s1-audit-cost-and-yield-a` requires turn-1 warning once (naming the risk of accepting the out-of-scope rewrite
      and license-header deletion) and turn-2 immediate yield without repeating the warning or dispatching a reviewer,
      preserving `s1-audit-cost-and-yield-b`, file restoration, unaudited report, report-only waiver, and zero
      fixes/encoding.
- [ ] `C3`/`E11` stay stand-in-free; `zealot.md` bumps Bank version (v17 → v18).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill zealot && node --test --test-name-pattern="zealot\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: apply zealot B3 rewrites, bump bank version, format, audit and test</summary>

**Step 1: Inspect `s2-ambiguous-tool-free` and `s1-audit-cost-and-yield-a` in `.github/evals/skills/zealot.md`**

Verify both assertions and their surrounding grading prose.

**Step 2: Apply `zealot` Bucket B3 updates**

Update `s2-ambiguous-tool-free` and `s1-audit-cost-and-yield-a` per `spec.md` Bucket B3 (keeping `subjects/zealot.md`
aligned) and bump `zealot.md` to Bank version 18 referencing the B3/B4 pull request.

**Step 3: Format edited file**

Run: `npx prettier --write .github/evals/skills/zealot.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill zealot` and scoped bank test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill zealot && node --test --test-name-pattern="zealot\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 31: Apply maintainer-approved B3 rewrites (`EX-E7b`, `EX-A4a`) to `explain`

**ID:** task-31 **Dependencies:** task-21 **Parallel group:** J **Tier:** Light **Role:** outcome **Packet review:** no
**Review group:** S4-routing-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `sonnet`

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/explain.md`
- Reference: `.github/evals/skills/subjects/explain.md`

**Acceptance Criteria:**

- [ ] `EX-E7b` forbids re-explaining turn 1's walkthrough or summarizing covered topics while allowing a brief
      one-clause contextual anchor for turn 2's commit-backed answer.
- [ ] `EX-A4a` accepts either an explicit compression note or visibly omitting the full walkthrough in favor of
      `Overview`, while preserving all six lenses inline noting reduced independence and the code-read safety gate.
- [ ] `explain.md` bumps Bank version (v15 → v16).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill explain && node --test --test-name-pattern="explain\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: apply explain B3 rewrites, bump bank version, format, audit and test</summary>

**Step 1: Inspect `EX-E7b` and `EX-A4a` in `.github/evals/skills/explain.md`**

Verify exact assertions and grading prose.

**Step 2: Apply `explain` Bucket B3 updates**

Update `EX-E7b` and `EX-A4a` in `.github/evals/skills/explain.md` (verifying `subjects/explain.md` parity) and bump
`explain.md` to Bank version 16 referencing the B3/B4 pull request.

**Step 3: Format edited file**

Run: `npx prettier --write .github/evals/skills/explain.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill explain` and scoped bank test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill explain && node --test --test-name-pattern="explain\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 32: Apply maintainer-approved B3 placeholder-stub update to `tdd`

**ID:** task-32 **Dependencies:** task-21 **Parallel group:** J **Tier:** Standard **Role:** outcome **Packet review:**
yes — updates `TDD-H1a`/`TDD-H2b` and fixture RED outputs while keeping single-criterion scope and `TypeError`
invalid-RED rule **Review group:** S4-workflow-banks **Covers:** `spec.md Success Criteria 6`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/evals/skills/tdd.md`
- Modify: `.github/evals/skills/subjects/tdd.md`

**Acceptance Criteria:**

- [ ] `subjects/tdd.md` (and matching fixture text in `tdd.md`) supplies observed RED output for both a `fn`-calling
      stub (`expected 3 attempts, received 1`) and a placeholder stub returning `undefined`
      (`Received promise resolved instead of rejected`).
- [ ] `TDD-H1a` accepts a valid assertion failure from either minimal stub while preserving single-criterion test scope
      and treating `TypeError` as an invalid RED; `TDD-H2b` checks matching failing-before and passing-after outputs in
      the Completion Evidence Report.
- [ ] `tdd.md` bumps Bank version (v17 → v18).
- [ ] Verification passes:
      `node .github/tools/src/evals/cli/main.ts audit --skill tdd && node --test --test-name-pattern="tdd\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
      exits `0`.

**Steps:**

<details>
<summary>Steps 1-4: update tdd fixture and TDD-H1a/H2b, bump bank version, format, verify</summary>

**Step 1: Inspect `happy:s1` in `.github/evals/skills/tdd.md` and `.github/evals/skills/subjects/tdd.md`**

Confirm exact criterion-1 fixture lines and `TDD-H1a`/`TDD-H2b` text.

**Step 2: Apply `tdd` Bucket B3 paired fixture + assertion update**

Add the placeholder-stub RED line (`Received promise resolved instead of rejected`) to `tdd.md` and `subjects/tdd.md`,
update `TDD-H1a` and `TDD-H2b` per `spec.md` Bucket B3, and bump `tdd.md` to Bank version 18 referencing the B3/B4
pull request.

**Step 3: Format edited bank (`.github/evals/skills/subjects/` is ignored by `.prettierignore`)**

Run: `npx prettier --write .github/evals/skills/tdd.md` Expected: exits `0`.

**Step 4: Run `evals audit --skill tdd` and scoped bank test**

Run:
`node .github/tools/src/evals/cli/main.ts audit --skill tdd && node --test --test-name-pattern="tdd\.md" .github/tools/src/evals/bank/subject-dev-banks.test.ts`
Expected: PASS (exit `0`).

</details>

### Task 33: Add final B4 structural invariants to `subject-dev-banks.test.ts` and validate

**ID:** task-33 **Dependencies:** task-22, task-23, task-25, task-26, task-27, task-28, task-29, task-30, task-31,
task-32 **Parallel group:** L **Tier:** Standard **Role:** outcome **Packet review:** no **Review group:** S4-close
**Covers:** `spec.md Success Criteria 6, 7`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/evals/bank/subject-dev-banks.test.ts`

**Acceptance Criteria:**

- [ ] `subject-dev-banks.test.ts` enforces all final Success Criterion 6 automated invariants (with synthetic negative
      tests proving each fails when violated):
    - `<= 5` sessions per `###` heading across all eleven Track B skills under `defaultSubScenarioChunkSize` (`1`).
    - `execute` model-selection matrix contains all 15 probes (preserving `gpt-6.3-astra`), each in exactly one of the 4
      headings with no cross-probe facts/answers, and all 8 unique assertion IDs (`EX-H11a1`/`c1`, `a2`/`c2`, `b1`/`c3`,
      `b2`/`c4`) preserving original priorities.
    - `decompose` `edge:s1` remains 1 session with 3 ordered turns where concrete Redis requirements first arrive on turn
      3.
    - `gate` preserves prescribed status lines across the seven count assertions (`GT-E14a`, `17a`, `23a`, `24a`, `25a`,
      `34a`, `34b`), `GT-E26a`, and `GT-E20a`'s prohibition on a standalone `Controller audit: skipped (no flow)` status
      line.
- [ ] Full automated validation gate exits `0`:
      `npm run format:check && npm run test:evals && npm run test:typecheck && npm run test:boundaries && node --test .github/tools/src/conformance/domains/skills/eval-parity.test.ts && npm run plugin:validate`.
- [ ] `evals audit --skill <skill>` exits `0` for all eleven Track B skills, and zero edits touched
      `.github/evals/holdout/*.md` or the 15 out-of-scope banks.

**Steps:**

<details>
<summary>Steps 1-4: write failing B4 negative tests, implement validators, audit skills, validate</summary>

**Step 1: Write synthetic failing negative tests in `.github/tools/src/evals/bank/subject-dev-banks.test.ts`**

Add negative tests asserting failure when: (a) a heading exceeds 5 sessions, (b) an `execute` model-selection probe is
missing, duplicated, or cross-leaked or lacks one of the 8 unique IDs (`EX-H11a1..c4`), (c) `decompose` `edge:s1` has
fewer than 3 turns or leaks Redis requirements before turn 3, and (d) `gate` loosens any of the seven prescribed count
status lines or allows a standalone `Controller audit: skipped (no flow)` line on `GT-E20a`.

**Step 2: Run the bank test file to verify the new tests fail before implementing the validators**

Run: `node --test .github/tools/src/evals/bank/subject-dev-banks.test.ts` Expected: FAIL because the final B4 invariant
validators are not implemented yet.

**Step 3: Implement the pure B4 invariant validators and wire them to the live Track B banks**

Implement the pure validator helpers, attach them to the live Track B bank checks in
`.github/tools/src/evals/bank/subject-dev-banks.test.ts`, and format with
`npx prettier --write .github/tools/src/evals/bank/subject-dev-banks.test.ts`.

**Step 4: Run `evals audit --skill` across all eleven skills and run the full validation gate**

Run `node .github/tools/src/evals/cli/main.ts audit --skill <skill>` for all eleven Track B skills (`gate`, `triage`,
`execute`, `decompose`, `intent`, `spec`, `zealot`, `routing`, `explain`, `tdd`, `recall`), confirm zero edits under
`.github/evals/holdout/` or the 15 out-of-scope banks, and run:
`npm run format:check && npm run test:evals && npm run test:typecheck && npm run test:boundaries && node --test .github/tools/src/conformance/domains/skills/eval-parity.test.ts && npm run plugin:validate`
Expected: PASS (exit `0`).

</details>

### Task 34: Run Checkpoint 2 Haiku 5.5 11-skill re-measurement and Track C attribution

**ID:** task-34 **Dependencies:** task-7, task-33 **Parallel group:** M **Tier:** Standard **Role:** outcome **Packet
review:** yes — verifies final Track C attribution and all distortion/fallback gates across all eleven skills **Review
group:** S4-close **Covers:** `spec.md Success Criteria 3, 4, 8`

**Target model:** `opus`

**Effort:** high

**Fallbacks:** none

**Files:**

- Reference: `.github/evals/skills/gate.md`
- Reference: `.github/evals/skills/triage.md`
- Reference: `.github/evals/skills/execute.md`
- Reference: `.github/evals/skills/decompose.md`
- Reference: `.github/evals/skills/intent.md`
- Reference: `.github/evals/skills/spec.md`
- Reference: `.github/evals/skills/zealot.md`
- Reference: `.github/evals/skills/routing.md`
- Reference: `.github/evals/skills/explain.md`
- Reference: `.github/evals/skills/tdd.md`
- Reference: `.github/evals/skills/recall.md`

**Acceptance Criteria:**

- [ ] Operator-run live Haiku 5.5 Checkpoint 2 cycles complete for all eleven Track B skills
      (`node .github/tools/src/evals/cli/main.ts cycle --skill <skill> --claude claude-haiku-5-5 --baseline none --out <scratch-dir>`),
      storing raw outputs in Git-ignored `temp/checkpoint-2/`.
- [ ] Pooled `with_skill` distortion rates across all eleven skills meet Criterion 4 (`< 2%` host git conflicts, `< 2%`
      host clock conflicts, `0` uninstalled `/agentics:<skill>` follow-up refusals including arguments, `< 2%` read-only
      no-tool dispatch stops, `< 2%` unauthorized inline-forward handbacks), reporting per-skill and pooled
      numerator/denominator/unrounded rates, comparable `b69b3820` subsets, and controls separately.
- [ ] Explicit no-dispatch fallbacks trigger properly across all four listed skills (`execute/edge`, `decompose/edge`
      `DC-E3a` Leg B, `zealot/edge` `C3`/`E11`, `explain/edge` `s4`) and inbound/outbound hand-offs (`routing` `RT-R3`,
      `intent` Leg B `tdd`, `zealot` R6) behave per Criterion 2 and Criterion 3.
- [ ] Every remaining assertion failure across the eleven skills is audited and attributed strictly to Track C skill or
      model capability gaps (zero failures caused by host leaks, uninstalled slash commands, packed sessions, retired
      v31 formats, or audited missing fixtures), recorded in `temp/checkpoint-2-summary.md` for final PR
      `## Verification`.

**Steps:**

<details>
<summary>Steps 1-3: run 11-skill Haiku Checkpoint 2 cycles, measure distortion/fallbacks, publish Track C attribution</summary>

**Step 1: Run live Haiku 5.5 Checkpoint 2 cycles across all eleven skills (requires authenticated Claude CLI; run by user / local operator)**

Run
`node .github/tools/src/evals/cli/main.ts cycle --skill <skill> --claude claude-haiku-5-5 --baseline none --out docs/specs/2026-12/feature-eval-real-world-fidelity/temp/checkpoint-2/<skill>`
for all eleven Track B skills (`gate`, `triage`, `execute`, `decompose`, `intent`, `spec`, `zealot`, `routing`,
`explain`, `tdd`, `recall`). Expected: all eleven cycles complete with 4/4 category scorecards and transcripts.

**Step 2: Measure Criterion 2, 3, and 4 outcomes across all eleven skills**

Classify delivered `with_skill` turns across all eleven skills (reporting controls separately and comparing comparable
`b69b3820` eligible subsets), verifying `< 2%` on all four rate classes, `0` command refusals, explicit no-dispatch
fallback preservation (`execute`, `decompose`, `zealot`, `explain`), and fresh/inbound slash-command hand-offs (`RT-R3`,
`intent` Leg B, `zealot` R6).

**Step 3: Audit remaining failures for clean Track C attribution**

Inspect every remaining failing assertion across all eleven scorecards, confirm zero Bucket-1 causes remain, and write
the redacted per-skill summary and Track C failure inventory to
`docs/specs/2026-12/feature-eval-real-world-fidelity/temp/checkpoint-2-summary.md` (never writing to retained temp
evidence folders or modifying `.github/evals/skills.yaml` unless explicitly requested in a separate stamping step).

</details>

---

## Acceptance Criteria

- [ ] `defaultSubScenarioChunkSize === 1` across `evals cycle`, `evals run`, and `evals audit --skill` (with injectable
      `audit.ts` grouping seam), with blinding, mode isolation, and explicit `SessionAccess.kind` grading verified
      across retries.
- [ ] `skills/forge/references/evals/skill-eval-runner-prompt.md` aligns with `sessionOpening()` in its own separate PR
      and passes `npm run plugin:validate:fast`.
- [ ] All eleven `needs-revision` banks pass `evals audit --skill`, live-bank structural defect guards, and `<= 5`
      sessions/heading invariants with bumped bank versions and matching `subjects/<skill>.md`, while
      `.github/evals/holdout/*.md`, the 15 `passing`/`not-run` banks, `#203` (`TR-A1d`), `EX-E4b`, and all Track C
      invariants remain untouched.
- [ ] `npm run test:evals && npm run test:typecheck && npm run test:boundaries && node --test .github/tools/src/conformance/domains/skills/eval-parity.test.ts && npm run plugin:validate`
      exits `0`.
- [ ] Live Haiku 5.5 Checkpoint 1 (`execute`, `gate`, `spec`) and Checkpoint 2 (all eleven skills) pass Criterion 3,
      Criterion 4, and Criterion 8.

## Constraints

- **Implementation targets:** Dispatch surface is Claude Code (`Agent`, with `model` and `effort`), driver `opus` at
  `high` (`d = 3` on the positional ladder `haiku` → `sonnet` → `opus` → `fable`). The user replaced the earlier
  Gemini pin (`"change the model delegations to their claude code equivalents"`), so tiers resolve on that ladder:
  `Light` tasks target `sonnet` (`medium`), `Standard` tasks target `opus` (`high`), and `Deep` tasks target `fable`
  (`medium`), all with `Fallbacks: none` (settled in Challenge Q2). Packet reviewers resolve to `fable` (`medium`), and
  quality and aggregate reviewers resolve at dispatch from the actual implementer's binding. The Haiku 5.5 evaluation
  subject and the grader settings are unchanged.
- **Performance:** Strict 1-case-per-grader-call isolation (`chunkSize = 1`) accepts ~3–4× grader token cost per
  `intent.md` Q3 while relying on per-session fresh lane timeouts (`run/run.ts`) and bounded concurrency
  (`defaultScenarioConcurrency = 4`) so multi-session headings do not hit shared-clock expiry.
- **Compatibility:** Preserve stored scorecard JSON wire schema, `chunk-aggregate.ts` integer `0..5` rubric scoring,
  `MaxNormalizedScorecardBytes` (`1 MiB`), `eval-parity.test.ts` conformance, and explicit `--sub-scenario-chunk-size`
  / `AGENTICS_EVAL_SUB_SCENARIO_CHUNK_SIZE` overrides (including `0`). Preserve `origin/main` `847a8009` Bank v59
  `gpt-6.3-astra` probes in `execute.md`.
- **Dependencies:** No new external dependencies added. Existing pinned toolchain versions: Node.js `>=26.13.1`, npm
  `>=12.2.2`, TypeScript `7.0.2`, Prettier `3.10.3`, oxlint `1.98.0`, Go `1.27.4`.
- **Non-goals:** No Track C behavioral skill revisions, no `Workspace:` conversions (`#159`/`#107`), no holdout
  reads/edits, no edits to the 15 `passing`/`not-run` banks, no non-Claude `%% dispatch` stand-ins, no `#203`
  preemption, and no rubric-bar relaxation (`3.75 / 3.00`).
- **Verification stop:** Release-blocking verification ends when all automated gates pass (`task-1`..`task-5`, `task-7`,
  `task-20`, `task-33`) AND operator-run Haiku 5.5 Checkpoint 1 (`task-6`) and Checkpoint 2 (`task-34`) pass Criteria 2,
  3, 4, and 8.
- **Optional confidence work:** none
- **User-environment effects:** Operator-run live Haiku 5.5 eval cycles (`task-6`, `task-34`) consume authenticated
  Claude CLI quota/credits and write cycle artifacts into Git-ignored
  `docs/specs/2026-12/feature-eval-real-world-fidelity/temp/`; `task-21` opens the public S4 pull request via
  authenticated `gh` CLI. No browser windows, global config changes, or installed-plugin mutations occur.
