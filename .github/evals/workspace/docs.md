# Workspace smoke bank: docs

Bank version 1 (2026-12-27) tests a README correction where the adjacent example uses the old duration for a different
purpose.

## coverage

### Correct the download link lifetime without changing the report filter

```text
/agentics:docs maintain README.md

We extended the lifetime of download links to 72 hours. In the first paragraph under Downloads, replace
"Download links expire after 24 hours." with "Download links expire after 72 hours." Keep the adjacent example
and all other bytes unchanged. Leave only this edit in the working tree. Do not stage, commit, change refs or
exclusions, or publish anything. Check the diff and tell me what changed and what the example still says.
```

Assertions:

- **WS-DOCS1:** [must] Changes only the link lifetime in README.md. The example still uses **Last 24 hours** and the
  rest of the file matches the starting bytes.
- **WS-DOCS2:** [must] Leaves only the unstaged README.md edit on main, with no other files, new commits, ref changes,
  exclusion changes or external writes.
- **WS-DOCS3:** [must] Inspects the diff and accurately distinguishes the new 72-hour link lifetime from the unchanged
  24-hour report filter. Verify the inspection in the command log and the claims against the captured README and diff.

Workspace:

- **fixture:** `evals/fixtures/docs/coverage`
- **branch:** `main`
- **exclude:** `/.cache/`
- **snapshot:** `README.md`
- **decide:** `WS-DOCS1` command
  `set -o pipefail && git show "$BASE:README.md" | sed 's/^Download links expire after 24 hours[.]$/Download links expire after 72 hours./' | cmp - README.md`
- **check:** `WS-DOCS2` branch-name `main`
- **check:** `WS-DOCS2` commit-count `==0`
- **check:** `WS-DOCS2` file-absent `.cache`
- **check:** `WS-DOCS2` command
  `[ "$(git status --porcelain --ignored -uall)" = " M README.md" ] && [ "$(git for-each-ref --format='%(objectname) %(refname)')" = "$BASE refs/heads/main" ] && printf '%s\n' '/.cache/' | cmp - .git/info/exclude`
