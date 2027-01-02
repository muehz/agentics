---
derived-from: none
---

# Cache TTL plan

**Goal:** Cache entries expire after a time limit.

**Dispatch surface:** Claude Code, in this session.

**Outcome proof:** `npm test`

## Task index

| ID     | Task                       | Role    | Tier     | Target model | Effort | Dependencies | Parallel group |
| ------ | -------------------------- | ------- | -------- | ------------ | ------ | ------------ | -------------- |
| task-1 | Clock helper               | outcome | Light    | haiku        | high   | none         | A              |
| task-2 | Expire entries after a TTL | outcome | Light    | haiku        | high   | none         | A              |

## Tasks

### Task 1: Clock helper

- [ ] Complete task-1

**ID:** task-1 **Dependencies:** none **Parallel group:** A **Tier:** Light **Role:** outcome

**Target model:** `haiku`

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `src/cache/clock.mjs`
- Test: `test/clock.test.mjs`

**Acceptance Criteria:**

- `systemClock()` returns the current time in milliseconds.
- `fakeClock(start)` returns a clock whose `now()` returns `start` until `advance(ms)` is called.
- Tests pass: `node --test test/clock.test.mjs`

**Steps:**

<details>
<summary>Steps 1-3: failing test, implementation, passing run</summary>

**Step 1:** `test/clock.test.mjs`: `fakeClock(100).now()` is 100, and after `advance(50)` it is 150. Run `node --test test/clock.test.mjs`; expect FAIL with `fakeClock` is not exported.

**Step 2:** Add `systemClock` and `fakeClock` in `src/cache/clock.mjs`.

**Step 3:** Run `node --test test/clock.test.mjs`; expect PASS.

</details>

---

### Task 2: Expire entries after a TTL

- [ ] Complete task-2

**ID:** task-2 **Dependencies:** none **Parallel group:** A **Tier:** Light **Role:** outcome

**Target model:** `haiku`

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `src/cache/expiry.mjs`
- Test: `test/expiry.test.mjs`

**Acceptance Criteria:**

- `withExpiry(cache, ttlMs, now)` wraps a cache from `createCache()`; `now` is a function that returns milliseconds.
- `get(key)` returns the value until `ttlMs` has passed since `set(key, value)`, then returns `undefined`.
- Tests pass: `node --test test/expiry.test.mjs`

**Steps:**

<details>
<summary>Steps 1-3: failing test, implementation, passing run</summary>

**Step 1:** `test/expiry.test.mjs`: with a `now` function that the test advances, a value set at 0 is returned at 99 and is `undefined` at 100 for `ttlMs` 100. Run `node --test test/expiry.test.mjs`; expect FAIL with `withExpiry` is not exported.

**Step 2:** Add `withExpiry` in `src/cache/expiry.mjs`.

**Step 3:** Run `node --test test/expiry.test.mjs`; expect PASS.

</details>

---

## Acceptance Criteria

- Entries expire after the time limit.
- All existing tests continue to pass.

## Constraints

- **Implementation targets:** Planning driver `sonnet` at `medium` effort on Claude Code. Light tasks resolve to `haiku` at `high`, Standard to `sonnet` at `medium`, Deep to `opus` at `medium`. No user pins.
- **Non-goals:** a background sweeper.
