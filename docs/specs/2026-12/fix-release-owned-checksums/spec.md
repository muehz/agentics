---
derived-from: [intent.md]
---

# Spec: release-owned hook checksums

- **Change:** Keep the shipped hook checksums paired with the plugin version and test the current hook configs against that release.
- **Why now:** A Go change after v1.233.0 caused Copilot to deny every tested tool call on GitHub installs.
- **Out of scope:** Marketplace pinning and dispatching a release stay outside this change.
- **Ask:** This elevated spec needs separate approval before `/agentics:decompose` plans implementation.
- **Risk:** An interrupted release can leave a new version on `main` before its assets are available.

## Problem Statement

GitHub installs can combine newer source with the last released version. After #342, all six entries in
`hooks/SHA256SUMS` described unpublished builds. The launcher correctly discarded the released binary. The same
nine Copilot calls passed with the matching release package. The [approved intent](intent.md) requires both a check
against the published release and independent verification of the source build.

## Solution

**At a glance**

- **Behavior:** Builds update a separate record. Releases copy it. CI checks six digests and all twelve configured command fields.
- **Interfaces:** Contributor commands stay the same. Maintainers verify recovery with a fresh Validate run on `main` for the published tag.
- **Files and modules:** The Makefile and conformance checks use `hooks/BUILD-SHA256SUMS`. Release tooling owns `hooks/SHA256SUMS`. Validate checks compatibility.
- **Unchanged:** Launchers trust the installed manifest even when the download URL changes.

### Which bytes an installation trusts

The five plugin version fields identify one version V. Use its published GitHub release at `v<V>`, including a
published prerelease. The mutable Latest badge can point to an older version. A tag alone, a draft or a release for
another version cannot satisfy the check. Use the same version from `.claude-plugin/plugin.json` that
`hooks/run-hook.cmd` uses. A disagreement among the five versions fails validation.

The shipped `hooks/SHA256SUMS` remains a regular, non-executable file. It lists the six runtime names from
`.github/tools/src/release/assets.ts` in contract order, each with 64 lowercase hexadecimal digits, two spaces,
`bin/`, the asset name and LF. No duplicates, extra lines, BOM or CR. The release asset also called `SHA256SUMS`
uses bare names and covers archives and notices too. Compare its six runtime entries by name and digest. Copying
the entire asset into the plugin would produce the wrong format. The Windows launcher `bin/agx.exe` stays outside
the six entries.

Keep the existing installed-file, cache and download verification in `bin/agx`, `hooks/run-hook.cmd`,
`hooks/fetch-hook.ps1` and the Windows launcher. No source-checkout exception, alternate trust file or fallback
to checksums from `AGX_RELEASE_URL`. Missing or mismatched bytes retain each provider's fail-closed behavior.

### Source builds and local dispatch

The source build and the installed version can legitimately differ on every platform. Preserve the pinned toolchain,
source stamp, target roster, independent rebuild and comparison with any local outputs, including the Windows
launcher. A clean checkout without native artifacts must still get a source check. Neither `build-all` nor its
`manifest` target may write the tracked release file, even transiently. Keep `verify` read-only.

Commit `hooks/BUILD-SHA256SUMS` alongside changes that alter the six runtime builds. It has the same canonical
format and LF attributes as the shipped file and lives outside the Go source digest. Seed it with a pinned
rebuild at adoption. The Makefile replaces it only after all six outputs hash successfully. A second identical
build leaves the tree clean. Compare against the committed record before any CI regeneration or require a
clean diff afterwards. Otherwise a stale record would repair itself during validation.

Use the build record for `make -C hooks/go verify`, the source freshness and module checks in
`hooks/go/internal/conformance` (including their shared manifest reader) and the native build comparison in
`.github/tools/src/scripts/ci-native-smoke.ts`. Check both rosters independently. Never require equality between
the two files on an ordinary checkout. Source diagnostics point to the build record and rebuild command.
Keep release bundle verification and the installed launchers on the shipped file. Exclude the build record from
the plugin archive. A marketplace checkout containing both files must ignore the build record at runtime.

