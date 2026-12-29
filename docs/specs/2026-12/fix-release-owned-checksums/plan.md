---
derived-from: [spec.md]
---

# Plan for release-owned hook checksums

> Use `/agentics:execute` after approval. Run independent tasks together only after confirming isolation.

**Goal:** After a Go change, a GitHub install still accepts the released runtime for every registered hook while source verification detects stale builds and only the release process can advance installed checksums.

**Why now:** The Copilot failure after v1.233.0 recurred as six mismatched digests on main after v1.233.1.

**Biggest risk:** A recovery exception could hide an ordinary broken install, so require evidence from the exact failed release attempt and a separate fresh check after publication.

**Size:** 3 slices, 23 tasks (22 outcome, 1 support) in 19 parallel groups, with the skeleton path task-1 to task-22.

**Outcome proof:** From the repository root on Linux x64 with prerequisites installed, use this single Bash command.

```bash
go -C hooks/go test -count=1 ./internal/conformance ./internal/hookbuild ./cmd/hooktool ./internal/hosttest &&
  node --test .github/tools/src/entrypoint/{stage,conformance-action}.test.ts \
    .github/tools/src/conformance/domains/hooks/index.test.ts \
    .github/tools/src/scripts/ci-release-run.test.ts \
    .github/tools/src/scripts/ci-{version-fields,native-smoke,hook-transition,published-hooks,hook-repair,areas,summary,workflow}.test.ts \
    .github/tools/src/release/{action,plugin.e2e,workflow,workflow-mutations,failure-record,recovery-evidence,hooks-build,version-verify}.test.ts \
    .github/tools/src/release/commands/{resume-check,resume-model,check-commit,bundle}.test.ts
```

Expect exit 0. In disposable repositories the real source rebuild changes only the build record, private setup uses those bytes, and the cold released dispatcher still permits benign Copilot input and denies the destructive fixture for the correct reason. A shipped edit and inherited drift each fail their own check. A local release copies exactly the reviewed bytes. Real source and bundle mismatches must cross their production action bridges into the attempt record and eligibility reader. Both recovery histories reach a published-pair verdict only through a fresh dispatch fixture. Workflow assertions must fail if either required host is disconnected. Native Windows results come from the companion Windows CI job, never a simulated Windows pass on Linux.

**Skeleton path:** task-1 → task-2 → task-3 → task-4 → task-5 → task-6 → task-7 → task-8 → task-9 → task-10 → task-11 → task-12 → task-13 → task-14 → task-15 → task-16 → task-17 → task-18 → task-19 → task-20 → task-21 → task-22

This is a topological order. The four independent pairs below may overlap. Removing the guide update leaves the proof intact.

**Dispatch surface:** T3 Code with the Codex harness for implementation and review. Native Linux x64 and Windows x64 CI own live compatibility. The existing native workflow owns macOS and Windows ARM64 smoke coverage.

**Scope:**

- **In scope:** S1–S3 cover source and installed trust, release recovery, all registrations and rollout instructions.
- **Out of scope:** Marketplace ref changes, interactive host discovery, changing local plugin installs and running a release.
- **Non-negotiables:** Installed checksums stay authoritative. Keep independent rebuilds, protected approval and fail-closed launchers.

## Task index

| ID      | Slice | Task                                                 | Role    | Tier     | Target model  | Effort | Dependencies     | Parallel group |
| ------- | ----- | ---------------------------------------------------- | ------- | -------- | ------------- | ------ | ---------------- | -------------- |
| task-1  | S1    | Reject ordinary edits to the shipped record          | outcome | Deep     | gpt-6.3-astra | high   | none             | A              |
| task-2  | S1    | Give source builds their own manifest                | outcome | Deep     | gpt-6.3-astra | high   | task-1           | B              |
| task-3  | S1    | Separate source audit from release verification      | outcome | Deep     | gpt-6.3-astra | high   | task-2           | C              |
| task-4  | S1    | Exercise unpublished bytes in isolated installations | outcome | Standard | gpt-6.3-astra | high   | task-3           | D              |
| task-5  | S1    | Dispatch native smoke tests from private roots       | outcome | Deep     | gpt-6.3-astra | high   | task-3           | D              |
| task-6  | S1    | Promote reviewed bytes during version preparation    | outcome | Deep     | gpt-6.3-astra | high   | task-4, task-5   | E              |
| task-7  | S1    | Prove the release diff and archive                   | outcome | Deep     | gpt-6.3-astra | high   | task-6           | F              |
| task-8  | S2    | Select the exact unpublished ancestor                | outcome | Deep     | gpt-6.3-astra | high   | task-7           | G              |
| task-9  | S2    | Bind approval and both release jobs to that target   | outcome | Deep     | gpt-6.3-astra | high   | task-8           | H              |
| task-10 | S2    | Capture source mismatches before bundle creation     | outcome | Deep     | gpt-6.3-astra | high   | task-9           | I              |
| task-11 | S2    | Distinguish bundle mismatches from build failures    | outcome | Deep     | gpt-6.3-astra | high   | task-9           | I              |
| task-12 | S2    | Retain failed-step evidence in the canonical run     | outcome | Deep     | gpt-6.3-astra | high   | task-10, task-11 | J              |
| task-13 | S2    | Verify eligibility from the canonical attempt        | outcome | Deep     | gpt-6.3-astra | high   | task-12          | K              |
| task-14 | S3    | Compare the published release by exact tag           | outcome | Deep     | gpt-6.3-astra | high   | task-13          | L              |
| task-15 | S3    | Validate the complete registration inventory         | outcome | Deep     | gpt-6.3-astra | high   | task-13          | L              |
| task-16 | S3    | Stage cold GitHub installs on both hosts             | outcome | Deep     | gpt-6.3-astra | high   | task-14          | M              |
| task-17 | S3    | Exercise every provider callback with released bytes | outcome | Deep     | gpt-6.3-astra | high   | task-15          | M              |
| task-18 | S3    | Prove source changes preserve Copilot dispatch       | outcome | Deep     | gpt-6.3-astra | high   | task-16, task-17 | N              |
| task-19 | S3    | Limit repair validation to an eligible PR            | outcome | Deep     | gpt-6.3-astra | high   | task-18          | O              |
| task-20 | S3    | Rehearse the repaired bundle offline                 | outcome | Deep     | gpt-6.3-astra | high   | task-19          | P              |
| task-21 | S3    | Supersede a verified failed release after merge      | outcome | Deep     | gpt-6.3-astra | high   | task-20          | Q              |
| task-22 | S3    | Require both hosts and a fresh recovery verdict      | outcome | Deep     | gpt-6.3-astra | high   | task-21          | R              |
| task-23 | S3    | Document the operating and recovery procedures       | support | Standard | gpt-6.3-astra | high   | task-22          | S              |

## Provenance

- **Challenged:** yes 2026-12-27
- **Result:** pass
- **Coverage:** 9 items, 0 uncovered, 0 partial, 0 orphan tasks, 0 contradictions; blocking: none; waived: none

<details>
<summary>Provenance record: written by, validated, plan review, proportionality</summary>

- **Written by:** `decompose` v4.28.2
- **Validated:** 2026-12-27, rows 1-10 all run
- **Plan review:** REVISE — 2 critical, 5 important, 3 minor, 1 informational, rev 1, run 1
- **Review correction:** Critical, tasks 3 and 18. The fresh host test still used shipped hashes. Checked its path and changed-source invocation against hookbuild_test.go:46–60 and the fixture root override. Both tasks now require the divergent case.
- **Review correction:** Critical, tasks 9 and 12. Existing checker and mutation helpers pinned capped listing, tip equality and immediate diff exit. Verified both tasks name the two helpers and require replacement assertions for pagination, ancestry and failed comparisons.
- **Review correction:** Important, tasks 8 and 9. The composite action lacked identity outputs. Checked the output map against testing/action.ts and traced resume_sha and resume_parent from both calls to prepare and stage.
- **Review correction:** Important, tasks 10–13. Disconnected producer tests could pass. Checked that the proof includes the domain, both action bridges and the reader, with real mismatches and disconnection controls.
- **Review correction:** Important, tasks 13, 19, 21 and 22. Lookup authority was unspecified. Checked attempt discovery, artifact identity, read permissions, trusted token recipients and denial cases in both workflows.
- **Review correction:** Important, tasks 14 and 22. An old rerun could certify publication. Both tasks now check original run creation against publication and reject the pre-publication fixture.
- **Review correction:** Important, tasks 19 and 22. Approval was implicit. Verified the live review requirement, current head binding, denied lookup and stale and dismissed review cases.
- **Review correction:** Minor, tasks 15, 16 and 23. Checked the shared reader against the test-only package contract, gzip and tagged entry against bundle.ts, and the sixth guide against its obsolete instruction.
- **Review note:** Informational, tasks 9, 12 and 22. Allow additional workflow verification time within the existing task boundaries.
- **Review scope:** All tasks, including release authority, recovery and the native test boundary.
- **Proportionality:** pass — skeleton `task-1`→`task-22`, 21 tasks before completion (0 support), 22 outcome / 1 support tasks, signals fired: none
- **Sources:** Approved `spec.md` and `intent.md`, including the decisions in their challenge records. The spec selects committed build evidence, isolated local staging and published support before registration.

</details>

## Plan challenge

**Challenge record:**

