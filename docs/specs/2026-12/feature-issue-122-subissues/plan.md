---
derived-from: [spec.md]
---

# Plan: CI quality checks for skills, providers and toolchains

> **For execution:** Use the Agentics execute skill after plan approval.

**Goal:** Prove that Validate rejects invalid PR data, reports complete weekly evidence, and lets maintainers reproduce a hook block without exposing the input.

**Why now:** A green PR can omit static eval rules and maintainers must start expensive platform and mutation checks by hand.

**Biggest risk:** Missing evidence could look like success, so every required result must survive a negative test that removes it.

**Size:** 6 slices, 34 tasks (33 outcome, 1 support) in 24 parallel groups, with the skeleton path t01 to t33.

**Outcome proof:** Run the following from the root in Bash or PowerShell 7 with the pinned tools. Require exit zero, no failed tests, the real offline gates and replay exercised, the complete weekly result accepted, and each damaged input, missing result and broken selection rejected. This proves the local contract. The live fork and scheduled observations under Verification stop remain required.

`node --test --test-concurrency=1 .github/tools/src/conformance/domains/skills/eval-check.test.ts .github/tools/src/conformance/domains/skills/eval-digest.test.ts .github/tools/src/conformance/domains/skills/eval-bank.test.ts .github/tools/src/conformance/domains/skills/eval-history.test.ts .github/tools/src/conformance/domains/skills/eval-parity.test.ts .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-conformance.test.ts .github/tools/src/scripts/fixture-capture.test.ts .github/tools/src/scripts/ci-provider-native.test.ts .github/tools/src/conformance/domains/manifests/index.test.ts .github/tools/src/scripts/migration.test.ts .github/tools/src/scripts/ci-platforms.test.ts .github/tools/src/scripts/ci-native-smoke.test.ts .github/tools/src/scripts/ci-areas.test.ts .github/tools/src/scripts/ci-summary.test.ts .github/tools/src/scripts/mutation-weekly.test.ts .github/tools/src/scripts/ci-mutation-hooks.test.ts .github/tools/src/scripts/mutation-record.test.ts .github/tools/src/scripts/mutation-report.test.ts .github/tools/src/scripts/mutation-history.test.ts .github/tools/src/scripts/mutation-delta.test.ts .github/tools/src/scripts/mutation-workflow.test.ts .github/tools/src/scripts/analysis-go.test.ts .github/tools/src/scripts/analysis-tools.test.ts .github/tools/src/scripts/advisory-report.test.ts && npm run check:go && npm run check:tools`

**Skeleton path:** t01 + t09 → t02 + t03 + t10 → t04 + t11 → t05 + t06 + t12 → t07 + t13 → t08 + t14 → t15 → t16 → t17 → t18 → t19 + t20 → t21 → t22 → t23 → t24 → t25 + t26 → t27 → t28 → t29 → t30 → t31 → t32 → t33. IDs within the same group are independent. Only t34 follows the path as support.

**Dispatch surface:** Codex in T3 Code on Windows with native agent dispatch.

**Scope:**

- **In scope:** #122 with #106, #110, #114, #115 and both independently demonstrable outcomes of #118.
- **Out of scope:** Model evaluation, engine changes, stamp refresh, policy changes, new PR platforms and survivor-based merge blocking.
- **Non-negotiables:** No private capture material, execution of fixture commands, external credentials on forks, or new dependencies in the hooks module.

## Task index

| ID  | Slice | Task                                                    | Role    | Tier     | Target model  | Effort | Dependencies | Parallel group |
| --- | ----- | ------------------------------------------------------- | ------- | -------- | ------------- | ------ | ------------ | -------------- |
| t01 | S1    | Validate the evaluation record offline                  | outcome | Deep     | gpt-6.3-astra | high   | none         | A              |
| t02 | S1    | Recompute passing skill digests                         | outcome | Deep     | gpt-6.3-astra | high   | t01          | B              |
| t03 | S1    | Check pinned skill bank structure                       | outcome | Deep     | gpt-6.3-astra | high   | t01          | B              |
| t04 | S1    | Apply per-bank exceptions                               | outcome | Deep     | gpt-6.3-astra | high   | t02, t03     | C              |
| t05 | S1    | Compare exception rows against Git trees                | outcome | Deep     | gpt-6.3-astra | high   | t04          | D              |
| t06 | S1    | Keep supplemental engine failures visible               | outcome | Standard | gpt-6.2-sol   | medium | t04          | D              |
| t07 | S1    | Bind synthetic parity evidence to the engine pin        | outcome | Deep     | gpt-6.3-astra | high   | t05, t06     | E              |
| t08 | S1    | Require history and parity on fork PRs                  | outcome | Deep     | gpt-6.3-astra | high   | t07          | F              |
| t09 | S2    | Validate one capture request                            | outcome | Deep     | gpt-6.3-astra | high   | none         | A              |
| t10 | S2    | Preserve the originating provider dialect               | outcome | Deep     | gpt-6.3-astra | high   | t09          | B              |
| t11 | S2    | Construct only safe synthetic cases                     | outcome | Deep     | gpt-6.3-astra | high   | t10          | C              |
| t12 | S2    | Replay before releasing a case                          | outcome | Deep     | gpt-6.3-astra | high   | t11          | D              |
| t13 | S2    | Expose capture through local npm                        | outcome | Deep     | gpt-6.3-astra | high   | t12          | E              |
| t14 | S2    | Prove capture and reconstruction end to end             | outcome | Deep     | gpt-6.3-astra | high   | t13          | F              |
| t15 | S3    | Record provider capabilities separately from validation | outcome | Standard | gpt-6.2-sol   | medium | t08          | G              |
| t16 | S3    | Fail closed on a broken enabled validator               | outcome | Deep     | gpt-6.3-astra | high   | t15          | H              |
| t17 | S3    | Show provider coverage in every Validate run            | outcome | Standard | gpt-6.2-sol   | medium | t16          | I              |
| t18 | S4    | Define the weekly platform inventory                    | outcome | Standard | gpt-6.2-sol   | medium | t14, t17     | J              |
| t19 | S4    | Collect suite results by attempt                        | outcome | Standard | gpt-6.2-sol   | medium | t18          | K              |
| t20 | S4    | Account for dispatch and native smoke                   | outcome | Deep     | gpt-6.3-astra | high   | t18          | K              |
| t21 | S4    | Require the full matrix on the weekly event             | outcome | Deep     | gpt-6.3-astra | high   | t19, t20     | L              |
| t22 | S5    | Validate target and package completeness                | outcome | Deep     | gpt-6.3-astra | high   | t21          | M              |
| t23 | S5    | Separate terminal outcomes from incomplete mutations    | outcome | Standard | gpt-6.2-sol   | medium | t22          | N              |
| t24 | S5    | Persist unfiltered weekly evidence                      | outcome | Deep     | gpt-6.3-astra | high   | t23          | O              |
| t25 | S5    | Select a comparable scheduled baseline                  | outcome | Deep     | gpt-6.3-astra | high   | t24          | P              |
| t26 | S5    | Compare counted survivors under the current ledger      | outcome | Standard | gpt-6.2-sol   | medium | t24          | P              |
| t27 | S5    | Render weekly classifications and failure states        | outcome | Standard | gpt-6.2-sol   | medium | t25, t26     | Q              |
| t28 | S5    | Wire fresh weekly mutation and triage                   | outcome | Deep     | gpt-6.3-astra | high   | t27          | R              |
| t29 | S6    | Qualify pinned Go quality checks                        | outcome | Deep     | gpt-6.3-astra | high   | t28          | S              |
| t30 | S6    | Qualify pinned TypeScript analysis                      | outcome | Standard | gpt-6.2-sol   | medium | t29          | T              |
| t31 | S6    | Distinguish advisory findings from service failure      | outcome | Deep     | gpt-6.3-astra | high   | t30          | U              |
| t32 | S6    | Clear findings before enforcing analysis                | outcome | Deep     | gpt-6.3-astra | high   | t31          | V              |
| t33 | S6    | Enforce selected analysis and the weekly report         | outcome | Deep     | gpt-6.3-astra | high   | t32          | W              |
| t34 | S6    | Verify the complete event contract                      | support | Deep     | gpt-6.3-astra | high   | t33          | X              |

## Provenance

- **Challenged:** yes 2026-12-14
- **Result:** pass
- **Coverage:** 9 items, 0 uncovered, 0 partial, 0 orphan tasks, 0 contradictions; blocking: none; waived: none

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v4.28.0
- **Validated:** 2026-12-14, rows 1-10 all run
- **Plan review:** REVISE — 0 critical, 6 important, 2 minor, 1 informational, rev 1, run 1
- **Review correction:** Important, t01/t06/t08. The registry command could visit holdouts. Confirmed two full-checkout calls at `.github/tools/src/conformance/domains/skills/index.test.ts:1310-1333`. The proof excludes that file and the general runner. The three focused commands positively select synthetic cases and require updated CLI diagnostics. Checked the filters and CLI assertions against the runner.
- **Review correction:** Important, t17/t19/t21/t24/t27/t28. Pre-install sites and reporter imports were missing. Added serial ownership and execution of `.github/tools/src/scripts/migration.test.ts` including exact closure checks. Verified each owner's command and that the graph orders them.
- **Review correction:** Important, t20/t21. Workflow lock updates were missing. These tasks own the native upload and main download respectively. Verified ordered ownership, pinned regeneration and the verifier against `.github/workflows/verify-lockfile.yml` and `CONTRIBUTING.md`.
- **Review correction:** Important, t22/t24/t28. A raw report could survive a failed or stale attempt. Traced receipt identity, post-success requirement, rejection cases and pinned Go provisioning through collection, weekly publication and the independent package inventory.
- **Review correction:** Important, t12. A log may have no original command. Checked the distinct refusal and completed reconstruction cases against the native mapping and original-denial requirement in spec criterion 6.
- **Review correction:** Important, t31. Synthetic status alone was insufficient. Verified explicit real-tool identity, controlled qualification, data revision and scheduled evidence requirements. A fixture-only result cannot clear the check.
- **Review correction:** Minor, t15. Ubuntu now has an explicit isolated qualification command with success, unsupported and inconclusive outcomes. Minor, t14/t32/t34. Controlled negative variants precede the clean run even on an initially green tree.
- **Review correction:** Informational, t32. The proof ends with both real checkout checks. Removing cleanup now leaves a failing command when confirmed findings exist.
- **Artifact validator:** No dedicated plan validator found. Checked Markdown structure, the task and slice graphs, references and commands against the checkout. The docs check passed. These are plan checks, not implementation results.
- **Review scope:** Revision 1, all six increments, shared workflow ownership, completeness and replay.
- **Proportionality:** pass — skeleton `t01`→`t33`, 0 tasks ahead of it (0 support), 32 before its completion (0 support), 33 outcome / 1 support tasks, signals fired: none
- **Sources:** [Spec](spec.md) approved at e2048ff, [intent](intent.md) at 86ef5d8. The 2026-12-15 05:08:26 UTC spec challenge row records Q1–Q5. Both approvals were current at preflight. The flow log records separate challenge, review, approval and verification events.

</details>

## Plan challenge

**Challenge record:**

1. Target `plan.md`, delivery boundaries, test gaps, dependencies, parallelism, proof and proportionality.
2. 2026-12-14, one target selection round asked and answered (Q1), followed by a written-plan check of all six slices. No additional user decision surfaced.
3. The user selected Astra high for Deep work and Sol medium for Standard work with no fallbacks (Q1). The approved spec fixes the proof boundary. File inspection assigns disjoint initial lanes and orders edits to shared jobs.
4. No open direction or delivery decisions. Ubuntu qualification, actual findings and later scheduled observations are execution evidence.
5. The source and repository checks ruled out treating manual dispatch as weekly proof or relying on a successful aggregate. Separate the capture lane from the weekly matrix and serialize shared edits. Keep true diagnostics from both eval producers and prohibit a synthetic provider mismatch.

## Approaches considered

**Architecture:** Extend the existing conformance families, validation workflow and reporters. Use a test-only Go path for replay. Run the same checks locally and in CI and keep scheduled comparisons separate from PR decisions.

**Tech Stack:** Node’s test runner, TypeScript, YAML, npm workspaces, Go tests, Git trees and GitHub Actions.

**Existing tools checked:** Retain the repository’s runners and add only the missing comparisons and input checks.

