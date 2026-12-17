---
derived-from: [intent.md]
---

# Spec: eval engine CI follow-ups

- **Change:** Skill and eval-data changes run the engine tests that read them, and the engine gets a weekly native run, a weekly mutation run, and a published coverage report.
- **Why now:** The engine was integrated in #139, and issues #131, #133, #134, #135, and #136 are the verification gaps that remain.
- **Out of scope:** Lint and unused-code work (#132 is done), coverage thresholds, evaluation content, and live provider calls.
- **Ask:** One approval of this spec together with its plan (routine tier), asked by `decompose` once the plan is written.
- **Risk:** The weekly jobs are rehearsed by manual dispatch before merge, so behavior that exists only on the schedule event is first exercised after the issues are closed.

## Problem Statement

[intent.md](intent.md) holds the problem, the decisions, and the constraints. In short, the engine under
`.github/tools/src/evals/` has five gaps:

- Tests that read skills and eval data do not run when only those files change (#131).
- Two provider parser test files skip their recorded cases outside Windows, although the cases pass on Linux (#136).
- The native Windows and macOS suite runs only when someone dispatches it (#133).
- No mutation target covers the engine (#134).
- No coverage report covers the engine (#135).

The binding constraints: pull requests stay on Ubuntu, existing hook and tools baselines and coverage totals do not
change, weekly checks extend the machinery from #137, and no check depends on a manually supplied input.

## Solution

**At a glance**

- **Behavior:** `Test / Evals` picks full, integration, or no tests from the diff. Weekly runs add native engine legs
  and engine mutation results. Main, weekly, and manual runs publish engine coverage.
- **Interfaces:** `test-evals-native.yml` becomes callable from `validate.yml`, `validate-mutation.yml` takes a roster
  input, and `npm run test:mutation -- --area` accepts engine target ids.
- **Files and modules:** the five workflows named in the intent, the `ci-*` and `mutation-*` scripts under
  `.github/tools/src/scripts/`, two provider test files, new provider fixtures, and engine docs.
- **Unchanged:** `ci-areas.ts` selection for Validate, the existing platform roster's 13 identities, the nine existing
  mutation targets and their published record, and the `coverage-report-typescript` artifact.
- **Rejected shape:** adding `skills/**` and `.github/evals/**` to the workflow's `paths` filter, which would run the
  full suite on every skill edit and cannot express "run when uncertain".

### Test selection for pull requests and pushes (#131)

`test-evals.yml` loses its `paths` filters and classifies the diff in its own first step, before it installs anything.
A pull request is compared with its base and a push with its `before` commit. Both sides of a rename count.

| Changed paths, first matching row                                                                                                                  | Mode        |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| The diff cannot be computed, is empty, or the event is neither a pull request nor a push                                                             | full        |
| Any path under `.github/tools/src/evals/`, the root `package.json` or `package-lock.json`, `.github/tools/package.json`, or `test-evals.yml` itself  | full        |
| Any path under `.github/tools/src/scripts/`, because the launcher and the selector live there                                                        | full        |
| Any path under `skills/` or `.github/evals/`, or `.claude-plugin/plugin.json`                                                                        | integration |
| Otherwise                                                                                                                                            | none        |

- **full** runs what the workflow runs today.
- **integration** runs every test file under `.github/tools/src/evals/` that imports `testing/agentics.ts`, directly or
  through other files in that directory. The set is derived from the imports at run time, so a new checkout-dependent
  test joins it without a list edit. The run prints the files and fails if the set is empty or no checkout resolves.
- **none** installs nothing, succeeds, and says that no engine input changed.

The mode and the reason appear in the job summary. The job keeps `contents: read` and references no secret.

The broken-contract proof is a test, not a manual step: it copies the needed inputs to a temporary directory, runs the
check CLI and packet construction from the engine under test against that copy, breaks one data contract and asserts a
named failure, then restores it and asserts a pass.

### Provider response fixtures (#136)

The platform skips come off the recorded-case tests in `response-core.test.ts` and `response-warning.test.ts`. They are
the only provider tests that skip a recorded parser fixture by platform: the environment and schema suites already
select a `win32` or `posix` fixture. Tests that need Windows APIs keep their skips. The recorded `win32` files stay
byte-for-byte as they are.

Malformed, ambiguous, and unexpected-field cases go in a new synthetic fixture file, separate from the recorded Go
cases, and replay through the real parser on every platform. A page under `.github/tools/src/evals/docs/` explains how
to turn a redacted example into a row in that file, and states that a replay establishes parser behavior only.

Full-suite runs write executed, passed, failed, and skipped counts, with skip reasons and the runner OS, to the job
summary. The same counts feed the native receipts below.

### Weekly native matrix (#133)

`test-evals-native.yml` gains `workflow_call`, and `validate.yml` calls it on the schedule event. The legs, sharding,
process concurrency, and the 90-minute job limit are the ones it has today. It stays dispatchable, and it gets no
trigger on pull requests or pushes.

A run is **full** when it covers both operating systems with no test filter. Each leg of a full run uploads one receipt,
and a final job checks them against a roster of four identities: `windows-latest` with shard 1, 2, and 3, and `xcode-27`
with no shard. The shard total of 3 belongs to the roster, so a receipt carries a decimal shard as platform receipts do
today.

The engine receipt is its own type in `ci-platforms.ts`: the existing run and identity fields plus the commit, event,
actual OS and architecture, test counts, and skip reasons. The inventory logic for missing, duplicate, unexpected,
wrong-run, wrong-attempt, and failed receipts is shared and takes the roster and the receipt validator as parameters.
The checks that only the engine needs sit on top of it. The existing platform receipt type, its validator, and its
13-identity roster accept and reject exactly what they do today.

Engine receipt artifacts are named with the prefix `evals-native-`. On the schedule event the native legs share a run ID
and attempt with Validate, and `validation-summary` downloads every `ci-platform-<run>-<attempt>-*` artifact, so neither
download pattern may match the other's artifacts. A workflow contract test asserts that.

The inventory fails on each of these:

- a missing, duplicate, unexpected, failed, cancelled, or skipped leg
- a receipt from another run, attempt, or commit
- a leg whose actual OS does not match its identity, or whose architecture on `xcode-27` is not arm64
- a leg that executed zero tests
- a required native test file that did not pass at least one test on its OS

Required native test files are a checked-in list per OS, holding at least one process file and one storage file. A
required file whose tests all skipped is reported as a skipped native capability. Every other skip is an expected
exclusion: it is counted and listed with its reason and does not fail the run.

A partial dispatch (one OS, or a test filter) writes no receipts, runs no inventory check, and says in its summary that
it is not a weekly result. On the schedule event, `Summary / Weekly verdict` also requires the inventory to pass. The
engine result has its own summary section, separate from the hook dispatch evidence.

### Weekly mutation results (#134)

The first roster has four targets, chosen as deterministic logic whose tests launch no provider:

| Target id       | Mutated files under `.github/tools/src/evals/`                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------ |
| `evals-bank`    | `bank/structure.ts`                                                                                          |
| `evals-digest`  | `digest/digest.ts`                                                                                           |
| `evals-record`  | `record/evalrecord.ts`, `record/rewrite.ts`, `record/yaml-bytes.ts`, `record/yaml-scalar.ts`                 |
| `evals-results` | `results/bar.ts`, `results/classification.ts`, `results/decide.ts`, `results/rfc3339.ts`, `results/usage.ts` |

Each target names its test files explicitly and runs with the Stryker version the repository already pins. The evals
subtree stays excluded from every existing target. `bank/subject.ts`, the rest of `results/`, and process, storage, and
provider code are excluded from the first roster. The engine docs state why, and that extending coverage means adding
files to a target and completing one dispatched run.

`validate-mutation.yml` takes a roster input, and `validate.yml` calls it once more for the engine on schedule and on
manual dispatch. The collector, the receipt check, the comparison, and the equivalent-mutant ledger are the existing
ones, parameterized by roster. The engine roster has its own artifact name prefix, its own comparison job, and its own
published record, so neither roster can read the other's reports or become the other's baseline.

| Event    | Previous compatible engine record | Result                                                  | Publishes a record |
| -------- | --------------------------------- | ------------------------------------------------------- | ------------------ |
| schedule | none                              | first-run report                                        | yes                |
| schedule | present                           | new and known survivors, reviewed equivalents separated | yes                |
| dispatch | either                            | the same report, marked as a rehearsal                  | no                 |
| either   | either, with incomplete evidence  | the job fails and names each problem                    | no                 |

Survivors never fail the run. A missing or duplicate target report, unfinished mutants, or a tool failure does. On the
schedule event, `Summary / Weekly verdict` also requires the engine comparison job to succeed. Each target keeps the
existing 360-minute job limit. `npm run test:mutation -- --area evals-digest` reproduces one target locally.

### Engine coverage (#135)

`validate-coverage.yml` gains an engine job with the same eligibility as the existing TypeScript coverage job: matching
pushes to main, the schedule, and manual dispatch. It runs the full engine suite on Ubuntu through the existing test
launcher with LCOV reporting on. The launcher runs two groups, so each group writes its own report. Each report is
validated, then the two are merged by summing line hits.

Validation fails on a missing, empty, or malformed report, a file record duplicated within one report, and a path
outside the repository root. The published artifact is `coverage-report-evals`: the merged LCOV file with
repository-relative paths, and a summary that names the commit.

The summary compares the report with an inventory taken from tracked files: every `.ts` file under
`.github/tools/src/evals/` except test files and the `testing/`, `fixtures/`, and `scripts/` directories. Inventory files
absent from the report are listed as never loaded. The engine docs state what enters the denominator and that
Windows-only code shows as uncovered on Ubuntu. There is no threshold, no code-quality upload, and no input to the parent
TypeScript totals.

## Success Criteria

1. A diff that touches only `skills/**` or only `.github/evals/**` selects integration mode, and the run lists the
   checkout-dependent test files it executed.
2. A diff that touches only unrelated paths selects none, and an uncomputable diff selects full.
3. Breaking the tested data contract in the temporary copy fails with a named assertion, and restoring it passes.
4. On Ubuntu, `response-core.test.ts` and `response-warning.test.ts` report zero skipped tests, and a deliberate parser
   regression fails a named assertion.
5. A full dispatch of `test-evals-native.yml` on the branch is green with four receipts that match the roster, and its
   summary shows process and storage tests passing on Windows and on macOS.
6. The inventory check fails when a duplicate receipt replaces one Windows shard, and when a receipt comes from another
   attempt.
7. A dispatch of `validate.yml` on the branch produces complete reports for all four engine mutation targets, at least
   one killed mutant in `evals-digest`, and no published engine record.
8. Fed two compatible fixture reports, the comparison separates new survivors, known survivors, and reviewed
   equivalents. Fed none, it prints the first-run report.
9. The same dispatch produces a `coverage-report-evals` artifact that names the branch head commit, and its summary
   lists never-loaded files.
10. The coverage validator fails on missing, empty, malformed, duplicate, and wrong-root input.
11. The existing nine mutation targets, the existing 13 platform identities, and the parent TypeScript coverage inputs
    are unchanged.

## Verification

End to end, on the pushed feature branch, a person runs two commands:

```sh
gh workflow run test-evals-native.yml --ref feat/issues-140-144-followup
gh workflow run validate.yml --ref feat/issues-140-144-followup
# Expected: the first run is green with four native legs and a passing inventory.
# The second run shows four complete engine mutation targets marked as a rehearsal
# and uploads coverage-report-evals for the branch head.
```

Seams:

- **CI script tests** under `.github/tools/src/scripts/`, beside the existing `ci-*.test.ts` and `mutation-*.test.ts`:
  mode selection, receipt inventory, mutation roster and comparison, coverage validation. A good test feeds recorded or
  synthetic input to the exported function or CLI and asserts the verdict and message.
- **Workflow contract tests** in `ci-workflow.test.ts` and `mutation-workflow.test.ts`: triggers, job wiring,
  permissions, artifact names, and what the weekly verdict requires. This seam is separate because a correct script that
  no workflow calls would pass the first one.
- **Engine tests** under `.github/tools/src/evals/`: the provider fixture replays and the broken-contract proof, run by
  `npm run test:evals`.

## Scope Decisions

- **Written by:** `spec` v3.19.0
- **Spec review:** 2026-12-16, 2 findings, 0 resolved, 2 presented, run 2
- **Selection lives in `test-evals.yml`.** Validate's `ci-areas.ts` classifies a Markdown-only skill change as
  asset-only and feeds a selection proof that many jobs repeat, so it is left alone.
- **Extend, do not duplicate.** The native inventory is a second roster and receipt type through the shared inventory
  logic in `ci-platforms.ts`, and engine mutation is a second roster through the existing collector, comparison, and
  history lookup. Rejected: widening the existing receipt validator, which the hook and tools roster depends on.
- **Separate engine mutation record.** Rejected: adding the four targets to the existing weekly roster, which would make
  the next run incomparable with the existing baseline and let an engine failure block hook and tools publication.
- **Rehearsal by dispatch.** A manual dispatch runs the same legs and checks as the schedule and never publishes a
  mutation record. This answers the intent's open question about exercising weekly paths before merge.
- **Coverage runs the suite again.** Rejected: instrumenting the `test-evals.yml` run, which would put coverage overhead
  and coverage failures on the pull request check and give no artifact from a pre-merge dispatch.

## Policy Conflicts

n/a: no policy skills declared

## Out of Scope

- New lint or unused-code checks. #132 is closed from the pull request, citing #139.
- Coverage thresholds, and uploading engine coverage to code quality.
- Mutation targets beyond the four in the first roster.
- Native runs on pull requests or pushes, and native manifest validation.
- Live provider calls, model qualification, and changes to scenario banks or skills.
- Removing platform skips from tests other than the two recorded-case files.

## Further Notes

- Spec review finding (presented): the coverage inventory does not say whether the `testing/` and `fixtures/` exclusions
  apply at any depth, or how fixture modules outside those directories count, such as `provider/run.fixture.ts` (Solution,
  Engine coverage)
- Spec review finding (presented): `compare/testdata.test.ts` reads the root `.prettierignore` without importing
  `testing/agentics.ts`, so a change to only that file selects no engine tests (Solution, Test selection)
- The issues cite `.github/tools/evals/` paths. #139 moved the engine to `.github/tools/src/evals/`, and this spec uses
  the current paths.
- #131 asks for proof that the tests run on a fork pull request without provider access. This spec shows it by
  construction: the job references no secret, holds `contents: read`, and a workflow contract test asserts both. It does
  not stage a pull request from an actual fork.