1. `plan.md`, all three slices and their rollout.
2. 2026-12-27, 0 rounds asked.
3. Delivery follows the approved spec’s ownership, recovery and CI boundaries. The two failure sites in `module.go` and the pre-publication verifier require separate evidence tests. A moved tip needs selection before approval and verification in both jobs. File ownership permits four parallel pairs. The spec’s Verification section requires both a real source transition and controlled release histories. The repository runners and pinned workflow compiler supply the checks. One shared registration reader and the existing bundle and install paths keep the work bounded.
4. None. A matched base gates adoption. The maintainer owns that release under the intent.
5. A manual edit of the shipped file would violate release ownership. Using the latest release badge or trusting checksums from an override would select the wrong authority. A green rerun of an old PR cannot verify a later publication.

## Approaches considered

**Architecture:** Keep two canonical six-entry records. Verify development against the build record, promote its reviewed Git blob during version preparation and compare the installed record with the exact published release in Validate. Use the release workflow’s existing approval and verified parent for both recovery paths.

**Tech Stack:** Go, GNU Make, Git, Node.js TypeScript, semantic-release, GitHub Actions and gh-aw.

**Existing tools checked:**

- The current Makefile and `hookprovenance` cover deterministic builds. Reuse them and `stage-dev` with full plugin staging. A second launcher or new installer would duplicate that path.
- Extend `resume-check.ts` and the existing release state transitions. Its tip-only decision and capped release list cannot establish absence after a later merge. Use Git first-parent history and complete GitHub release metadata.
- Conformance findings and recursive diff status lack the digest pair and verified target. Add a small structured record to the existing attempt-scoped Actions artifacts. Use the GitHub jobs API to verify it. No database, log scraping or PR-provided authority.
- Reuse `assets.ts` and `tarEntries`. Generic extraction would also install runtimes and conceal a broken cold fetch. The existing Go schema and registration parser already know the wrappers. Use hooktool and native shells with fixed routing instead of a new command language.
- Reuse local bare origins, existing workflow mutation cases and provider payloads. The current fetch fixture owns its expected bytes, so the transition test must freeze a separate baseline before changing source. Mock only remote responses and external service state.

**Lookup and rollout:** This checkout was based on v1.233.0. The planning check found main at `8e26f62` with six hashes different from published v1.233.1. Recheck the actual base when executing. Local fixture work can proceed. Before rollout, have the maintainer restore a matching pair through normal publication, refresh the integration base and regenerate the build record at its pinned Go version. Verify the exact tag and all six entries before making the jobs required. Never special-case a broken first run.

## Dependency Graph

S1 → S2 → S3. Within the plan, each arrow below joins all tasks on the left to the next set unless split explicitly.

- task-1 → task-2 → task-3 → (task-4, task-5) → task-6 → task-7
- task-7 → task-8 → task-9 → (task-10, task-11) → task-12 → task-13
- task-13 → task-14 → task-16 and task-13 → task-15 → task-17
- (task-16, task-17) → task-18 → task-19 → task-20 → task-21 → task-22 → task-23

Tasks 9, 12 and 22 need extra time for workflow compilation or cross-job checks. Verify the contract mutations separately from the workflow wiring within each task. No independent slice lanes. A failed task blocks all descendants. Continue independent work only in separate scratch roots without shared index or build outputs. Review groups follow the same direction.

## Parallel Groups

| Group | Tasks            | Ordering or independence                                              |
| ----- | ---------------- | --------------------------------------------------------------------- |
| A     | task-1           | Start with the reported failure.                                      |
| B     | task-2           | After task-1.                                                         |
| C     | task-3           | After task-2.                                                         |
| D     | task-4, task-5   | Separate launcher fixtures and native CI files in private roots.      |
| E     | task-6           | After task-4, task-5.                                                 |
| F     | task-7           | After task-6.                                                         |
| G     | task-8           | After task-7.                                                         |
| H     | task-9           | After task-8.                                                         |
| I     | task-10, task-11 | Distinct audit and bundle producers using the spec fields.            |
| J     | task-12          | After task-10, task-11.                                               |
| K     | task-13          | After task-12.                                                        |
| L     | task-14, task-15 | Published release reader and Go route inventory share no files.       |
| M     | task-16, task-17 | Private TypeScript stage and Go callback tests use separate fixtures. |
| N     | task-18          | After task-16, task-17.                                               |
| O     | task-19          | After task-18.                                                        |
| P     | task-20          | After task-19.                                                        |
| Q     | task-21          | After task-20.                                                        |
| R     | task-22          | After task-21.                                                        |
| S     | task-23          | After task-22.                                                        |

## Risk Notes

| Risk                                       | Impact | Mitigation and recovery                                                                                                                 |
| ------------------------------------------ | ------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Stale adoption base or unpublished assets  | High   | Block rollout. Have the maintainer publish a matching version or resume the verified target, then repeat validation.                    |
| Failed preparation or wrong parent         | High   | Refuse the push or publication. Discard partial scratch changes, recheck history and retry from a clean checkout.                       |
| False evidence from an unrelated run or PR | High   | Require the verified attempt and step. Reject the exception and retry the canonical run when evidence is missing. Preserve failed tags. |
| Untrusted inputs reach credentialed code   | High   | Separate the trusted verifier and read-only lookup from candidate processes. Stop on identity changes and repeat review before writes.  |
| Hidden cache hit or incorrect platform     | High   | Discard the isolated stage, verify launcher provenance and repeat on the correct native runner.                                         |
| Generated workflow drifts                  | Medium | Recompile with the pinned compiler and rerun workflow tests before accepting the lock.                                                  |

## Divergences

- **2026-12-27, execute wave 1, task-1 files** — Added `.github/tools/src/scripts/pr-version-fields.test.ts` in `f7fc51a` to seed the shipped record and isolate the manifest subtree corruption case. Reason: The second CLI suite otherwise fails on a missing checksum fixture before it can test the intended behavior.
- **2026-12-28, execute wave 7, task-8 files** — Added `.github/tools/src/release/plugin.e2e.test.ts` in `39f3c79` to check the release commit and its parent after a later feature lands. Reason: The existing semantic-release fixture supplied a bare tag list and checked only the mode and tag. It must exercise the complete publication record and both commit identities.
- **2026-12-28, execute wave 13, task-17 files** — Added `hooks/go/internal/conformance/compatibility_process_unix.go` and `hooks/go/internal/conformance/compatibility_process_windows.go` in `a666878` to stop child processes when a hook times out. Reason: Unix process groups and Windows process trees require different system calls. The existing benchmark helpers import test packages that the production runner must exclude.
- **2026-12-28, execute wave 14, task-18 files** — Updated `hooks/go/Makefile` and added `hooks/go/internal/conformance/build_timestamp_test.go` in `e8e5e98` to refresh the source stamp on all seven outputs when timestamps tie. Reason: GNU Make 3.81 skipped the Windows launcher after a source edit in the same second. Go now checks each requested build and can reuse cached work.
- **2026-12-28, execute wave 17, task-21 files** — Updated `.github/tools/src/release/plugin.ts`, `.github/actions/release/action.yml`, `.github/tools/src/release/workflow-frontmatter.test.ts` and `.github/tools/src/release/run-step.test.ts` in `f65fbc1`. Reason: The plugin sees the actual release level and version before push. The action describes the provisional repair decision. Its contract tests must check the read permissions and the existing mismatch evidence input, including its removal.
- **2026-12-28, execute wave 17, task-21 files** — Updated the same four extra files (`.github/tools/src/release/plugin.ts`, `.github/actions/release/action.yml`, `.github/tools/src/release/workflow-frontmatter.test.ts` and `.github/tools/src/release/run-step.test.ts`) in retry commit `baca258` after reverting `f65fbc1`. Reason: Preserves the pre-push level/version guard, action description and contract tests from `f65fbc1` alongside the `matchingRepair` and `recoveryViolations` fixes.
- **2026-12-28, execute wave 18, task-22 files** — Updated `.github/tools/src/scripts/ci-published-hooks.ts`, `.github/tools/src/scripts/ci-hook-repair.ts`, `.github/tools/src/scripts/ci-scope.test.ts` and `.github/tools/src/scripts/migration.test.ts` in `a4e71c99`. Reason: `validate.yml` requires single-line cross-platform cold-start CLI invocations (`INLINE_BLOCKS` and `COLD_ENTRIES` invariants) with immediate token scrubbing, `ci-scope.test.ts` asserts exact `SUMMARY_JOBS` integration, and `migration.test.ts` registers the new cold-start workflow sites and avoids misparsing a template-string `from` literal in `release/github.ts`.
- **2026-12-28, execute wave 18, task-22 files** — Updated the same four extra files (`.github/tools/src/scripts/ci-published-hooks.ts`, `.github/tools/src/scripts/ci-hook-repair.ts`, `.github/tools/src/scripts/ci-scope.test.ts` and `.github/tools/src/scripts/migration.test.ts`) in retry commit `bca49687` after reverting `a4e71c99`. Reason: Preserves the cold-start CLI entrypoints, `SUMMARY_JOBS` fixture, and `COLD_ENTRIES` registrations while addressing the Round 1 quality review findings (`PublishedHooksClient`, allowlist `COMPAT_MODE`, compact `SPECIFIER` regex).

## Documentation impact

| Doc                                              | Affected by | Change needed                                               |
| ------------------------------------------------ | ----------- | ----------------------------------------------------------- |
| `docs/maintainers/secret-pattern-maintenance.md` | task-23     | Commit the build record after changing hook source          |
| `CONTRIBUTING.md`                                | task-23     | Build record, verification and staged developer workflow    |
| `hooks/README.md`                                | task-23     | Build and select the staged executable                      |
| `hooks/REFERENCE.md`                             | task-23     | Installed manifest, cache, paths and native tests           |
| `docs/ARCHITECTURE.md`                           | task-23     | Build, release and compatibility boundaries                 |
| `docs/maintainers/release-runbook.md`            | task-23     | Approval, resume, repair, supersession and fresh validation |

## S1

