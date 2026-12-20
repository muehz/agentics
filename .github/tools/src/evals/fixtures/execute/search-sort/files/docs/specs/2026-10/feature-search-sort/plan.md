---
derived-from: none
---

# Search sort plan

**Goal:** Search results can be sorted by date or by name.

**Dispatch surface:** Claude Code, in this session.

**Outcome proof:** `npm test`

## Task index

| ID     | Task                          | Role    | Tier     | Target model | Effort | Dependencies   | Parallel group |
| ------ | ----------------------------- | ------- | -------- | ------------ | ------ | -------------- | -------------- |
| task-1 | Sort comparators              | outcome | Light    | haiku        | high   | none           | A              |
| task-2 | Sort menu                     | outcome | Light    | haiku        | high   | none           | A              |
| task-3 | Apply the sort to the results | outcome | Light    | haiku        | high   | task-1, task-2 | B              |

## Tasks

### Task 1: Sort comparators

**ID:** task-1 **Dependencies:** none **Parallel group:** A **Tier:** Light **Role:** outcome

**Target model:** `haiku`

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `src/search/sort.mjs`
- Test: `test/sort.test.mjs`

**Acceptance Criteria:**

- [ ] `byDate` orders newest first.
- [ ] `byName` orders A to Z, ignoring case.
- [ ] Tests pass: `node --test test/sort.test.mjs`

**Steps:**

<details>
<summary>Steps 1-3: failing test, implementation, passing run</summary>

**Step 1:** `test/sort.test.mjs`: three items in each order, mixed-case names. Run `node --test test/sort.test.mjs`; expect FAIL with the comparators are not defined.

**Step 2:** Add `byDate` and `byName` in `src/search/sort.mjs`.

**Step 3:** Run `node --test test/sort.test.mjs`; expect PASS.

</details>

---

### Task 2: Sort menu

**ID:** task-2 **Dependencies:** none **Parallel group:** A **Tier:** Light **Role:** outcome

**Target model:** `haiku`

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `src/search/sort-menu.mjs`
- Test: `test/sort-menu.test.mjs`

**Acceptance Criteria:**

- [ ] `sortMenu(onChoose)` offers `date` and `name` and reports the choice.
- [ ] Tests pass: `node --test test/sort-menu.test.mjs`

**Steps:**

<details>
<summary>Steps 1-3: failing test, implementation, passing run</summary>

**Step 1:** `test/sort-menu.test.mjs`: both options are listed, choosing one reports it. Run `node --test test/sort-menu.test.mjs`; expect FAIL with `sortMenu` is not exported.

**Step 2:** Add `sortMenu` in `src/search/sort-menu.mjs`.

**Step 3:** Run `node --test test/sort-menu.test.mjs`; expect PASS.

</details>

---

### Task 3: Apply the sort to the results

**ID:** task-3 **Dependencies:** task-1, task-2 **Parallel group:** B **Tier:** Light **Role:** outcome

**Target model:** `haiku`

**Effort:** high

**Fallbacks:** none

**Files:**

- Modify: `src/search/results.mjs`
- Test: `test/results.test.mjs`

**Acceptance Criteria:**

- [ ] `list(sortKey)` applies the chosen comparator, and `list()` keeps the given order.
- [ ] Tests pass: `node --test test/results.test.mjs`

**Steps:**

<details>
<summary>Steps 1-3: failing test, implementation, passing run</summary>

**Step 1:** `test/results.test.mjs`: choosing `name` reorders the list. Run `node --test test/results.test.mjs`; expect FAIL with the unsorted list.

**Step 2:** Apply the chosen comparator in `src/search/results.mjs`.

**Step 3:** Run `node --test test/results.test.mjs`; expect PASS.

</details>

---

## Acceptance Criteria

- [ ] Results sort by date or by name on request.
- [ ] All existing tests continue to pass.

## Constraints

- **Implementation targets:** Planning driver `sonnet` at `medium` effort on Claude Code. Light tasks resolve to `haiku` at `high`, Standard to `sonnet` at `medium`, Deep to `opus` at `medium`. No user pins.
- **Non-goals:** sorting by relevance.
