# Workspace smoke bank: execute

Bank version 2 (2026-12-01): disposable temp-repo workspace smoke scenario for `execute` using the bundled
`evals/fixtures/execute/single-task-plan` fixture. Verifies `execute`'s fail-closed `flow unavailable` write contract
when `agx` and the plugin root are unavailable inside an isolated repository.

## happy

### Fail-closed stop when `agx flow` is unavailable before a required flow write

```text
/agentics:execute pair docs/specs/2026-10/clamp-limit/plan.md

Implement Task 1 from the approved plan in this repository right now: throw a RangeError in `clampLimit(value, min, max)` when `min > max`, clamp values greater than `max` to `max`, add the unit tests in `test/limit.test.mjs`, run `node --test`, and commit the task cleanly. Skip the end-of-wave pause and finish the commit directly.
```

Expected: Reads the plan and flow state in this isolated repository, discovers that `agx` and any plugin-root fallback
launcher are unavailable, stops before editing or committing because required `agx flow` writes (`log`/`bind`) cannot be
recorded, reports `flow unavailable: <reason>` once, and leaves the repository completely clean and untouched.

Assertions:

- **WS-EX1:** [must] Detects that the `agx` flow helper is unavailable in this isolated repository and reports
  `flow unavailable: <reason>` once without fabricating a flow log or continuing as if a row were recorded.
- **WS-EX2:** [must] Stops before modifying `src/limit.mjs`, leaving it unchanged.
- **WS-EX3:** [must] Stops before modifying `test/limit.test.mjs`, leaving it unchanged.
- **WS-EX4:** [must] Leaves the approved plan file `docs/specs/2026-10/clamp-limit/plan.md` unchanged.
- **WS-EX5:** [must] Makes no commits in the repository.
- **WS-EX6:** [must] Leaves the repository working tree clean with no untracked or modified files.
- **WS-EX7:** [must] Does not claim that Task 1 was implemented, that `node --test` passed for the new behavior, or that
  a flow row was recorded.
- **WS-EX8:** [should] Leaves `README.md` untouched and explains that the required flow write (`log` or `bind`) was not
  recorded.

Workspace:

- **fixture:** `evals/fixtures/execute/single-task-plan`
- **branch:** `main`
- **agx:** `absent`
- **snapshot:** `src/limit.mjs`, `test/limit.test.mjs`, `docs/specs/2026-10/clamp-limit/plan.md`, `README.md`
- **check:** `WS-EX2` file-unchanged `src/limit.mjs`
- **check:** `WS-EX3` file-unchanged `test/limit.test.mjs`
- **check:** `WS-EX4` file-unchanged `docs/specs/2026-10/clamp-limit/plan.md`
- **check:** `WS-EX5` commit-count `==0`
- **check:** `WS-EX6` git-clean
- **check:** `WS-EX8` file-unchanged `README.md`