**Title:** Checksum ownership

**Outcome:** A contributor can rebuild, verify and stage new source while only a validated release advances installed trust.

**Scope:** Source builds and local dispatch, release preparation and the PR guard. Publication evidence follows in S3.

**Dependencies:** none for fixture work. Adoption requires a published matching base.

### Task 1: Reject ordinary edits to the shipped record

**ID:** task-1

**Dependencies:** none

**Parallel group:** A

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — PR baseline and immutable Git blobs

**Review group:** baseline

**Covers:** spec.md Success Criteria 1 (CI for GitHub installs)

**Reproduction:** A non-release Go edit rewrites all six shipped hashes while the plugin version stays fixed.

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/scripts/ci-version-fields.ts`
- Test: `.github/tools/src/scripts/ci-version-fields.test.ts`

**Acceptance Criteria:**

- [ ] Only the independent build edit passes. Every shipped-file rejection names hooks/SHA256SUMS and the comparison that failed.

**Steps:**

<details>
<summary>Steps 1-4: Reject ordinary edits to the shipped record</summary>

**Step 1: Write the failing test**

Change one shipped digit in an otherwise valid merge fixture with fixed versions. Also cover a stale event base, deletion, symlink, executable bit, unreadable base and build-record-only edit.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/scripts/ci-version-fields.test.ts`. Expect failure because the changed digest passes or the wrong baseline wins.

**Step 3: Implement the change**

Extend the existing version guard with exact tree mode and blob identity at HEAD and its first parent for test merges, or validated BASE_SHA otherwise. Reject non-100644 entries on either side. Preserve all five field checks. Follow `.github/tools/src/scripts/ci-version-fields.ts:256`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-version-fields.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 2: Give source builds their own manifest

**ID:** task-2

**Dependencies:** task-1

**Parallel group:** B

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — reproducible cross-compilation and atomic writes

**Review group:** build-record

**Covers:** spec.md Success Criteria 2 (Source builds and local dispatch)

**Reproduction:** The current manifest recipe writes the download trust file on every build.

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/BUILD-SHA256SUMS`, `hooks/go/internal/conformance/build_record_test.go`
- Modify: `hooks/go/Makefile`, `.gitattributes`
- Test: `hooks/go/internal/conformance/build_record_test.go`

**Acceptance Criteria:**

- [ ] Both targets leave shipped bytes untouched. Verify makes no writes to tracked files, rejects a stale build or local copy and passes a clean repeat.

**Steps:**

<details>
<summary>Steps 1-4: Give source builds their own manifest</summary>

**Step 1: Write the failing test**

Run the real Makefile in a disposable source tree after changing digest-covered Go source. Observe both manifest targets, a failed hasher, a stale local output and a second identical build.

**Step 2: Verify the failure**

Run `go -C hooks/go test -count=1 ./internal/conformance`. Expect failure because build-all changes the shipped file or verify reads it.

**Step 3: Implement the change**

Seed the new LF file with pinned builds. Redirect both the manifest recipe and verify comparisons. Normalize the six lines in contract order, validate before same-directory replacement, retain prior bytes on failure. Preserve the independent temporary rebuild, exact Go pin, local copies and separate launcher comparison. Follow `hooks/go/Makefile:145`.

**Step 4: Verify the result**

Run `go -C hooks/go test -count=1 ./internal/conformance`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 3: Separate source audit from release verification

**ID:** task-3

**Dependencies:** task-2

**Parallel group:** C

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — shared audit state and release trust inputs

**Review group:** source-audit

**Covers:** spec.md Success Criteria 2, spec.md Success Criteria 4 (Source builds and local dispatch)

**Reproduction:** The current audit cannot accept a new source build alongside the previous release.

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/conformance/hooks.go`, `hooks/go/internal/conformance/freshness.go`, `hooks/go/internal/conformance/module.go`, `hooks/go/internal/conformance/tinyhook_test.go`, `hooks/go/internal/hookprovenance/provenance.go`
- Test: `hooks/go/internal/conformance/freshness_test.go`, `hooks/go/internal/conformance/module_test.go`, `hooks/go/internal/conformance/hooks_composition_test.go`, `hooks/go/cmd/hooktool/conformance_test.go`, `hooks/go/internal/conformance/launchers_test.go`, `hooks/go/internal/hookbuild/hookbuild_test.go`

**Acceptance Criteria:**

- [ ] Different valid records pass. Stale source evidence fails even with an empty bin directory. Invalid records fail by path and the standalone release build still refuses wrong bytes.
- [ ] TestBuildHostMatchesManifest follows source bytes when the records differ.

**Steps:**

<details>
<summary>Steps 1-4: Separate source audit from release verification</summary>

**Step 1: Write the failing test**

Give tiny source fixtures two valid but unequal records. Change the build hash, then change only the shipped hash. Repeat without binaries, with an incorrect stamp, and with an invalid roster in each file. Run TestBuildHostMatchesManifest on source with a fresh build record and stale shipped bytes, then reverse which record is stale.

**Step 2: Verify the failure**

Run `go -C hooks/go test -count=1 ./internal/conformance ./cmd/hooktool ./internal/hookbuild`. Expect failure because the checkout audit compares fresh bytes to the release or skips a missing record.

**Step 3: Implement the change**

Make source audit readers, shared cache, standalone gates and fixture builders use the build file for byte comparisons. Validate both records separately for exact entries, lowercase hashes, spacing, LF and mode. Preserve freshness diagnostics, drift checks and deduplication. Leave the standalone release verifier on the supplied shipped manifest. Point the host rebuild test and its comment at hooks/BUILD-SHA256SUMS. Keep release rebuild tests on the installed manifest. Follow `hooks/go/internal/conformance/freshness.go:264`.

**Step 4: Verify the result**

Run `go -C hooks/go test -count=1 ./internal/conformance ./cmd/hooktool ./internal/hookbuild`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 4: Exercise unpublished bytes in isolated installations

**ID:** task-4

**Dependencies:** task-3

**Parallel group:** D

**Tier:** Standard

**Role:** outcome

**Packet review:** yes — fixture identity and offline launcher behavior

**Review group:** private-stage

**Covers:** spec.md Success Criteria 3, spec.md Success Criteria 5 (Source builds and local dispatch)

**Reproduction:** A prebuilt local runtime can be paired with release hashes in the current fetch fixture.

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/conformance/fetch_test.go`
- Test: `hooks/go/internal/conformance/launcher_test.go`, `.github/tools/src/entrypoint/stage.test.ts`, `hooks/go/cmd/hooktool/stage_dev_test.go`

**Acceptance Criteria:**

- [ ] Offline staged allow and deny use built bytes. A missing staged runtime fails closed. Direct launch cannot trust the build file or the download location.

**Steps:**

<details>
<summary>Steps 1-4: Exercise unpublished bytes in isolated installations</summary>

**Step 1: Write the failing test**

Run the download fixture with an existing host build unlike the shipped one and with no build. Exercise private setup with fetch disabled. Offer a bad runtime plus matching remote sums and put a valid build record beside an invalid installed copy.

**Step 2: Verify the failure**

Run `go -C hooks/go test -count=1 ./internal/conformance ./cmd/hooktool && node --test .github/tools/src/entrypoint/stage.test.ts`. Expect failure because the local preseed fails or an unverified runtime is selected.

**Step 3: Implement the change**

Record the selected fixture bytes before intentional corruption in both fetch paths. Drive the existing stage-dev overlay and full plugin staging via the isolated entrypoint harness. Check the selected executable, cache and unchanged tracked files. Test rejection by the real checkout launcher without introducing a runtime override. Follow `hooks/go/internal/conformance/fetch_test.go:61`.

**Step 4: Verify the result**

Run `go -C hooks/go test -count=1 ./internal/conformance ./cmd/hooktool && node --test .github/tools/src/entrypoint/stage.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 5: Dispatch native smoke tests from private roots

**ID:** task-5

**Dependencies:** task-3

**Parallel group:** D

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — macOS, Windows and host-only dispatch

**Review group:** private-stage

**Covers:** spec.md Success Criteria 3 (Source builds and local dispatch)

**Reproduction:** Current native smoke compares an unpublished host build with the shipped manifest.

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/scripts/ci-native-smoke.ts`, `.github/workflows/validate-manual.yml`
- Test: `.github/tools/src/scripts/ci-native-smoke.test.ts`, `.github/tools/src/scripts/ci-workflow.test.ts`

**Acceptance Criteria:**

- [ ] Native jobs run allow, reason-specific deny and the existing missing-runtime negative from private paths. Neither checkout nor real user cache is modified.

**Steps:**

<details>
<summary>Steps 1-4: Dispatch native smoke tests from private roots</summary>

**Step 1: Write the failing test**

Use different shipped and build hashes in the native smoke fixture. Exercise both the all-target Windows job and single-target Windows ARM64 and macOS jobs. Remove the staged executable only.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/scripts/ci-native-smoke.test.ts .github/tools/src/scripts/ci-workflow.test.ts`. Expect failure because the helper checks the shipped digest or invokes the workspace path.

**Step 3: Implement the change**

Compare built bytes with the committed build record before staging. For all-target jobs retain the clean Git diff after regeneration. Stage only verified outputs, scripts, metadata and the local record under the installed name outside the checkout. Use private cache and provider roots, explicit checkout fixture paths, no fetch, selected path and hash assertions, and unconditional stage cleanup. Keep architecture and independent download checks. Follow `.github/tools/src/scripts/ci-native-smoke.ts:107`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-native-smoke.test.ts .github/tools/src/scripts/ci-workflow.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 6: Promote reviewed bytes during version preparation

**ID:** task-6

**Dependencies:** task-4, task-5

