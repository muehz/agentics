# One approval covers every release

Every release waits for a required reviewer on the `release-commit` environment, which also holds the release App
secrets and is restricted to `main`. The separate `approve-major` job and its `github-release` environment are removed.

The `level` job still computes the level with semantic-release before anyone is asked to approve. It writes the level to
the run summary, and the waiting job is named for it, such as `release (major)`. The release plugin still refuses a
major unless `AGX_MAJOR_APPROVED` is `true`, which the workflow now derives from the level the `level` job reported. A
release that turns out major after a lower level was shown therefore fails.

## Why

With a reviewer on every release, a second reviewer for majors repeated the same decision by the same person. The
repository settings had also drifted from the earlier design: `release-commit` had the reviewer and `github-release` did
not exist. GitHub creates a missing environment without protection rules, so `approve-major` would have passed without
asking and still reported the major as approved.

## What this costs

A major no longer needs a second, separate confirmation. The protection is that the approver reads the level first.