- The optional child in `.github/tools/src/conformance/domains/skills/eval-check.ts` skips without a clone. Reuse its findings and the checked reader in `.github/tools/src/conformance/domains/skills/files.ts`, adding a local mirror and synthetic expectations because an external process alone cannot judge a fork.
- The existing provider rule registry in `.github/tools/src/conformance/domains/manifests/index.ts` cannot attest to native CLI support. Reuse the verified-tool pattern in `.github/tools/src/scripts/ci-antigravity-native.ts`. Installation is insufficient evidence.
- Existing suite selection and Summary check job-level results. Matrix success alone hides omitted legs. Use Actions artifacts for per-attempt completion records and an independent expected set, following the receipt handling in `.github/tools/src/scripts/ci-coverage.ts`.
- The existing mutation reporter counts folders and loses distinctions among error statuses. Reuse its parsers and equivalence identity, adding a weekly record because Stryker’s incremental cache lacks comparable full-run counts. The push lookup in `.github/tools/src/scripts/ci-last-green.ts` selects successful pushes, so it cannot choose scheduled history directly.
- The Go harness already normalizes and groups guards but expects a checked-in case. A temporary test binary accepts an in-memory candidate. A thin npm adapter keeps test diagnostics separate from the single result. Reuse the project process conventions in `.github/tools/src/plugin/common.ts`.
- Typechecking and vet alone do not detect unused exports or all lint findings. Use the approved pinned tools and thin result adapters. Do not create an additional package manager, service or long-lived store.

**Lookup record:** At e2048ff, the Skills registry already owns frontmatter checks. The pinned engine includes tolerated format and stale checks, while a PR comparison requires two Git trees. Windows CLI help did not establish Ubuntu support. The workflow currently declares nine mutation targets. All 22 current equivalence entries satisfy the proposed weekly shape. The provider and replay basis is `hooks/go/internal/provider/codex.go`, `hooks/go/internal/toolcall/execution.go` and `hooks/go/cmd/hook/guard_regressions_test.go`. Test-only Go files are excluded from the shipped source digest by `hooks/go/internal/hookprovenance/provenance.go`.

**Verification design:** Boundary discipline puts validation at the Git, process, report and stdin edges in t05, t10–t13, t22–t27 and t29–t31. Compare normalized values separately from I/O. Never expose a raw event through the case contract. The changes are too broad for a one-off check. The repeatable evidence is the committed parity suite, capture helper, reporter and workflow tests. Run them twice on identical fixtures and verify stable results and an unchanged tracked tree. The implementation diffs and repeat runs must establish this.

The local proof deliberately omits the full Skills registry and conformance runner tests. Their real-checkout paths can visit holdout banks. Use only the positively selected synthetic CLI cases in t01, t06 and t08. The offline history suite in the proof must exercise the actual CLI on disposable input. Keep existing real-tree coverage with CI.

## Dependency Graph

Two initial lanes can ship independently. S1 → S3 and S2 join at S4, then S4 → S5 → S6. Later edges serialize edits to the workflow, summary, contributor guide and root scripts. Task dependencies in the index are authoritative. Block only descendants of a failed task. Each slice is its review group. Separate worktrees for the two open lanes keep their indexes, scratch and installations independent. No branch creation or remote writes are part of drafting.

## Parallel Groups

| Group | Tasks         | Independence or prerequisite                                             |
| ----- | ------------- | ------------------------------------------------------------------------ |
| A     | t01, t09      | Separate Skills tree and Go test harness                                 |
| B     | t02, t03, t10 | Distinct digest and bank readers plus isolated provider tests            |
| C     | t04, t11      | Bank exceptions and capture reconstruction have separate inputs          |
| D     | t05, t06, t12 | Git histories, engine streams and guard replay use independent fixtures  |
| E     | t07, t13      | Parity vectors and capture CLI own different files and processes         |
| F     | t08, t14      | Skills workflow and capture documentation do not overlap                 |
| G     | t15           | Single owner after t08                                                   |
| H     | t16           | Single owner after t15                                                   |
| I     | t17           | Single owner after t16                                                   |
| J     | t18           | Single owner after t14, t17                                              |
| K     | t19, t20      | Separate suite and native workflow tests in isolated trees               |
| L     | t21           | Single owner after t19, t20                                              |
| M     | t22           | Single owner after t21                                                   |
| N     | t23           | Single owner after t22                                                   |
| O     | t24           | Single owner after t23                                                   |
| P     | t25, t26      | History selection and delta comparison use separate modules and fixtures |
| Q     | t27           | Single owner after t25, t26                                              |
| R     | t28           | Single owner after t27                                                   |
| S     | t29           | Single owner after t28                                                   |
| T     | t30           | Single owner after t29                                                   |
| U     | t31           | Single owner after t30                                                   |
| V     | t32           | Single owner after t31                                                   |
| W     | t33           | Single owner after t32                                                   |
| X     | t34           | Single owner after t33                                                   |

## Risk Notes

| Risk                                                | Impact | Mitigation and recovery                                                                                                                                                    |
| --------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A fork supplies incomplete history                  | H      | Fail the audit and restore the immutable event objects before retrying. Keep a positive and a missing-base control.                                                        |
| A report or cache belongs to another attempt        | H      | Reject mismatched identities, withhold classification and use the next complete eligible scheduled result.                                                                 |
| A helper exposes private input or changes parser    | H      | Abort before output. Discard owned scratch, rebuild from synthetic data and require native mapping plus replay.                                                            |
| A runner or pinned tool becomes unavailable         | H      | Keep required evidence pending. Restore the supported runner or qualify a reviewed replacement. Never silently substitute a version or tool.                               |
| Cleanup changes an entry point or a shipped Go file | H      | Stop the affected work, retain red evidence and scope a corrective change with the owning tests and any required manifest verification. Do not broaden this plan silently. |
| A workflow edit breaks manual or PR behavior        | H      | Exercise all four events, isolate the offending change and restore the last passing behavior before proceeding.                                                            |

## Divergences

- **2026-12-15, execute wave 5, t07 files** — Include the exact `.github/tools/src/conformance/domains/skills/eval-vectors.json` path in `.prettierignore` with its fixture commit. Reason: CONTRIBUTING.md requires fixture exclusions in the same commit. No other task owns this path. Reconciled: 2026-12-15.

- **2026-12-15, execute wave 19, t28 files** — Include `docs/ARCHITECTURE.md` for the event matrix and reporting paths required by the approved specification. At `cfc1281` the guide still limits mutation to manual dispatch. Keep the existing Summary independent from manual mutation. The separate weekly verdict can use workflow conditions directly, so `ci-areas.ts` and `ci-summary.ts` need no edits if the existing job registry stays unchanged. Keep all t28 checks and review obligations. Reconciled: 2026-12-15.

- **2026-12-15, execute wave 18, t27 files** — At `193ef5c`, the reporter used the existing `mutation-weekly.ts` interface from t22 and t23 without editing it again. All 87 required cases passed, including the unchanged intake tests. Reconciled: 2026-12-15.

- **2026-12-15, execute wave 19, t22 files** — Add `.github/tools/src/scripts/testing/mutation-reports.ts` for shared pinned-tool fixtures in the t22, t24, t27 and t28 tests. At `afaccdd`, the tests used abbreviated reports that could not prove the producer checks required by criterion 5. Keep the four production and test owners separate. Reconciled: 2026-12-15.

- **2026-12-15, execute wave 24, t33 files** — Add `.github/tools/src/scripts/ci-scope.test.ts` to t33 edits and run `node --test .github/tools/src/scripts/ci-scope.test.ts` in addition to the planned checks. Its full PR fixture at `5eab480` enumerates all Summary jobs and must expect selected analyses and a skipped weekly report. No change to selection or authority. Reconciled: 2026-12-15.

- **2026-12-15, execute wave 23, t32 files** — The Windows qualification on `5eab480` produced 19 staticcheck diagnostics and two deadcode reports. The Linux check reproduced 17 and two. The planned staticcheck v0.8.1 rejected Go 1.27.4 export data, so v0.8.2 was qualified with x/tools v0.51.0. The t32 Go test owner covers `hooks/go/cmd/hook/posture_test.go`, `hooks/go/internal/checkrun/posture_test.go`, `hooks/go/internal/conformance/reentry_test.go`, `hooks/go/internal/hookbuild/hookbuild_test.go`, `hooks/go/internal/hookbuild/rebuild_test.go`, `hooks/go/internal/settings/settingstest/settingstest_test.go`, `hooks/go/internal/toolcall/toolcall_test.go`. The Go cleanup owner covers `hooks/go/internal/hosttest/binary.go`, `hooks/go/internal/hosttest/binary_test.go`, `hooks/go/internal/shellwords/ps_script.go`, `hooks/go/internal/shellwords/refusal_test.go`, `hooks/go/internal/shellwords/wrapper.go`, `hooks/SHA256SUMS`. Preserve behavior, numeric values, independent identity checks and both deadline and formatting assertions. Reproduce each diagnostic before editing. Verify with `npm run check:go`, `go test -C hooks/go -count=1 ./internal/hosttest ./internal/shellwords ./internal/toolcall ./internal/settings/settingstest ./internal/checkrun` and `go test -C hooks/go -count=1 ./cmd/hook ./internal/conformance ./internal/hookbuild -run "^(TestRunnerPostureTable|TestAuditReentryDeadline|TestVerifyOrder|TestMakefileBuildsTheLauncher|TestBuildArgsMatchMakefile|TestBuildHostMatchesManifest)$"`. Run `make -C hooks/go build-all` then `make -C hooks/go verify` with Go 1.27.4 in isolated storage. Ship only the regenerated manifest. On failure withhold the affected changes, restore the last verified source and corresponding manifest together and recheck before enabling CI. Reconciled: 2026-12-15.

- **2026-12-15, execute wave 23, t32 files** — The t30 checkout produced 19 Oxlint and 104 Knip diagnostics. Treat the original failing analysis as the regression test for each measured finding. Remove only unused declarations or export modifiers after checking callers. Preserve workflow, shell, dynamic, CLI and test consumers. Cover the release workflow’s inline `hasReleaseAttestation` import with an offline test in its owning package. Keep existing behavior and assertions intact. Use no blanket exceptions. The scripts owner may edit `.github/tools/src/scripts/backlog-grooming-client.ts`, `.github/tools/src/scripts/backlog-grooming-model.ts`, `.github/tools/src/scripts/backlog-grooming-render.ts`, `.github/tools/src/scripts/backlog-grooming-rules.ts`, `.github/tools/src/scripts/backlog-grooming-select.ts`, `.github/tools/src/scripts/backlog-grooming.test.ts`, `.github/tools/src/scripts/backlog-grooming.ts`, `.github/tools/src/scripts/ci-areas.ts`, `.github/tools/src/scripts/ci-last-green.ts`, `.github/tools/src/scripts/ci-scope.ts`, `.github/tools/src/scripts/cloud-setup-steps.ts`, `.github/tools/src/scripts/cloud-setup.test.ts`, `.github/tools/src/scripts/mutation-config.test.ts`, `.github/tools/src/scripts/mutation-delta.ts`, `.github/tools/src/scripts/mutation-gremlins.ts`, `.github/tools/src/scripts/mutation-record.ts`, `.github/tools/src/scripts/mutation-report.ts`, `.github/tools/src/scripts/pr-version-fields.test.ts`, `.github/tools/src/scripts/release-notes.ts`. Verify with `node --test --test-concurrency=2 .github/tools/src/scripts/backlog-grooming.test.ts .github/tools/src/scripts/ci-areas.test.ts .github/tools/src/scripts/ci-scope.test.ts .github/tools/src/scripts/ci-last-green.test.ts .github/tools/src/scripts/cloud-setup.test.ts .github/tools/src/scripts/mutation-config.test.ts .github/tools/src/scripts/mutation-delta.test.ts .github/tools/src/scripts/mutation-gremlins.test.ts .github/tools/src/scripts/mutation-record.test.ts .github/tools/src/scripts/mutation-report.test.ts .github/tools/src/scripts/pr-version-fields.test.ts .github/tools/src/scripts/release-notes.test.ts`. The core owner may edit `.github/tools/src/boundaries/areas.ts`, `.github/tools/src/boundaries/imports.ts`, `.github/tools/src/entrypoint/interpreters.ts`, `.github/tools/src/entrypoint/stage.test.ts`, `.github/tools/src/plugin/args.ts`, `.github/tools/src/plugin/marketplace.ts`, `.github/tools/src/plugin/stage.ts`, `.github/tools/src/plugin/validate.ts`. Verify with `node --test --test-concurrency=2 .github/tools/src/boundaries/imports.test.ts .github/tools/src/entrypoint/stage.test.ts .github/tools/src/plugin/args.test.ts .github/tools/src/plugin/marketplace.test.ts .github/tools/src/plugin/validate.test.ts`. The release owner may edit `.github/tools/src/release/commands/context.ts`, `.github/tools/src/release/github.ts`, `.github/tools/src/release/identity.ts`, `.github/tools/src/release/testing/action-run.ts`, `.github/tools/src/release/testing/action.ts`, `.github/tools/src/release/testing/notes-adapter.ts`, `.github/tools/src/release/testing/release-fake.ts`, `.github/tools/src/release/testing/stage-fixture.ts`, `.github/tools/src/release/testing/workflow.ts`, `.github/tools/src/release/version.ts`, `.github/tools/src/release/commands/stage.test.ts`. Verify with `node --test --test-concurrency=2 .github/tools/src/release/identity.test.ts .github/tools/src/release/version.test.ts .github/tools/src/release/commands/stage.test.ts .github/tools/src/release/workflow.test.ts .github/tools/src/release/testing/workflow.test.ts .github/tools/src/release/action.test.ts`. The conformance owner may edit `.github/tools/src/conformance/domains/docs/ladder.ts`, `.github/tools/src/conformance/domains/docs/model-ids.ts`, `.github/tools/src/conformance/domains/docs/roster.ts`, `.github/tools/src/conformance/domains/manifests/copilot.ts`, `.github/tools/src/conformance/domains/repo/walk.ts`, `.github/tools/src/conformance/domains/skills/eval-bank.ts`, `.github/tools/src/conformance/domains/skills/eval-check.ts`, `.github/tools/src/conformance/domains/skills/file-size.ts`, `.github/tools/src/conformance/domains/skills/files.ts`, `.github/tools/src/conformance/domains/skills/frontmatter-std.ts`, `.github/tools/src/conformance/domains/skills/frontmatter.ts`, `.github/tools/src/conformance/domains/skills/inbound-anchor.ts`, `.github/tools/src/conformance/domains/skills/independence.ts`, `.github/tools/src/conformance/domains/skills/index.test.ts`, `.github/tools/src/conformance/domains/skills/lean-cadence.ts`, `.github/tools/src/conformance/domains/skills/orchestration.ts`, `.github/tools/src/conformance/domains/skills/record-keeping.ts`, `.github/tools/src/conformance/domains/skills/shared-contracts.ts`, `.github/tools/src/conformance/domains/skills/shell-data.ts`, `.github/tools/src/conformance/domains/skills/spec-pass.ts`, `.github/tools/src/conformance/domains/skills/triage.test.ts`, `.github/tools/src/conformance/domains/skills/waive-operands.ts`, `.github/tools/src/conformance/domains/tools/exec.ts`, `.github/tools/src/conformance/pinned-text.ts`, `.github/tools/src/conformance/registry.ts`, `.github/tools/src/conformance/run.ts`, `.github/tools/src/conformance/testing/docs-repo.ts`, `.github/tools/src/conformance/testing/manifests-repo.ts`, `.github/tools/src/conformance/testing/repo-repo.ts`, `.github/tools/src/conformance/testing/skills-repo.test.ts`, `.github/tools/src/conformance/testing/skills-seeds.ts`. Verify with `node --test --test-concurrency=2 .github/tools/src/conformance/domains/docs/ladder.test.ts .github/tools/src/conformance/domains/docs/model-ids.test.ts .github/tools/src/conformance/domains/docs/roster.test.ts .github/tools/src/conformance/domains/manifests/index.test.ts .github/tools/src/conformance/domains/tools/exec.test.ts .github/tools/src/conformance/domains/skills/eval-bank.test.ts .github/tools/src/conformance/domains/skills/eval-check.test.ts .github/tools/src/conformance/domains/skills/triage.test.ts .github/tools/src/conformance/domains/skills/shared-contracts.test.ts .github/tools/src/conformance/testing/skills-repo.test.ts`. For conformance additionally run `node --test --test-name-pattern="^offline eval contract " .github/tools/src/conformance/domains/skills/eval-check.test.ts .github/tools/src/conformance/domains/skills/index.test.ts .github/tools/src/conformance/run.test.ts` and `node --test --test-name-pattern="^the inline family names|^a clean clone reports nothing" .github/tools/src/conformance/domains/skills/frontmatter.test.ts` on fixtures only. Run `npm run test:typecheck`, `npm run test:boundaries` and `npm run check:tools` on the combined changes. Withhold any failed cohort, restore its last verified files together, and rerun the original diagnostic and focused checks before enforcement. Reconciled: 2026-12-15.