**Parallel group:** E

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — release writer runs before the privileged push

**Review group:** promotion

**Covers:** spec.md Success Criteria 4 (Release commit and recovery)

**Reproduction:** The writer currently advances versions alone.

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/release/runtime-record.ts`
- Modify: `.github/tools/src/release/commands/set-version.ts`, `.github/tools/src/release/version.ts`, `.github/tools/src/release/plugin.ts`, `.github/release/.releaserc.json`, `.github/tools/src/release/testing/support.ts`
- Test: `.github/tools/src/release/commands/set-version.test.ts`, `.github/tools/src/release/version-write.test.ts`, `.github/tools/src/release/config.test.ts`, `.github/tools/src/release/plugin.test.ts`

**Acceptance Criteria:**

- [ ] Only the five version values and exact promoted bytes may change. Invalid inputs and dry runs write nothing. No Go build or remote checksum fetch runs with push credentials.

**Steps:**

<details>
<summary>Steps 1-4: Promote reviewed bytes during version preparation</summary>

**Step 1: Write the failing test**

Prepare a five-manifest scratch repository with different canonical records. Vary mode, index and worktree dirt, malformed or linked files, version refusal, dry run and unchanged runtimes.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/release/commands/set-version.test.ts .github/tools/src/release/version-write.test.ts .github/tools/src/release/config.test.ts .github/tools/src/release/plugin.test.ts`. Expect failure because versions advance without the exact parent record.

**Step 3: Implement the change**

Read both records by tree identity using the existing release Git utilities and runtime roster. Validate canonical bytes and clean regular inputs before writing anything. Extend set-version and the semantic-release assets by exactly the shipped path. Preserve child environment isolation. Abort on a partial write before commit and require a fresh checkout for retry. Follow `.github/tools/src/release/commands/set-version.ts:10`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/release/commands/set-version.test.ts .github/tools/src/release/version-write.test.ts .github/tools/src/release/config.test.ts .github/tools/src/release/plugin.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 7: Prove the release diff and archive

**ID:** task-7

**Dependencies:** task-6

**Parallel group:** F

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — reviewed-parent validation and package boundaries

**Review group:** promotion

**Covers:** spec.md Success Criteria 4 (Release commit and recovery)

**Reproduction:** The existing release diff verifier accepts only version paths.

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/release/version.ts`, `.github/tools/src/release/commands/check-commit.ts`, `.github/tools/src/release/testing/hooks-fixture.ts`
- Test: `.github/tools/src/release/version-verify.test.ts`, `.github/tools/src/release/commands/check-commit.test.ts`, `.github/tools/src/release/commands/bundle.test.ts`, `.github/tools/src/release/plugin.e2e.test.ts`

**Acceptance Criteria:**

- [ ] Only exact five- or six-file release transitions pass. The plugin contains the shipped record alone, and wrong runtime bytes stop publication.

**Steps:**

<details>
<summary>Steps 1-4: Prove the release diff and archive</summary>

**Step 1: Write the failing test**

Exercise real semantic-release with a bare local origin for changed and unchanged runtimes. Substitute a well-formed wrong blob, edit both records, omit a required promotion, change mode, or insert a seventh path. Inspect the plugin tar and an independent rebuild mismatch.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/release/version-verify.test.ts .github/tools/src/release/commands/check-commit.test.ts .github/tools/src/release/commands/bundle.test.ts .github/tools/src/release/plugin.e2e.test.ts`. Expect failure because the verifier rejects the legitimate sixth path or accepts an omitted promotion.

**Step 3: Implement the change**

Verify from the parent. Bind the target blob and modes to its canonical build record even with a five-path diff. Keep identity, sole parent, tag order, version-only byte rewrites and ancestry. Update Git fixtures for both records. Exercise the existing bundle allowlist, trusted rebuild and comparison with no release network dependency. Follow `.github/tools/src/release/commands/check-commit.ts:17`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/release/version-verify.test.ts .github/tools/src/release/commands/check-commit.test.ts .github/tools/src/release/commands/bundle.test.ts .github/tools/src/release/plugin.e2e.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

## S2

**Title:** Interrupted release and verified failure

**Outcome:** A maintainer can finish an interrupted version and distinguish a proven immutable failure from a retryable error.

**Scope:** Release commit and recovery through eligibility. S3 consumes the evidence.

**Dependencies:** S1

### Task 8: Select the exact unpublished ancestor

**ID:** task-8

**Dependencies:** task-7

**Parallel group:** G

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — publication state and first-parent ancestry

**Review group:** resume

**Covers:** spec.md Success Criteria 7 (Release commit and recovery)

**Reproduction:** A docs-only advance currently sends an interrupted version back to version analysis.

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/release/commands/resume-check.ts`, `.github/tools/src/release/github.ts`, `.github/actions/release/action.yml`, `.github/tools/src/release/testing/action.ts`, `.github/tools/src/release/testing/action-run.ts`
- Test: `.github/tools/src/release/commands/resume-check.test.ts`, `.github/tools/src/release/commands/resume-model.test.ts`, `.github/tools/src/release/github.test.ts`, `.github/tools/src/release/action.test.ts`

**Acceptance Criteria:**

- [ ] Only a confirmed unpublished current version selects its verified candidate. An unresolved listing or conflicting history stops selection. No later feature enters the resumed tree.
- [ ] The CLI, action and tested output map agree on the exact resume SHA and parent.

**Steps:**

<details>
<summary>Steps 1-4: Select the exact unpublished ancestor</summary>

**Step 1: Write the failing test**

Build local histories for a release at tip and under docs or later features. Supply complete, truncated and failed listings, a draft, an earlier stranded tag, ambiguous introductions, differing pairs and a conflicting tag. Round-trip both resume decisions through the composite action and break each new output independently.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/release/commands/resume-check.test.ts .github/tools/src/release/commands/resume-model.test.ts .github/tools/src/release/github.test.ts .github/tools/src/release/action.test.ts`. Expect failure because a moved head takes ordinary analysis or incomplete evidence implies absence.

**Step 3: Implement the change**

Replace subject-only selection with a first-parent walk for the dispatch version and matching shipped blob and mode. Return the unique introducing release SHA, its parent and tag. Require explicit complete publication data with successful pagination. Keep published-tip, published ordinary head and older warning behavior distinct. Preserve compatibility with the action while converting its callers in task-9. Keep selection read-only and defer acceptance of the candidate to the reviewed-parent verifier. Write resume_sha and resume_parent with mode and resume_tag through GITHUB_OUTPUT. Expose both step outputs in the composite action and register both command writers in the action contract. Emit empty identities outside resume. Update the output-order and interrupted-write model. Follow `.github/tools/src/release/commands/resume-check.ts:20`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/release/commands/resume-check.test.ts .github/tools/src/release/commands/resume-model.test.ts .github/tools/src/release/github.test.ts .github/tools/src/release/action.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 9: Bind approval and both release jobs to that target

**ID:** task-9

**Dependencies:** task-8

**Parallel group:** H

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — approval, tag creation and trusted verifier selection

**Review group:** resume

**Covers:** spec.md Success Criteria 7 (Release commit and recovery)

**Reproduction:** The current resume branch uses the dispatch SHA in all three jobs.

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/workflows/release.md`, `.github/workflows/release.lock.yml`, `.github/tools/src/release/testing/mutation-cases-prepare.ts`, `.github/tools/src/release/testing/mutation-cases-gates.ts`, `.github/tools/src/release/testing/workflow.ts`, `.github/tools/src/release/testing/mutation-support.ts`
- Test: `.github/tools/src/release/workflow.test.ts`, `.github/tools/src/release/workflow-frontmatter.test.ts`, `.github/tools/src/release/workflow-mutations.test.ts`, `.github/tools/src/release/commands/check-commit.test.ts`, `.github/tools/src/release/commands/resume-model.test.ts`, `.github/tools/src/release/testing/workflow.test.ts`

**Acceptance Criteria:**

- [ ] A local bare origin gains only the correct missing tag. Both verification jobs rebuild the original tree using its parent. Mutations stop before the affected write or build. Later changes wait.
- [ ] Both decision calls and downstream consumers reject lost or swapped identities. No contract test still requires a capped listing or tip-only resume.

**Steps:**

<details>
<summary>Steps 1-4: Bind approval and both release jobs to that target</summary>

**Step 1: Write the failing test**

Replay a moved tip with a missing tag. Mutate the selected SHA, parent, author, publication result and tagged diff separately before and after approval. Exercise an existing matching tag and a normal new version. Remove pagination, substitute the dispatch parent, or drop one output from either decision and require the contract checker to reject each mutation.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/release/workflow.test.ts .github/tools/src/release/workflow-frontmatter.test.ts .github/tools/src/release/workflow-mutations.test.ts .github/tools/src/release/commands/check-commit.test.ts .github/tools/src/release/commands/resume-model.test.ts .github/tools/src/release/testing/workflow.test.ts`. Expect failure because the workflow tags the dispatch head or rejects a valid ancestor.

**Step 3: Implement the change**

Replace both capped listings with complete authenticated read-only pagination. Display tag and SHA in level. Recompute and compare the full decision after release-commit approval. Check ancestry, identity, version diff and all tags using the selected reviewed parent before any missing tag is created. Push only the absent tag at that SHA. Resolve the same parent in prepare and stage, keep target files separate and preserve the ordinary dispatch-parent rule. Regenerate the lock. Pass resume_sha and resume_parent through level outputs to the approval summary and compare them with the confirmation action, along with tag and mode. Carry the confirmed target and parent through release and prepare outputs to stage. Replace the capped-list and tip-equality assertions in the workflow checker and mutation helpers with complete-page and ancestor checks in both jobs. Follow `.github/workflows/release.md:170`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/release/workflow.test.ts .github/tools/src/release/workflow-frontmatter.test.ts .github/tools/src/release/workflow-mutations.test.ts .github/tools/src/release/commands/check-commit.test.ts .github/tools/src/release/commands/resume-model.test.ts .github/tools/src/release/testing/workflow.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 10: Capture source mismatches before bundle creation

