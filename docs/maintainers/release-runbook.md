# Release runbook

`.github/workflows/release.md` computes the version from squash-merge titles and publishes the release
([ADR 0007](../adr/0007-release-version-is-computed-from-subjects.md)). Use this page to set it up or when a run fails.

## Required settings

The release job fails without these. They live in GitHub, not in the repository.

- [ ] The release GitHub App is installed on this repository only, with Contents write and Metadata read.
- [ ] The `release-commit` environment exists, is restricted to `main`, and has a required reviewer. Every release waits
      there. The job is named for its level, such as `release (major)`, so read it before approving.
- [ ] `AGX_RELEASE_CLIENT_ID` and `AGX_RELEASE_PRIVATE_KEY` are secrets of the `release-commit` environment, and the
      repository-level copies, including any `AGX_RELEASE_APP_ID`, are deleted.
- [ ] The App is a bypass actor on the `main` ruleset in `always` mode.
- [ ] A ruleset on `v*` blocks tag create, update, and delete for everyone except the App and organization admins.
- [ ] Merge commits and rebase merges are disabled in repository settings and in the `main` ruleset's allowed merge
      methods.

The release commit and tag show as `<app-slug>[bot]`. The GitHub release shows as `github-actions[bot]`. That is
expected: only the `release` job holds the App token.

## Run a failed release again

It is safe to run again.

```bash
gh workflow run release.lock.yml --ref main
```

Or open Actions, select **Agentics Release**, and choose **Run workflow** on `main`.

- If `main` ends in an unfinished `chore(release): vX.Y.Z [skip ci]` commit, the run finishes that release. It creates
  the tag if missing and publishes.
- Otherwise it computes the next version from the titles since the last tag.
- If the head is already released, nothing changes.

To see which happened: a resumed run skips the `level` job's `Compute the level` step and still runs `release`.

## A tag with no release

The `resume-check` step warns `vX.Y.Z has no published release; settle it by hand`. The run continues.

1. Find the tag's commit: `git rev-parse vX.Y.Z^{commit}`.
2. Open an issue that names the tag and why its release did not publish. The next release covers its changes, so nothing
   else is required.
3. Delete the tag only if no release was ever published for it. An admin has to do this:

    ```bash
    git push origin :refs/tags/vX.Y.Z
    ```

    Never reuse a published release's tag.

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

A release has ten files. To verify a downloaded set:

```bash
node .github/tools/src/release/cli.ts verify --assets <release-dir> --tag <tag>
```

To test an install, follow the [setup guide](../guide/01-setup.md) with a fresh provider profile. For an offline check,
also confirm that the installed CLI prints help with `AGX_NO_FETCH=offline`.