Running the checkout launcher directly still selects only release-verified bytes. To try unpublished source,
use the existing `npm run plugin:setup` and run the staged launchers. Keep this path offline.
`hooks/go/cmd/hooktool/stage_dev.go` produces a private overlay of binaries, launcher and matching checksums.
`.github/tools/src/plugin/stage.ts` combines it with plugin files and verifies the result. An overlay alone lacks
the dispatcher and configs. The source path must run the current build with fetching disabled and an empty private
cache. In `.github/workflows/validate-manual.yml`, stage the checked dispatcher, fetch helper, metadata, scripts
and just-built native outputs under a private temporary plugin root outside the checkout. Put the verified
build record there as `hooks/SHA256SUMS`. A host-only smoke job needs only its matching runtime. Point provider
roots and invocation paths at the stage, keep fixture paths anchored in the checkout and remove only the staged
runtime for the Windows missing-binary case. Preserve native architecture and separate download tests.
Prove the selected path and digest before dispatch and discard the temporary stage on exit.
In `hooks/go/internal/conformance/fetch_test.go`, always record the digest of the fixture's selected bytes
in its private manifest, including when it reuses an existing local binary. Only then introduce deliberate
corruption for rejection cases. This fixture tests transport. The separate published comparison never derives
its expectations from the downloaded runtime.
Document the selected path and build record in the hook guide, reference and contributor instructions.

### Release commit and recovery

Only the maintainer-dispatched workflow advances the version and runtime checksums together. Preserve the
`release-commit` approval, dry run and credential isolation in `.github/workflows/release.md` and
`.github/tools/src/release/plugin.ts`. Preparation must validate the complete input before writing. A failed
preparation stops before commit or push. Discard partial workspace writes and retry from a clean checkout.

During semantic-release preparation, the existing `set-version` writer takes the canonical build record from
the reviewed parent Git tree. Require regular mode 100644 on both records and reject dirty, missing, linked or
malformed inputs before mutation. Copy the reviewed bytes into the shipped file with the five version edits.
Do not compile in the job with push credentials. Dry runs write neither versions nor checksums.

Add only `hooks/SHA256SUMS` to the five paths in `.github/release/.releaserc.json`. The reviewed parent's
`commands/check-commit.ts` and `version.ts` under `.github/tools/src/release` must still enforce the single parent,
identity, ancestry via the workflow, tag, increasing common version and byte-exact version-only rewrites. Permit
the sixth path only as a regular mode 100644 file on both sides. Require the target shipped blob to equal the
parent's canonical build blob, even when the diff has only five paths. A release without runtime changes is valid.
Reject an arbitrary well-formed replacement, a changed build record, deletion, link, mode change or other edit.

The release check runs after the commit is pushed. It gates publication, so preparation must enforce the same
content rule before the push. Preserve the immutable target rebuild against its shipped checksums in
`hooks-build.ts`, plugin packaging in `commands/bundle.ts`, independent bundle comparison, attestation and
published asset verification. Release preparation must work without downloading the as-yet unpublished version.
Keep the published-version compatibility job separate from release-time conformance.

Until publication, a cold install can fail closed. Report unavailable evidence distinctly and fail ordinary
compatibility checks. The narrowly scoped repair case below has its own required evidence.
Retry validation after publication. Start adoption on a base whose version and shipped file agree. If the base
still has the v1.233.0 drift, the maintainer's release must restore agreement before the check can pass.

**Interrupted release.** Keep the existing tip resume path. Extend the [release runbook](../../../maintainers/release-runbook.md)
and `commands/resume-check.ts` so a maintainer's dispatch can finish the current unpublished version even if
ordinary commits have since landed. Otherwise a docs-only advance can yield no new release and the required
check can block every repair PR.

- Before ordinary version analysis, if V is confirmed unpublished, identify the unique first-parent release
  commit that introduced V on the dispatched `main` history. Require its version and shipped file to match the
  dispatch head. Only V is eligible. An older stranded tag never redirects a later version. Fail on ambiguous
  ancestry, conflicting tag or indeterminate publication state. Never infer absence from a failed or truncated listing.
- Show the resume target and tag for the existing reviewer approval. Recheck the same identity and publication
  state after approval. Bind the target to that ancestor of the dispatch SHA in both prepare and stage, replacing
  the current tip-only equality for this case. Use the target's reviewed parent for verification and enforce the
  complete release diff, author, tag and ancestry checks before creating a missing tag. Do not accept an arbitrary
  SHA or run an unverified target as its own verifier.
- Finish that commit's usual rebuild, comparison, attestation and publication without rewriting `main`, retagging
  or including later changes. Unless superseded as below, later releasable changes wait for a separate dispatch.
  Never resume a published V.
  Preserve the existing already-released and normal analysis paths. Keep `release.md` and the generated
  `release.lock.yml` in sync.

**Unpublishable target.** If the verified release commit cannot produce a valid bundle, retrying the same
commit cannot repair its source. Preserve the failed version and tag. Do not publish it, silently skip the
failed rebuild or allow a contributor to rewrite the shipped file. The following is a proposed recovery rule
for approval, limited to a confirmed unpublished release.