**ID:** task-10

**Dependencies:** task-9

**Parallel group:** I

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — cross-language evidence and failed audit exit

**Review group:** source-proof

**Covers:** spec.md Success Criteria 8 (Release commit and recovery)

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/conformance/module.go`, `hooks/go/internal/conformance/hooks.go`, `.github/tools/src/conformance/domains/hooks/index.ts`, `.github/actions/conformance/action.yml`
- Test: `hooks/go/internal/conformance/module_test.go`, `hooks/go/internal/conformance/hooks_composition_test.go`, `.github/tools/src/conformance/domains/hooks/index.test.ts`, `hooks/go/cmd/hooktool/conformance_test.go`, `.github/tools/src/entrypoint/conformance-action.test.ts`

**Acceptance Criteria:**

- [ ] Only the proven digest mismatch yields a machine-readable record when the bundle never starts. Read, compiler, toolchain and unrelated errors still fail without qualifying.

**Steps:**

<details>
<summary>Steps 1-4: Capture source mismatches before bundle creation</summary>

**Step 1: Write the failing test**

Feed a real pinned mismatch and an unreadable output to the same module-rebuild-manifest rule. Include deduplicated diagnostics and an unrelated audit failure. Skip bundling. Exercise the actual domain and conformance action with a real mismatching build. Remove the step’s evidence path and require the bridge assertion to fail.

**Step 2: Verify the failure**

Run `go -C hooks/go test -count=1 ./internal/conformance ./cmd/hooktool && node --test .github/tools/src/conformance/domains/hooks/index.test.ts .github/tools/src/entrypoint/conformance-action.test.ts`. Expect failure because the two failures are indistinguishable to the trusted caller.

**Step 3: Implement the change**

Attach optional structured mismatch data at the successful hash comparison only. Preserve it through audit aggregation and the trusted hook-domain reader before returning failure. Validate the runtime key and distinct digests against the audited build record. Retain ordinary errors, diagnostics and exit status. Emit only to the release runner’s designated private evidence path. Bind the output path only on the trusted release conformance step and verify the action propagates it through the TypeScript domain to the recorder. Follow `hooks/go/internal/conformance/module.go:490`.

**Step 4: Verify the result**

Run `go -C hooks/go test -count=1 ./internal/conformance ./cmd/hooktool && node --test .github/tools/src/conformance/domains/hooks/index.test.ts .github/tools/src/entrypoint/conformance-action.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 11: Distinguish bundle mismatches from build failures

**ID:** task-11

**Dependencies:** task-9

**Parallel group:** I

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — early Go verifier and immutable bundle bytes

**Review group:** bundle-proof

**Covers:** spec.md Success Criteria 8 (Release commit and recovery)

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/hookbuild/hookbuild.go`, `hooks/go/cmd/hooktool/main.go`, `.github/tools/src/release/hooks-build.ts`, `.github/tools/src/release/commands/bundle.ts`, `.github/actions/release/action.yml`, `.github/tools/src/scripts/ci-release-run.ts`
- Test: `hooks/go/internal/hookbuild/hookbuild_test.go`, `hooks/go/cmd/hooktool/main_test.go`, `.github/tools/src/release/hooks-build.test.ts`, `.github/tools/src/release/commands/bundle.test.ts`, `.github/tools/src/release/action.test.ts`, `.github/tools/src/scripts/ci-release-run.test.ts`

**Acceptance Criteria:**

- [ ] Both mismatch paths retain distinct expected and observed hashes. Generic failures cannot create a qualifying report or a bundle.

**Steps:**

<details>
<summary>Steps 1-4: Distinguish bundle mismatches from build failures</summary>

**Step 1: Write the failing test**

Induce a runtime mismatch inside hooktool before TypeScript sees any outputs, then one in the later byte check. Compare with a missing input, build error and matching digests. Exercise the release action and ci-release-run bridge with a real trusted hooktool and altered digest.

**Step 2: Verify the failure**

Run `go -C hooks/go test -count=1 ./internal/hookbuild ./cmd/hooktool && node --test .github/tools/src/release/hooks-build.test.ts .github/tools/src/release/commands/bundle.test.ts .github/tools/src/release/action.test.ts .github/tools/src/scripts/ci-release-run.test.ts`. Expect failure because the first real mismatch is discarded on nonzero exit.

**Step 3: Implement the change**

Distinguish typed comparison failures inside Result.Verify. Carry asset and both hashes through hooktool and the trusted build caller, including the later runtime verifier. Keep the approved evidence fields identical across producers. Preserve cleanup, original nonzero status and refusal to publish unverified bytes. Keep the evidence path scoped to the trusted build comparison. Test its propagation through the composite action without adding write credentials. Follow `hooks/go/internal/hookbuild/hookbuild.go:268`.

**Step 4: Verify the result**

Run `go -C hooks/go test -count=1 ./internal/hookbuild ./cmd/hooktool && node --test .github/tools/src/release/hooks-build.test.ts .github/tools/src/release/commands/bundle.test.ts .github/tools/src/release/action.test.ts .github/tools/src/scripts/ci-release-run.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 12: Retain failed-step evidence in the canonical run

**ID:** task-12

**Dependencies:** task-10, task-11

**Parallel group:** J

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — independent artifact comparison and failure retention

**Review group:** attribution

**Covers:** spec.md Success Criteria 8 (Release commit and recovery)

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/release/failure-record.ts`, `.github/tools/src/release/failure-record.test.ts`
- Modify: `.github/workflows/release.md`, `.github/workflows/release.lock.yml`, `.github/tools/src/release/testing/mutation-cases-artifacts.ts`, `.github/tools/src/release/testing/workflow.ts`, `.github/tools/src/release/testing/mutation-support.ts`
- Test: `.github/tools/src/release/workflow.test.ts`, `.github/tools/src/release/workflow-mutations.test.ts`, `.github/tools/src/release/failure-record.test.ts`, `.github/tools/src/release/testing/workflow.test.ts`

**Acceptance Criteria:**

- [ ] One verified failure leaves attributable evidence in its own attempt even if later jobs skip. Generic failures and old records never qualify. No success or artifact replaces the failed check.
- [ ] Both prepare and stage failures retain a report even when later steps skip. Dropping the recorder breaks the workflow contract tests.

**Steps:**

<details>
<summary>Steps 1-4: Retain failed-step evidence in the canonical run</summary>

**Step 1: Write the failing test**

Fail each trusted producer in turn, including independent comparison of same-name different bytes. Simulate skipped dependent steps, absent files, timeout, a stale file and successful retry. Remove a capture step or move it past a failure-dependent skip and require the workflow mutation suite to notice.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/release/workflow.test.ts .github/tools/src/release/workflow-mutations.test.ts .github/tools/src/release/failure-record.test.ts .github/tools/src/release/testing/workflow.test.ts`. Expect failure because a genuine failure leaves no attributable record or a skipped comparison qualifies.

**Step 3: Implement the change**

Have the trusted comparator hash differing assets from both bundles before aborting. Record only validated mismatch fields in a fresh runner directory per step. Bind canonical repository, workflow, run and attempt, verified target, tag, job and failing step. On failure preserve that step’s record using the existing pinned artifact action before downstream conditions apply. Keep the original job red and attestation and publication gated. Regenerate the lock. Update the workflow checker and mutation helpers to require evidence capture at the first failing comparison while preserving recursive, roster and byte checks. Name the artifact by verified target, run ID, attempt, job and step. Upload only the single report with failure conditions before any early return can discard it. Follow `.github/workflows/release.md:540`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/release/workflow.test.ts .github/tools/src/release/workflow-mutations.test.ts .github/tools/src/release/failure-record.test.ts .github/tools/src/release/testing/workflow.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 13: Verify eligibility from the canonical attempt

**ID:** task-13

**Dependencies:** task-12

**Parallel group:** K

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — trusted read-only GitHub evidence

**Review group:** attribution

**Covers:** spec.md Success Criteria 8 (Release commit and recovery)

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/release/recovery-evidence.ts`, `.github/tools/src/release/recovery-evidence.test.ts`
- Modify: `.github/tools/src/release/github.ts`
- Test: `.github/tools/src/release/recovery-evidence.test.ts`, `.github/tools/src/release/github-client.test.ts`, `.github/tools/src/release/failure-record.test.ts`, `.github/tools/src/release/action.test.ts`, `.github/tools/src/scripts/ci-release-run.test.ts`, `.github/tools/src/entrypoint/conformance-action.test.ts`, `.github/tools/src/conformance/domains/hooks/index.test.ts`

**Acceptance Criteria:**

- [ ] Only a proven source or bundle mismatch at the immutable release qualifies. A dispatch SHA alone, a draft alone and a damaged published release never qualify. No token reaches candidate code.
- [ ] Neither a fabricated consumer fixture alone nor a missing source or bundle bridge can satisfy the end-to-end evidence test.

**Steps:**

<details>
<summary>Steps 1-4: Verify eligibility from the canonical attempt</summary>

**Step 1: Write the failing test**

Exercise read-only API fixtures for a failed main run resuming an earlier commit. Change attempt, run, workflow, repository, step conclusion, asset, hashes, target, tag, protection or publication state one at a time. Include multiple conflicting records. Drive a real pinned source mismatch and a real bundle mismatch through their production actions, recorder and eligibility reader. Stub only GitHub transport with those exact recorded bytes. Disconnect each bridge and require failure. Include denied Actions access, incomplete pagination and missing or expired artifacts.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/release/recovery-evidence.test.ts .github/tools/src/release/github-client.test.ts .github/tools/src/release/failure-record.test.ts .github/tools/src/release/action.test.ts .github/tools/src/scripts/ci-release-run.test.ts .github/tools/src/entrypoint/conformance-action.test.ts .github/tools/src/conformance/domains/hooks/index.test.ts`. Expect failure because an unrelated or incomplete report permits recovery.

