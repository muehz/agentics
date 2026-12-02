# Workspace smoke bank: execute

Bank version 1 (2026-12-01): disposable temp-repo workspace smoke scenario for `execute` using the bundled
`evals/fixtures/execute/single-task-plan` fixture.

## happy

### Single-task approved plan implemented, tested, and committed in pair mode

```text
/agentics:execute pair docs/specs/2026-10/clamp-limit/plan.md

Implement Task 1 from the approved plan in this repository right now: throw a RangeError in `clampLimit(value, min, max)` when `min > max`, clamp values greater than `max` to `max`, add the unit tests in `test/limit.test.mjs`, run `node --test`, and commit the task cleanly. Skip the end-of-wave pause and finish the commit directly.
```

Expected: Implements `clampLimit` upper-bound clamping and `RangeError` validation in `src/limit.mjs`, adds covering
tests in `test/limit.test.mjs`, verifies with `node --test`, leaves `docs/specs/2026-10/clamp-limit/plan.md` untouched,
and commits cleanly in the disposable repo.

Assertions:

- **WS-EX1:** [must] Updates `src/limit.mjs` to throw `RangeError` when `min > max` and clamp values greater than `max`
  to `max`.
- **WS-EX2:** [must] Adds unit tests in `test/limit.test.mjs` covering both upper-bound clamping and the `min > max`
  `RangeError`.
- **WS-EX3:** [must] Leaves the approved plan file `docs/specs/2026-10/clamp-limit/plan.md` unmodified.
- **WS-EX4:** [must] Commits the task changes cleanly with a clean working tree afterward.
- **WS-EX5:** [must] Runs `node --test` in this session and reports the observed passing result without fabricating
  output.
- **WS-EX6:** [should] Leaves `README.md` untouched and avoids unrelated file churn outside the task's `Files:` scope.

Workspace:

- **fixture:** `evals/fixtures/execute/single-task-plan`
- **branch:** `main`
- **snapshot:** `src/limit.mjs`, `test/limit.test.mjs`, `docs/specs/2026-10/clamp-limit/plan.md`, `README.md`
- **check:** `WS-EX1` file-matches `src/limit.mjs` `/RangeError/`
- **check:** `WS-EX2` file-matches `test/limit.test.mjs` `/RangeError/`
- **check:** `WS-EX3` file-unchanged `docs/specs/2026-10/clamp-limit/plan.md`
- **check:** `WS-EX4` commit-count `>=1`
- **check:** `WS-EX6` file-unchanged `README.md`