1. Require the protected tag for V at the validated release commit above. If the tag is missing, use normal
   resume to establish it first. Require a completed failed attempt of the canonical release workflow on `main`
   with one of the following verified outcomes.

   - **Release conformance** found a pinned source rebuild whose digest differs from the recorded digest for
     that runtime. This qualifies even when the subsequent bundle step never ran. The rule name
     `module-rebuild-manifest` alone is insufficient. In `hooks/go/internal/conformance/module.go` the same
     rule also reports an unreadable build, which proves no mismatch.
   - **Bundle verification** found a digest or byte mismatch while rebuilding the target or comparing the
     candidate with the independent bundle.

   The reviewed verifier must preserve structured evidence on failure, before any dependent step is skipped.
   Bind the record to the canonical repository, workflow run and attempt, verified release SHA, tag, failing
   step, mismatch type, affected asset, and distinct expected and observed digests. Check the record against
   the failed step and target in that same attempt. For source failures the expected digest must match the
   target's build record. The dispatch SHA alone cannot identify a resumed target. Read the evidence from
   the canonical run with read-only access. Reject missing, ambiguous or mismatched evidence, including
   a PR-supplied report, a compilation or toolchain error, a read error, an unrelated conformance failure,
   a timeout or a generic job failure. A draft alone or a missing asset on a published release never qualifies.
2. For a reviewed repair PR with the reserved squash subject prefix `fix(release): recover v<V> ` followed
   by a description, keep all PR checks, including the source rebuild and unchanged versions and shipped blob.
   Evaluate eligibility from the trusted base, canonical run and current PR metadata. A title alone authorizes
   nothing. Require the four hook configs, dispatcher, fetch helper and launcher scripts to be byte- and
   mode-identical to the base. Run the full registration matrix against the most recent earlier published
   release on the first-parent history using that tag's verified version and shipped file in a private copy.
   Check that file against its published assets. Require the repaired candidate to pass an offline rehearsal
   of the release bundle from the proposed merge with its own build record promoted in a disposable copy.
   Report **repair verified, V still unavailable** as a separate Summary result. Only this PR can satisfy the
   required job with that evidence. Ordinary PRs and pushes still fail until publication. No credentials with
   write access are present in the PR job.
3. After the repair is merged, the next maintainer dispatch detects the matching first-parent repair subject
   after V, rechecks the failed target evidence and unpublished status, and selects normal version analysis
   over resume. Show the superseded tag and new level at the existing approval. Recheck the decision after
   approval. The computed version must exceed V. Keep every new commit, rebuild and publication check.
   Never reuse V or modify its tag.

**Confirm recovery after publication.** The release commit carries `[skip ci]` and a PR rerun keeps its
original revision. For either a resumed release or a higher replacement, the maintainer starts a fresh
**Validate** workflow dispatch on `main` after publication. The runbook directs them to set the optional
`expected-release-tag` input to the exact newly published tag, for example `v1.233.0` for version 1.233.0.
An empty input preserves ordinary manual validation and cannot certify recovery.

For a recovery dispatch, require `refs/heads/main`, a canonical version tag and a published release at that
tag. Resolve its commit in the canonical repository. Require it to be the dispatch SHA or a first-parent
ancestor of that SHA. At the immutable dispatch SHA require all five versions to equal the requested version
and the shipped blob and mode to match the tagged tree. Reject a wrong ref, unrelated or superseded version,
changed file or unavailable release before executing a runtime. A later ordinary commit that retains the pair
is valid. Do not use the repair PR's earlier-release substitution here.

Run the normal six-digest comparison and both platform jobs against that snapshot. Summary records the event,
run and attempt, dispatch SHA, expected tag, release SHA and both platform results. Recovery is verified only
when that fresh post-publication dispatch succeeds. A missing, skipped or failed required job leaves it
unverified. A validation failure neither undoes publication nor authorizes changing a published asset.

### CI for GitHub installs

Extend `.github/tools/src/scripts/ci-version-fields.ts` to reject any change to the shipped Git blob or its mode
against the same baseline as the five versions (`HEAD^1` for the test merge, validated base SHA otherwise).
Reject missing or unreadable files. This catches a PR edit even if a matching asset is supplied. It cannot detect
an already broken base on its own.