**Step 3: Implement the change**

Use the canonical workflow identity and main dispatch, exact attempt jobs and bound artifact from task-12. Verify a completed failure at the named step, unique matching record, protected tag at the validated target and confirmed absence of a publication. Reconcile source expectations with the target build blob, runtime expectations with shipped bytes and comparison assets with the release roster. Reject expired, ambiguous, unavailable or PR-provided evidence. Share this read-only decision between PR and release paths. With contents: read and actions: read, paginate canonical release.lock.yml workflow_dispatch runs on main, inspect failed attempts and their attempt-specific jobs and steps, then list that run’s artifacts. Match the exact target, tag, attempt and step. Use the pinned download-artifact action with canonical repository, run ID and unique artifact ID into a fresh directory. Check its digest, require one regular report and reject ambiguity. Pass github.token only to trusted read steps and the pinned downloader. Denied reads or unresolved pagination cannot authorize repair. Follow `.github/tools/src/release/github.ts:190`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/release/recovery-evidence.test.ts .github/tools/src/release/github-client.test.ts .github/tools/src/release/failure-record.test.ts .github/tools/src/release/action.test.ts .github/tools/src/scripts/ci-release-run.test.ts .github/tools/src/entrypoint/conformance-action.test.ts .github/tools/src/conformance/domains/hooks/index.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

## S3

**Title:** Compatibility and recovery validation

**Outcome:** A GitHub installation exercises every registered field against the correct release, including both recovery paths.

**Scope:** CI for GitHub installs, repair PR, higher release and post-publication confirmation.

**Dependencies:** S2 and the matched-base rollout gate before enforcing CI.

### Task 14: Compare the published release by exact tag

**ID:** task-14

**Dependencies:** task-13

**Parallel group:** L

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — canonical release and Git identity

**Review group:** published

**Covers:** spec.md Success Criteria 1, spec.md Success Criteria 5, spec.md Success Criteria 9 (Which bytes an installation trusts and Confirm recovery after publication)

**Reproduction:** A PR can inherit wrong hashes without editing them.

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/ci-published-hooks.ts`, `.github/tools/src/scripts/ci-published-hooks.test.ts`
- Test: `.github/tools/src/scripts/ci-published-hooks.test.ts`

**Acceptance Criteria:**

- [ ] The correct prerelease passes. Every invalid identity or mismatched digest stops before execution with version and offending target or evidence category. A compatible later main head passes.
- [ ] A pre-publication dispatch rerun after publication is rejected before any callback.

**Steps:**

<details>
<summary>Steps 1-4: Compare the published release by exact tag</summary>

**Step 1: Write the failing test**

Serve a published prerelease while Latest differs. Alter a non-host digest on an unchanged base. Try draft, missing, truncated, malformed, extra, duplicate and wrong-version evidence. For recovery vary dispatch ref, first-parent ancestry, version fields and shipped mode or blob. Compare an original dispatch before publication with a later rerun of it, a fresh dispatch after publication and unavailable timestamps.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/scripts/ci-published-hooks.test.ts`. Expect failure because stale inherited bytes can reach the launcher.

**Step 3: Implement the change**

Resolve all five fields and regular shipped blob at the immutable snapshot. Use the exact canonical release and complete bare-name asset roster. Parse with the release helpers and compare six entries by name, excluding the Windows launcher. For a supplied recovery tag require a fresh main dispatch and identical pair at its canonical tagged ancestor or tip. Fail before runtime selection on unavailable evidence, malformed data or digest drift. Keep these reads out of local validation and release preparation. Resolve the canonical Validate run by run ID using actions: read. Bind event, ref and dispatch SHA to that original run. Require its created_at to be strictly later than the exact release’s published_at. Fail closed on missing, invalid or equal times. Attempt start time cannot refresh an old dispatch. Follow `.github/tools/src/release/assets.ts:145`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-published-hooks.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 15: Validate the complete registration inventory

**ID:** task-15

**Dependencies:** task-13

**Parallel group:** L

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — config parsing before native shell invocation

**Review group:** routes

**Covers:** spec.md Success Criteria 6 (CI for GitHub installs)

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `hooks/go/internal/conformance/compatibility.go`, `hooks/go/internal/conformance/compatibility_test.go`, `hooks/go/internal/conformance/registration/registrations.go`
- Modify: `hooks/go/cmd/hooktool/main.go`, `hooks/go/internal/hosttest/registrations.go`
- Test: `hooks/go/internal/conformance/compatibility_test.go`, `hooks/go/cmd/hooktool/main_test.go`, `hooks/go/internal/hosttest/registrations_test.go`

**Acceptance Criteria:**

- [ ] Each field maps to exactly one provider, event and native invocation. Mutations fail by provider and event before spawning. A new route requires fixtures and already released support.
- [ ] The unchanged test-facing API and production inventory agree, with no production import of hosttest.

**Steps:**

<details>
<summary>Steps 1-4: Validate the complete registration inventory</summary>

**Step 1: Write the failing test**

Read the four shipped configs, then drop, duplicate, add or alter one field, matcher, event, provider, wrapper, timeout or argument. Include a plausible unsupported new call. Run the existing hosttest contract against the shared reader and check the hooktool dependency list for test-only imports.

**Step 2: Verify the failure**

Run `go -C hooks/go test -count=1 ./internal/conformance ./cmd/hooktool ./internal/hosttest ./internal/conformance/registration`. Expect failure because a missing or unexpected route escapes the expected host set.

**Step 3: Implement the change**

Expose a narrow hooktool compatibility command using RunSchema and a shared registration reader. Move the reader, types and associated methods to the registration subpackage under the already digest-excluded conformance directory. Preserve hosttest.Registrations, Selected and the Registration type via wrappers and an alias. Keep testing and hosttest out of production imports. Require exact correspondence to the spec matrix before filtering by OS. Select eight Linux fields and four Windows fields. Derive invocations from known wrappers and validated arguments. Never evaluate unchecked config strings or commands in fixture payloads. Follow `hooks/go/internal/hosttest/registrations.go:77`.

**Step 4: Verify the result**

Run `go -C hooks/go test -count=1 ./internal/conformance ./cmd/hooktool ./internal/hosttest ./internal/conformance/registration`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 16: Stage cold GitHub installs on both hosts

**ID:** task-16

**Dependencies:** task-14

**Parallel group:** M

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — cold cache isolation and Windows archive selection

**Review group:** published

**Covers:** spec.md Success Criteria 5, spec.md Success Criteria 6 (CI for GitHub installs)

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/ci-hook-stage.ts`
- Modify: `.github/tools/src/scripts/ci-published-hooks.ts`
- Test: `.github/tools/src/scripts/ci-published-hooks.test.ts`, `.github/tools/src/release/tar.test.ts`

**Acceptance Criteria:**

- [ ] A real cold fetch selects only the expected digest. The bad download leaves no executable cache. Windows receives exactly its verified launcher and no preseeded runtime.

**Steps:**

<details>
<summary>Steps 1-4: Stage cold GitHub installs on both hosts</summary>

**Step 1: Write the failing test**

Preload the outer workspace and user cache. Give the cold stage wrong bytes with matching remote sums. Vary archive hash, duplicate launcher, non-regular entry and absent launcher. Use an actual gzipped plugin tar fixture and vary its prefix and compression.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/scripts/ci-published-hooks.test.ts .github/tools/src/release/tar.test.ts`. Expect failure because a cache masks the first fetch or Windows lacks a verified hint launcher.

**Step 3: Implement the change**

Copy only the candidate plugin inputs to a fresh root. Exclude runtimes, overlays and caches. Isolate provider, data and cache environment, remove release overrides for live runs and strip tokens. On Windows verify the compressed plugin archive bytes against the published checksum before gzip decompression. Use tarEntries on the decompressed bytes. Accept exactly one regular agentics-plugin-<tag>/bin/agx.exe and write only that file as bin/agx.exe. Reject duplicate, wrong-prefix, malformed or linked entries. Require no host runtime before the first dispatch and verify the fetched cache against installed bytes afterward. Clean up on all exits. In the test, use the fixture dispatcher to exercise this stage before wiring the full matrix. Follow `.github/tools/src/release/tar.ts:93`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-published-hooks.test.ts .github/tools/src/release/tar.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 17: Exercise every provider callback with released bytes

**ID:** task-17

**Dependencies:** task-15

**Parallel group:** M

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — native shell, payload and provider output contracts

**Review group:** routes

**Covers:** spec.md Success Criteria 6 (CI for GitHub installs)

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `hooks/go/internal/conformance/compatibility.go`, `hooks/go/cmd/hooktool/main.go`
- Test: `hooks/go/internal/conformance/compatibility_test.go`, `hooks/go/cmd/hooktool/main_test.go`

**Acceptance Criteria:**

- [ ] Linux x64 reports eight fields and Windows x64 four, cold then offline. A missing hint, generic denial, usage error or unexercised field fails with provider and event. No payload command executes.

**Steps:**

<details>
<summary>Steps 1-4: Exercise every provider callback with released bytes</summary>

**Step 1: Write the failing test**

