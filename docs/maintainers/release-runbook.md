# Release runbook

The **maintainer is the release owner**. `.github/workflows/release.md` computes the version from squash-merge titles,
advances the five plugin version fields together with `hooks/SHA256SUMS` (promoting the reviewed parent's canonical
`hooks/BUILD-SHA256SUMS` blob verbatim, or keeping `hooks/SHA256SUMS` unchanged in a five-file diff when runtimes did
not change), and publishes the release ([ADR 0007](../adr/0007-release-version-is-computed-from-subjects.md)). Ordinary
pull requests cannot edit `hooks/SHA256SUMS`. Use this page to set up releasing, approve a run, or recover from a
failure.

## Required settings

The release job fails without these. They live in GitHub, not in the repository.

- [ ] The release GitHub App is installed on this repository only, with Contents write and Metadata read.
- [ ] The `release-commit` environment exists, is restricted to `main`, and has a required reviewer. Every release waits
      there. Read the job name — `release (<level>)`, `release (resume)`, or `release (<level> superseding v<V>)` — and
      the `level` job's `Show the level` step summary (mode, level, target tag/SHA, reviewed parent SHA, and any
      supersession `run/attempt/artifact` evidence ID) before approving.
- [ ] `AGX_RELEASE_CLIENT_ID` and `AGX_RELEASE_PRIVATE_KEY` are secrets of the `release-commit` environment, and the
      repository-level copies, including any `AGX_RELEASE_APP_ID`, are deleted.
- [ ] The App is a bypass actor on the `main` ruleset in `always` mode.
- [ ] A ruleset on `v*` blocks tag creation, update, and deletion (`active`, covering `refs/tags/v*` or `~ALL` with no
      exclusions) for everyone except the App and organization admins. Recovery evidence verification requires an active
      tag ruleset covering all three operations.
- [ ] Merge commits and rebase merges are disabled in repository settings and in the `main` ruleset's allowed merge
      methods.

The release commit and tag show as `<app-slug>[bot]`. The GitHub release shows as `github-actions[bot]`. That is
expected: only the `release` job holds the App token. `release` does no Go compilation; `set-version` promotes the
reviewed parent's `hooks/BUILD-SHA256SUMS` without touching the working tree during dry runs.

**Matching-base rollout.** `validate.yml`'s published-hook compatibility checks require `main`'s five plugin versions
and `hooks/SHA256SUMS` to match an existing published release `v<V>`. If `main` starts with drift between the version
and `hooks/SHA256SUMS`, dispatch a release to restore matching version and shipped checksums before enforcing CI on
ordinary pull requests.

## Approval and review identity

Two separate human review gates protect release and recovery transitions:

- **`release-commit` approval (release workflow).** Before approving, check the `release` job name and the `level` step
  summary. After approval, `release` re-runs `resume-check` (and re-verifies any failed-attempt evidence for repair),
  stopping (`release: decision changed since the level job`) if publication state, mode, target SHA, reviewed parent, or
  evidence changed since `level`. Before pushing in `analyze` mode, `plugin.ts` enforces the exact approved level
  (`AGX_APPROVED_LEVEL`, plus `AGX_MAJOR_APPROVED` for `major`) and, when superseding `v<V>`, requires the computed
  version to strictly exceed `V`.
- **Repair PR review identity (Validate workflow).** `Check / Published hook baseline`, both `Check / Published hooks`
  host jobs, and `Summary`'s `Verify live repair approval` step all require a live `APPROVED` review from a human `User`
  collaborator with `write`, `maintain`, or `admin` permission who is **not** the PR author, on the **exact tested PR
  head SHA**, with no unresolved `CHANGES_REQUESTED`.

## Run a failed release again

First classify the failure before choosing an action:

| Situation                                                                                                                                                                                                                                            | Action                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Operator retry** — transient/network/timeout/infrastructure failure, missing tag, or an interrupted run where `v<V>` is still unpublished                                                                                                          | Dispatch **Agentics Release** on `main` again to resume `v<V>`, then run [Confirm recovery after publication](#confirm-recovery-after-publication).                                  |
| **Missing or non-qualifying evidence (unpublished `v<V>`)** — compile/toolchain error, read error (even under `module-rebuild-manifest`), unrelated conformance failure, timeout, cancelled/generic failure, expired artifact, or draft-only release | Do **not** open a repair PR (it will be rejected). Diagnose the cause, fix tooling/environment if needed, and retry **Agentics Release** on `main` while `v<V>` remains unpublished. |
| **Published release with a missing asset** — `v<V>` is already published, so assets are immutable and `resume-check` returns `released` (skipping `release`)                                                                                         | Neither a repair PR nor rerunning **Agentics Release** can fix a published release. Ship a follow-up patch PR and dispatch a new higher release.                                     |
| **Verified mismatch on an immutable target** — protected tag `v<V>` exists and the latest relevant failed release attempt uploaded a structured `failure.json` mismatch artifact from `prepare` or `stage`                                           | Follow [Recover an unpublishable release target](#recover-an-unpublishable-release-target) (repair PR + higher replacement), then confirm with fresh Validate.                       |

### Resume an interrupted release

It is safe to run again when a release failed before publication — even if later ordinary commits (such as docs-only
commits) have since landed on `main`:

```bash
gh workflow run release.lock.yml --ref main
```

Or open Actions, select **Agentics Release**, and choose **Run workflow** on `main`.

1. **Decision (`level` job).** `resume-check` reads the complete list of published release tags and the version `V` at
   the dispatch head:
    - If `v<V>` is unpublished (and no matching repair squash supersedes it), `resume-check` walks the first-parent
      history of `main` to find the unique single-parent `chore(release): v<V> [skip ci]` commit that introduced `v<V>`,
      confirms the dispatch head still has version `V` and the exact same `hooks/SHA256SUMS` blob, and confirms any
      existing tag `v<V>` peels to that commit. `level` skips `Compute the level`, prints
      `Resume v<V> at <target-sha> from reviewed parent <parent-sha>.`, and queues `release (resume)`.
    - If `v<V>` is already published and `main` ends in its release commit, nothing changes (`released`).
    - Otherwise `level` runs normal version analysis (`analyze`) from titles since the last tag.
2. **Approval and tagging (`release` job).** Confirm `release (resume)` and the target tag, target SHA, and reviewed
   parent SHA in the `level` summary before approving `release-commit`. After approval, `release` reconfirms the exact
   decision, checks out the reviewed parent as verifier, runs `check-commit` (enforcing single parent, author/committer
   `<app-slug>[bot]`, strictly increasing version, five version-only manifest edits, mode-`100644` `hooks/SHA256SUMS`
   matching the parent's `hooks/BUILD-SHA256SUMS`, and tag order), and pushes `refs/tags/v<V>` at that exact SHA only if
   missing (or confirms an existing remote tag peels to it). It never rewrites `main`, retags, or includes later
   commits.
3. **Verification and publication (`prepare` and `stage` jobs).** Both jobs bind to that ancestor target SHA and check
   out its reviewed parent as verifier (never running the target as its own verifier), then run conformance, bundle
   build, independent rebuild comparison, attestation, and publication. Later releasable commits wait for a separate
   dispatch.
4. **Confirm recovery.** After publication completes, run
   [Confirm recovery after publication](#confirm-recovery-after-publication) with `expected-release-tag=v<V>`.

**Failure stops (resume refuses to run):**

- Shallow checkout or incomplete first-parent history, ambiguous or missing first-parent introduction of `v<V>`, or a
  release commit without a single parent or matching `chore(release): v<V> [skip ci]` subject.
- `hooks/SHA256SUMS` modified after the release commit, or any invalid release diff/author/mode in `check-commit`.
- A conflicting tag `v<V>` pointing at a different commit, or an older/conflicting stable tag ordering violation.
- Indeterminate or incomplete published-tag listing, or `v<V>` published before or during approval (the workflow never
  resumes a published `v<V>`).

## Recover an unpublishable release target

If the verified release commit for `v<V>` cannot produce a valid bundle, retrying that immutable commit cannot repair
its source. Preserve `v<V>` and its protected tag: never delete, move, or republish `v<V>`, never silently skip the
failed rebuild, and never allow a PR to rewrite `hooks/SHA256SUMS`. Instead, land a reviewed repair PR and supersede
`v<V>` with a strictly higher release.

### 1. Confirm the protected tag and failed-attempt evidence

1. **Protected tag.** `refs/tags/v<V>` must point to the validated release commit and be covered by an active tag
   ruleset blocking creation, update, and deletion. If the interrupted run stopped before creating the tag, run normal
   resume first so the App pushes `v<V>` at that commit.
2. **Structured mismatch record.** The latest relevant completed failed attempt of canonical
   `.github/workflows/release.lock.yml` (`workflow_dispatch` on `main`) must have uploaded exactly one unexpired
   artifact named `release-failure-<targetSha>-<runId>-<attempt>-<job>-<step>` containing `failure.json` from one of
   four verified mismatch producers:
    - `prepare` / `Validate Agentics` (`conformance`, kind `source-digest`): pinned source rebuild digest differs from
      the target's `hooks/BUILD-SHA256SUMS` (qualifies even though later bundle steps never ran).
    - `prepare` / `Build exact release bundle` (`bundle`, kind `runtime-digest`): target rebuild digest differs from
      `hooks/SHA256SUMS`.
    - `stage` / `Independently rebuild the release bundle` (`bundle`, kind `runtime-digest`): independent rebuild digest
      differs from `hooks/SHA256SUMS`.
    - `stage` / `Compare release candidate with the independent bundle` (`compare`, kind `bundle-bytes`): candidate and
      independent bundle asset bytes differ.

**What does not qualify (stops before repair):** a missing or expired artifact; a `module-rebuild-manifest` failure
caused by an unreadable build rather than distinct expected and observed 64-hex digests; a compilation, toolchain, or
read error; an unrelated conformance failure; a timeout, cancellation, or generic job failure; a draft-only release or
missing asset on a published release; a PR-supplied report; or evidence bound to a different run, attempt, or SHA.

### 2. Open, approve, and rerun the repair PR

1. **Fix source and update the build record.** Fix the defect on a branch from `main`, run `make -C hooks/go build-all`
   and `make -C hooks/go verify`, and commit the updated `hooks/BUILD-SHA256SUMS`.
2. **Use the exact reserved repair subject.** Title the pull request:

    ```text
    fix(release): recover v<V> <description>
    ```

    `<description>` must be non-empty single-line text with no trailing period, and the PR body must include
    `## What changed`. A title alone authorizes nothing.

3. **Keep all 13 protected files unchanged.** The PR must pass all ordinary checks (`PR / Version fields`, source
   rebuild, tests) and keep all 13 protected files byte- and mode-identical to the base:
    - Mode `100644`: `.claude-plugin/marketplace.json`, `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`,
      `.github/plugin/plugin.json`, `.antigravity-plugin/plugin.json`, `hooks/SHA256SUMS`, `hooks.json`,
      `hooks/hooks.claude.json`, `hooks/hooks.copilot.json`, `hooks/hooks.codex.json`, and `hooks/fetch-hook.ps1`.
    - Mode `100755`: `hooks/run-hook.cmd` and `bin/agx`.
4. **Approved-head repair rerun.** Until a current `APPROVED` review from a human collaborator with write, maintain, or
   admin permission (not the PR author, with no unresolved `CHANGES_REQUESTED`) exists on the **exact tested PR head
   SHA**, `Check / Published hook baseline` fails and repair stays blocked. After the reviewer approves that exact head
   commit, **rerun the PR's Validate workflow without pushing or changing code**. Any new commit invalidates approval
   and requires a fresh review and rerun.
5. **Verify the repair verdict.** All repair checks run from the trusted base checkout with read-only permissions (no
   write credentials):
    - Re-verifies the canonical failed-attempt evidence and confirms `v<V>` is still unpublished.
    - Selects the most recent earlier published release on first-parent history before `v<V>`, checks its live tag ref
      and `hooks/SHA256SUMS` against its published release assets, and runs all 11 compatibility fields (8 on Linux x64,
      4 on Windows x64) against that earlier baseline in a private snapshot.
    - On Linux x64, runs an **offline bundle rehearsal** promoting the proposed merge's `hooks/BUILD-SHA256SUMS` into a
      synthetic next-patch commit in a disposable repository, builds two independent bundles, and requires byte-for-byte
      equality across all ten release assets.
    - `Summary` re-verifies live PR approval and unpublished `v<V>` and prints
      **`repair verified, v<V> still unavailable`**.

Ordinary PRs and pushes to `main` remain blocked until a valid replacement release is published.

**Failure stops (repair PR blocked):** missing or malformed `fix(release): recover v<V> ` subject; missing live
collaborator approval on the exact tested head (or author self-approval / unresolved changes requested); any byte or
mode edit to the 13 protected files; missing, expired, or non-qualifying mismatch evidence; `v<V>` published meanwhile;
no earlier published first-parent baseline; failed earlier-baseline matrix; or failed offline bundle rehearsal.

### 3. Merge and supersede with a higher release

1. **Squash-merge the repair PR onto `main`**, preserving its `fix(release): recover v<V> <description>` subject.
2. **Dispatch Agentics Release on `main`:**

    ```bash
    gh workflow run release.lock.yml --ref main
    ```

3. **Verify supersession before approving `release-commit`.** `level` runs `resume-check`, detects the matching
   single-parent `fix(release): recover v<V> ` squash commit after tagged `v<V>` with all 13 protected files unchanged
   from `v<V>` through the dispatch head, discovers and verifies the canonical failed-attempt evidence, switches from
   `resume` to `analyze` with evidence `<runId>/<attempt>/<artifactId>`, and computes the replacement release level.
   Inspect the job name **`release (<level> superseding v<V>)`** and the `level` summary line
   **`Supersede v<V> at <target-sha> (run/attempt/artifact <runId>/<attempt>/<artifactId>).`** before approving.
4. **Post-approval enforcement and publication.** After approval, `release` re-runs `resume-check`, re-verifies the
   failed-attempt evidence and unpublished status, confirms the decision still matches `level`, enforces the exact
   approved level (`AGX_APPROVED_LEVEL`) and strictly higher version (`nextRelease > V`) before pushing, and creates a
   new release commit and strictly higher tag `v<V_next>`. Tag `v<V>` is preserved untouched and never reused. `prepare`
   and `stage` run the full immutable conformance, bundle build, independent comparison, attestation, and publication
   pipeline for `v<V_next>`.
5. **Confirm recovery.** After `v<V_next>` publishes, run
   [Confirm recovery after publication](#confirm-recovery-after-publication) with `expected-release-tag=v<V_next>`.

**Failure stops (supersession refuses to push):** missing or unprotected tag `v<V>`, missing/expired/unverified failure
artifact, any of the 13 protected files changed between `v<V>` and dispatch head, `v<V>` published before approval,
decision drift between `level` and `release`, computed level differing from the approved level, or computed version not
strictly exceeding `V`.

## Confirm recovery after publication

Because the release commit carries `[skip ci]` and PR reruns test an older merge revision (`pull_request`), **PR reruns
are rejected as recovery proof**. After either a resumed release or a higher replacement publishes, start a **fresh**
**Validate** workflow dispatch on `main` with `expected-release-tag` set to the exact newly published tag (for example
`v1.233.0`, or `v1.233.1` after superseding `v1.233.0`):

```bash
gh workflow run validate.yml --ref main -f expected-release-tag=vX.Y.Z
```

Or open Actions, select **Validate**, choose **Run workflow** on `main`, and enter `vX.Y.Z` in `expected-release-tag`.
Leaving `expected-release-tag` empty runs ordinary manual validation (which skips the published-hooks jobs) and **cannot
certify recovery**.

**Pre-execution identity checks:**

- Must be a `workflow_dispatch` run of canonical `.github/workflows/validate.yml` in `muehz/agentics` on
  `refs/heads/main`, with a canonical version tag `vX.Y.Z`.
- **Original dispatch timestamp (`created_at > published_at`).** The Validate run's original `created_at` must be
  strictly later than the release's `published_at`. Rerunning a Validate workflow dispatched before publication
  preserves its original `created_at` even on attempt 2+ and is rejected
  (`Validate created_at must be strictly after release published_at`).
- A published (non-draft) GitHub Release must exist at `vX.Y.Z` (a published prerelease qualifies), its tagged commit
  must be the dispatch SHA or a first-parent ancestor of it, and the dispatch SHA must keep all five versions equal to
  `X.Y.Z` with `hooks/SHA256SUMS` matching the tagged release's blob and mode `100644`. A later ordinary commit on
  `main` that retains the pair is valid. Earlier-release repair substitution is never permitted here.

**Verification and verdict:**

- Both `Check / Published hooks (Linux x64)` (8 fields) and `Check / Published hooks (Windows x64)` (4 fields) compare
  all six entries of `hooks/SHA256SUMS` against the release's `SHA256SUMS` asset and exercise all 11 registered command
  fields (cold download followed by offline cache replay).
- `Summary` requires both platform jobs to succeed with matching tag, release SHA, `created_at`, and `published_at`,
  records the event, run, attempt, ref, dispatch SHA, expected tag, release SHA, timestamps, and both host results under
  `Published hooks`, and reports **`recovery verified (vX.Y.Z)`**.

**Failure stops:** a wrong ref, untagged dispatch, PR rerun, pre-publication dispatch rerun
(`created_at <= published_at`), draft or missing release, unrelated or superseded version, altered `hooks/SHA256SUMS`,
or any missing, skipped, or failed required job leaves recovery **unverified**. A validation failure does not undo
publication and never authorizes modifying a published asset or tag — fix the defect in a new PR and follow-up release.

## A tag with no release

For an older stranded tag (never for the current unpublished version `V`, which resume and supersession handle above),
`resume-check` emits `::warning::vX.Y.Z has no published release; settle it by hand` and continues. An older stranded
tag never redirects a later version.

Failed or superseded release target tags are permanently preserved and **never deleted**, just like published release
tags. When `resume-check` emits `::warning::v<V> has no published release; settle it by hand` on later dispatches for a
preserved superseded tag `v<V>`, that warning is expected and does **not** authorize deleting the tag.

For any other older stranded tag (never a published release tag or a failed/superseded release target tag):

1. Find the tag's commit: `git rev-parse vX.Y.Z^{commit}`.
2. Open an issue that names the tag and why its release did not publish. The next release covers its changes, so nothing
   else is required.
3. Delete the older stranded tag only if no release was ever published for it and it is not a failed or superseded
   release target tag. An admin has to do this:

    ```bash
    git push origin :refs/tags/vX.Y.Z
    ```

    Never delete or reuse a published release's tag or a failed/superseded release target tag.

## Rotate the App key

1. In the App's settings, generate a new private key.
2. Replace the `AGX_RELEASE_PRIVATE_KEY` secret in the `release-commit` environment.
3. Run the release workflow and confirm the `release` job mints its token.
4. Delete the old key.

`AGX_RELEASE_CLIENT_ID` does not change.

## Reinstall the App

1. Install it on this repository only, with Contents write and Metadata read. Grant nothing else.
2. If the App or key changed, update both secrets in the `release-commit` environment.
3. Add it again to the `main` ruleset bypass list (`always` mode) and the `v*` ruleset's allowed actors. A new
   installation has a new ID, so old entries don't carry over.
4. Run the release workflow and confirm the `Mint the release App token` step passes.

## Check a release by hand

A release has ten files (`hooks/SHA256SUMS` is packaged inside `agentics-plugin-v<V>.tar.gz` and matches the six runtime
entries in the release's `SHA256SUMS` asset; `hooks/BUILD-SHA256SUMS` is excluded from the plugin archive). To verify a
downloaded set:

```bash
node .github/tools/src/release/cli.ts verify --assets <release-dir> --tag <tag>
```

To test an install, follow the [setup guide](../guide/01-setup.md) with a fresh provider profile. For an offline check,
also confirm that the installed CLI prints help with `AGX_NO_FETCH=offline`.
