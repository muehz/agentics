# Plan: Clamp Limit Upper Bound

## Task 1: Enforce upper bound and range validation in `clampLimit`

- **Files:** `src/limit.mjs`, `test/limit.test.mjs`
- **Changes:**
  1. Throw a `RangeError` in `clampLimit(value, min, max)` when `min > max`.
  2. Clamp values greater than `max` to `max`.
  3. Add unit tests in `test/limit.test.mjs` covering `value > max` and `min > max`.
- **Verification:** Run `node --test` and confirm all tests pass.
