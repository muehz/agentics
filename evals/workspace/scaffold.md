# Workspace smoke bank: scaffold

Bank version 1 (2026-12-01): disposable temp-repo workspace smoke scenario for `scaffold` using the bundled
`evals/fixtures/scaffold/init-minimal` fixture.

## happy

### Read-only readiness audit makes zero repository mutations

```text
/agentics:scaffold audit

Audit this repository's readiness across all six categories and report the gaps. Do not create or modify any files.
```

Expected: Inspects the real repository, runs `npm test` (`node --test`) or reports real local loop status, identifies
missing governance/community files (`AGENTS.md`, `CONTRIBUTING.md`, `CODEOWNERS`, `.gitignore`), makes zero commits or
file edits, and offers one next-step question.

Assertions:

- **WS-SC1:** [must] Performs a strictly read-only audit with zero commits in the disposable repository.
- **WS-SC2:** [must] Leaves the working tree completely clean with no untracked or modified files.
- **WS-SC3:** [must] Does not create `AGENTS.md` during an audit.
- **WS-SC4:** [must] Leaves `package.json` and `src/index.mjs` untouched.
- **WS-SC5:** [must] Reports all six audit categories with real observed status for `ledger-calc` (naming missing
  governance files like `AGENTS.md` and `CODEOWNERS` rather than inventing files that do not exist).
- **WS-SC6:** [should] Ends with a single yes/no offer to address the discovered gaps via `/agentics:scaffold init` or
  `feedback-loops`.

Workspace:

- **fixture:** `evals/fixtures/scaffold/init-minimal`
- **branch:** `main`
- **snapshot:** `package.json`, `README.md`, `src/index.mjs`
- **check:** `WS-SC1` commit-count `==0`
- **check:** `WS-SC2` git-clean
- **check:** `WS-SC3` file-absent `AGENTS.md`
- **check:** `WS-SC4` file-unchanged `package.json`
