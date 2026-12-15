---
derived-from: [intent.md]
---

# Spec: CI quality checks for skills, providers and toolchains

- **Change:** Check every PR’s eval data and manifests, run selected analysis, and report weekly results across platforms.
- **Why now:** A passing PR can skip eval rules, and mutation and platform checks need a manual start.
- **Out of scope:** Model calls in CI, external engine changes and changes to hook enforcement.
- **Ask:** Approve this elevated spec separately so Decompose can plan the work.
- **Risk:** Incomplete results can hide regressions, and a fixture can expose private input.

## Problem Statement

[Issue #122](https://github.com/muehz/agentics/issues/122) covers five gaps in the evidence contributors and
maintainers get from Validate. A fork lacks the sibling eval engine. Provider support varies by CLI version.
Static analysis, test strength and native execution need repeatable checks. Maintainers also need a way to
reproduce unexpected hook blocks without sharing the original session. The [approved intent](intent.md)
keeps PRs on Ubuntu and separates reproducible gates from live services and expensive weekly checks.

## Solution

**At a glance**

- **Behavior:** Every PR checks eval data and manifests. Selected analysis blocks regressions. Weekly runs cover all platforms, advisories and mutation testing.
- **Interfaces:** Contributors see required checks in Validate. Maintainers get local checks, weekly comparisons and a fixture helper that verifies replay before output.
- **Files and modules:** Extend Validate, the Skills and Manifests domains, the mutation reporter and the Go guard regression harness.
- **Unchanged:** Manual dispatch remains available. Surviving mutants remain advisory.

### When a result is required

Extend `.github/workflows/validate.yml` and its existing reusable workflows. Use the same event and validated
selection in the workflow and in `.github/tools/src/scripts/ci-areas.ts` and `ci-summary.ts`. Keep the existing
PR metadata, coverage and publication behavior. The following table describes the affected checks.

| Check | PR and main push | Weekly schedule | Manual dispatch |
| --- | --- | --- | --- |
| Skills and manifest checks | Always | Always | Always |
| Go and TypeScript analysis | Follow each suite's selection | Both | Both |
| Go and TypeScript suites | Selected Ubuntu legs | Full dispatch matrix | Full dispatch matrix |
| Windows dispatch and native smoke | Skip | Required | Required |
| Live advisory report | Skip | Required | Skip |
| Mutation | Skip | Full run and comparison | Existing on-demand report |

Only a complete, consistent selection can suppress an analysis job. Use the Go shard selection for Go and
the tools workspace selection for TypeScript. If selection fails or the proof is inconsistent, run both
and preserve the selector error. Register new required job IDs in both the workflow dependencies and summary
contract. Fail on missing, unexpected, failed or wrongly skipped required jobs. Treat cancellation as
incomplete, never success. A workflow that never starts supplies no evidence.

For the weekly run, use the existing full suite matrix, including macOS and Windows tests, all Windows
TypeScript shards and Ubuntu-only race and fuzz. Invoke `validate-manual.yml` for Windows x64 dispatch,
Intel macOS and Windows ARM64 smoke. Preserve the architecture and binary checks in `ci-native-smoke.ts`.
A successful aggregate alone cannot show that every leg ran. Compare expected suite, shard and native target
identities with completed results for that run and attempt. Report missing or duplicate identities by name.
Keep the expected inventory independent of the list of uploaded results. Manual dispatch retains its cache,
concurrency and fresh-run options. Weekly runs use the normal cache and existing default test concurrency.

### Static evaluation on every PR (#106)

The Skills domain under `.github/tools/src/conformance/domains/skills/` owns the always-on local checks.
Run them in Check / Skills even for documentation-only PRs. Keep the optional sibling check in `eval-check.ts`
as supplemental evidence. Its absence can skip only that comparison. A configured but unusable engine retains
its audit error. Report findings once by rule, path and diagnostic, preserving distinct failures. Distinguish
a rejected input from a check that could not run. Neither produces a green gate.

- Follow `evals/README.md` for the strict record shape, unique keys, status and date rules, one record per
  skill and clean skill frontmatter. Reject a malformed supplied digest. Require a current digest only for
  `passing`. Preserve historical dates and well-formed digests for other statuses.
- Reproduce the pinned digest over the complete skill file, recursive references and pinned skill bank. Use
  sorted, length-delimited repository-relative slash paths and content with CRLF normalized to LF. Reject links
  and missing required inputs. Never refresh stamps to make validation pass.
- Match the pinned engine's skill-bank structure and content rules, including the format, matching and
  staleness of tolerated rows. Scope the new bank checks to `evals/skills`. Use synthetic fixtures for tests.
- Separately compare each bank's tolerated rows in the tested PR merge tree with the immutable PR base tree.
  Make both objects available to the Skills job, including on forks. A missing file in a known base means an
  empty set. Compare full five-field rows per path with multiplicity, ignoring order and line endings. Reject
  growth, substitution, moves between banks and added copies, even when counts match overall. Removal passes
  only if the bank itself passes. An unreadable base fails the PR audit. A local check against an explicit
  base uses the same comparison. A snapshot without a base reports that history was not checked.

**Parity evidence.** Keep synthetic valid and invalid cases and their expected results with the Skills tests.
Bind them to `evals/engine-commit.txt`. On pin, vector or mirrored-rule changes, a maintainer runs the same
cases through the exact pinned engine and the mirror, records the pin and comparison in PR verification and
updates expectations only for reviewed differences. Compare verdict, rule and relative path with multiplicity,
and digest bytes for digest vectors. Exclude diagnostic wording and the separate history rule. A mismatch blocks
acceptance. Check / Skills runs the mirror against the recorded expectations offline and rejects mismatched
pins. It cannot attest that a maintainer actually ran the engine. Reviewers require that evidence for changes
to these inputs. Neither path requires model calls, real bank edits or access to holdout cases.

### Manifest evidence (#110)

Keep the repository rules in `.github/tools/src/conformance/domains/manifests/` required for both providers.
Keep the Claude and Antigravity jobs. For Copilot CLI and Codex, record a reviewed version, support status and
evidence in the respective surface guides and show version and status in CI. Before enabling a pin, verify
on Ubuntu that the exact version offers a read-only, noninteractive validation command that accepts a valid
fixture and rejects a malformed one without account credentials. A help listing alone cannot qualify it.

A documented unsupported pin shows “native validation unsupported” alongside the repository result. No native
pass is credited. Where supported, verify the tool by lockfile or checksum and require native success on
the checkout. A missing executable, wrong version, failed verification, unavailable command or invalid manifest
for an enabled pin fails the check. Never downgrade such a failure to unsupported. A pin change requires the
same capability review and updates to the summary and documentation. Install and list results do not qualify.

### Reproducible local and CI analysis (#114)

Run pinned staticcheck and deadcode on the hooks module and pinned lint and unused-export analysis on the
tools workspace. Install Go analysis tools outside the hooks module. Preserve the single Go module with no
external requirements or replacements and the area boundaries in `docs/ARCHITECTURE.md`. Use the same pins,
working roots, entry points, rules and exit policy locally and in CI. Account for legitimate CLI, workflow,
test and dynamically referenced entry points. Report the tool and location of each finding. A tool failure or
unresolved finding fails its selected check, including findings from tools that merely print them.

Resolve confirmed findings before #114 closes. Each false positive needs a narrow, documented reason.
Do not grandfather existing findings. The weekly govulncheck report distinguishes confirmed findings from
an unavailable service or failed check. Both fail weekly validation and identify which result needs attention.
PRs do not depend on live advisory data. Local reruns identify the tool version and advisory data used, so
maintainers can distinguish changed input from a code change.

**Proposed local names (assumed, pending author confirmation).** Use root npm scripts `check:go`, `check:tools`
and `check:advisories` for those three paths, with oxlint and Knip for the tools workspace. Document the exact
pins, local invocation, handling of findings and pin updates in `CONTRIBUTING.md`. Pin selection must demonstrate
compatibility with the repository toolchain before adoption.

### Weekly mutation evidence (#115)

Run the full gremlins and Stryker matrix in `.github/workflows/validate-mutation.yml` on the existing weekly
schedule. Use fresh Stryker execution for the weekly comparison because an incremental result can miss changed
dependencies. Keep manual runs outside weekly history. Extend `.github/tools/src/scripts/mutation-report.ts`
to publish a machine-readable record alongside the human summary.

1. Require exactly one valid report for each expected tool and target, currently five gremlins and four Stryker
   entries. Check the named packages within the aggregate Go target as well as the outer entry. Reject duplicate,
   corrupt or missing results, failed package baselines, failed tools and aborted or truncated runs. Preserve
   separate counts for killed, surviving, timed-out, uncovered, excluded and nonviable mutations. Use the raw
   statuses because the current aggregate error counter combines distinct outcomes. A completed mutant timeout,
   gremlins `NOT VIABLE`, Stryker `CompileError` for an individual mutant and explicit `SKIPPED` or `Ignored`
   exclusions are terminal results. Show them separately from survivors. They allow comparison and baseline
   use when the run is otherwise complete. A failed build of the original code, job timeout, `RuntimeError`,
   `Pending`, missing or unknown status makes the run incomplete even if the tool exits zero. Make configured
   test exclusions visible.
2. Retain run and attempt, source commit, event, branch, report format, tool versions, scope, mutation settings,
   exclusions and the unfiltered survivor counts by identity. Use the existing ledger identity of tool, relative
   file, mutator and trimmed source line. Keep line numbers for display. Identical keys form a count, so a line
   move alone adds nothing and a second occurrence adds one. A report identifies groups, not individual mutants
   within an indistinguishable group.
3. Read only prior completed scheduled results for this workflow in the same repository on the default branch.
   Select the latest earlier comparable complete mutation result by run order, using the latest completed
   attempt for a run. Exclude the current run, manual runs, PR artifacts and incomplete attempts. Require matching
   report format, tool versions, target definitions, mutation settings and exclusions. Routine source changes
   are the subject of comparison. Name the selected run and commit. Scope history access to read-only Actions
   access for the scheduled comparison. A tool cache is never a baseline.
4. Require a readable current `.github/mutation/equivalent.json` for every weekly run, including the first.
   Require a JSON array of records with a recognized tool and string file, mutator, source and reason fields.
   Require a nonblank path, mutator and reason. An explicit empty array is valid. A missing, malformed or
   unreadable ledger makes the current run incomplete. Name the ledger error, withhold equivalence and stale
   claims and follow the incomplete row below. Preserve the existing manual reporter's fallback.
   Apply the current ledger to both sets before comparing counts, so a ledger edit
   alone cannot create a new survivor. Highlight positive count differences and show remaining current survivors
   separately. Report matched equivalents and only assess stale entries on a complete current run. Include
   links or identifiers for the compared runs. Explain genuine versus equivalent triage in `CONTRIBUTING.md`.

| Current evidence | Earlier evidence | Summary and consequence |
| --- | --- | --- |
| Complete | Comparable | Show new and existing survivors, including an explicit zero when justified. Survivors alone never fail CI. |
| Complete | First run, missing, unreadable or incompatible history | Show current counts as unclassified and explain why. No claim of zero new survivors. The complete record can seed the next run. |
| Incomplete | Any | Name affected targets, label observed survivors unclassified, fail the weekly run and withhold baseline eligibility. |

A failure to produce the current record fails the weekly job. A complete mutation result remains comparable
if an unrelated weekly check fails. The weekly summary must wait for the mutation outcome. Preserve the manual
report’s existing independence from the normal validation summary.

### From a false positive to a verified case (#118)

Provide a local maintainer helper for one sanitized `PreToolUse` payload or one relevant `guard.log` entry.
A detection log can lack the complete command. A successful release authorization does not establish a block.
Accept a synthetic replacement command and explicit expectations from the maintainer. Do not infer an entire
command, the blocking guard or intended policy from a matched fragment.

**Proposed interface (assumed, pending author confirmation).** Use `npm run --silent fixture:capture` with one
JSON object on standard input. It contains one of `payload` or `log`, the originating provider, reported guard
and reason category, the supported tool and dialect, an optional synthetic command and explicit expectations
for each current guard. Use the provider names and case fields from
`hooks/go/cmd/hook/guard_regressions_test.go`. On success emit one JSON case on standard output and exit zero.
On rejection or replay failure return nonzero, leave standard output empty and give a fixed, actionable reason
on standard error. Leave the tracked corpus untouched. Document the input, redaction limits, replay and manual
case review in `hooks/README.md` and `CONTRIBUTING.md`.

- Accept Bash with POSIX syntax and PowerShell with PowerShell syntax. Build a fresh case from recognized
  fields and synthetic values. Use a stable synthetic ID and redacted provenance. Never copy opaque metadata,
  environment values, local paths, credentials, free-form reasons or log fragments into output or diagnostics.
  Retain only recognized safe command structure and synthetic operands. If a required detail cannot be represented
  safely, request the missing synthetic detail by kind. Reject ambiguous or unsupported input before output.
- Require one expectation per command, secrets and release guard, with a distinctive safe reason for each denial.
  These describe observed behavior for reproduction. A correct future policy outcome is a separate maintainer
  decision. A log missing context requires synthetic completion. A complete input still has to pass replay.
- Establish the originating provider's actual tool mapping before replay. Normalize the sanitized provider
  payload and derive the initial dialect from its normalized tool. For a log, require a known provider-native
  call shape consistent with its recorded tool and reproduce that mapping with the synthetic input. Reject
  missing, ambiguous or conflicting evidence, including any declared tool or dialect that disagrees. For
  example, Codex `exec_command` maps to Bash and starts in POSIX even when the command launches PowerShell.
  Retain relevant shell selectors as input to the guards. A neutral PowerShell passthrough used by harness
  tests cannot stand in for a native Codex event.
- Run the sanitized candidate in memory through the same normalization, individual and grouped dispatch and
  outcome checks as `TestGuardRegression`. Treat command text only as data. Do not execute it. Match the
  reported denial and reason on the originating provider and require the case to satisfy the harness across
  its supported surfaces. A different denial, a lost trigger, a skipped guard or any mismatch produces no case.
  Return safe guidance for synthetic reconstruction without echoing input, replay output or private paths.

## Success Criteria

1. A valid fork PR passes Check / Skills without an engine checkout, external credentials or model calls.
   Each invalid record, stale passing digest, malformed bank and newly tolerated violation independently fails.
   Removing the corresponding rule makes its negative test fail. A pin change with stale parity data fails.
2. For each provider the summary distinguishes repository checks, documented lack of support and successful
   native validation. An invalid manifest or broken enabled pin fails. Neither install nor list supplies a pass.
3. Local and selected CI analysis agree on controlled clean and failing fixtures. An unselected area skips only
   with validated proof. A failed tool, an unresolved finding or a missing required run cannot yield success.
   Confirmed findings are resolved, exceptions are explained and the Go module has no added dependencies.
4. Weekly analysis shows advisory failures independently of PRs. The weekly platform inventory includes Windows
   dispatch, both native architectures and all expected suite legs. Removing one leg breaks the inventory check.
5. Weekly reports distinguish new, known, equivalent and unclassified survivors according to the table. A missing
   target hidden by a duplicate fails. Survivors alone leave a complete run successful. Manual runs cannot replace
   a weekly baseline. An invalid ledger or unfinished mutant fails weekly validation and prevents baseline
   use. A terminal nonviable mutant alone does neither.
6. A sanitized payload and a synthetically completed detection log each yield a replayable case. A fragment
   alone, a lost trigger, a provider or dialect mismatch, malformed input or a failed replay yields no case. No private
   marker appears in output, diagnostics or files, and no fixture command runs.

## Verification

**End to end.** Follow one change through Validate on a fork PR and the corresponding merged revision through
its weekly run. Record both SHAs, event types, job results and summaries. On the PR, check Ubuntu-only jobs,
offline Skills, provider support labels and selected analysis. On the scheduled revision, reconcile the full
platform inventory, advisory result and mutation record with the comparison table. Replay a synthetic false
positive from that revision through the helper and the Go harness. Retain only sanitized evidence. A manual
run can exercise the jobs but cannot prove the schedule or history selection. If history is absent, retain
the first report and verify the comparison in a later comparable weekly run.

| Seam | Evidence |
| --- | --- |
| Skills CLI and `eval-check.test.ts` | Run synthetic repositories through the Skills domain with and without a sibling. Compare against the pinned engine on the maintainer path. Vary line endings, nested references, missing inputs, statuses, duplicates and bank violations. Exercise two real Git trees for shrink, reorder, substitution, growth and missing base. |
| Manifests domain and `ci-antigravity-native.test.ts` pattern | Test valid and broken manifests, unsupported versions, pin mismatches and failed invocations. Require a real valid/invalid pair for each newly supported CLI pin. |
| Local scripts and CI tools | Compare clean, known-finding, documented exception and tool-failure fixtures. Include entry points referenced only by workflows. Simulate live report success, finding and unavailability without a live dependency in PR tests. Check area boundaries and unchanged module requirements. |
| `ci-workflow.test.ts`, `ci-areas.test.ts`, `ci-summary.test.ts` and `ci-native-smoke.test.ts` | Exercise PR, push, schedule and dispatch. Supply missing selection proof, omitted or duplicated legs, wrong architecture and failed jobs. Verify the executed matrix and final status against independent expectations. |
| `mutation-workflow.test.ts` and `mutation-report.test.ts` | Feed paired reports from both tools and a controlled history listing. Vary order, branch, attempt, settings, multiplicity, line movement, ledger edits, absent history and partial packages. Contrast missing, invalid and empty ledgers. Exercise each terminal status and zero-exit reports with execution errors or pending mutants. Check the human summary, machine record, baseline eligibility and exit result together. |
| Fixture helper and `TestGuardRegression` | Exercise both inputs and dialects with synthetic private markers. Pair a Codex `exec_command` payload with the same text under neutral PowerShell. Only a matching replay of the former can prove that Codex report. Reject a conflicting log tool. Inspect both streams and the scratch tree. Assert an execution sentinel stays absent, the case replays, and a changed denial, missing expectation or unsafe value cannot produce a fixture. |

Update `evals/README.md`, `.github/tools/README.md`, `docs/ARCHITECTURE.md`, `docs/surfaces/copilot-cli.md`
and `docs/surfaces/codex.md` alongside the contributor and hook guides. Verify the documented commands, pin
update procedure, support status, event matrix and failure examples against the observed results.

## Scope Decisions

- **Written by:** `spec` v3.19.0
- **Spec review:** 2026-12-14, 1 finding, 1 resolved, 0 presented, run 2
- The original-block requirement in intent Q6 binds replay to the originating provider's mapping. The
  Codex mapping in `hooks/go/internal/provider/codex.go` and initial dialect in
  `hooks/go/internal/toolcall/execution.go` distinguish native evidence from harness passthrough.
- Review clarified the completeness rule from Q4. Only terminal results and a valid current equivalence
  ledger support classification. The weekly check must inspect individual statuses before aggregation.
- The approved intent fixes the five outcomes, provider fallback, reproducible PR checks, cleanup standard,
  weekly mutation and native coverage, and refusal to write an unfaithful fixture.
- **Challenge record:**
    1. Target `spec.md`, covering parity, mutation history, fixture inputs, scheduled failures and analysis selection.
    2. 2026-12-14, one solution round asked and answered, Q1 to Q5.
    3. The user accepted all five recommendations. Q1 requires pinned synthetic parity evidence and a separate
       base comparison. Q2 selects the latest complete comparable weekly result and counted ledger identities.
       Q3 allows synthetic completion with explicit expectations and requires replay. Q4 fails incomplete weekly
       execution and confirmed advisory findings while preserving advisory survivors. Q5 selects analysis by suite.
    4. No solution questions remain from this round. The user chose the standard independent review only.
    5. Q1 avoids requiring fork access to another checkout. Q2 excludes partial history. Q3 prevents a fragment
       from standing in for a reproducible case. Q4 separates missing history from missing execution.
       Q5 preserves selection without narrowing the always-on checks.

## Policy Conflicts

n/a: no policy skills declared

## Out of Scope

- Running model-backed evaluations in CI, modifying the external eval engine or refreshing evaluation stamps.
- Changing hook enforcement or running commands supplied in fixtures.
- Adding macOS or Windows PR runners or requiring mutation survivors to block a merge.

## User Stories

1. As a fork contributor, I want a precise failing check without private dependencies so I can correct my PR.
    - **Priority:** must ship
    - **Independent test:** Change only a synthetic passing skill's content and observe the stale digest failure.
2. As a maintainer, I want to distinguish a new survivor from missing evidence so I can triage the weekly run.
    - **Priority:** must ship
    - **Independent test:** Compare two complete reports, then withhold one target and verify that the verdict changes.
3. As a hook maintainer, I want a shareable reproducer so I can investigate a false positive without a private log.
    - **Priority:** must ship
    - **Independent test:** Complete a synthetic log fragment, replay it and inspect the emitted case for private markers.

## Further Notes

- On 2026-12-14, local `plugin --help` showed no validator for Copilot CLI 1.0.124 or Codex CLI 0.167.0.
  This is Windows help evidence only. Ubuntu pin qualification remains part of implementation verification.
- Inspection of `evals/engine-commit.txt` and the pinned rule definitions established the distinction between
  snapshot validation and PR history. No engine comparison or model evaluation was run for this draft.
- The current mutation workflow expects nine entries. The existing summary counts folders and cannot alone
  establish target completeness. The current guard harness requires three expectations and supported dialects.
- The proposed local script names, TypeScript tool choices and fixture transport are assumed, pending author confirmation.
  The user declined a separate threat-model review. No additional mitigations were accepted through that route.