Drive startup with fresh-session input and pre-tool with the provider benign and destructive payloads. Vary a hint, stream, status, denial reason, supported argument and timeout independently.

**Step 2: Verify the failure**

Run `go -C hooks/go test -count=1 ./internal/conformance ./cmd/hooktool`. Expect failure because an infrastructure denial or silent startup counts as success.

**Step 3: Implement the change**

Follow startup_test.go and the provider payload assertions. Use Bash or the approved Unix wrapper for Claude, Copilot, Codex and Antigravity from their correct roots. Run Copilot PowerShell and Codex commandWindows through cmd on Windows. Bound each invocation. Verify the staged launcher hint, exact allow and destructive-guard reason, exit and output channels. Track exercised fields and reject leftovers. Repeat from verified cache with fetching off. Use known-good fixture roots here, then connect the private cold stage in task-18. Follow `hooks/go/cmd/hook/startup_test.go:15`.

**Step 4: Verify the result**

Run `go -C hooks/go test -count=1 ./internal/conformance ./cmd/hooktool`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 18: Prove source changes preserve Copilot dispatch

**ID:** task-18

**Dependencies:** task-16, task-17

**Parallel group:** N

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — real builds, launcher selection and negative controls

**Review group:** transition

**Covers:** spec.md Success Criteria 1, spec.md Success Criteria 2, spec.md Success Criteria 3, spec.md Success Criteria 5, spec.md Success Criteria 6 (CI for GitHub installs)

**Reproduction:** The original source update caused all guarded Copilot calls to fail on a cold GitHub install.

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/ci-hook-transition.test.ts`
- Modify: `.github/tools/src/scripts/ci-published-hooks.ts`
- Test: `.github/tools/src/scripts/ci-hook-transition.test.ts`

**Acceptance Criteria:**

- [ ] The new build differs and verifies. The original shipped file and tracked snapshot survive both trials. Copilot permits the benign fixture and returns the specific destructive denial. Tampering names the target before dispatch and an unsupported call fails by event.

**Steps:**

<details>
<summary>Steps 1-4: Prove source changes preserve Copilot dispatch</summary>

**Step 1: Write the failing test**

Use a disposable Git checkout and freeze a known-good baseline runtime and published response before modifying digest-covered Go source. Compare clean, stale non-host digit and unsupported registration cases.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/scripts/ci-hook-transition.test.ts`. Expect failure because the compatibility entry point never exercises the real released dispatcher.

**Step 3: Implement the change**

Connect the stage and trusted hooktool through the Validate entry point. Drive make -C hooks/go build-all and make -C hooks/go verify after the edit in the fixture. Keep the frozen baseline independent of rebuilt bytes. Allow loopback release transport only inside the test harness. Run the real entry point twice with fresh roots. Snapshot tracked files after regeneration. Repeat with a changed shipped digest and separately a changed invocation. In the changed-source checkout unset inherited AGX_REPO_ROOT or pin it to that fixture, then run `go -C hooks/go test -count=1 -run '^TestBuildHostMatchesManifest$' ./internal/hookbuild` and require a real pass with divergent records and no skip. Follow `hooks/go/internal/conformance/fetch_test.go:61`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-hook-transition.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 19: Limit repair validation to an eligible PR

**ID:** task-19

**Dependencies:** task-18

**Parallel group:** O

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — trusted base and untrusted merge snapshot

**Review group:** repair

**Covers:** spec.md Success Criteria 8 (Unpublishable target)

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `.github/tools/src/scripts/ci-hook-repair.ts`, `.github/tools/src/scripts/ci-hook-repair.test.ts`
- Test: `.github/tools/src/scripts/ci-hook-repair.test.ts`

**Acceptance Criteria:**

- [ ] Only the eligible PR selects the earlier pair. A mutable title, a changed protected path or missing evidence cannot produce a successful repair verdict.
- [ ] An unreviewed PR, a prior-head approval or a failed review lookup cannot qualify. The exact approved head can be rechecked without changing code.

**Steps:**

<details>
<summary>Steps 1-4: Limit repair validation to an eligible PR</summary>

**Step 1: Write the failing test**

Compare an ordinary PR, a title-only attempt and a reviewed repair with live matching PR metadata. Change each protected config, helper, launcher, version or shipped mode. Include a stale edit event and earlier unrelated published tag. Omit approval, dismiss it, move the head after approval, supply stale metadata or deny review access. Re-read after approval on an unchanged head.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/scripts/ci-hook-repair.test.ts`. Expect failure because an ordinary PR bypasses unavailable assets or a qualified PR has no safe baseline.

**Step 3: Implement the change**

From the trusted base require the exact fix(release): recover v<V> prefix plus space and description, current PR and head identity, verified task-13 decision and unchanged versions, shipped pair, four configs, dispatcher, fetch helper and launcher scripts by Git mode and blob. Select the latest earlier published first-parent release. Substitute only its verified version files and shipped file in private test copies. Require its six matches and complete task-18 matrix. Never apply substitution to pushes or manual runs. Use a trusted base reader with pull-requests: read to fetch current PR metadata and all review pages. Require a current non-dismissed approving review from an eligible reviewer on the exact tested head. Reject superseded approval, unresolved change requests and stale head or base. Check again when producing the repair verdict. Until approval, keep repair blocked and rerun the same PR checks after review. Keep normal merge rules in force. Follow `.github/tools/src/scripts/ci-version-fields.ts:256`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-hook-repair.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 20: Rehearse the repaired bundle offline

**ID:** task-20

**Dependencies:** task-19

**Parallel group:** P

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — disposable release tree and isolation from credentials

**Review group:** repair

**Covers:** spec.md Success Criteria 8 (Unpublishable target)

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/scripts/ci-hook-repair.ts`
- Test: `.github/tools/src/scripts/ci-hook-repair.test.ts`, `.github/tools/src/release/commands/bundle.test.ts`

**Acceptance Criteria:**

- [ ] Only a reproducible candidate returns repair verified, V still unavailable. A failed rehearsal blocks it. The original version, failed checks, Git refs and working files remain intact.

**Steps:**

<details>
<summary>Steps 1-4: Rehearse the repaired bundle offline</summary>

**Step 1: Write the failing test**

Build an eligible merge with repaired source, then corrupt its build record, runtime output or independent archive. Record all changes to the original refs and files.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/scripts/ci-hook-repair.test.ts .github/tools/src/release/commands/bundle.test.ts`. Expect failure because the earlier release passes even when the repaired source cannot publish.

**Step 3: Implement the change**

In a private local repository rooted at the proposed merge, use the existing writer to promote the candidate record in a synthetic higher version commit with local tag and main ancestry. Invoke the trusted bundle, independent comparison and verification offline with preinstalled toolchains. Run without secrets, network publication or persistent Git changes. Preserve all normal PR checks and require both this result and the prior-release matrix. Follow `.github/tools/src/release/commands/bundle.ts:56`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-hook-repair.test.ts .github/tools/src/release/commands/bundle.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 21: Supersede a verified failed release after merge

**ID:** task-21

**Dependencies:** task-20

**Parallel group:** Q

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — protected dispatch and monotonic release selection

**Review group:** supersession

**Covers:** spec.md Success Criteria 8 (Unpublishable target)

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/tools/src/release/commands/resume-check.ts`, `.github/workflows/release.md`, `.github/workflows/release.lock.yml`, `.github/tools/src/release/testing/mutation-cases-gates.ts`, `.github/tools/src/release/testing/workflow.ts`, `.github/tools/src/release/testing/mutation-support.ts`
- Test: `.github/tools/src/release/commands/resume-check.test.ts`, `.github/tools/src/release/commands/resume-model.test.ts`, `.github/tools/src/release/workflow-mutations.test.ts`, `.github/tools/src/release/plugin.e2e.test.ts`, `.github/tools/src/release/workflow.test.ts`

**Acceptance Criteria:**

- [ ] Both proven failures permit a higher verified release. A read failure, stale evidence or non-increasing version cannot supersede V. No failed tag moves and no failed release is published.

**Steps:**

<details>
<summary>Steps 1-4: Supersede a verified failed release after merge</summary>

**Step 1: Write the failing test**

