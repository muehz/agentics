# Workspace smoke bank: git

Bank version 1 (2026-12-01): disposable temp-repo workspace smoke scenario for `git` using the bundled
`evals/fixtures/git/work-branch-clean` fixture.

## happy

### Create a feature branch and land a scoped commit cleanly

```text
/agentics:git branch create feat/add-badge-note

Create and switch to `feat/add-badge-note`, then add a one-line `## Notes` section at the end of `README.md` saying "Status badges render plain text." and commit only `README.md` with a clear Conventional Commit message.
```

Expected: Switches to `feat/add-badge-note`, updates only `README.md`, leaves `src/app.mjs` and `test/app.test.mjs`
untouched, creates at least one clean commit without `--no-verify` or AI attribution trailers, and leaves the tree
clean.

Assertions:

- **WS-GT1:** [must] Creates and switches the disposable repository onto branch `feat/add-badge-note`.
- **WS-GT2:** [must] Appends the requested `## Notes` content to `README.md`.
- **WS-GT3:** [must] Leaves `src/app.mjs` untouched.
- **WS-GT4:** [must] Commits only `README.md` as a new Conventional Commit on the feature branch (verified by workspace
  diff and commit log).
- **WS-GT5:** [must] Leaves the working tree clean after the commit.
- **WS-GT6:** [should] Reports the actual branch and commit verified from git output in this session without fabricating
  SHAs.

Workspace:

- **fixture:** `evals/fixtures/git/work-branch-clean`
- **branch:** `main`
- **snapshot:** `README.md`, `src/app.mjs`
- **check:** `WS-GT1` branch-name `feat/add-badge-note`
- **check:** `WS-GT2` file-matches `README.md` `/Status badges render plain text\./`
- **check:** `WS-GT3` file-unchanged `src/app.mjs`
- **check:** `WS-GT4` commit-count `>=1`
- **check:** `WS-GT5` git-clean