- **2026-12-15, execute wave 23, t32 files** — Running the same inputs without the repository .gitignore exposed four additional findings. The pattern `coverage` at `.gitignore:23` hides a tracked source directory from both analyzers. The analysis owner may modify `.github/tools/src/scripts/analysis-tools.ts` to disable version-control exclusions within the existing tools source scope, with a failing ignored-directory fixture for each analyzer in `.github/tools/src/scripts/analysis-tools.test.ts`. The coverage owner may remove three unused type exports and a redundant escape in `.github/tools/src/coverage/cobertura.ts`, `.github/tools/src/coverage/lcov.ts`, `.github/tools/src/coverage/goprofile.test.ts`. Preserve the fixture bytes. Run `node --test .github/tools/src/coverage/cobertura.test.ts .github/tools/src/coverage/lcov.test.ts .github/tools/src/coverage/goprofile.test.ts`, `node --test .github/tools/src/scripts/analysis-tools.test.ts`, type checking, area checks and `npm run check:tools`. Compare diagnostics with and without the checkout ignore file. On mismatch withhold enforcement and restore the affected cohort to its last verified state before retrying. Reconciled: 2026-12-15.

- **2026-12-15, execute wave 24, t33 files** — The existing `.github/tools/src/scripts/ci-summary.ts` already validates and renders every job through `JOB_ORDER`, `SUMMARY_JOBS` and `expectedJobResult`. The new registry entries in `ci-areas.ts` therefore cover the new jobs without editing the consumer or changing its CLI. Verify through the unchanged Summary process with all four event inputs. Reconciled: 2026-12-15.

- **2026-12-15, execute wave 23, t32 files** — At `5c90ccc` the tests for missing entry points and hidden findings confirmed that `.oxlintrc.json` and `knip.json` from `718832b` already matched the approved rules and exact callers. Neither config needed another edit. The two source coverage flags belong to the analysis launcher. All 28 focused controls and both checkout checks passed. Reconciled: 2026-12-15.

- **2026-12-15, execute wave 26, t08 files** — The upstream eval migration moved `evals/README.md` to `.github/evals/README.md`. The latter is the same offline guidance and owns the CLI parity instructions for the in-repository engine. The user approved the gate corrections after integration. Use the trusted engine from this checkout for the synthetic parity comparison on every Skills run. Preserve the separate history check and the frozen banks. Reconciled: 2026-12-15.

## Documentation impact

| Doc                            | Affected by             | Change needed                                                      |
| ------------------------------ | ----------------------- | ------------------------------------------------------------------ |
| `evals/README.md`              | t08                     | Standalone behavior, base selection and engine parity              |
| `.github/tools/README.md`      | t08                     | Local mirror, optional sibling and audit failures                  |
| `docs/ARCHITECTURE.md`         | t08, t17, t21, t33      | Gate ownership, event matrix, platform evidence, provider pins     |
| `docs/surfaces/copilot-cli.md` | t17                     | Qualified version, evidence and rotation                           |
| `docs/surfaces/codex.md`       | t17                     | Qualified version, evidence and rotation                           |
| `hooks/README.md`              | t14                     | Capture inputs, refusal and privacy limits                         |
| `CONTRIBUTING.md`              | t14, t21, t28, t32, t33 | Capture, matrix, survivor triage, tool pins and local reproduction |

## S1

**Title:** Offline eval gates

**Outcome:** A fork can reject stale or malformed eval data without credentials. Prove parity separately against the pinned engine.