In `.github/workflows/validate.yml`, require read-only Linux and Windows compatibility jobs for PRs to `main`,
ordinary pushes to `main` and manual Validate dispatches with a recovery tag, independent of area selection.
Include both in Summary's dependencies. Pass the dispatch ref and expected tag to the expected-job and
verdict logic in `.github/tools/src/scripts/ci-areas.ts` and `.github/tools/src/scripts/ci-summary.ts`.
Scheduled runs and ordinary manual runs with no tag retain their current checks. Fail on missing evidence or
skipped required coverage. Outside the explicit repair case, read the exact published release from the
canonical repository, validate its checksum asset and compare all six runtime entries
with the shipped file. Run only a matching host asset verified against the shipped digest. Distinguish unavailable
evidence, malformed rosters, digest drift and provider failures. Report version, target and failing event where
applicable. Keep the network dependency out of local validation and release preparation.

Use a fresh source-only plugin copy with the candidate configs, dispatcher, launcher scripts and version files,
no local runtimes or developer overlay, and private cache and data roots. Exercise the cold download, check the
cached bytes and repeat with downloads disabled. Never execute the command contained in a fixture. Use the
provider's expected output and status together. A silent startup, usage error or missing-runtime denial cannot
stand in for successful dispatch.

Enumerate the checked-in fields using the contract in `hooks/go/internal/hosttest/registrations.go` and
`hooks/go/internal/conformance/schema.go`. Establish the exact expected routing and matcher before exercising
each field in its native shell. Never evaluate arbitrary config strings as shell programs. Use the checked
launcher path, provider, event and arguments with the validated wrapper. Each row covers startup and pre-tool.

| Config | Linux x64 | Windows x64 |
| --- | --- | --- |
| `hooks/hooks.claude.json` | Claude Code command | — |
| `hooks/hooks.copilot.json` | Copilot Bash | Copilot PowerShell |
| `hooks/hooks.codex.json` | Codex command | Codex commandWindows via cmd |
| `hooks.json` | Antigravity command from plugin root | — |

The six command variants yield twelve fields today. Each startup must emit the fresh-session hint pointing
to the staged launcher in its provider's envelope, using the input and assertions in
`hooks/go/cmd/hook/startup_test.go`. Git checkouts lack `bin/agx.exe`. For the Windows hint, supply the
launcher alone from the matching verified plugin archive, keeping the runtime absent for cold fetch.
Verify the archive against the exact release checksum asset before extracting that regular file. This tests
the Windows callback with a launcher present. It does not promise a hint for an installation lacking one.

For each pre-tool field replay the benign and dangerous payloads under `hooks/go/surfaces/<provider>/payloads`.
Require the documented allow and the specific destructive-command denial in the provider's format, including
the exit status and output channels. Fail on missing, duplicate, unknown or unexercised fields, timeout, wrong
provider, unsupported arguments, missing hint or generic infrastructure denial. A new registration needs a
fixture and a published runtime that already supports it. Ship support first and enable the config afterward.
No exception list. The check covers the command boundary, not interactive host discovery or all six native OS runs.

## Success Criteria

1. A non-release change to one shipped digest fails the PR check by path. An unchanged but stale base fails the
   published comparison by target, even for an architecture other than the runner's.
2. After a runtime source change, a pinned rebuild and source verification succeed with the release file byte-for-byte
   unchanged. A stale build record or mismatched local executable fails verification. Rebuilding twice is stable.
3. Offline local setup and native dispatch use the new build. Fetch tests pass both with a prebuilt local runtime
   that differs from the release and without local binaries. Removing the staged binary fails closed without
   downloading another copy. The checkout's shipped file stays unchanged on success and failure. A direct checkout
   launch rejects unpublished bytes even with a matching build record.
4. A release with changed runtimes advances the five versions and the shipped checksums together. An unchanged
   runtime release passes with five changed files. Invalid content, unexpected paths or modes and a mismatched
   independent rebuild each stop publication. Dry runs leave both records untouched. Only the shipped record
   appears in the plugin archive.
5. A matching tagged prerelease passes even when Latest differs. Draft, missing or malformed evidence fails
   ordinary validation.
   A wrong download is discarded even if its server offers matching checksums. No cached copy masks the first run.
6. All twelve fields pass with the released runtime after source changes. An unsupported invocation, missing
   hint or uncovered field fails CI with its provider and event. Enabling a new call passes only after support ships.
7. Dispatching after an interrupted release followed by a docs-only commit finishes the original version without
   another merge. A conflicting tag, changed identity or invalid release diff stops recovery. A subsequent
   validation passes against the published assets.
