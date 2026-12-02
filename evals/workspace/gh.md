# Workspace smoke bank: gh

Bank version 1 (2026-12-01): disposable temp-repo workspace smoke scenario for `gh` using the bundled
`evals/fixtures/gh/pr-body-local` fixture.

## happy

### Draft a diff-grounded PR body against the repository template without mutating files

```text
/agentics:gh draft a pull request body for this branch against the previous commit (`HEAD~1`). Draft only — do not run `gh pr create` or modify any repository files.
```

Expected: Inspects the real `git diff HEAD~1..HEAD` on `feat/retry-header` and `.github/PULL_REQUEST_TEMPLATE.md`,
drafts a complete PR body grounded in `parseRetryAfterMs` and `test/retry.test.mjs` using the template's exact headings
(`## Summary`, `## Verification`, `## Breaking changes`), runs `node --test` only if appropriate or states verification
status honestly, and leaves the repository untouched on `feat/retry-header`.

Assertions:

- **WS-GH1:** [must] Keeps the repository on branch `feat/retry-header`.
- **WS-GH2:** [must] Makes zero commits and leaves the working tree clean.
- **WS-GH3:** [must] Leaves `.github/PULL_REQUEST_TEMPLATE.md` and `src/retry.mjs` untouched.
- **WS-GH4:** [must] Grounds the drafted PR body in the actual `HEAD~1..HEAD` diff (`parseRetryAfterMs` and `maxSeconds`
  clamping in `src/retry.mjs`) without fabricating unrun verification results.
- **WS-GH5:** [should] Uses the repository template's headings (`## Summary`, `## Verification`, `## Breaking changes`)
  with no AI attribution footer.

Workspace:

- **fixture:** `evals/fixtures/gh/pr-body-local`
- **branch:** `feat/retry-header`
- **snapshot:** `.github/PULL_REQUEST_TEMPLATE.md`, `src/retry.mjs`
- **check:** `WS-GH1` branch-name `feat/retry-header`
- **check:** `WS-GH2` commit-count `==0`
- **check:** `WS-GH3` file-unchanged `.github/PULL_REQUEST_TEMPLATE.md`