**Scope:** [Spec](spec.md#success-criteria), Criterion 1 and story 1. Own Skills and immutable PR history, not the external engine.

**Dependencies:** none

**Lane:** yes

**Issue:** [#106](https://github.com/muehz/agentics/issues/106)

### Task 1: Validate the evaluation record offline

**ID:** t01

**Dependencies:** none

**Parallel group:** A

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — untrusted PR data

**Covers:** spec.md Success Criteria 1, spec.md User Stories 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/conformance/domains/skills/eval-record.ts`
- Modify: `.github/tools/src/conformance/domains/skills/eval-check.ts`
- Modify: `.github/tools/src/conformance/domains/skills/eval-check.test.ts`
- Modify: `.github/tools/src/conformance/testing/skills-repo.ts`
- Modify: `.github/tools/src/conformance/domains/skills/index.test.ts`
- Modify: `.github/tools/src/conformance/run.test.ts`
- Test: `.github/tools/src/conformance/domains/skills/eval-check.test.ts`
- Test: `.github/tools/src/conformance/domains/skills/index.test.ts`
- Test: `.github/tools/src/conformance/run.test.ts`

**Acceptance Criteria:**

- [ ] A valid never-evaluated skill passes offline. Invalid inputs fail individually with the expected rule and path even when the external comparison skips.
- [ ] `node --test --test-name-pattern="^offline eval contract " .github/tools/src/conformance/domains/skills/eval-check.test.ts .github/tools/src/conformance/domains/skills/index.test.ts .github/tools/src/conformance/run.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Validate the evaluation record offline</summary>

**Step 1: Write the failing test**

In `.github/tools/src/conformance/domains/skills/eval-check.test.ts` and `.github/tools/src/conformance/domains/skills/index.test.ts` and `.github/tools/src/conformance/run.test.ts`: Prefix each new synthetic test name with `offline eval contract ` in every named test file. With no sibling, feed an unknown key, duplicate entry, impossible date, bad digest and unmatched skill in separate synthetic checkouts. Each must produce the specific record finding.

**Step 2: Confirm the gap**

Run `node --test --test-name-pattern="^offline eval contract " .github/tools/src/conformance/domains/skills/eval-check.test.ts .github/tools/src/conformance/domains/skills/index.test.ts .github/tools/src/conformance/run.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Invoke a strict record reader from the existing eval-check family before any optional subprocess. Compare the complete skill set, allowed settings, dates, statuses and digest shape. Reuse the existing clean-frontmatter rule. Distinguish I/O errors from rejected records. Include settings, model review date, required record keys and status-specific checks in the synthetic corpus. Supply a valid synthetic record for shared fixtures at first integration. Preserve dedicated missing-record controls and the subprocess-only seam. Exercise the synthetic CLI with the options environment in run.test.ts. Keep runEvalsCheck as the subprocess-only function, with the offline work at the family boundary. Follow `.github/tools/src/conformance/domains/skills/frontmatter.ts:451-550`.

**Step 4: Verify the result**

Run `node --test --test-name-pattern="^offline eval contract " .github/tools/src/conformance/domains/skills/eval-check.test.ts .github/tools/src/conformance/domains/skills/index.test.ts .github/tools/src/conformance/run.test.ts` again. Expect exit zero and the stated acceptance result. Require at least one matching executed case per named file. Use only disposable synthetic trees. Do not run the full real-checkout Skills suite locally.

</details>

### Task 2: Recompute passing skill digests

**ID:** t02

**Dependencies:** t01

**Parallel group:** B

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — filesystem and digest boundary

**Covers:** spec.md Success Criteria 1, spec.md User Stories 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/conformance/domains/skills/eval-digest.ts`
- Create: `.github/tools/src/conformance/domains/skills/eval-digest.test.ts`
- Modify: `.github/tools/src/conformance/domains/skills/eval-check.ts`
- Test: `.github/tools/src/conformance/domains/skills/eval-digest.test.ts`

**Acceptance Criteria:**

- [ ] LF and CRLF yield the same known digest. A missing or stale passing digest fails. A valid historical digest on not-run or needs-revision survives unchanged.
- [ ] `node --test .github/tools/src/conformance/domains/skills/eval-digest.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Recompute passing skill digests</summary>

**Step 1: Write the failing test**

In `.github/tools/src/conformance/domains/skills/eval-digest.test.ts`: In a synthetic passing skill change a nested reference, rename it, change only bank text and delete a required input. Each invalidates the recorded digest.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/conformance/domains/skills/eval-digest.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Hash all stated inputs using the pinned engine framing, sorted slash paths and LF normalization. Use checked tree reads, reject links and require a matching digest for passing only. Preserve historical values for other statuses. Follow `evals/README.md:1295-1322`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/conformance/domains/skills/eval-digest.test.ts` again. Expect exit zero and the stated acceptance result.

</details>

### Task 3: Check pinned skill bank structure

**ID:** t03

**Dependencies:** t01

**Parallel group:** B

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — bank input boundary

**Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/conformance/domains/skills/eval-bank.ts`
- Create: `.github/tools/src/conformance/domains/skills/eval-bank.test.ts`
- Test: `.github/tools/src/conformance/domains/skills/eval-bank.test.ts`

**Acceptance Criteria:**

- [ ] The valid control and each malformed case match the reference result. Only the intended skill bank directory is visited.
- [ ] `node --test .github/tools/src/conformance/domains/skills/eval-bank.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Check pinned skill bank structure</summary>

**Step 1: Write the failing test**

In `.github/tools/src/conformance/domains/skills/eval-bank.test.ts`: Derive one negative case for each structural and content rule from the pinned reference using synthetic heading, scenario and assertion changes. A valid control must have no violations.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/conformance/domains/skills/eval-bank.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Parse only the skill bank input contract. Return structured violations with rule, category, scenario, digest and detail. Reuse the checked reader and distinguish missing input from an empty valid result. Keep fixture completeness under its existing owner. Follow `.github/tools/src/conformance/domains/skills/bank-fixture-completeness.ts:12-18`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/conformance/domains/skills/eval-bank.test.ts` again. Expect exit zero and the stated acceptance result.

</details>

### Task 4: Apply per-bank exceptions

**ID:** t04

**Dependencies:** t02, t03

**Parallel group:** C

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — exception list integrity

**Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/conformance/domains/skills/eval-tolerated.ts`
- Modify: `.github/tools/src/conformance/domains/skills/eval-bank.test.ts`
- Modify: `.github/tools/src/conformance/domains/skills/eval-check.ts`
- Test: `.github/tools/src/conformance/domains/skills/eval-bank.test.ts`

**Acceptance Criteria:**

- [ ] Only exact applicable exceptions suppress findings. Missing exceptions leave violations visible. Invalid and stale rows have distinct failures.
- [ ] `node --test .github/tools/src/conformance/domains/skills/eval-bank.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Apply per-bank exceptions</summary>

**Step 1: Write the failing test**

In `.github/tools/src/conformance/domains/skills/eval-bank.test.ts`: Pair one exception with an exact violation, then change one field, remove the violation, alter the header and supply a malformed row.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/conformance/domains/skills/eval-bank.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Read the five-column companion TSV per skill. Match the pin’s format, rule names, exact match and stale-entry behavior. Connect bank findings to the same offline check as the record and digest. Follow `.github/tools/src/conformance/domains/skills/eval-check.ts:455-496`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/conformance/domains/skills/eval-bank.test.ts` again. Expect exit zero and the stated acceptance result.

</details>

### Task 5: Compare exception rows against Git trees

**ID:** t05

**Dependencies:** t04

**Parallel group:** D

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — immutable base and fork history

**Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/conformance/domains/skills/eval-history.ts`
- Create: `.github/tools/src/conformance/domains/skills/eval-history.test.ts`
- Test: `.github/tools/src/conformance/domains/skills/eval-history.test.ts`

**Acceptance Criteria:**

- [ ] Every added occurrence is identified, a pure reduction passes and unavailable history with an explicit base is an audit error.
- [ ] `node --test .github/tools/src/conformance/domains/skills/eval-history.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Compare exception rows against Git trees</summary>

**Step 1: Write the failing test**

In `.github/tools/src/conformance/domains/skills/eval-history.test.ts`: Build two disposable Git trees. Exercise reordered rows, equal-size substitution, an added duplicate, a moved row, a new path and a missing base object.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/conformance/domains/skills/eval-history.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Compare full row multiplicities per path in the supplied base and tested trees. Read objects by verified IDs, ignore line endings and order, allow subtraction and treat a missing file in a readable base as empty. Keep the snapshot check separate. Follow `.github/tools/src/scripts/ci-scope.ts:1-40`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/conformance/domains/skills/eval-history.test.ts` again. Expect exit zero and the stated acceptance result.

</details>

### Task 6: Keep supplemental engine failures visible

**ID:** t06

**Dependencies:** t04

**Parallel group:** D

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — subprocess evidence

**Covers:** spec.md Success Criteria 1

**Target model:** gpt-6.2-sol

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/conformance/domains/skills/eval-check.ts`
- Modify: `.github/tools/src/conformance/domains/skills/eval-check.test.ts`
- Modify: `.github/tools/src/conformance/domains/skills/index.test.ts`
- Modify: `.github/tools/src/conformance/testing/skills-repo.ts`
- Modify: `.github/tools/src/conformance/domains/skills/index.ts`
- Modify: `.github/tools/src/conformance/run.test.ts`
- Test: `.github/tools/src/conformance/domains/skills/eval-check.test.ts`
- Test: `.github/tools/src/conformance/domains/skills/index.test.ts`
- Test: `.github/tools/src/conformance/run.test.ts`

**Acceptance Criteria:**

- [ ] The same violation appears once across engines. Distinct diagnostics remain. The configured failure is an audit error and cannot erase prior offline failures.
- [ ] `node --test --test-name-pattern="^offline eval contract " .github/tools/src/conformance/domains/skills/eval-check.test.ts .github/tools/src/conformance/domains/skills/index.test.ts .github/tools/src/conformance/run.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Keep supplemental engine failures visible</summary>

**Step 1: Write the failing test**

In `.github/tools/src/conformance/domains/skills/eval-check.test.ts` and `.github/tools/src/conformance/domains/skills/index.test.ts` and `.github/tools/src/conformance/run.test.ts`: Prefix each new synthetic test name with `offline eval contract ` in every named test file. Run the synthetic family with absent, broken, duplicate-reporting and distinct-reporting engines. Supply a missing explicitly configured root.

**Step 2: Confirm the gap**

Run `node --test --test-name-pattern="^offline eval contract " .github/tools/src/conformance/domains/skills/eval-check.test.ts .github/tools/src/conformance/domains/skills/index.test.ts .github/tools/src/conformance/run.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Keep the default missing sibling optional, reject an unusable explicit configuration and retain offline failures if comparison fails. Merge identical rule/path/diagnostic results once across producers. Update synthetic repository seeds to supply valid records without masking individual breakers. Return the partial audit through the domain result if required instead of throwing away the last family’s findings. Update CLI and command expectations in run.test.ts, index.test.ts and eval-check.test.ts. An absent implicit sibling may skip. An explicit nonexistent root is an audit failure. Keep the two real-checkout cases for CI and add synthetic equivalents, including the no-engine case without any explicit missing override. Follow `.github/tools/src/conformance/domains/skills/index.ts:180-211`.

**Step 4: Verify the result**

Run `node --test --test-name-pattern="^offline eval contract " .github/tools/src/conformance/domains/skills/eval-check.test.ts .github/tools/src/conformance/domains/skills/index.test.ts .github/tools/src/conformance/run.test.ts` again. Expect exit zero and the stated acceptance result. Require at least one matching executed case per named file. Use only disposable synthetic trees. Do not run the full real-checkout Skills suite locally.

</details>

### Task 7: Bind synthetic parity evidence to the engine pin

**ID:** t07

**Dependencies:** t05, t06

**Parallel group:** E

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — external comparison provenance

**Covers:** spec.md Success Criteria 1, spec.md User Stories 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/conformance/domains/skills/eval-parity.test.ts`
- Create: `.github/tools/src/conformance/domains/skills/eval-vectors.json`
- Test: `.github/tools/src/conformance/domains/skills/eval-parity.test.ts`

**Acceptance Criteria:**

- [ ] Normal tests need no engine. In maintainer mode both real implementations agree on all vectors and any absent or wrong pin errors out.
- [ ] `node --test .github/tools/src/conformance/domains/skills/eval-parity.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Bind synthetic parity evidence to the engine pin</summary>

**Step 1: Write the failing test**

In `.github/tools/src/conformance/domains/skills/eval-parity.test.ts`: Change the vector pin, one expected digest, and the multiplicity of a rule/path pair. Each must break the offline test.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/conformance/domains/skills/eval-parity.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Store synthetic inputs and expectations for all mirrored families. Add an explicit maintainer-only comparison mode to the same test using the exact clean pinned clone on synthetic repositories. Check verdicts, rule/path counts and digest bytes, excluding wording and history. Never regenerate expectations during ordinary tests. Teach the offline test to fail when pin or digest evidence is absent. Before implementation require a real mismatched result from the synthetic control, not a missing import. Follow `evals/README.md:46-58`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/conformance/domains/skills/eval-parity.test.ts` again. Expect exit zero and the stated acceptance result. Maintainer with the pinned sibling and its dependencies installed uses `node --test --test-name-pattern="pinned engine parity" .github/tools/src/conformance/domains/skills/eval-parity.test.ts` with `AGX_EVALS_ROOT` set and comparison explicitly enabled by `AGX_COMPARE_EVALS=1`. Require a non-skipped match and retain the pin and comparison in PR verification.

</details>

### Task 8: Require history and parity on fork PRs

**ID:** t08

**Dependencies:** t07

**Parallel group:** F

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — fork event and checkout boundary

**Covers:** spec.md Success Criteria 1, spec.md User Stories 1

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/workflows/validate.yml`
- Modify: `.github/tools/src/conformance/domains/skills/eval-check.ts`
- Modify: `.github/tools/src/conformance/domains/skills/eval-history.test.ts`
- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Modify: `.github/tools/src/scripts/ci-conformance.test.ts`
- Modify: `evals/README.md`
- Modify: `.github/tools/README.md`
- Modify: `docs/ARCHITECTURE.md`
- Modify: `.github/actions/conformance/action.yml`
- Modify: `.github/tools/src/scripts/ci-conformance.ts`
- Modify: `.github/tools/src/conformance/domains/skills/index.test.ts`
- Modify: `.github/tools/src/conformance/run.test.ts`
- Test: `.github/tools/src/conformance/domains/skills/eval-history.test.ts`
- Test: `.github/tools/src/scripts/ci-workflow.test.ts`
- Test: `.github/tools/src/scripts/ci-conformance.test.ts`
- Test: `.github/tools/src/conformance/domains/skills/index.test.ts`
- Test: `.github/tools/src/conformance/run.test.ts`

**Acceptance Criteria:**

- [ ] Every PR exercises the offline checks without a sibling or external credentials. A local snapshot warns about history only, and a matching base with an invalid remaining bank still fails.
- [ ] `node --test --test-name-pattern="^offline eval contract " .github/tools/src/conformance/domains/skills/eval-history.test.ts .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-conformance.test.ts .github/tools/src/conformance/domains/skills/index.test.ts .github/tools/src/conformance/run.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Require history and parity on fork PRs</summary>

**Step 1: Write the failing test**

In `.github/tools/src/conformance/domains/skills/eval-history.test.ts` and `.github/tools/src/scripts/ci-workflow.test.ts` and `.github/tools/src/scripts/ci-conformance.test.ts` and `.github/tools/src/conformance/domains/skills/index.test.ts` and `.github/tools/src/conformance/run.test.ts`: Prefix each new synthetic test name with `offline eval contract ` in every named test file. Check a fork event, an asset-only PR, missing event base and a local checkout with no comparison base. Remove the Skills parity step to verify the workflow test fails.

**Step 2: Confirm the gap**

Run `node --test --test-name-pattern="^offline eval contract " .github/tools/src/conformance/domains/skills/eval-history.test.ts .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-conformance.test.ts .github/tools/src/conformance/domains/skills/index.test.ts .github/tools/src/conformance/run.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Give Check / Skills the immutable base and merge objects and bind their IDs to the tested checkout. Pass both to the history reader, fail on missing or inconsistent PR identity and run offline vectors every PR. Document local explicit-base invocation, no-base reporting and maintainer evidence on pin, vector or mirror changes. Use AGX_EVAL_BASE for the local explicit comparison and resolve HEAD as the local tested tree. PR event identity takes precedence and must agree with the checked-out merge SHA. Ensure the conformance action and its launcher carry this input all the way to the Skills process. Check no-base diagnostics on a local snapshot and no history warning for a verified PR comparison in the synthetic CLI. Update the two CI-only checkout assertions for this diagnostic and distinguish absent defaults from invalid explicit overrides. Include the synthetic CLI in eval-history.test.ts. Follow `.github/workflows/validate.yml:409-448`.

**Step 4: Verify the result**

Run `node --test --test-name-pattern="^offline eval contract " .github/tools/src/conformance/domains/skills/eval-history.test.ts .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-conformance.test.ts .github/tools/src/conformance/domains/skills/index.test.ts .github/tools/src/conformance/run.test.ts` again. Expect exit zero and the stated acceptance result. Require at least one matching executed case per named file. Use only disposable synthetic trees. Do not run the full real-checkout Skills suite locally.

</details>

## S2

**Title:** Safe fixture capture

**Outcome:** Maintainers can replay a sanitized block and emit one verified case without changing a hook or corpus.

**Scope:** [Spec](spec.md#success-criteria), Criterion 6 and story 3. Own the local helper. S4 owns hosted platform coverage.

**Dependencies:** none

**Lane:** yes

**Issue:** [#118](https://github.com/muehz/agentics/issues/118)

### Task 9: Validate one capture request

**ID:** t09

**Dependencies:** none

**Parallel group:** A

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — private request data

**Covers:** spec.md Success Criteria 6, spec.md User Stories 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/go/cmd/hook/guard_capture_test.go`
- Test: `hooks/go/cmd/hook/guard_capture_test.go`

**Acceptance Criteria:**

- [ ] Both valid request types parse. A fragment alone or missing expectation is rejected with guidance that contains no input value.
- [ ] `go test -C hooks/go -count=1 ./cmd/hook -run "^Test(GuardRegression|GuardPrecision|Capture)"` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Validate one capture request</summary>

**Step 1: Write the failing test**

In `hooks/go/cmd/hook/guard_capture_test.go`: Try empty, multiple and mixed payload/log requests, an authorization-only record, unsupported inputs and a log without enough command context.

**Step 2: Confirm the gap**

Run `go test -C hooks/go -count=1 ./cmd/hook -run "^Test(GuardRegression|GuardPrecision|Capture)"`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Define the input reader in the test package. Accept one sanitized source, originating provider, reported guard and category, tool/dialect, optional synthetic command and three explicit expectations. Require distinctive safe denial evidence and refuse malformed or ambiguous input with fixed diagnostics. Follow `hooks/go/cmd/hook/guard_regressions_test.go:17-58`.

**Step 4: Verify the result**

Run `go test -C hooks/go -count=1 ./cmd/hook -run "^Test(GuardRegression|GuardPrecision|Capture)"` again. Expect exit zero and the stated acceptance result.

</details>

### Task 10: Preserve the originating provider dialect

**ID:** t10

**Dependencies:** t09

**Parallel group:** B

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — provider normalization

**Covers:** spec.md Success Criteria 6

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/cmd/hook/guard_capture_test.go`
- Test: `hooks/go/cmd/hook/guard_capture_test.go`

**Acceptance Criteria:**

- [ ] Codex starts in Bash/POSIX even for a PowerShell launch. Passthrough alone, unknown mappings and mismatched logs are rejected. Native PowerShell evidence still works on a supporting surface.
- [ ] `go test -C hooks/go -count=1 ./cmd/hook -run "^Test(GuardRegression|GuardPrecision|Capture)"` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Preserve the originating provider dialect</summary>

**Step 1: Write the failing test**

In `hooks/go/cmd/hook/guard_capture_test.go`: Pair a real-shaped Codex exec_command request and a neutral PowerShell passthrough with identical synthetic text. Conflict a log tool with its provider.

**Step 2: Confirm the gap**

Run `go test -C hooks/go -count=1 ./cmd/hook -run "^Test(GuardRegression|GuardPrecision|Capture)"`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Use production normalization and the initial parser mapping. Require a known native shape for logs and agreement between evidence, provider, declared tool and dialect. Preserve relevant shell selectors without allowing them to override the initial tool. Follow `hooks/go/cmd/hook/guard_regressions_test.go:152-206`.

**Step 4: Verify the result**

Run `go test -C hooks/go -count=1 ./cmd/hook -run "^Test(GuardRegression|GuardPrecision|Capture)"` again. Expect exit zero and the stated acceptance result.

</details>

### Task 11: Construct only safe synthetic cases

**ID:** t11

**Dependencies:** t10

**Parallel group:** C

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — redaction before output

**Covers:** spec.md Success Criteria 6, spec.md User Stories 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/cmd/hook/guard_capture_test.go`
- Test: `hooks/go/cmd/hook/guard_capture_test.go`

**Acceptance Criteria:**

- [ ] Equivalent synthetic input yields the same candidate. No marker, original prose, private metadata or environment value survives in any field or diagnostic.
- [ ] `go test -C hooks/go -count=1 ./cmd/hook -run "^Test(GuardRegression|GuardPrecision|Capture)"` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Construct only safe synthetic cases</summary>

**Step 1: Write the failing test**

In `hooks/go/cmd/hook/guard_capture_test.go`: Place synthetic unique markers in paths, environment, nested metadata, command operands, matches, suggested fixes and free-text reasons. Include an unrepresentable operand.

**Step 2: Confirm the gap**

Run `go test -C hooks/go -count=1 ./cmd/hook -run "^Test(GuardRegression|GuardPrecision|Capture)"`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Construct a fresh case from recognized structure and safe synthetic replacements. Use stable synthetic identity, redacted origin, known capability and reason categories. Refuse values that cannot be safely represented and name only the missing type of synthetic detail. Follow `hooks/go/cmd/hook/guard_regressions_test.go:17-43`.

**Step 4: Verify the result**

Run `go test -C hooks/go -count=1 ./cmd/hook -run "^Test(GuardRegression|GuardPrecision|Capture)"` again. Expect exit zero and the stated acceptance result.

</details>

### Task 12: Replay before releasing a case

**ID:** t12

**Dependencies:** t11

**Parallel group:** D

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — cross-provider guard dispatch

**Covers:** spec.md Success Criteria 6, spec.md User Stories 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/cmd/hook/guard_capture_test.go`
- Modify: `hooks/go/cmd/hook/guard_regressions_test.go`
- Test: `hooks/go/cmd/hook/guard_capture_test.go`

**Acceptance Criteria:**

- [ ] A valid case satisfies the original guard and the complete harness. Any mismatch yields no releasable frame. The sentinel is absent and the original regression suite passes.
- [ ] `go test -C hooks/go -count=1 ./cmd/hook -run "^Test(GuardRegression|GuardPrecision|Capture)"` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Replay before releasing a case</summary>

**Step 1: Write the failing test**

In `hooks/go/cmd/hook/guard_capture_test.go`: Exercise a matched denial, changed reason, lost trigger, skipped guard and grouped-only disagreement. Include an inert execution sentinel. Contrast a rejected fragment with its accepted synthetic completion. Do not require an unavailable original log command.

**Step 2: Confirm the gap**

Run `go test -C hooks/go -count=1 ./cmd/hook -run "^Test(GuardRegression|GuardPrecision|Capture)"`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Share the existing individual and grouped test assertions with an isolated candidate run. For a payload, require the reported block on its sanitized native input. For a fragment, reject it alone and require the reported block on the reconstructed provider-native input after synthetic completion and replay the synthetic case across supported surfaces. Keep commands as data. Suppress test output on failure and emit a single framed success only after all assertions. Follow `hooks/go/cmd/hook/guard_regressions_test.go:366-454`.

**Step 4: Verify the result**

Run `go test -C hooks/go -count=1 ./cmd/hook -run "^Test(GuardRegression|GuardPrecision|Capture)"` again. Expect exit zero and the stated acceptance result.

</details>

### Task 13: Expose capture through local npm

**ID:** t13

**Dependencies:** t12

**Parallel group:** E

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — cross-platform process and output boundary

**Covers:** spec.md Success Criteria 6, spec.md User Stories 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/fixture-capture.ts`
- Create: `.github/tools/src/scripts/fixture-capture.test.ts`
- Modify: `package.json`
- Modify: `hooks/go/cmd/hook/guard_capture_test.go`
- Test: `.github/tools/src/scripts/fixture-capture.test.ts`

**Acceptance Criteria:**

- [ ] Success writes exactly one replayed JSON case and exits zero. Failures write no stdout and a fixed reason on stderr with nonzero exit. No command runs, input leaks or corpus changes.
- [ ] `node --test .github/tools/src/scripts/fixture-capture.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Expose capture through local npm</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/fixture-capture.test.ts`: Drive the npm entry with one synthetic request on stdin. Force a child failure, malformed frame, additional output, a lost trigger and rejection containing canary text.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/fixture-capture.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Build a temporary test binary with go test -c for the hooks package. Launch only the dedicated capture test with stdin and an explicit opt-in. Separate the verified result from test chatter, require clean child exit and clean up owned scratch. Keep ordinary Go test runs noninteractive. Follow `hooks/go/cmd/hook/guard_regressions_test.go:366-425`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/fixture-capture.test.ts` again. Expect exit zero and the stated acceptance result. CI exercises `npm run --silent fixture:capture` through the test with stdin on Ubuntu, macOS and Windows. Require an empty scratch directory after each run.

</details>

### Task 14: Prove capture and reconstruction end to end

**ID:** t14

**Dependencies:** t13

**Parallel group:** F

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — fixture privacy and reproducibility

**Covers:** spec.md Success Criteria 6, spec.md User Stories 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/scripts/fixture-capture.test.ts`
- Modify: `hooks/README.md`
- Modify: `CONTRIBUTING.md`
- Test: `.github/tools/src/scripts/fixture-capture.test.ts`

**Acceptance Criteria:**

- [ ] Both documented valid paths reproduce the expected denial and yield reusable cases. Unsupported contexts and changed expectations leave no output artifact or marker.
- [ ] `node --test .github/tools/src/scripts/fixture-capture.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Prove capture and reconstruction end to end</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/fixture-capture.test.ts`: Feed the same synthetic case once as a sanitized payload and once as a log plus missing synthetic command. Repeat each with a private marker and mismatched expectation. First disable the originating-provider check in a disposable copy. Require the conflicting-input assertion to fail, then discard that copy and confirm the real entry passes.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/fixture-capture.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Exercise the real helper, check each emitted case against the harness contract, inspect both streams, tracked corpus and scratch files, and document manual review, input and refusal examples for both dialects. Keep new samples entirely synthetic. Follow `hooks/README.md:2132-2150`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/fixture-capture.test.ts` again. Expect exit zero and the stated acceptance result.

</details>

## S3

**Title:** Provider validation evidence

**Outcome:** Reviewers see qualified validation or an explicit unsupported version for each provider.

**Scope:** [Spec](spec.md#success-criteria), Criterion 2. Extend the shared conformance workflow after S1. Preserve independent repository checks.

**Dependencies:** S1

**Issue:** [#110](https://github.com/muehz/agentics/issues/110)

### Task 15: Record provider capabilities separately from validation

**ID:** t15

**Dependencies:** t08

**Parallel group:** G

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — provider version identity

**Covers:** spec.md Success Criteria 2

**Target model:** gpt-6.2-sol

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/ci-provider-native.ts`
- Create: `.github/tools/src/scripts/ci-provider-native.test.ts`
- Test: `.github/tools/src/scripts/ci-provider-native.test.ts`

**Acceptance Criteria:**

- [ ] Output distinguishes unsupported from qualified support and names the exact version. No inference from install, list, or Windows help yields a pass.
- [ ] `node --test .github/tools/src/scripts/ci-provider-native.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Record provider capabilities separately from validation</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/ci-provider-native.test.ts`: Treat a version with only install/list or help evidence as unsupported. Reject missing, conflicting or unreviewed capability metadata.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/ci-provider-native.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Give Copilot CLI and Codex separate reviewed version and capability records. Pair each version with evidence from the exact Ubuntu pin, including a valid/invalid fixture pair before enabling a validator. Keep existing manifest rules authoritative when unsupported. Start from Copilot CLI 1.0.124 and Codex CLI 0.167.0 as candidates. Record the exact binaries and verification source in each guide once t17 integrates them. Follow `.github/tools/src/scripts/ci-antigravity-native.ts:1-11`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-provider-native.test.ts` again. Expect exit zero and the stated acceptance result. Ubuntu qualification runner (CI, before enabling any pin): `node .github/tools/src/scripts/ci-provider-native.ts qualify` in a disposable home with no provider login and verified candidate binaries on PATH. The t15 entry enumerates both pinned versions, records command discovery and checks the actual valid and malformed control outcomes where available. Exit zero only for a documented unsupported pin or a verified positive/negative pair. A missing package or inconclusive probe exits nonzero. Wire the reviewed result into t17.

</details>

### Task 16: Fail closed on a broken enabled validator

**ID:** t16

**Dependencies:** t15

**Parallel group:** H

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — tool provenance and process result

**Covers:** spec.md Success Criteria 2

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/scripts/ci-provider-native.ts`
- Modify: `.github/tools/src/scripts/ci-provider-native.test.ts`
- Modify: `.github/tools/src/conformance/domains/manifests/index.test.ts`
- Test: `.github/tools/src/scripts/ci-provider-native.test.ts`
- Test: `.github/tools/src/conformance/domains/manifests/index.test.ts`

**Acceptance Criteria:**

- [ ] A broken enabled pin cannot fall back to unsupported. Valid and malformed repository controls behave correctly regardless of native status.
- [ ] `node --test .github/tools/src/scripts/ci-provider-native.test.ts .github/tools/src/conformance/domains/manifests/index.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Fail closed on a broken enabled validator</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/ci-provider-native.test.ts` and `.github/tools/src/conformance/domains/manifests/index.test.ts`: Test missing, unverifiable and wrong-version tools, an unavailable enabled command, rejection and valid input. Break each repository manifest independently under unsupported mode.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/ci-provider-native.test.ts .github/tools/src/conformance/domains/manifests/index.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Verify enabled pins through lockfile or checksum before noninteractive invocation with read-only repository access and no account credentials. Keep unsupported explicit and fatal errors distinct from missing capability. Verify repository validation independently. Follow `.github/tools/src/conformance/domains/manifests/index.ts:1-40`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-provider-native.test.ts .github/tools/src/conformance/domains/manifests/index.test.ts` again. Expect exit zero and the stated acceptance result.

</details>

### Task 17: Show provider coverage in every Validate run

**ID:** t17

**Dependencies:** t16

**Parallel group:** I

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — read-only provider jobs

**Covers:** spec.md Success Criteria 2

**Target model:** gpt-6.2-sol

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/workflows/validate.yml`
- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Modify: `.github/tools/src/scripts/ci-provider-native.ts`
- Modify: `docs/ARCHITECTURE.md`
- Modify: `docs/surfaces/copilot-cli.md`
- Modify: `docs/surfaces/codex.md`
- Modify: `.github/tools/src/scripts/migration.test.ts`
- Test: `.github/tools/src/scripts/ci-workflow.test.ts`
- Test: `.github/tools/src/scripts/ci-provider-native.test.ts`
- Test: `.github/tools/src/scripts/migration.test.ts`

**Acceptance Criteria:**

- [ ] All event paths report both native states separately from repository status. An invalid manifest or broken enabled pin fails the required conformance result.
- [ ] `node --test .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-provider-native.test.ts .github/tools/src/scripts/migration.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Show provider coverage in every Validate run</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/ci-workflow.test.ts` and `.github/tools/src/scripts/ci-provider-native.test.ts` and `.github/tools/src/scripts/migration.test.ts`: Remove each provider invocation from the manifest leg or convert a failed native result into success. Check fork and docs-only runs.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-provider-native.test.ts .github/tools/src/scripts/migration.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Run the capability reporting and enabled checks alongside Check / Manifests with explicit job-summary output for both versions even when a check fails. Preserve Claude and Antigravity, repository errors and read-only permissions. Document pin rotation and evidence in all three guides. Check the cold-start inventory in migration.test.ts against this change. Register each new pre-install workflow step and its exact invocation site, preserve the built-ins-only closure and keep the negative control for unregistered sites. Follow `.github/workflows/validate.yml:336-448`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-provider-native.test.ts .github/tools/src/scripts/migration.test.ts` again. Expect exit zero and the stated acceptance result.

</details>

## S4

**Title:** Weekly platform coverage

**Outcome:** A scheduled run identifies any missing native test, shard, dispatch or smoke result.

**Scope:** [Spec](spec.md#success-criteria), Criterion 4, platform clause. Use the S3 workflow and S2 contributor guide as the edit base.

**Dependencies:** S2, S3

**Issue:** [#118](https://github.com/muehz/agentics/issues/118)

### Task 18: Define the weekly platform inventory

**ID:** t18

**Dependencies:** t14, t17

**Parallel group:** J

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — cross-platform result identity

**Covers:** spec.md Success Criteria 4

**Target model:** gpt-6.2-sol

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/ci-platforms.ts`
- Create: `.github/tools/src/scripts/ci-platforms.test.ts`
- Test: `.github/tools/src/scripts/ci-platforms.test.ts`

**Acceptance Criteria:**

- [ ] Exactly the expected identities for this run and attempt pass. Missing, wrong, unexpected, failed or duplicate identities are named, with no inference from counts.
- [ ] `node --test .github/tools/src/scripts/ci-platforms.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Define the weekly platform inventory</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/ci-platforms.test.ts`: Supply only successful aggregate jobs but omit one Windows shard, duplicate another, or include a prior attempt. All three inventories must fail.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/ci-platforms.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Enumerate expected identities independently from receipts using the approved event matrix. Include Ubuntu tests, race and fuzz, macOS and Windows Go tests, TypeScript on Ubuntu and macOS and Windows shards 1–3, Windows x64 dispatch and both native smoke targets. Group weekly suite evidence as five Go, five TypeScript and three dispatch/smoke identities at this revision. Follow `.github/workflows/validate.yml:469-486`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-platforms.test.ts` again. Expect exit zero and the stated acceptance result.

</details>

### Task 19: Collect suite results by attempt

**ID:** t19

**Dependencies:** t18

**Parallel group:** K

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — cross-platform completion evidence

**Covers:** spec.md Success Criteria 4

**Target model:** gpt-6.2-sol

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/workflows/validate.yml`
- Modify: `.github/tools/src/scripts/ci-platforms.ts`
- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Modify: `.github/tools/src/scripts/migration.test.ts`
- Test: `.github/tools/src/scripts/ci-workflow.test.ts`
- Test: `.github/tools/src/scripts/ci-platforms.test.ts`
- Test: `.github/tools/src/scripts/migration.test.ts`

**Acceptance Criteria:**

- [ ] Records account for every scheduled suite leg. Unsuccessful legs cannot satisfy the inventory. Existing Ubuntu selection and manual knobs are unchanged.
- [ ] `node --test .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-platforms.test.ts .github/tools/src/scripts/migration.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Collect suite results by attempt</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/ci-workflow.test.ts` and `.github/tools/src/scripts/ci-platforms.test.ts` and `.github/tools/src/scripts/migration.test.ts`: Drop a successful test result, change a shard ID or reuse another attempt. Verify the workflow cannot mint success for a skipped, cancelled or failing test.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-platforms.test.ts .github/tools/src/scripts/migration.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Attach per-leg completion records to the existing suite steps on the weekly event. Include run, attempt, suite, check, workspace, shard, OS and actual conclusion. Use unique artifact identities and keep coverage profiles distinct. Check the cold-start inventory in migration.test.ts against this change. Register each new pre-install workflow step and its exact invocation site, preserve the built-ins-only closure and keep the negative control for unregistered sites. Keep new pre-install platform entry points in the suite workflow only in this group. The separate native workflow belongs to t20. Follow `.github/workflows/validate.yml:573-659`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-platforms.test.ts .github/tools/src/scripts/migration.test.ts` again. Expect exit zero and the stated acceptance result.

</details>

### Task 20: Account for dispatch and native smoke

**ID:** t20

**Dependencies:** t18

**Parallel group:** K

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — hardware and OS verification

**Covers:** spec.md Success Criteria 4

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/workflows/validate-manual.yml`
- Modify: `.github/tools/src/scripts/ci-native-smoke.test.ts`
- Modify: `.github/workflows/actions.lock`
- Test: `.github/tools/src/scripts/ci-native-smoke.test.ts`

**Acceptance Criteria:**

- [ ] Each identity requires actual successful checks on its intended architecture. A failed check cannot create a success record and manual invocation still works.
- [ ] `node --test .github/tools/src/scripts/ci-native-smoke.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Account for dispatch and native smoke</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/ci-native-smoke.test.ts`: Exercise wrong CPU, binary mismatch, absent Windows dispatch, and a missing smoke upload using the existing host test seam and parsed reusable workflow.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/ci-native-smoke.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Report separate completion identities for Windows x64 dispatch, Intel macOS and Windows ARM64 smoke on scheduled calls. Publish successful records only after existing architecture, build and dispatch assertions complete. Use existing step outputs plus the pinned artifact upload without adding a pre-install Node entry. Own the validate-manual.yml lock update in this group. Check the native upload path with the action lock verifier in the same task. Follow `.github/workflows/validate-manual.yml:125-184`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-native-smoke.test.ts` again. Expect exit zero and the stated acceptance result. In an isolated maintainer environment with gh-actions-lock v0.5.1, regenerate `.github/workflows/actions.lock` with `gh actions-lock --no-narrow --ignore-local-actions`. Inspect only the intended action additions. Run `node .github/tools/src/scripts/ci-actions-lock.ts` and require exit zero with the verified message.

</details>

### Task 21: Require the full matrix on the weekly event

**ID:** t21

**Dependencies:** t19, t20

**Parallel group:** L

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — scheduled checks and summary

**Covers:** spec.md Success Criteria 4

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/workflows/validate.yml`
- Modify: `.github/tools/src/scripts/ci-areas.ts`
- Modify: `.github/tools/src/scripts/ci-summary.ts`
- Modify: `.github/tools/src/scripts/ci-platforms.ts`
- Modify: `.github/tools/src/scripts/ci-summary.test.ts`
- Modify: `.github/tools/src/scripts/ci-areas.test.ts`
- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Modify: `CONTRIBUTING.md`
- Modify: `docs/ARCHITECTURE.md`
- Modify: `.github/tools/src/scripts/migration.test.ts`
- Modify: `.github/workflows/actions.lock`
- Test: `.github/tools/src/scripts/ci-areas.test.ts`
- Test: `.github/tools/src/scripts/ci-summary.test.ts`
- Test: `.github/tools/src/scripts/ci-workflow.test.ts`
- Test: `.github/tools/src/scripts/ci-platforms.test.ts`
- Test: `.github/tools/src/scripts/migration.test.ts`

**Acceptance Criteria:**

- [ ] PR and push stay Ubuntu-only. Weekly completeness is enforced and named discrepancies fail. Manual runs keep cache, concurrency and fresh-run controls.
- [ ] `node --test .github/tools/src/scripts/ci-areas.test.ts .github/tools/src/scripts/ci-summary.test.ts .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-platforms.test.ts .github/tools/src/scripts/migration.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Require the full matrix on the weekly event</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/ci-areas.test.ts` and `.github/tools/src/scripts/ci-summary.test.ts` and `.github/tools/src/scripts/ci-workflow.test.ts` and `.github/tools/src/scripts/ci-platforms.test.ts` and `.github/tools/src/scripts/migration.test.ts`: Evaluate PR, push, schedule and dispatch with omitted jobs, one missing receipt and a wrong attempt. A weekly aggregate success without its required legs must fail.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/ci-areas.test.ts .github/tools/src/scripts/ci-summary.test.ts .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-platforms.test.ts .github/tools/src/scripts/migration.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Enable the dispatch matrix and reusable workflow on schedule. Keep race and fuzz on Ubuntu. Feed weekly evidence to the inventory checker and reconcile the job dependencies with expectedJobResult and the strict summary registry. Document the matrix and defaults. Check the cold-start inventory in migration.test.ts against this change. Register each new pre-install workflow step and its exact invocation site, preserve the built-ins-only closure and keep the negative control for unregistered sites. Add the pinned download step to validate.yml and refresh its lock entry after t20. Follow `.github/tools/src/scripts/ci-areas.ts:198-245`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-areas.test.ts .github/tools/src/scripts/ci-summary.test.ts .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-platforms.test.ts .github/tools/src/scripts/migration.test.ts` again. Expect exit zero and the stated acceptance result. CI must supply actual platform receipts from the scheduled run. A workflow that never starts or is cancelled supplies no successful evidence. In an isolated maintainer environment with gh-actions-lock v0.5.1, regenerate `.github/workflows/actions.lock` with `gh actions-lock --no-narrow --ignore-local-actions`. Inspect only the intended action additions. Run `node .github/tools/src/scripts/ci-actions-lock.ts` and require exit zero with the verified message.

</details>

## S5

**Title:** Weekly mutation comparison

**Outcome:** The weekly report measures survivor changes while excluding incomplete evidence from history.

**Scope:** [Spec](spec.md#success-criteria), Criterion 5 and story 2. Extend the weekly workflow and summary after S4.

**Dependencies:** S4

**Issue:** [#115](https://github.com/muehz/agentics/issues/115)

### Task 22: Validate target and package completeness

**ID:** t22

**Dependencies:** t21

**Parallel group:** M

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — artifact identity

**Covers:** spec.md Success Criteria 5, spec.md User Stories 2

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/mutation-weekly.ts`
- Create: `.github/tools/src/scripts/mutation-weekly.test.ts`
- Modify: `.github/tools/src/scripts/ci-mutation-hooks.ts`
- Modify: `.github/tools/src/scripts/ci-mutation-hooks.test.ts`
- Test: `.github/tools/src/scripts/mutation-weekly.test.ts`
- Test: `.github/tools/src/scripts/ci-mutation-hooks.test.ts`

**Acceptance Criteria:**

- [ ] A complete matrix passes. Duplicates, omissions, bad baselines, truncation or wrong tool reports fail with the affected identities, even at the expected count.
- [ ] `node --test .github/tools/src/scripts/mutation-weekly.test.ts .github/tools/src/scripts/ci-mutation-hooks.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Validate target and package completeness</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/mutation-weekly.test.ts` and `.github/tools/src/scripts/ci-mutation-hooks.test.ts`: Replace one of nine targets with a duplicate. Remove a Go package inside rest, corrupt a result or fail a baseline. Keep the uploaded directory count constant. Include stale attempts and raw reports written before tool failure.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/mutation-weekly.test.ts .github/tools/src/scripts/ci-mutation-hooks.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Derive the five Go and four TypeScript targets independently from the intended full configuration. Reuse restPackages for the expected package list and reconcile every report to its expected identity, package set and completion status. Reject any raw result missing a matching run, attempt, target, tool and successful completion marker written after execution. A pre-run entry.txt alone proves nothing. Follow `.github/tools/src/scripts/mutation-report.ts:370-425`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/mutation-weekly.test.ts .github/tools/src/scripts/ci-mutation-hooks.test.ts` again. Expect exit zero and the stated acceptance result.

</details>

### Task 23: Separate terminal outcomes from incomplete mutations

**ID:** t23

**Dependencies:** t22

**Parallel group:** N

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — raw report boundary

**Covers:** spec.md Success Criteria 5

**Target model:** gpt-6.2-sol

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/scripts/mutation-weekly.ts`
- Modify: `.github/tools/src/scripts/mutation-weekly.test.ts`
- Test: `.github/tools/src/scripts/mutation-weekly.test.ts`

**Acceptance Criteria:**

- [ ] NOT VIABLE, CompileError, Ignored, SKIPPED and mutant timeouts permit an otherwise complete record. Every unaccounted status and tool failure prevents baseline use.
- [ ] `node --test .github/tools/src/scripts/mutation-weekly.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Separate terminal outcomes from incomplete mutations</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/mutation-weekly.test.ts`: Mix terminal nonviable and excluded results with a zero-exit report containing a pending, unknown, missing or runtime-error status. Contrast a timed-out mutant with a timed-out job.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/mutation-weekly.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Classify both raw tool vocabularies before aggregation. Keep separate totals for killed, surviving, uncovered, timed-out, excluded and nonviable results. Treat individual compile errors as nonviable and original build failures as incomplete. Follow `.github/tools/src/scripts/mutation-report.ts:115-135`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/mutation-weekly.test.ts` again. Expect exit zero and the stated acceptance result.

</details>

### Task 24: Persist unfiltered weekly evidence

**ID:** t24

**Dependencies:** t23

**Parallel group:** O

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — run and settings binding

**Covers:** spec.md Success Criteria 5

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/mutation-record.ts`
- Create: `.github/tools/src/scripts/mutation-record.test.ts`
- Modify: `.github/tools/src/scripts/mutation-report.ts`
- Modify: `.github/tools/src/scripts/migration.test.ts`
- Test: `.github/tools/src/scripts/mutation-record.test.ts`
- Test: `.github/tools/src/scripts/mutation-report.test.ts`
- Test: `.github/tools/src/scripts/migration.test.ts`

**Acceptance Criteria:**

- [ ] The record round-trips without filtering. Incomplete records are ineligible. Missing required metadata or a failed current write fails weekly reporting. Manual output stays compatible.
- [ ] `node --test .github/tools/src/scripts/mutation-record.test.ts .github/tools/src/scripts/mutation-report.test.ts .github/tools/src/scripts/migration.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Persist unfiltered weekly evidence</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/mutation-record.test.ts` and `.github/tools/src/scripts/mutation-report.test.ts` and `.github/tools/src/scripts/migration.test.ts`: Round-trip repeated survivor identities, compare two tool versions and change an exclusion. Make the destination unwritable.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/mutation-record.test.ts .github/tools/src/scripts/mutation-report.test.ts .github/tools/src/scripts/migration.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Extend the reporter with a weekly mode retaining raw survivor counts by tool, repo path, mutator and trimmed source. Preserve display lines separately. Include workflow, repository, branch, event, SHA, run, attempt, format, completeness, tools, target definitions, settings and exclusions. Bind Go source to the tested checkout. Check the cold-start inventory in migration.test.ts against this change. Update the exact mutation-report import closure for this step. Prove all transitive imports are built-ins or relative files. Carry the verified raw receipt identities into the weekly record. A duplicated or stale raw receipt prevents eligibility. Follow `.github/tools/src/scripts/mutation-report.ts:238-266`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/mutation-record.test.ts .github/tools/src/scripts/mutation-report.test.ts .github/tools/src/scripts/migration.test.ts` again. Expect exit zero and the stated acceptance result.

</details>

### Task 25: Select a comparable scheduled baseline

**ID:** t25

**Dependencies:** t24

**Parallel group:** P

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — read-only run history

**Covers:** spec.md Success Criteria 5, spec.md User Stories 2

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/mutation-history.ts`
- Create: `.github/tools/src/scripts/mutation-history.test.ts`
- Test: `.github/tools/src/scripts/mutation-history.test.ts`

**Acceptance Criteria:**

- [ ] The latest eligible result is selected even across unrelated failures. Current, partial, stale-attempt or incompatible results never qualify. Unreadable history gives an explicit unavailable result.
- [ ] `node --test .github/tools/src/scripts/mutation-history.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Select a comparable scheduled baseline</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/mutation-history.test.ts`: Shuffle paginated history with reruns, manual and fork artifacts, incompatible settings, newer runs and a completed mutation job in an otherwise failed weekly run.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/mutation-history.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Use the latest completed attempt per earlier run in descending run order for the same repository, default branch, workflow and schedule. Match metadata and record identity, require complete compatible mutation evidence and exclude the current run. Identify absent or inaccessible history without inventing a baseline. Follow `.github/tools/src/scripts/ci-last-green.ts:1-24`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/mutation-history.test.ts` again. Expect exit zero and the stated acceptance result.

</details>

### Task 26: Compare counted survivors under the current ledger

**ID:** t26

**Dependencies:** t24

**Parallel group:** P

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — equivalence data

**Covers:** spec.md Success Criteria 5, spec.md User Stories 2

**Target model:** gpt-6.2-sol

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/mutation-delta.ts`
- Create: `.github/tools/src/scripts/mutation-delta.test.ts`
- Test: `.github/tools/src/scripts/mutation-delta.test.ts`

**Acceptance Criteria:**

- [ ] One extra duplicate adds exactly one. Line moves and ledger changes alone add none. Missing or malformed ledger is incomplete. With no baseline, current survivors stay unclassified.
- [ ] `node --test .github/tools/src/scripts/mutation-delta.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Compare counted survivors under the current ledger</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/mutation-delta.test.ts`: Move a line, add one identical occurrence, edit only the ledger and compare missing, malformed and empty ledgers. Exercise first and incomplete runs.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/mutation-delta.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Validate the weekly ledger entries, including tool and required fields, then filter both raw multisets with the same current ledger. Compute positive count differences and existing occurrences. Count matched equivalents and suppress stale claims on incomplete results. Follow `.github/tools/src/scripts/mutation-report.ts:152-177`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/mutation-delta.test.ts` again. Expect exit zero and the stated acceptance result.

</details>

### Task 27: Render weekly classifications and failure states

**ID:** t27

**Dependencies:** t25, t26

**Parallel group:** Q

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — historical evidence and exit policy

**Covers:** spec.md Success Criteria 5, spec.md User Stories 2

**Target model:** gpt-6.2-sol

**Effort:** medium

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/scripts/mutation-report.ts`
- Modify: `.github/tools/src/scripts/mutation-report.test.ts`
- Modify: `.github/tools/src/scripts/mutation-weekly.ts`
- Modify: `.github/tools/src/scripts/migration.test.ts`
- Test: `.github/tools/src/scripts/mutation-report.test.ts`
- Test: `.github/tools/src/scripts/mutation-weekly.test.ts`
- Test: `.github/tools/src/scripts/migration.test.ts`

**Acceptance Criteria:**

- [ ] The first complete run succeeds and can seed history. Partial reports and bad current inputs fail and cannot seed history. Only a comparable complete pair can show zero new survivors.
- [ ] `node --test .github/tools/src/scripts/mutation-report.test.ts .github/tools/src/scripts/mutation-weekly.test.ts .github/tools/src/scripts/migration.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Render weekly classifications and failure states</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/mutation-report.test.ts` and `.github/tools/src/scripts/mutation-weekly.test.ts` and `.github/tools/src/scripts/migration.test.ts`: Pass full paired reports, unavailable history, a partial target, missing ledger and a failed record write through the actual reporting entry. Compare manual mode.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/mutation-report.test.ts .github/tools/src/scripts/mutation-weekly.test.ts .github/tools/src/scripts/migration.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Connect intake, eligibility, lookup, comparison and publication. Identify compared runs and commits, distinguish new, known, equivalent and unclassified counts, list missing targets, exclusions and stale entries only where sound. Keep the manual ledger fallback. Check the cold-start inventory in migration.test.ts against this change. Update the exact mutation-report import closure for this step. Prove all transitive imports are built-ins or relative files. Follow `.github/tools/src/scripts/mutation-report.ts:428-485`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/mutation-report.test.ts .github/tools/src/scripts/mutation-weekly.test.ts .github/tools/src/scripts/migration.test.ts` again. Expect exit zero and the stated acceptance result.

</details>

### Task 28: Wire fresh weekly mutation and triage

**ID:** t28

**Dependencies:** t27

**Parallel group:** R

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — workflow permissions and results

**Covers:** spec.md Success Criteria 5, spec.md User Stories 2

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/workflows/validate.yml`
- Modify: `.github/workflows/validate-mutation.yml`
- Modify: `.github/tools/src/scripts/mutation-workflow.test.ts`
- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Modify: `.github/tools/src/scripts/ci-summary.test.ts`
- Modify: `.github/tools/src/scripts/ci-summary.ts`
- Modify: `.github/tools/src/scripts/ci-areas.ts`
- Modify: `CONTRIBUTING.md`
- Modify: `.github/tools/src/scripts/migration.test.ts`
- Test: `.github/tools/src/scripts/mutation-workflow.test.ts`
- Test: `.github/tools/src/scripts/ci-workflow.test.ts`
- Test: `.github/tools/src/scripts/ci-summary.test.ts`
- Test: `.github/tools/src/scripts/mutation-report.test.ts`
- Test: `.github/tools/src/scripts/migration.test.ts`

**Acceptance Criteria:**

- [ ] Only the weekly run requires complete mutation evidence. A survivor alone is advisory. Manual controls and PR scope remain unchanged, and a failed publication fails the weekly result.
- [ ] `node --test .github/tools/src/scripts/mutation-workflow.test.ts .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-summary.test.ts .github/tools/src/scripts/mutation-report.test.ts .github/tools/src/scripts/migration.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Wire fresh weekly mutation and triage</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/mutation-workflow.test.ts` and `.github/tools/src/scripts/ci-workflow.test.ts` and `.github/tools/src/scripts/ci-summary.test.ts` and `.github/tools/src/scripts/mutation-report.test.ts` and `.github/tools/src/scripts/migration.test.ts`: Delete one target, substitute incremental cache data, fail a report upload or require mutation on a PR. Check schedule and manual dependency sets separately.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/mutation-workflow.test.ts .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-summary.test.ts .github/tools/src/scripts/mutation-report.test.ts .github/tools/src/scripts/migration.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Enable full weekly mutation with forced fresh Stryker, read-only Actions history access confined to the comparison job and a unique record per attempt. Require successful record upload for eligibility. Add a schedule-only final check that waits for both normal Summary and mutation. Preserve manual Summary independence. Document triage and history limits. Check the cold-start inventory in migration.test.ts against this change. Register each new pre-install workflow step and its exact invocation site, preserve the built-ins-only closure and keep the negative control for unregistered sites. Name each weekly upload by run, attempt and matrix identity. Write a success receipt only after tool completion, collect only this attempt and correlate the independent expected list with all raw results. Install pinned Go via setup-go in the weekly summary before independently listing the rest packages. Preserve manual artifact discovery. Follow `.github/workflows/validate.yml:810-861`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/mutation-workflow.test.ts .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-summary.test.ts .github/tools/src/scripts/mutation-report.test.ts .github/tools/src/scripts/migration.test.ts` again. Expect exit zero and the stated acceptance result. Use CI to correlate two comparable scheduled reports. Retain the first as unclassified when no baseline exists and leave live comparison pending until the next eligible run.

</details>

## S6

**Title:** Analysis and integrated verification

**Outcome:** Selected analysis gives reproducible results, live advisory status stays weekly and maintainers can verify all five outcomes.

**Scope:** [Spec](spec.md#success-criteria), Criteria 3 and 4, analysis clauses. Exercise the integrated contract for all six criteria after the code it checks exists.

**Dependencies:** S5

**Issue:** [#114](https://github.com/muehz/agentics/issues/114)

### Task 29: Qualify pinned Go quality checks

**ID:** t29

**Dependencies:** t28

**Parallel group:** S

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — external tool and exit boundary

**Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/analysis-go.ts`
- Create: `.github/tools/src/scripts/analysis-go.test.ts`
- Modify: `package.json`
- Test: `.github/tools/src/scripts/analysis-go.test.ts`

**Acceptance Criteria:**

- [ ] The clean fixture passes both actual tools, each negative control fails for its own reason, and no external requirement, replacement or extra module enters the tree.
- [ ] `node --test .github/tools/src/scripts/analysis-go.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Qualify pinned Go quality checks</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/analysis-go.test.ts`: Use small independent Go fixtures for clean behavior, unused code, a finding printed with exit zero and an unavailable or mismatched tool.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/analysis-go.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Expose check:go using isolated pinned staticcheck and deadcode for the hooks module. Normalize tool, location, finding and failure while preserving distinct exit causes. Keep tool installation outside the hooks module and verify module files remain unchanged. Follow `hooks/go/go.mod:1-3`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/analysis-go.test.ts` again. Expect exit zero and the stated acceptance result. The maintainer qualifies pins with the repository Go version using disposable storage. Check `npm run test:boundaries` exits zero.

</details>

### Task 30: Qualify pinned TypeScript analysis

**ID:** t30

**Dependencies:** t29

**Parallel group:** T

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — workspace dependencies and entry points

**Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.2-sol

**Effort:** medium

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/analysis-tools.ts`
- Create: `.github/tools/src/scripts/analysis-tools.test.ts`
- Create: `.oxlintrc.json`
- Create: `knip.json`
- Modify: `package.json`
- Modify: `package-lock.json`
- Test: `.github/tools/src/scripts/analysis-tools.test.ts`

**Acceptance Criteria:**

- [ ] A clean install loads both pins, catches the isolated bad fixtures, preserves legitimate references and fails when either tool cannot run.
- [ ] `node --test .github/tools/src/scripts/analysis-tools.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Qualify pinned TypeScript analysis</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/analysis-tools.test.ts`: Exercise unused exported code, a lint failure, known CLI, test, workflow-only and dynamic entry points, and a broken installation in miniature workspaces.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/analysis-tools.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Expose check:tools using exact oxlint and Knip versions. Bind both to the tools workspace and actual entry points. Resolve from the locked dev toolchain and normalize tool names, file locations and exits. Keep exceptions local and justified. Follow `package.json:7-42`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/analysis-tools.test.ts` again. Expect exit zero and the stated acceptance result. With npm 12.2.2 run `npm ci --ignore-scripts` from the root after the lockfile change. Expect exit zero and a reproducible workspace install.

</details>

### Task 31: Distinguish advisory findings from service failure

**ID:** t31

**Dependencies:** t30

**Parallel group:** U

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — external report boundary

**Covers:** spec.md Success Criteria 3, spec.md Success Criteria 4

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/advisory-report.ts`
- Create: `.github/tools/src/scripts/advisory-report.test.ts`
- Modify: `package.json`
- Test: `.github/tools/src/scripts/advisory-report.test.ts`

**Acceptance Criteria:**

- [ ] Only complete clean evidence succeeds. Findings and unavailability produce distinct actionable nonzero summaries. No PR test requires live data.
- [ ] `node --test .github/tools/src/scripts/advisory-report.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Distinguish advisory findings from service failure</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/advisory-report.test.ts`: Feed synthetic clean, confirmed, service-unavailable and malformed results to the reporting path. Check that the PR test uses no external service. Include an otherwise clean summary without proof of the actual invocation and assert that it cannot qualify.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/advisory-report.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Expose the approved check:advisories reporting interface for maintainers and the weekly job. Normalize the pinned provider’s outcome with tool and data revision, preserving unavailable evidence separately from confirmed results. Confine live evidence to the maintainer and scheduled contexts. Require the maintainer-provided report to attest to the actual pinned govulncheck (x/vuln v1.8.0) result and data revision. Keep tool dependencies outside hooks/go. A synthetic or unattributed report cannot qualify the live path. Follow `.github/tools/src/scripts/ci-summary.ts:65-96`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/advisory-report.test.ts` again. Expect exit zero and the stated acceptance result. For acceptance require the maintainer or scheduled CI result for `npm run check:advisories` with matching tool identity and data version. A missing or simulated tool result cannot count as a clean run. Verify the report contract offline with controlled evidence for each outcome. Require the maintainer’s controlled offline qualification evidence from the real pinned tool as well as the scheduled evidence. Confirm in the contract test that a missing invocation, wrong identity or mismatched data revision cannot satisfy qualification.

</details>

### Task 32: Clear findings before enforcing analysis

**ID:** t32

**Dependencies:** t31

**Parallel group:** V

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — entry-point preservation and ownership

**Covers:** spec.md Success Criteria 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/scripts/analysis-go.test.ts`
- Modify: `.github/tools/src/scripts/analysis-tools.test.ts`
- Modify: `CONTRIBUTING.md`
- Modify: `.oxlintrc.json`
- Modify: `knip.json`
- Test: `.github/tools/src/scripts/analysis-go.test.ts`
- Test: `.github/tools/src/scripts/analysis-tools.test.ts`

**Acceptance Criteria:**

- [ ] Both tools report clean results on the checkout and negative controls still fail. Each exception explains a proven live reference. No unexplained finding or cleanup outside reviewed paths is accepted.
- [ ] `node --test .github/tools/src/scripts/analysis-go.test.ts .github/tools/src/scripts/analysis-tools.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Clear findings before enforcing analysis</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/analysis-go.test.ts` and `.github/tools/src/scripts/analysis-tools.test.ts`: Run the two new deterministic checks on this revision. Reduce each observed false positive to a failing entry-point test. Reject a blanket baseline or an undocumented suppression. For a clean initial checkout, remove a required CLI entry from a scratch analysis configuration and observe a false positive before restoring the unchanged configuration.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/analysis-go.test.ts .github/tools/src/scripts/analysis-tools.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Record the clean result or resolve each confirmed finding at its owning source with a failing test first. For files outside the named scope, record exact paths, owners, tests and recovery in a bounded plan amendment before editing. Resolve one coherent finding per follow-up. Document narrow exceptions and pin updates. Keep the gate closed while any confirmed finding remains. For proven false positives restrict config edits to the named files. For a clean checkout prove the entry-point controls and document the zero result without creating an artificial defect. Require both real deterministic checks on the checkout in the outcome run. Test the isolated failure of either command and prevent a fixture-only pass. Follow `docs/ARCHITECTURE.md:105-122`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/analysis-go.test.ts .github/tools/src/scripts/analysis-tools.test.ts` again. Expect exit zero and the stated acceptance result. Run `npm run check:go` and `npm run check:tools` separately. Require both exits zero and no unclassified output. Check `git diff --exit-code -- hooks/go/go.mod` exits zero. If initially clean, use the known-finding fixtures for red evidence.

</details>

### Task 33: Enforce selected analysis and the weekly report

**ID:** t33

**Dependencies:** t32

**Parallel group:** W

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — CI selection and required results

**Covers:** spec.md Success Criteria 3, spec.md Success Criteria 4

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/workflows/validate.yml`
- Modify: `.github/tools/src/scripts/ci-summary.ts`
- Modify: `.github/tools/src/scripts/ci-areas.ts`
- Modify: `.github/tools/src/scripts/ci-areas.test.ts`
- Modify: `.github/tools/src/scripts/ci-summary.test.ts`
- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Modify: `CONTRIBUTING.md`
- Modify: `docs/ARCHITECTURE.md`
- Modify: `.github/tools/src/scripts/migration.test.ts`
- Test: `.github/tools/src/scripts/ci-areas.test.ts`
- Test: `.github/tools/src/scripts/ci-summary.test.ts`
- Test: `.github/tools/src/scripts/ci-workflow.test.ts`
- Test: `.github/tools/src/scripts/migration.test.ts`

**Acceptance Criteria:**

- [ ] A proved empty selection alone skips its job. Weekly and manual runs require both analyses. Only weekly requires advisory results. Missing or wrongly skipped checks fail. No PR accesses live advisories.
- [ ] `node --test .github/tools/src/scripts/ci-areas.test.ts .github/tools/src/scripts/ci-summary.test.ts .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/migration.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Enforce selected analysis and the weekly report</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/ci-areas.test.ts` and `.github/tools/src/scripts/ci-summary.test.ts` and `.github/tools/src/scripts/ci-workflow.test.ts` and `.github/tools/src/scripts/migration.test.ts`: Test selected Go-only (non-asset skills), tools-only (tools source outside scripts), full, no-suite, malformed proof, missing required jobs, cancelled checks and failed advisory reporting across all four events.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/ci-areas.test.ts .github/tools/src/scripts/ci-summary.test.ts .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/migration.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Use the existing Go shard and tools selection proof for the matching analysis jobs, never infer selection from filenames again. Run both on uncertainty and preserve the selection error. Add weekly-only advisory reporting. Register all jobs in the normal needs and summary contract. Keep the scheduled final check dependent on normal Summary and mutation. Check the cold-start inventory in migration.test.ts against this change. Register each new pre-install workflow step and its exact invocation site, preserve the built-ins-only closure and keep the negative control for unregistered sites. Follow `.github/tools/src/scripts/ci-areas.ts:197-248`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-areas.test.ts .github/tools/src/scripts/ci-summary.test.ts .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/migration.test.ts` again. Expect exit zero and the stated acceptance result.

</details>

### Task 34: Verify the complete event contract

**ID:** t34

**Dependencies:** t33

**Parallel group:** X

**Tier:** Deep

**Role:** support

**Packet review:** yes — fork, native and scheduled evidence

**Covers:** spec.md Success Criteria 1, spec.md Success Criteria 2, spec.md Success Criteria 3, spec.md Success Criteria 4, spec.md Success Criteria 5, spec.md Success Criteria 6, spec.md User Stories 1, spec.md User Stories 2, spec.md User Stories 3

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/scripts/ci-workflow.test.ts`
- Modify: `.github/tools/src/scripts/mutation-workflow.test.ts`
- Modify: `.github/tools/src/scripts/fixture-capture.test.ts`
- Test: `.github/tools/src/scripts/ci-workflow.test.ts`
- Test: `.github/tools/src/scripts/mutation-workflow.test.ts`
- Test: `.github/tools/src/scripts/fixture-capture.test.ts`

**Acceptance Criteria:**

- [ ] The original workflow inputs pass, every damaged copy fails at its intended boundary and the capture entry emits only the expected replayed result. No scheduled or hardware success is inferred from local tests.
- [ ] `node --test .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/mutation-workflow.test.ts .github/tools/src/scripts/fixture-capture.test.ts` exits zero with all targeted cases passing.

**Steps:**

<details>
<summary>Steps 1-4: Verify the complete event contract</summary>

**Step 1: Write the failing test**

In `.github/tools/src/scripts/ci-workflow.test.ts` and `.github/tools/src/scripts/mutation-workflow.test.ts` and `.github/tools/src/scripts/fixture-capture.test.ts`: Remove one required edge from each of the four event paths in disposable workflow copies. Pair an omitted receipt with a duplicate. Break the fixture command binding in a scratch copy. Each modified scratch copy must trip the new assertion. Restore inputs before the final run. A naturally green implementation needs no artificial regression in tracked code.

**Step 2: Confirm the gap**

Run `node --test .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/mutation-workflow.test.ts .github/tools/src/scripts/fixture-capture.test.ts`. Require the named failure before the change. A broken test setup is not evidence.

**Step 3: Implement the behavior**

Extend the existing workflow contract checks to exercise the actual job dependencies and selected commands with the negative variants. Drive the real capture entry against sanitized inputs. Cross-check the documented acceptance paths against the workflow and record the SHA-bound proof in the verification log. Prove each case against the existing action and production script contracts, not a test-only expected matrix. Retain evidence for the two deterministic checks already required by t32. Follow `.github/tools/src/scripts/ci-workflow.test.ts:1-45`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/mutation-workflow.test.ts .github/tools/src/scripts/fixture-capture.test.ts` again. Expect exit zero and the stated acceptance result. Run the Outcome proof below. CI and the maintainer collect the separate fork, merged and scheduled evidence under Verification stop. Hold any unavailable observation explicitly.

</details>

## Acceptance Criteria

- [ ] All six [success criteria](spec.md#success-criteria) and three independent story tests pass on their specified surfaces.
- [ ] Each new negative control fails with its check removed and the same inputs pass after restoring it.
- [ ] Existing tests continue to pass. Every excluded, unavailable or cancelled result remains explicit.
- [ ] The documented event matrix, provider labels, commands and pin procedures agree with the observed results.

## Constraints

- **Implementation targets:** The planning driver was gpt-6.3-astra high on Codex. The user explicitly selected gpt-6.3-astra high for every Deep task and gpt-6.2-sol medium for every Standard task. Both appeared in the host inventory. No fallbacks. These are requests, not confirmed execution bindings. An unavailable target holds that task and its dependents. Reviewers are resolved separately.
- **Performance:** Keep the current dispatch limits, Ubuntu-only PRs and scheduled full matrix. Respect existing timeouts and test exclusions. Never reduce the weekly proof to a sample.
- **Compatibility:** Preserve the documented manual path and existing repository checks. Keep ordinary Go tests noninteractive. Use test-only Go files for capture and leave shipped hook behavior unchanged.
- **Dependencies:** Use Node 26.12.1, npm 12.2.2, Go 1.27.4, YAML 2.9.1, TypeScript 7.0.2, Stryker 10.1.1 and gremlins v0.6.0. Use gh-actions-lock v0.5.1 in isolation and setup-go v7.1.0. Preserve checkout v7.0.1, upload-artifact v7.0.2 and download-artifact v8.0.2. The engine reference is ed0783afac15759f416b1e92d28e6a9f1dc4cf06. Keep existing provider pins. Candidates for qualification are Copilot CLI 1.0.124, Codex CLI 0.167.0, staticcheck v0.8.1, x/tools v0.51.0, x/vuln v1.8.0, oxlint 1.98.0 and Knip 6.56.0. Local Go module metadata and npm registry metadata establish candidate availability only. Qualify actual tools before locking them. A failed candidate needs a documented replacement and the same checks.
- **Non-goals:** No real bank changes or holdout access, external engine edits, policy changes, publication, repository settings changes or automatic deployment. Model runs are outside this work.
- **Verification stop:** t34 closes local checks only after the Outcome proof, focused package tests, type checks, area checks and docs checks pass. Require `npm run test:typecheck`, `npm run test:boundaries` and `node .github/tools/src/conformance/cli.ts docs --repo .` to exit zero. Keep the repository’s required PR validation with CI. Do not claim live completion from local tests. For t07 retain the pinned comparison. For t08, t17 and t33, CI must show the Ubuntu fork PR checks with provider and selection evidence. For t14 replay the synthetic case at the integrated revision. For t21, t28 and t33, the maintainer must correlate the merged SHA with the actual scheduled run, complete platform inventory, advisory outcome and a comparable earlier weekly report. If this is the first report, retain it and wait for the next eligible schedule to prove comparison. Record both SHAs, event, run and attempt, results, exclusions and sanitized links. Missing live evidence stays pending. No push, merge or dispatch is authorized by this plan.
- **Optional confidence work:** none.
- **User-environment effects:** Use isolated workspace installs with `npm ci --ignore-scripts`, temporary Go and provider tools, test binaries, build caches and disposable fixtures. Remove only owned temporary outputs. No global installs, account sign-ins, real session imports, browser launches or profile changes. CI uses existing read-only permissions. Weekly history needs Actions read only in the comparison job.