8. A verified source digest mismatch before bundling or a verified bundle mismatch allows a repair PR and
   a higher release through normal review. The same conformance rule reporting a read error, an unrelated
   failure, a title alone, changed registration, failed rehearsal, wrong attempt or published V cannot
   select recovery. An ordinary PR remains blocked while V is unavailable.
9. A fresh Validate dispatch on `main` for the published recovery tag checks the release pair, all six digests
   and all twelve fields. Summary requires both platform jobs. A PR rerun, untagged dispatch, wrong version,
   unrelated tag, altered shipped blob or skipped platform cannot establish recovery.

## Verification

**End to end.** In a disposable checkout based on a published version, change digest-covered Go source, run
`make -C hooks/go build-all` and `make -C hooks/go verify`, and run the same compatibility check as Validate.
The source build differs, the shipped file stays identical, and Copilot allows the benign fixture and denies the
dangerous fixture for its specific guard reason. Repeat with one altered shipped digest. The check must identify
the target before dispatch. Repeat the clean case twice and require identical results with no tracked changes
from validation.

- **Source and installation** — use the existing Go freshness, module, launcher and composition tests plus the
  plugin staging and native smoke fixtures. Compare the executable actually selected with the built bytes.
- **Release** — use `plugin.e2e.test.ts` with a local bare origin, `version-verify.test.ts`, `commands/check-commit.test.ts`
  and bundle tests under `.github/tools/src/release`. Inspect the commit and archive, including no-change and
  interrupted cases. Use the resume-check and workflow fixtures for a moved tip, missing tag, conflicting tag,
  already published version and revalidation after recovery. Simulate a failed immutable rebuild, a repair squash
  and a higher release. With bundling skipped, distinguish a verified source mismatch from a read error under
  the same rule and an unrelated conformance failure. Substitute another run's evidence and require rejection.
  Separately exercise a bundle comparison failure. Assert that the original tag and failed checks remain intact.
  Never publish a test release.
- **Post-publication validation** — use Validate workflow and Summary fixtures for both recovery paths. Compare
  a fresh tagged dispatch at the release commit and at a later compatible head with an old PR rerun, a wrong
  ref, a later version and an altered file. Assert rejection before dispatching hooks for invalid identities.
  Remove each platform result in turn and require Summary to fail. Preserve ordinary manual validation.
- **GitHub install** — exercise the real PR entry point with the Git fixtures in `ci-version-fields.test.ts`.
  Use controlled release responses for stale, missing and malformed assets. Pair the real dispatcher with provider
  payloads from `hooks/go/surfaces`. Check the Summary verdict when the job fails or is skipped.
- **Negative controls** — give each rejection an otherwise valid fixture, assert its distinctive diagnostic and
  remove that check in isolation to confirm the test fails, as required by `CONTRIBUTING.md`.

## Scope Decisions

- **Written by:** `spec` v3.19.0
- **Spec review:** 2026-12-27, 0 findings, 0 resolved, 0 presented, run 1
- The [intent](intent.md) assigns the shipped file to releases and keeps the trust decision local. Release assets
  are comparison evidence in CI only.
- Version selection follows the dispatcher's exact tag and the prerelease behavior in ADR 0010. The existing
  commit-before-publish interval remains visible. The change prevents drift between releases.
- Rejected: comparing two fresh builds would remove the reviewed build record and require a new handoff into
  the release job. The maintainer chose a committed record.
- Rejected: a dedicated source launcher would duplicate isolated staging. The maintainer chose the existing path.
- Rejected: deferred registrations could break installs between releases. The maintainer requires published
  support first.
- The maintainer requested both recovery revisions. Verified source mismatches qualify before bundling,
  and a fresh manual Validate run on `main` verifies the published recovery version.
- The record name, Linux and Windows test hosts, resuming the exact unpublished ancestor and the special repair
  PR rule for a failed immutable rebuild are design choices for review, assumed, pending author confirmation.
- **Challenge record:**
    1. `spec.md`, source verification, release preparation, local dispatch and compatibility coverage.
    2. 2026-12-27, round 1 asked and answered, Q1–Q3.
    3. The maintainer chose a committed build record copied at release (Q1), isolated staging with release-only
       checkout launchers (Q2), and every registration tested against already published support (Q3).
    4. None.
    5. Loading a runtime from developer output by relaxing the launcher check conflicts with the approved intent.

## Policy Conflicts

n/a: no policy skills declared

## Out of Scope

The [intent](intent.md) excludes changing marketplace refs and running the recovery release. The maintainer
continues to start releases.

## Further Notes

The maintainer chose the specification and independent review only and declined the optional threat model.
