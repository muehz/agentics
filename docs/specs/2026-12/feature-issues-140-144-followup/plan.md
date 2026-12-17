---
derived-from: [spec.md]
---

# Plan: eval engine CI follow-ups

> **For execution:** Use the `execute` skill. It implements tasks one at a time and parallelizes verified-independent
> groups.

**Goal:** A manual dispatch on the feature branch shows the eval engine passing natively on Windows and macOS, four
complete engine mutation reports, and a `coverage-report-evals` artifact, and a skill-only diff selects the engine tests
that read skills.

**Why now:** #139 integrated the eval engine, and #131, #133, #134, #135, and #136 are the verification gaps it left.

**Biggest risk:** The weekly wiring in `validate.yml` also carries the existing hook and tools checks, so a wiring
mistake could break them or mix the two sets of evidence. Workflow contract tests in tasks 9, 10, and 11 and the branch
dispatch in task 12 catch it.

**Size:** 13 tasks (12 outcome, 1 support) in 7 parallel groups, with the skeleton path task-1 to task-12.

**Outcome proof:** Three commands. From `.github/tools`,
`node --test src/scripts/ci-evals-selection.test.ts src/evals/bank/contract-proof.test.ts src/evals/provider/response-*.test.ts`
passes (#131, #136). `gh workflow run test-evals-native.yml --ref feat/issues-140-144-followup` starts a run that is
green with four native legs and a passing inventory (#133).
`gh workflow run validate.yml --ref feat/issues-140-144-followup` starts a run with four complete engine mutation
targets marked as a rehearsal and a `coverage-report-evals` artifact for the branch head (#134, #135).

**Skeleton path:** task-1 through task-12 in Task index order, respecting the dependency edges. The one support task,
task-13, runs after it.

**Scope:**

- **In scope:** #131, #133, #134, #135, #136, and the evidence needed to close them and #140 to #144 from one pull
  request.
- **Out of scope:** Lint work (#132 is done by #139), coverage thresholds, evaluation content, and live provider calls.
- **Non-negotiables:** Pull requests stay on Ubuntu, existing baselines and totals do not change, and holdout evals are
  never read.

## Task index

| ID      | Task                                           | Role    | Tier     | Dependencies    | Parallel group |
| ------- | ---------------------------------------------- | ------- | -------- | --------------- | -------------- |
| task-1  | Run provider parser fixtures on every OS       | outcome | Standard | none            | A              |
| task-2  | Report engine test counts and skip reasons     | outcome | Standard | none            | A              |
| task-3  | Prove a broken data contract fails             | outcome | Standard | none            | A              |
| task-4  | Define the engine mutation roster              | outcome | Deep     | none            | A              |
| task-5  | Select engine tests from the diff              | outcome | Standard | task-2, task-3  | B              |
| task-6  | Check native engine receipts                   | outcome | Deep     | task-2          | B              |
| task-7  | Collect and compare mutation results by roster | outcome | Deep     | task-4          | B              |
| task-8  | Merge and validate engine coverage reports     | outcome | Standard | task-2          | B              |
| task-9  | Run the native matrix weekly                   | outcome | Deep     | task-5, task-6  | C              |
| task-10 | Run engine mutation weekly and on dispatch     | outcome | Deep     | task-7, task-9  | D              |
| task-11 | Publish the engine coverage artifact           | outcome | Standard | task-8, task-10 | E              |
| task-12 | Rehearse both workflows on the branch          | outcome | Standard | task-1, task-11 | F              |
| task-13 | Align contributor and engine docs              | support | Light    | task-12         | G              |

---

## Provenance

- **Challenged:** yes 2026-12-16
- **Result:** pass
- **Coverage:** 11 items, 0 uncovered, 0 partial, 1 orphan tasks, 0 contradictions; blocking: none; waived: none

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v4.28.0
- **Validated:** 2026-12-16, rows 1-10 all run
- **Plan review:** READY — 0 critical, 0 important, 2 minor, 4 informational, rev 1, run 2
- **Plan review finding (presented):** Minor: nothing yet keeps the existing `mutation-summary` job, the
  `mutation-<index>` upload, and the incremental cache restore out of the engine's call of `validate-mutation.yml`
  (task-10)
- **Plan review finding (presented):** Minor: the stop condition does not say what happens when an unrelated existing
  job fails in the full `validate.yml` dispatch (task-12, Constraints)
- **Plan review finding (presented):** Informational: the Outcome proof is three commands, justified by three separate
  kinds of evidence (Outcome proof)
- **Plan review finding (presented):** Informational: 12 outcome tasks and 1 support task, with roles matching the
  removal test (Task index)
- **Plan review finding (presented):** Informational: dependency versions point at the repository's pins instead of
  naming numbers (Constraints)
- **Plan review finding (presented):** Informational: every finding from run 1 was rechecked and holds (all tasks)
- **Proportionality:** pass — skeleton `task-1`→`task-12`, no support task ahead of it; 12 outcome / 1 support tasks;
  signals fired: none

</details>

---

## Plan challenge

**Challenge record:**

1. `plan.md`: delivery boundaries, missing work, dependency and parallel graph, Outcome proof, verification gaps, and
   proportionality.
2. 2026-12-16, 1 round asked and answered, Q1.
3. Q1, whether execution pushes the feature branch to `muehz/agentics` and dispatches the two workflows without stopping
   to ask: yes, push without force, dispatch both, and fix and re-run on failure (user's answer). No pull request is
   opened and nothing is merged.
4. Remaining questions: none.
5. Concerns weighed and set aside: running Stryker on a Windows host may not work (judged-not-worth-acting beyond the
   Linux container fallback written into task-4); the docs commit lands after the rehearsed head
   (judged-not-worth-acting: it changes no code or workflow).

## Approaches considered

**Architecture:** Each issue becomes a tested script under the existing CI script directory plus thin workflow wiring,
following the pattern #137 established. Native receipts and engine mutation are second rosters through the existing
inventory, collector, comparison, and history code. The solution decisions and rejected shapes are in [spec.md](spec.md)
under Solution and Scope Decisions.

**Tech Stack:** TypeScript on Node 26.12.1 with `node:test`, GitHub Actions, the pinned Stryker toolchain, and Node's
built-in LCOV reporter.

**Existing tools checked:**

- Diff-based selection: GitHub's `paths` filter cannot express "run everything when the diff is unknown", and Validate's
  `ci-areas.ts` treats Markdown-only skill changes as asset-only. A small selector script is needed.
- Test counts: `node:test` has no built-in machine-readable summary that includes skip reasons per file. A custom
  reporter beside the existing `profile-reporter.ts` is the native extension point.
- Receipts, mutation history, and comparison: reused from `ci-platforms.ts`, `mutation-weekly.ts`,
  `mutation-history.ts`, and `mutation-record.ts`. No new store or schema family.
- Coverage: Node's `lcov` reporter produces the reports. Only validation and a two-file merge are new.

## Dependency Graph

```text
task-2, task-3 ── task-5 ──┐
task-2 ────────── task-6 ──┴── task-9 ──┐
task-4 ────────── task-7 ───────────────┴── task-10 ──┐
task-2 ────────── task-8 ─────────────────────────────┴── task-11 ──┐
task-1 ─────────────────────────────────────────────────────────────┴── task-12 ── task-13
```

A failed task blocks every task to its right on the same path.

## Parallel Groups

| Group | Tasks                          | Can run concurrently because...                                                                       |
| ----- | ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| A     | task-1, task-2, task-3, task-4 | No shared files: provider tests, the launcher, a new engine test, mutation config                     |
| B     | task-5, task-6, task-7, task-8 | No shared files: the selector, platform receipts, mutation scripts, coverage scripts and the launcher |
| C     | task-9                         | Edits `ci-workflow.test.ts` after task-5 and calls task-6's CLI                                       |
| D     | task-10                        | Edits `validate.yml` after task-9                                                                     |
| E     | task-11                        | Edits `ci-workflow.test.ts` after task-10                                                             |
| F     | task-12                        | Needs every code and workflow change committed                                                        |
| G     | task-13                        | Support work, after the outcome is proven                                                             |

## Risk Notes

| Risk                                                                                                                                                    | Impact | Mitigation                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A called workflow evaluates `github.workflow` as the caller's name, so its concurrency group can collide with Validate's and cancel or deadlock the run | H      | task-9 gives the native workflow a concurrency group that cannot equal Validate's and asserts it in a contract test                                                         |
| Parameterizing the mutation collector changes the existing record's shape, so the next weekly run loses its baseline                                    | H      | task-7 keeps the existing roster's serialized record byte-for-byte and asserts it against a fixture captured before the change                                              |
| Removing the `paths` filter leaves `Test / Evals` green while running nothing it should                                                                 | H      | task-5 falls through to full on any uncertainty, fails on an empty integration set, and prints the mode and reason                                                          |
| Stryker cannot run the engine's tests in its sandbox within the job limit                                                                               | M      | task-4 runs `evals-digest` locally before any workflow wiring exists; a target that cannot complete is narrowed to fewer files and the change is recorded as a divergence   |
| A change to only the root `.prettierignore` selects no engine tests, although one engine test reads it                                                  | L      | Accepted from the spec review. The weekly native run executes the full suite, so the gap lasts at most a week                                                               |
| Schedule-only branches are first exercised after merge                                                                                                  | M      | task-12 rehearses everything a dispatch can reach, and contract tests assert the schedule conditions. A failure on the first scheduled run is a new issue; revert is one PR |

## Divergences

- **2026-12-16, execute wave 1, task-3 criterion** — the contract proof copies and breaks the `forge` bank instead of
  `challenge`. Reason: packet construction parses the assertion inventory only for scenarios that declare `Artifacts:`,
  which the challenge bank does not, so a broken challenge assertion is caught by `check` and not by packet
  construction. The acceptance criteria are unchanged.
- **2026-12-16, execute wave 2, task-6 criterion** — the verification command also runs `ci-summary.test.ts`,
  `ci-workflow.test.ts`, and `migration.test.ts`. Reason: packet review found that those files pin the existing platform
  messages and the import closure of `ci-platforms.ts`, so the planned two-file command could pass while breaking them.
  File scope is unchanged.
- **2026-12-16, execute wave 2, task-7 file scope** — task-7 also modifies `mutation-delta.ts` and its test, and creates
  `mutation-evals-equivalents.json`; its verification command adds `mutation-delta.test.ts`,
  `mutation-workflow.test.ts`, and `migration.test.ts`. Reason: packet review found that the equivalence ledger and the
  event check for comparable records live in `mutation-delta.ts` and its callers, and that the two other test files pin
  exports and import closures this task touches.
- **2026-12-16, execute wave 2, task-5 file scope** — task-5 also modifies `migration.test.ts`, adding the selector to
  `COLD_ENTRIES`. Reason: that test derives every module a workflow starts before `npm ci` and fails until the new
  classify step is registered.
- **2026-12-16, execute wave 3, task-9 file scope** — task-9 also modifies `.github/workflows/actions.lock` (regenerated
  for this workflow only) and `migration.test.ts`; its verification command adds `migration.test.ts`. Reason: new action
  uses need lock entries, and the inventory job runs `ci-evals-native.ts` without `npm ci`, which the cold-start list
  must register.
- **2026-12-16, execute wave 7, task-13 file scope** — task-13 also modifies `docs/ARCHITECTURE.md` and
  `.github/tools/src/evals/README.md`. Reason: reviews of waves 2 and 3 found that both describe the native workflow as
  manual only or describe the old `test-evals.yml` trigger, which this work changes.
- **2026-12-16, execute wave 6, task-12 file scope** — task-12 also merges `origin/main`, moves this branch's new jobs to
  main's Node 26.13.1 pin, and modifies `quality/testing/offline-probe.ts`. Reason: the user asked for main to be merged
  before the next run, and main reads the koffi pin from the root `package.json`, which the offline probe rejected on
  Windows and would have failed the native rehearsal.
- **2026-12-16, execute wave 6, task-12 file scope (mutation exclusions)** — task-12 also modifies
  `record/yaml-scalar.ts`, comments only. Reason: the first rehearsal showed three mutants that make the module throw
  while loading. Stryker reports them as runtime errors, which the strict report counts as unfinished, so each carries a
  scoped exclusion and the report's strictness is unchanged.
- **2026-12-16, execute wave 6, task-12 scope (user-authorized)** — task-12 also fixes the Validate failures that this
  change set did not cause: the TypeScript and Go mutation jobs that cannot start, the Go test failures on macOS and
  Windows, the Windows hook dispatch job, and the TypeScript test failures on Windows. Reason: the user asked for the
  pull request to carry a fully green Validate run, including failures unrelated to this work. This replaces the plan's
  report-only handling of unrelated failures.
- **2026-12-16, execute wave 6, mutation roster (user-authorized)** — the Go `rest` mutation target is split into
  parallel targets (`flow` sharded by file, `conformance` on its own, the remainder together) and `hosttest` is no longer
  mutated. Reason: `rest` cannot finish within the 360-minute job limit, and `hosttest` holds test helpers. This
  supersedes the constraint that the nine existing mutation targets and their record are unchanged.

## Documentation impact

| Doc                                            | Affected by | Change needed                                                                                       |
| ---------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------- |
| `.github/tools/src/evals/docs/FIXTURES.md`     | task-1      | New page: adding a redacted example, and what a replay proves                                       |
| `.github/tools/src/evals/docs/README.md`       | task-1      | Link the new page                                                                                   |
| `.github/tools/src/evals/docs/ARCHITECTURE.md` | task-13     | Eval CI row: selection modes, weekly native run, mutation roster, coverage denominator              |
| `CONTRIBUTING.md`                              | task-13     | Running engine tests, mutation testing, weekly Summary contents, coverage artifacts, workflow table |

---

## Tasks

### Task 1: Run provider parser fixtures on every OS

**ID:** task-1 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** no
**Covers:** spec.md Success Criteria 4

**Files:**

- Create: `.github/tools/src/evals/provider/fixtures/synthetic-cases/response.json`
- Create: `.github/tools/src/evals/provider/response-synthetic.test.ts`
- Create: `.github/tools/src/evals/docs/FIXTURES.md`
- Modify: `.github/tools/src/evals/provider/response-core.test.ts`
- Modify: `.github/tools/src/evals/provider/response-warning.test.ts`
- Modify: `.github/tools/src/evals/docs/README.md`
- Test: `.github/tools/src/evals/provider/response-synthetic.test.ts`

**Acceptance Criteria:**

- [ ] `response-core.test.ts` and `response-warning.test.ts` contain no platform condition on their recorded-case tests.
- [ ] `git diff main -- .github/tools/src/evals/provider/fixtures/recorded-cases` is empty.
- [ ] The synthetic file holds at least one malformed, one ambiguous, and one unexpected-field case, each replayed
      through `response-core.ts` with an asserted result or error message.
- [ ] `FIXTURES.md` shows how to add a redacted row and states that a replay establishes parser behavior only.
- [ ] Tests pass with zero skips: from `.github/tools`,
      `node --test src/evals/provider/response-core.test.ts src/evals/provider/response-warning.test.ts src/evals/provider/response-synthetic.test.ts`

**Steps:**

<details>
<summary>Steps 1-4: synthetic replay first, unskip, document, verify</summary>

**Step 1: Write the failing test**

Test file: `response-synthetic.test.ts`. Read the synthetic rows and replay each as `response-core.test.ts` replays
recorded rows. Cases: truncated JSON, expect the parser's named transport error; two candidate final messages, expect
the documented precedence winner; a valid document with an extra unknown field, expect the same final bytes as without
it. Assert the row count so an emptied file fails.

**Step 2: Run test to verify it fails**

Run: `node --test src/evals/provider/response-synthetic.test.ts` from `.github/tools`. Expected: FAIL, fixture file
absent.

**Step 3: Write minimal implementation**

Add the fixture rows from observed parser behavior. Delete the two `skip` options. Write `FIXTURES.md` and link it from
the docs README.

**Step 4: Run test to verify it passes**

Run the command from the last acceptance criterion. Expected: PASS, `skipped 0`. Then make one deliberate edit to the
precedence logic in `response-core.ts`, confirm a named case fails, and revert the edit.

</details>

---

### Task 2: Report engine test counts and skip reasons

**ID:** task-2 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** no
**Covers:** spec.md Success Criteria 5 (the summary of passing and skipped tests)

**Files:**

- Create: `.github/tools/src/evals/scripts/summary-reporter.ts`
- Create: `.github/tools/src/evals/scripts/summary-reporter.test.ts`
- Modify: `.github/tools/src/scripts/node-test.ts`
- Modify: `.github/tools/src/scripts/node-test.test.ts`
- Test: `.github/tools/src/evals/scripts/summary-reporter.test.ts`

**Acceptance Criteria:**

- [ ] With `AGENTICS_TEST_SUMMARY=<path>` set, the launcher writes one JSON document covering both test groups:
      executed, passed, failed, skipped, skip reasons with counts, platform, and passed-test and skipped-test counts per
      test file. The Markdown summary lists the files that had skips.
- [ ] With `GITHUB_STEP_SUMMARY` also set, the same counts and reasons are appended to it as Markdown with the runner
      OS.
- [ ] When the first group fails, the document is still written and records the failure.
- [ ] With neither variable set, the launcher's `node --test` arguments are unchanged.
- [ ] Tests pass: from `.github/tools`,
      `node --test src/evals/scripts/summary-reporter.test.ts src/scripts/node-test.test.ts`

**Steps:**

<details>
<summary>Steps 1-4: reporter tests, fail, implement in launcher, pass</summary>

**Step 1: Write the failing test**

Cases: a temporary test file with one pass, one failure, and one skip with a reason yields those counts and that reason;
two groups sum; a failing first group still produces a document; no variable set yields today's flag list; a suite node
is not counted as an executed test.

**Step 2: Run test to verify it fails**

Run the command from the acceptance criteria. Expected: FAIL, reporter module not found.

**Step 3: Write minimal implementation**

A `node:test` reporter beside `profile-reporter.ts`, wired in `extraFlags` the way the profile reporter is, with its own
destination file per group. `main` merges the group files after the last group that ran, including on failure.

**Step 4: Run test to verify it passes**

Run the same command. Expected: PASS.

</details>

---

### Task 3: Prove a broken data contract fails

**ID:** task-3 **Dependencies:** none **Parallel group:** A **Tier:** Standard **Role:** outcome **Packet review:** no
**Covers:** spec.md Success Criteria 3

**Files:**

- Create: `.github/tools/src/evals/bank/contract-proof.test.ts`
- Test: `.github/tools/src/evals/bank/contract-proof.test.ts`

**Acceptance Criteria:**

- [ ] The test imports `testing/agentics.ts`, so integration selection includes it.
- [ ] It copies its inputs to a temporary directory and runs the check CLI and packet construction from the engine under
      test against the copy. The checkout is unmodified afterwards.
- [ ] One broken contract produces an asserted, named failure, and the restored copy passes.
- [ ] It reads nothing under `.github/evals/holdout/`.
- [ ] Tests pass: from `.github/tools`, `node --test src/evals/bank/contract-proof.test.ts`

**Steps:**

<details>
<summary>Steps 1-3: write the proof, verify both directions, clean up</summary>

**Step 1: Write the test against the intact copy**

Follow `bank/subject.test.ts` for checkout resolution and `cli/verbs/check.test.ts` for invoking the check verb. Copy
only one public skill and its bank inputs, by explicit path.

**Step 2: Add the broken case**

In the copy of `.github/evals/skills/challenge.md`, prefix the text of the first assertion item with the unsupported
tier tag `[MUST]`. Assert a non-zero check result whose message contains `malformed assertion tier tag "[MUST]"`, and
that packet construction refuses the same bank. Restore the line and assert both succeed.

**Step 3: Run the test**

Run the command from the acceptance criteria. Expected: PASS with both directions asserted, and `git status --short`
shows only the new test file.

</details>

---

### Task 4: Define the engine mutation roster

**ID:** task-4 **Dependencies:** none **Parallel group:** A **Tier:** Deep **Role:** outcome **Packet review:** no
**Covers:** spec.md Success Criteria 7 (the four targets)

**Files:**

- Modify: `.github/tools/src/scripts/mutation-source.ts`
- Modify: `.github/tools/src/scripts/mutation-config.ts`
- Modify: `.github/tools/src/scripts/mutation-config-values.ts`
- Modify: `.github/tools/src/scripts/mutation-config.test.ts`
- Modify: `.github/tools/src/scripts/mutation-stryker.ts`
- Modify: `.github/tools/src/scripts/mutation-stryker.test.ts`
- Test: `.github/tools/src/scripts/mutation-stryker.test.ts`

**Acceptance Criteria:**

- [ ] The four target ids and their mutated files match the table in spec.md, and each target names its test files
      explicitly.
- [ ] Every existing target's selected source and test files are unchanged, and the evals subtree stays excluded from
      them.
- [ ] A listed source or test file that does not exist fails with its path in the message.
- [ ] `npm run test:mutation -- --area evals-digest` completes locally with at least one killed mutant. If Stryker
      cannot run on the Windows host, run the same command in a Linux container with the pinned Node version.
- [ ] Tests pass: from `.github/tools`,
      `node --test src/scripts/mutation-config.test.ts src/scripts/mutation-config-values.test.ts src/scripts/mutation-stryker.test.ts`

**Steps:**

<details>
<summary>Steps 1-4: roster tests, fail, implement, run one target</summary>

**Step 1: Write the failing test**

Cases: each engine id resolves to its listed sources and tests; an unknown id is rejected; a missing listed file is
rejected; the existing areas resolve to the same files as before the change.

**Step 2: Run test to verify it fails**

Run the command from the acceptance criteria. Expected: FAIL on the engine ids.

**Step 3: Write minimal implementation**

Add the roster as data and let `--area` accept its ids. An engine target bypasses `isExcludedSubtree` only for its own
listed files.

**Step 4: Run test to verify it passes**

Run the unit command, then `npm run test:mutation -- --area evals-digest` from the repository root. Expected: PASS, then
a completed report with a killed count above zero.

</details>

---

### Task 5: Select engine tests from the diff

**ID:** task-5 **Dependencies:** task-2, task-3 **Parallel group:** B **Tier:** Standard **Role:** outcome **Packet
review:** yes — this decides whether the check runs tests at all **Covers:** spec.md Success Criteria 1, 2

**Files:**

- Create: `.github/tools/src/scripts/ci-evals-selection.ts`
- Create: `.github/tools/src/scripts/ci-evals-selection.test.ts`
- Modify: `.github/workflows/test-evals.yml`
- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Test: `.github/tools/src/scripts/ci-evals-selection.test.ts`

**Acceptance Criteria:**

- [ ] Selection follows the spec's mode table row by row, counting both sides of a rename.
- [ ] The integration set is derived from imports, includes `bank/contract-proof.test.ts`, and the run prints the files
      it selected, and an empty set or an unresolvable checkout fails the run.
- [ ] Full mode runs the same four commands as today, with task-2's summary enabled. None mode runs no install step.
- [ ] A contract test asserts that the workflow has no `paths` filter, holds `contents: read` only, references no
      secret, and fetches enough history to compute the diff.
- [ ] Tests pass: from `.github/tools`,
      `node --test src/scripts/ci-evals-selection.test.ts src/scripts/ci-workflow.test.ts`

**Steps:**

<details>
<summary>Steps 1-4: mode table tests, fail, script and workflow, pass</summary>

**Step 1: Write the failing test**

One case per table row: empty diff, git failure, dispatch event, engine path, root lockfile, a CI script path,
skill-only, eval-data-only, plugin manifest, rename out of `skills/`, unrelated docs. Import-derivation cases on a
temporary tree: direct importer, importer through a helper, non-importer, empty result. Update the pinned `paths`
assertions in `ci-workflow.test.ts` to the new contract, with a negative case that re-adds a filter.

**Step 2: Run test to verify it fails**

Run the command from the acceptance criteria. Expected: FAIL, selector module not found.

**Step 3: Write minimal implementation**

The script uses Node built-ins only, because it runs before `npm ci`. The workflow runs it first and gates the install
and verify steps on its mode output.

```pseudocode
paths = diff(event) or return full("diff unavailable")
if paths is empty: return full
if any path matches full rows: return full(path)
if any path matches integration rows: return integration(path)
return none
```

**Step 4: Run test to verify it passes**

Run the same command. Expected: PASS.

</details>

---

### Task 6: Check native engine receipts

**ID:** task-6 **Dependencies:** task-2 **Parallel group:** B **Tier:** Deep **Role:** outcome **Packet review:** yes —
cross-platform seam and shared weekly receipt code **Covers:** spec.md Success Criteria 6, 11 (platform identities)

**Files:**

- Create: `.github/tools/src/scripts/ci-evals-native.ts`
- Create: `.github/tools/src/scripts/ci-evals-native.test.ts`
- Modify: `.github/tools/src/scripts/ci-platforms.ts`
- Modify: `.github/tools/src/scripts/ci-platforms.test.ts`
- Test: `.github/tools/src/scripts/ci-evals-native.test.ts`

**Acceptance Criteria:**

- [ ] The inventory passes on four matching receipts and fails on each condition in the spec's failure list, including a
      duplicate that replaces one Windows shard and a receipt from another attempt. Each failure names the leg and the
      problem.
- [ ] Required native files per OS are a checked-in list with at least one process and one storage file, and an
      all-skipped required file fails as a skipped native capability.
- [ ] The existing platform receipt tests pass without edits to their accepted or rejected inputs.
- [ ] Tests pass: from `.github/tools`,
      `node --test src/scripts/ci-evals-native.test.ts src/scripts/ci-platforms.test.ts`

**Steps:**

<details>
<summary>Steps 1-4: inventory tests, fail, receipt type and checks, pass</summary>

**Step 1: Write the failing test**

Synthetic receipt sets, one per failure in the spec's list, plus the passing set.

**Step 2: Run test to verify it fails**

Run the command from the acceptance criteria. Expected: FAIL, module not found.

**Step 3: Write minimal implementation**

Add the engine receipt type and its validator to `ci-platforms.ts`, and give `checkPlatformInventory` roster and
validator parameters with the current values as defaults. `ci-evals-native.ts` holds the writer (fed by task-2's JSON
document), the required-file list, the engine-only checks, and a CLI for the workflow.

**Step 4: Run test to verify it passes**

Run the same command. Expected: PASS.

</details>

---

### Task 7: Collect and compare mutation results by roster

**ID:** task-7 **Dependencies:** task-4 **Parallel group:** B **Tier:** Deep **Role:** outcome **Packet review:** yes —
a state-binding seam: the published record is the next run's baseline **Covers:** spec.md Success Criteria 8, 11
(mutation targets)

**Files:**

- Modify: `.github/tools/src/scripts/mutation-weekly.ts`
- Modify: `.github/tools/src/scripts/mutation-weekly.test.ts`
- Modify: `.github/tools/src/scripts/mutation-history.ts`
- Modify: `.github/tools/src/scripts/mutation-history.test.ts`
- Modify: `.github/tools/src/scripts/mutation-record.ts`
- Modify: `.github/tools/src/scripts/mutation-record.test.ts`
- Modify: `.github/tools/src/scripts/mutation-report.ts`
- Modify: `.github/tools/src/scripts/mutation-report.test.ts`
- Test: `.github/tools/src/scripts/mutation-report.test.ts`

**Acceptance Criteria:**

- [ ] With no roster argument, the collector, record, history lookup, and report produce what they produce today, and
      the existing record serializes byte-for-byte.
- [ ] With the engine roster, two compatible fixture reports yield new survivors, known survivors, and reviewed
      equivalents separately, and no prior record yields the first-run report.
- [ ] A missing or duplicate target report, unfinished mutants, and a tool failure each fail with a named problem.
      Survivors alone do not fail.
- [ ] History lookup for one roster rejects the other roster's record and artifact name.
- [ ] A rehearsal report is marked as a rehearsal and yields no publishable record.
- [ ] Tests pass: from `.github/tools`,
      `node --test src/scripts/mutation-weekly.test.ts src/scripts/mutation-history.test.ts src/scripts/mutation-record.test.ts src/scripts/mutation-report.test.ts`

**Steps:**

<details>
<summary>Steps 1-4: pin current output, engine tests, parameterize, pass</summary>

**Step 1: Pin the existing behavior**

Before editing any source, add a test that serializes a record for the existing roster from fixture reports and compares
it with its literal current output. Run it. Expected: PASS on unmodified code.

**Step 2: Write the failing engine-roster tests**

One case per acceptance criterion above. Run them. Expected: FAIL.

**Step 3: Write minimal implementation**

Introduce a roster value holding the targets, artifact prefixes, comparison job name, and publish step name. Pass it
through the four modules in place of the module-level `weeklyTargets` and name constants, defaulting to the existing
roster.

**Step 4: Run tests to verify they pass**

Run the command from the acceptance criteria. Expected: PASS, including Step 1's pin unchanged.

</details>

---

### Task 8: Merge and validate engine coverage reports

**ID:** task-8 **Dependencies:** task-2 **Parallel group:** B **Tier:** Standard **Role:** outcome **Packet review:** no
**Covers:** spec.md Success Criteria 10

**Files:**

- Create: `.github/tools/src/scripts/ci-evals-coverage.ts`
- Create: `.github/tools/src/scripts/ci-evals-coverage.test.ts`
- Modify: `.github/tools/src/scripts/node-test.ts`
- Modify: `.github/tools/src/scripts/node-test.test.ts`
- Test: `.github/tools/src/scripts/ci-evals-coverage.test.ts`

**Acceptance Criteria:**

- [ ] With `AGENTICS_TEST_COVERAGE=<directory>` set, each launcher group writes its own LCOV report there. Without it,
      the launcher's arguments are unchanged.
- [ ] Two valid reports merge into one with line hits summed and repository-relative paths.
- [ ] A missing, empty, or malformed report, a file record duplicated within one report, and a path outside the
      repository root each fail with a named problem.
- [ ] The summary names the commit and lists inventory files absent from the report. The inventory is tracked `.ts`
      files under `.github/tools/src/evals/`, excluding `*.test.ts`, `*.fixture.ts`, and any file inside a `testing/`,
      `fixtures/`, or `scripts/` directory at any depth.
- [ ] Tests pass: from `.github/tools`,
      `node --test src/scripts/ci-evals-coverage.test.ts src/scripts/node-test.test.ts`

**Steps:**

<details>
<summary>Steps 1-4: validator tests, fail, implement, pass</summary>

**Step 1: Write the failing test**

Synthetic LCOV text for each valid and invalid case in the acceptance criteria, and a temporary file list for the
inventory with one file per exclusion rule plus one never-loaded file.

**Step 2: Run test to verify it fails**

Run the command from the acceptance criteria. Expected: FAIL, module not found.

**Step 3: Write minimal implementation**

Add the per-group LCOV flags to the launcher beside task-2's summary flags. The script validates each report, merges,
and writes the LCOV file and summary. Check `.github/tools/src/coverage/` for a parser to reuse before writing one.

**Step 4: Run test to verify it passes**

Run the same command. Expected: PASS.

</details>

---

### Task 9: Run the native matrix weekly

**ID:** task-9 **Dependencies:** task-5, task-6 **Parallel group:** C **Tier:** Deep **Role:** outcome **Packet
review:** yes — cross-platform seam and the wiring of the weekly verdict **Covers:** spec.md Success Criteria 5

**Files:**

- Modify: `.github/workflows/test-evals-native.yml`
- Modify: `.github/workflows/validate.yml`
- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Modify: `.github/tools/src/scripts/ci-summary.test.ts`
- Test: `.github/tools/src/scripts/ci-workflow.test.ts`

**Acceptance Criteria:**

- [ ] Contract tests assert: `workflow_call` plus `workflow_dispatch` and no other trigger; the Validate caller runs on
      schedule; the weekly verdict requires the inventory on schedule; artifact prefix `evals-native-` does not match
      the `ci-platform-` download pattern; the concurrency group cannot equal Validate's.
- [ ] Each leg of a full run enables task-2's summary and writes a receipt with task-6's CLI. The inventory job runs
      even when a leg fails.
- [ ] A partial dispatch uploads no receipt and its summary says it is not a weekly result.
- [ ] Tests pass: from `.github/tools`, `node --test src/scripts/ci-workflow.test.ts src/scripts/ci-summary.test.ts`

**Steps:**

<details>
<summary>Steps 1-4: contract tests, fail, wire both workflows, pass</summary>

**Step 1: Write the failing contract tests**

Replace the "must stay workflow_dispatch-only" assertion with the new trigger contract and add one assertion per
acceptance criterion.

**Step 2: Run test to verify it fails**

Run the command from the acceptance criteria. Expected: FAIL on the new assertions.

**Step 3: Write minimal implementation**

Add `workflow_call` with the same inputs and defaults, the receipt step per leg, and the inventory job. Call the
workflow from `validate.yml` on the schedule event and add its result to `weekly-verdict` under its own summary heading.

**Step 4: Run test to verify it passes**

Run the same command. Expected: PASS.

</details>

---

### Task 10: Run engine mutation weekly and on dispatch

**ID:** task-10 **Dependencies:** task-7, task-9 **Parallel group:** D **Tier:** Deep **Role:** outcome **Packet
review:** yes — workflow permissions and publication conditions **Covers:** spec.md Success Criteria 7, 11 (mutation
targets)

**Files:**

- Modify: `.github/workflows/validate-mutation.yml`
- Modify: `.github/workflows/validate.yml`
- Modify: `.github/tools/src/scripts/mutation-workflow.test.ts`
- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Modify: `.github/tools/src/scripts/ci-summary.test.ts`
- Modify: `.github/tools/src/scripts/migration.test.ts`
- Test: `.github/tools/src/scripts/mutation-workflow.test.ts`

**Acceptance Criteria:**

- [ ] `validate-mutation.yml` takes a roster input whose default runs the existing nine targets with unchanged artifact
      names.
- [ ] `validate.yml` calls it for the engine on schedule and on manual dispatch, with a separate comparison job and
      artifact prefix. The existing manual summary's `mutation-*` download cannot match an engine artifact.
- [ ] On manual dispatch, each engine target writes its receipt and uploads it under the engine prefix. Today's receipt
      steps run on schedule only and today's dispatch uploads are named `mutation-<index>`, so the engine roster takes
      neither as is.
- [ ] The engine comparison job runs on manual dispatch as well as on schedule. On dispatch it produces the report
      marked as a rehearsal.
- [ ] Engine targets run without incremental state on both events, so every engine report covers all of its mutants. The
      `fresh` input keeps its current meaning for the existing roster.
- [ ] The existing roster's dispatch path, including its `mutation-<index>` uploads and the `mutation-summary` job, is
      unchanged.
- [ ] The engine record is published only on schedule with complete evidence. A dispatch publishes nothing.
- [ ] `weekly-verdict` requires the engine comparison job on schedule, and an engine failure does not stop the existing
      record from publishing.
- [ ] Tests pass: from `.github/tools`,
      `node --test src/scripts/mutation-workflow.test.ts src/scripts/ci-workflow.test.ts src/scripts/ci-summary.test.ts src/scripts/migration.test.ts`

**Steps:**

<details>
<summary>Steps 1-4: contract tests, fail, wire both workflows, pass</summary>

**Step 1: Write the failing contract tests**

One assertion per acceptance criterion, with negative cases that drop the schedule condition from publication, that
restrict the engine receipt steps or comparison job to schedule, and that remove the engine job from the verdict's
requirements.

**Step 2: Run test to verify it fails**

Run the command from the acceptance criteria. Expected: FAIL on the new assertions.

**Step 3: Write minimal implementation**

Add the roster input and a matrix per roster. Add the second caller job and the engine comparison job modeled on
`weekly-mutation`, with the same minimal permissions.

**Step 4: Run test to verify it passes**

Run the same command. Expected: PASS.

</details>

---

### Task 11: Publish the engine coverage artifact

**ID:** task-11 **Dependencies:** task-8, task-10 **Parallel group:** E **Tier:** Standard **Role:** outcome **Packet
review:** no **Covers:** spec.md Success Criteria 9, 11 (coverage inputs)

**Files:**

- Modify: `.github/workflows/validate-coverage.yml`
- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Test: `.github/tools/src/scripts/ci-workflow.test.ts`

**Acceptance Criteria:**

- [ ] An engine job runs the full engine suite on Ubuntu with coverage on, runs task-8's script, and uploads
      `coverage-report-evals`.
- [ ] The job enables task-2's summary, so its job summary shows Ubuntu test counts and the files that had skips.
- [ ] Its eligibility equals the existing TypeScript coverage job's, so pull requests do not run it.
- [ ] It has no threshold and no code-quality upload, and the existing TypeScript report job's inputs and download
      patterns are unchanged and cannot match its artifacts.
- [ ] Tests pass: from `.github/tools`, `node --test src/scripts/ci-workflow.test.ts`

**Steps:**

<details>
<summary>Steps 1-4: contract tests, fail, add job, pass</summary>

**Step 1: Write the failing contract test**

Assert the job, its eligibility expression, its artifact name, and the absence of a code-quality step.

**Step 2: Run test to verify it fails**

Run the command from the acceptance criteria. Expected: FAIL, job not found.

**Step 3: Write minimal implementation**

Add the job beside the TypeScript coverage jobs, following their checkout, setup, and install steps.

**Step 4: Run test to verify it passes**

Run the same command. Expected: PASS.

</details>

---

### Task 12: Rehearse both workflows on the branch

**ID:** task-12 **Dependencies:** task-1, task-11 **Parallel group:** F **Tier:** Standard **Role:** outcome **Packet
review:** no **Covers:** spec.md Success Criteria 5, 7, 9

**Files:**

- Modify: none expected. A failing run is fixed in the task that owns the failing file.

**Acceptance Criteria:**

- [ ] The full local suites pass: from the repository root, `npm run test:evals`, `npm run test:tools`,
      `npm run test:typecheck`, `npm run format:check`, and `npm run plugin:validate:fast`.
- [ ] After pushing `feat/issues-140-144-followup`, the dispatched `test-evals-native.yml` run is green with four
      receipts and a passing inventory, and its summary shows process and storage tests passing on Windows and macOS.
      Runner: CI.
- [ ] The dispatched `validate.yml` run has four complete engine mutation targets marked as a rehearsal, at least one
      killed mutant in `evals-digest`, no published engine record, and a `coverage-report-evals` artifact naming the
      branch head whose summary lists never-loaded files. Runner: CI.
- [ ] The same run's engine coverage job, which is on Ubuntu, lists neither `response-core.test.ts` nor
      `response-warning.test.ts` among the files that had skips. Runner: CI.
- [ ] Both run URLs and their results are reported for the pull request's `## Verification` section.

**Steps:**

<details>
<summary>Steps 1-4: local suites, push, dispatch both, read results</summary>

**Step 1: Run the local suites**

Run the five commands from the first acceptance criterion. Expected: all pass.

**Step 2: Push the branch**

Review every outgoing commit and message as `AGENTS.md` requires for this public repository, verify the remote is
`muehz/agentics`, and push the feature branch without force.

**Step 3: Dispatch both workflows**

Run the two commands from the Outcome proof. Expected: two queued runs on the branch head.

**Step 4: Read the results**

Check each run's jobs, summary, and artifacts against the acceptance criteria. On a failure, fix it in the owning task's
files, commit, and push. Re-run only the failed jobs with `gh run rerun --failed` when the fix needs no new commit.
Otherwise dispatch the failed workflow again, which repeats all of its jobs.

</details>

---

### Task 13: Align contributor and engine docs

**ID:** task-13 **Dependencies:** task-12 **Parallel group:** G **Tier:** Light **Role:** support **Packet review:** no
**Covers:** none

**Files:**

- Modify: `CONTRIBUTING.md`
- Modify: `.github/tools/src/evals/docs/ARCHITECTURE.md`

**Acceptance Criteria:**

- [ ] `ARCHITECTURE.md` states the three selection modes, the weekly native run, the four mutation targets with why
      other code is excluded and how to extend them, the coverage denominator, and that Windows-only code shows as
      uncovered on Ubuntu.
- [ ] `CONTRIBUTING.md` describes the same behavior where it already covers engine tests, mutation testing, the weekly
      Summary, coverage, and the workflow table.
- [ ] From the repository root, `npm run format:check` passes.

**Steps:**

<details>
<summary>Steps 1-2: update both docs from the merged workflows, check</summary>

**Step 1: Write the doc changes**

Take every statement from the workflows and scripts as tasks 5 to 11 left them. Edit the existing sections and add no
parallel description.

**Step 2: Verify**

Run `npm run format:check` and `npm run plugin:validate:fast` from the repository root. Expected: both pass.

</details>

---

## Acceptance Criteria

- [ ] All eleven Success Criteria in [spec.md](spec.md) are met, with criteria 5, 7, and 9 evidenced by the task-12
      runs.
- [ ] All existing tests continue to pass
- [ ] New behavior is covered by tests

## Constraints

- **Performance:** Each native leg keeps its 90-minute limit and each mutation target its 360-minute limit. No new pull
  request job is added.
- **Compatibility:** The nine existing mutation targets and their record, the 13 platform identities, and the parent
  TypeScript coverage inputs are unchanged.
- **Dependencies:** No new packages. Node, npm, and Stryker stay at the versions the repository pins.
- **Non-goals:** Coverage thresholds, more mutation targets, native runs on pull requests, live provider calls, and
  changes to skills or scenario banks.
- **Verification stop:** task-12's local suites and two green dispatched runs end verification.
- **Optional confidence work:** none
- **User-environment effects:** task-12 pushes `feat/issues-140-144-followup` to the public `muehz/agentics` repository
  and dispatches two workflows. The `validate.yml` dispatch is the full pipeline: all nine existing mutation targets (up
  to 360 minutes each), native Go and TypeScript legs on Windows and macOS, the manual checks, and coverage, plus the
  new engine jobs. A re-dispatch after a fix repeats all of it. If Stryker does not run on Windows, task-4 pulls a Node
  container image into local Docker. Opening or merging the pull request and closing issues are outside this plan. No
  local configuration changes.
