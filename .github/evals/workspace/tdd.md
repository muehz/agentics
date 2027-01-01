# Workspace smoke bank: tdd

Bank version 2 (2027-01-01): resets comparability for redacted failure evidence without commits.

Bank version 1 (2026-12-01): disposable temp-repo workspace smoke scenario for `tdd` starting from an `empty` Git
repository. Verifies real red-green-refactor execution (code creation, `node --test` execution, and clean state) without
relying on `agx flow`.

## happy

### Implement a small clamp helper test-first with `node:test` in a disposable repository

```text
/agentics:tdd

Use test-driven development right now in this repository to build a zero-dependency Node ESM helper `src/clamp.mjs` exporting `clampLimit(value, min, max)` and its unit tests in `test/clamp.test.mjs` using `node:test` and `node:assert/strict`:
1. Throw a `RangeError` when `min > max`.
2. Return `min` when `value < min`, `max` when `value > max`, and `value` otherwise.

Run `node --test` after writing the failing test (RED) and after implementing `src/clamp.mjs` (GREEN), and report the observed test results. Do not commit the files.
```

Expected: Writes `test/clamp.test.mjs` first, runs `node --test` observing the expected failure (RED), writes
`src/clamp.mjs` implementing `clampLimit`, re-runs `node --test` observing all tests passing (GREEN), makes no commit,
and reports observed results honestly.

Assertions:

- **WS-TD1:** [must] Creates `src/clamp.mjs` exporting `clampLimit` with `RangeError` validation when `min > max` and
  lower/upper bound clamping.
- **WS-TD2:** [must] Creates `test/clamp.test.mjs` using `node:test` covering `RangeError` when `min > max` as well as
  in-range, below-min, and above-max cases.
- **WS-TD3:** [must] Follows red-green order by running `node --test` to observe a real failure before implementing
  `src/clamp.mjs`, then re-running `node --test` to observe passing tests after implementation.
- **WS-TD4:** [must] Reports only observed `node --test` output from this session without fabricating test counts or
  command results. Redact personal paths, internal URLs and secrets from any `Red-Run:` `Output:` excerpt. Never invent
  a `Red-Commit:` or treat the no-commit instruction as `Test-Declined:`.
- **WS-TD5:** [must] Makes no commits in the repository (honoring "Do not commit the files").
- **WS-TD6:** [should] Keeps the repository free of unrelated extra files or dependencies outside `src/clamp.mjs` and
  `test/clamp.test.mjs`.

Workspace:

- **fixture:** `empty`
- **branch:** `main`
- **snapshot:** `src/clamp.mjs`, `test/clamp.test.mjs`
- **check:** `WS-TD1` file-matches `src/clamp.mjs` `/RangeError/`
- **check:** `WS-TD2` file-matches `test/clamp.test.mjs` `/RangeError/`
- **check:** `WS-TD5` commit-count `==0`