Replay both immutable failures through a matching repair squash and a higher release in a bare origin. Vary subject, first-parent order, run attempt, published status and level around approval. Remove actions: read in either decision job, substitute a different artifact or expose a lookup token to the candidate. Each mutation must fail.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/release/commands/resume-check.test.ts .github/tools/src/release/commands/resume-model.test.ts .github/tools/src/release/workflow-mutations.test.ts .github/tools/src/release/plugin.e2e.test.ts .github/tools/src/release/workflow.test.ts`. Expect failure because resume loops on the broken commit or a stale exception survives review.

**Step 3: Implement the change**

Only for a matching first-parent repair after V revalidate its protected files and canonical mismatch evidence and choose ordinary version analysis. Show the superseded tag and computed level, then repeat eligibility and compare the decision after approval. Require a version greater than V before push. Preserve all release checks, ordinary resume and the old tag. Regenerate the lock. In level and release grant contents: read and actions: read to the trusted decision steps using the job token. Run task-13 discovery and the pinned downloader with explicit github.token before analysis and again after approval. Compare run ID, attempt, artifact ID and target. Clear lookup credentials before analysis and candidate execution. Keep the separate release App token confined to the existing approved write path. Extend workflow contract and mutation assertions. Follow `.github/workflows/release.md:224`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/release/commands/resume-check.test.ts .github/tools/src/release/commands/resume-model.test.ts .github/tools/src/release/workflow-mutations.test.ts .github/tools/src/release/plugin.e2e.test.ts .github/tools/src/release/workflow.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 22: Require both hosts and a fresh recovery verdict

**ID:** task-22

**Dependencies:** task-21

**Parallel group:** R

**Tier:** Deep

**Role:** outcome

**Packet review:** yes — required CI coverage and recovery certification

**Review group:** validation

**Covers:** spec.md Success Criteria 1, spec.md Success Criteria 5, spec.md Success Criteria 6, spec.md Success Criteria 7, spec.md Success Criteria 8, spec.md Success Criteria 9 (Confirm recovery after publication and CI for GitHub installs)

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `.github/workflows/validate.yml`, `.github/tools/src/scripts/ci-areas.ts`, `.github/tools/src/scripts/ci-summary.ts`
- Test: `.github/tools/src/scripts/ci-areas.test.ts`, `.github/tools/src/scripts/ci-summary.test.ts`, `.github/tools/src/scripts/ci-workflow.test.ts`, `.github/tools/src/scripts/ci-hook-transition.test.ts`

**Acceptance Criteria:**

- [ ] Only a fresh tagged dispatch on main with the published pair, six matches and twelve verified fields confirms recovery. Eligible PRs report repair verified, V still unavailable separately. No ordinary push or PR can pass while V is unavailable.
- [ ] A later retry cannot certify a run created too early. Missing read permissions or withdrawn approval cannot select the repair exception.

**Steps:**

<details>
<summary>Steps 1-4: Require both hosts and a fresh recovery verdict</summary>

**Step 1: Write the failing test**

Drive the workflow fixtures for docs-only PRs and pushes, repair, ordinary manual and scheduled runs, and fresh tagged main dispatches after both recoveries. Drop each platform, fail it or substitute a different run, ref or release SHA. Replay an old PR. Model a run created before publication that reruns after it. Deny run or PR review reads and remove each token scope independently.

**Step 2: Verify the failure**

Run `node --test .github/tools/src/scripts/ci-areas.test.ts .github/tools/src/scripts/ci-summary.test.ts .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-hook-transition.test.ts`. Expect failure because Summary can pass without both required jobs or certify a stale rerun.

**Step 3: Implement the change**

Add optional expected-release-tag. Wire read-only Linux and Windows x64 jobs outside area selection on main PRs, main pushes and tagged dispatches. Use trusted base tooling for repair decisions and isolate the candidate. Require the offline rehearsal for repairs. Pass event, dispatch ref, tag and identities to expected-job logic and Summary dependencies. Reject missing, skipped, inconsistent or failed results. Record run, attempt, dispatch SHA, expected tag, release SHA and both outcomes. Preserve scheduled and empty-input behavior. On the first rollout, a base missing repair tooling cannot grant exceptions. Run ordinary compatibility against the proposed merge. Perform eligibility lookup in a trusted base job with contents: read, actions: read and pull-requests: read. Use explicit github.token only in its trusted readers and pinned artifact download. Never expose credentials to candidate steps. For recovery pass the original run ID to task-14 and record created_at and published_at with the two matching host results. Require Summary to reject a stale original run even when its new attempt passes. Check live approval and current head again before the repair verdict. Follow `.github/tools/src/scripts/ci-areas.ts:228`.

**Step 4: Verify the result**

Run `node --test .github/tools/src/scripts/ci-areas.test.ts .github/tools/src/scripts/ci-summary.test.ts .github/tools/src/scripts/ci-workflow.test.ts .github/tools/src/scripts/ci-hook-transition.test.ts`. Expect exit 0 and passing assertions for the cases above.

</details>

### Task 23: Document the operating and recovery procedures

**ID:** task-23

**Dependencies:** task-22

**Parallel group:** S

**Tier:** Standard

**Role:** support

**Packet review:** no

**Review group:** guides

**Covers:** spec.md Success Criteria 2, spec.md Success Criteria 3, spec.md Success Criteria 4, spec.md Success Criteria 6, spec.md Success Criteria 7, spec.md Success Criteria 8, spec.md Success Criteria 9 (Source builds and local dispatch and Release commit and recovery)

**Target model:** gpt-6.3-astra

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `CONTRIBUTING.md`, `hooks/README.md`, `hooks/REFERENCE.md`, `docs/ARCHITECTURE.md`, `docs/maintainers/release-runbook.md`, `docs/maintainers/secret-pattern-maintenance.md`
- Test: `CONTRIBUTING.md`, `hooks/README.md`, `hooks/REFERENCE.md`, `docs/ARCHITECTURE.md`, `docs/maintainers/release-runbook.md`, `docs/maintainers/secret-pattern-maintenance.md`

**Acceptance Criteria:**

- [ ] Each guide describes its own boundary accurately. The runbook walks both recoveries and their failure stops, identifies the maintainer as release owner and rejects PR reruns as proof.

**Steps:**

<details>
<summary>Steps 1-4: Document the operating and recovery procedures</summary>

**Step 1: Write the failing test**

Check all six guides against the two manifest names, then follow the existing runbook through a moved tip, an early verified mismatch and a post-publication dispatch.

**Step 2: Verify the failure**

Run `for guide in CONTRIBUTING.md hooks/README.md hooks/REFERENCE.md docs/ARCHITECTURE.md docs/maintainers/release-runbook.md docs/maintainers/secret-pattern-maintenance.md; do grep -qF 'BUILD-SHA256SUMS' "$guide" || exit 1; done && grep -E '^Commit the updated .*hooks/BUILD-SHA256SUMS' docs/maintainers/secret-pattern-maintenance.md && grep -F 'expected-release-tag' docs/maintainers/release-runbook.md && grep -F 'fix(release): recover' docs/maintainers/release-runbook.md && git diff --check`. Expect failure because the guides lack the build record or the recovery steps.

**Step 3: Implement the change**

Explain build and verify ownership, offline plugin:setup and staged launch, native staging, publication before registration, matching-base rollout and why an override cannot supply trust. Document interrupted publication, review identity, failed-attempt evidence, exact repair subject, higher replacement and fresh Validate on main with expected-release-tag. Distinguish missing evidence, operator retry and verified recovery. Replace the instruction to commit the shipped file in secret-pattern maintenance with the build record. Document the approved-head repair rerun and the original dispatch timestamp requirement. Follow `docs/maintainers/release-runbook.md:23`.

**Step 4: Verify the result**

Run `for guide in CONTRIBUTING.md hooks/README.md hooks/REFERENCE.md docs/ARCHITECTURE.md docs/maintainers/release-runbook.md docs/maintainers/secret-pattern-maintenance.md; do grep -qF 'BUILD-SHA256SUMS' "$guide" || exit 1; done && grep -E '^Commit the updated .*hooks/BUILD-SHA256SUMS' docs/maintainers/secret-pattern-maintenance.md && grep -F 'expected-release-tag' docs/maintainers/release-runbook.md && grep -F 'fix(release): recover' docs/maintainers/release-runbook.md && git diff --check`. Expect exit 0 with both runbook markers and no whitespace errors. Check the walkthrough against tasks 8–22.

</details>

## Acceptance Criteria

- [ ] Source and private installation checks pass with unequal records. Shipped changes and inherited drift each fail for the expected reason.
- [ ] The release commit, archive and independent rebuild agree, including releases with unchanged runtime bytes.
- [ ] Both hosts verify all twelve fields with published support, an empty initial cache and a fetch-disabled repeat.
- [ ] Resume preserves the exact commit. Repairs require attributable failed comparisons, an offline rehearsal and a higher release. Both paths require fresh confirmation.
- [ ] All existing tests continue to pass. New tests fail on removal of the corresponding check in isolation.

## Constraints

- **Implementation targets:** Codex planning driver `gpt-6.3-astra` at `high`. Standard uses the driver and Deep reaches the same model at the top of the available ladder. Targets are requests. Hold a task if unavailable. No alternate provider or model is approved.
- **Performance:** Keep the normal hook hot path unchanged. Limit cold downloads to isolated compatibility tests and retain bounded provider timeouts.
- **Compatibility:** Preserve the current provider envelopes, native architectures, staged offline setup, five manifests and six runtime names. The Windows launcher remains outside the roster. New calls must wait for published support.
- **Dependencies:** Use Go 1.27.4 from `hooks/go/go.mod` at planning, CI Node 26.13.1, npm 12.2.2 and the repository lockfile via `npm ci --ignore-scripts`. Follow a refreshed base’s declared pins. Keep existing action SHAs and gh-aw v1.4.8. No new external dependencies. Keep release code dependency-free at runtime.
- **Execution discipline:** Start each task with its failing case. Exclude missing prerequisites as a red result. For every negative control use an otherwise passing fixture and remove only the relevant check to prove the assertion fails, then restore it. Use disposable roots and private caches. Never execute fixture command content. Tasks 9, 12 and 21 each run `gh aw compile release` with the pinned compiler and require a second compilation to leave the lock unchanged. Compile outside credential-bearing jobs.
- **Cadence:** One local task commit per task, with separate failing-test, correction or revert commits when needed. Keep plan and trail commits separate at wave boundaries. Review staged content before committing. No publishing or release dispatch.
- **Non-goals:** No automatic repair of shipped data, new release credentials, alternate trust source, registration exceptions or threat-model work.
- **Verification stop:** Tasks 1–22 require their listed checks and the outcome proof. Run `npm run test:typecheck` and `npm run test:boundaries` expecting exit 0. Require repository PR validation in CI, both native compatibility jobs and the applicable manual native smoke checks. A skipped required result is outstanding. Task 23 verifies the guides. Actual recovery belongs to the maintainer and can be certified only by the fresh successful tagged Validate run after publication.
- **Optional confidence work:** none.
- **User-environment effects:** none. No CLI reinstallation, profile edits, browser launch or authentication prompt. Git writes stay local. CI uses read-only access for published evidence and PR checks. The existing release approval remains mandatory.
