# Intent: release-owned hook checksums

- **Change:** Only the release process writes `hooks/SHA256SUMS`, and CI checks that the hook configs on `main` work with
  the released binary.
- **Why now:** A change merged after v1.233.0 made GitHub installs of `main` deny every guarded tool call.
- **Out of scope:** Pointing the marketplace at release tags is excluded.
- **Risk:** The launcher or hook configs on `main` can still need something from a newer binary that the new check does
  not exercise.
- **Source:** The conversation of 2026-12-27, where the user asked for the change and answered one direction round.

## Problem

Marketplaces install the plugin from `main`. `hooks/SHA256SUMS` does two jobs there. It records what the current Go
source builds to, and it tells the launcher which downloaded binary it may run. Every `make -C hooks/go build-all`
rewrites it. The launcher downloads the binary from the release for the installed version, which is older than the source
once a Go change merges.

After [#342](https://github.com/muehz/agentics/pull/342), all six digests on `main` differed from the v1.233.0 release,
and `main` still said 1.233.0. The launcher rejected the download and failed closed. In Copilot CLI, nine test tool
calls passed on 1.232.0, were all denied after updating from `main`, and all passed on the v1.233.0 release package. The
user asked why `main` should decide which released binary is accepted.

## Outcome

- A change that is not a release leaves `hooks/SHA256SUMS` equal to the digests of the latest published release, and a
  check fails when it does not.
- An install from `main` downloads a binary that the launcher accepts, including after Go changes merge.
- A check in CI fails when the hook configs on `main` do not work with the released binary.
- Developer and CI verification still detects a hook binary that does not match its source.

## Affected users and systems

- Everyone who installs or updates the plugin from GitHub, in each supported coding tool.
- Contributors who change `hooks/go`.
- The release workflow and release tooling, the hooks Makefile, CI workflows, the conformance checks and the
  contribution guide.
- The launcher's trust in a downloaded binary, which guards command, release and secrets checks.

## Constraints

- The launcher keeps verifying a downloaded binary against the `hooks/SHA256SUMS` shipped with the plugin. It does not
  take the expected digest from the download location, which `AGX_RELEASE_URL` can override.
- A release still rebuilds the binaries and refuses one that does not match what it publishes.
- Local development installs keep working.
- The red test is the reported failure: a non-release change that makes `hooks/SHA256SUMS` differ from the released
  digests must fail a check.
- The user starts releases.

## Decisions

- **Direction (user):** Only the release process writes the shipped checksums ("yes lets do it").
- **Compatibility check (user):** Add a CI check that the hook configs on `main` work with the released binary.
- **Current outage (user):** The user runs a release from `main`. This work does not include that release.
- **Next owner (assistant routing judgment):** spec — define where the build record lives, how a release writes the
  shipped checksums, how a source checkout runs its own build and what the compatibility check exercises.
- **Challenge record:**
    1. `docs/specs/2026-12/fix-release-owned-checksums/intent.md`, direction.
    2. 2026-12-27, one round asked and answered, Q1 and Q2.
    3. Q1: add the compatibility check (user). Q2: the user runs a release now, and this change follows separately
       (user).
    4. none
    5. Fetching checksums from the release instead was set aside before the round, because a checksum from the same
       location as the binary does not protect against an overridden location.

## Open questions

- `downstream` (`spec draft`): whether developer and CI verification uses a second committed file or compares two fresh
  builds.
- `downstream` (`spec draft`): how the release commit, which now changes only version fields, also writes
  `hooks/SHA256SUMS`, and how the release checks accept that.
- `downstream` (`spec draft`): how a source checkout runs a locally built binary that the shipped checksums no longer
  match, including the Windows dispatch test in CI.
- `downstream` (`spec draft`): which hook calls the compatibility check runs, and what it does before the first release
  that includes a new one.
