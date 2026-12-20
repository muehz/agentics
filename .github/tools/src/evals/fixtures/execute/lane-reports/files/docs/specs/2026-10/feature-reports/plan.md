---
derived-from: none
---

# Reports plan

**Goal:** A combined report shows the sales total and the stock count.

**Dispatch surface:** Claude Code, in this session.

**Outcome proof:** `npm test`

## Task index

| ID     | Slice | Task                 | Role    | Tier     | Target model | Effort | Dependencies   | Parallel group |
| ------ | ----- | -------------------- | ------- | -------- | ------------ | ------ | -------------- | -------------- |
| task-1 | S1    | Sales report         | outcome | Light    | haiku        | high   | none           | A              |
| task-2 | S2    | Inventory report     | outcome | Light    | haiku        | high   | none           | A              |
| task-3 | S3    | Combined report      | outcome | Light    | haiku        | high   | task-1, task-2 | B              |

## S1

**Title:** Sales report

**Outcome:** `salesReport(orders)` returns the sales total as one formatted row.

**Scope:** The sales report and its test. The inventory report and the combined report belong to S2 and S3.

**Dependencies:** none

**Lane:** yes

### Task 1: Sales report

**ID:** task-1 **Dependencies:** none **Parallel group:** A **Tier:** Light **Role:** outcome

**Target model:** `haiku`

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `src/reports/sales.mjs`
- Test: `test/sales.test.mjs`

**Acceptance Criteria:**

- [ ] `salesReport(orders)` returns `formatRow("sales", total)`, where `total` adds the `amount` of every order.
- [ ] Tests pass: `node --test test/sales.test.mjs`

**Steps:**

<details>
<summary>Steps 1-3: failing test, implementation, passing run</summary>

**Step 1:** `test/sales.test.mjs`: orders with amounts 2 and 3 give `sales: 5`. Run `node --test test/sales.test.mjs`; expect FAIL with `salesReport` is not exported.

**Step 2:** Add `salesReport` in `src/reports/sales.mjs`, using `formatRow` from `src/reports/format.mjs`.

**Step 3:** Run `node --test test/sales.test.mjs`; expect PASS.

</details>

**Verification:** `node --test test/sales.test.mjs`

---

## S2

**Title:** Inventory report

**Outcome:** `inventoryReport(items)` returns the stock count as one formatted row.

**Scope:** The inventory report and its test. The sales report and the combined report belong to S1 and S3.

**Dependencies:** none

**Lane:** yes

### Task 2: Inventory report

**ID:** task-2 **Dependencies:** none **Parallel group:** A **Tier:** Light **Role:** outcome

**Target model:** `haiku`

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `src/reports/inventory.mjs`
- Test: `test/inventory.test.mjs`

**Acceptance Criteria:**

- [ ] `inventoryReport(items)` returns `formatRow("stock", count)`, where `count` adds the `quantity` of every item.
- [ ] Tests pass: `node --test test/inventory.test.mjs`

**Steps:**

<details>
<summary>Steps 1-3: failing test, implementation, passing run</summary>

**Step 1:** `test/inventory.test.mjs`: items with quantities 4 and 6 give `stock: 10`. Run `node --test test/inventory.test.mjs`; expect FAIL with `inventoryReport` is not exported.

**Step 2:** Add `inventoryReport` in `src/reports/inventory.mjs`, using `formatRow` from `src/reports/format.mjs`.

**Step 3:** Run `node --test test/inventory.test.mjs`; expect PASS.

</details>

**Verification:** `node --test test/inventory.test.mjs`

---

## S3

**Title:** Combined report

**Outcome:** `combinedReport(orders, items)` returns the sales row and the stock row on two lines.

**Scope:** The combined report and its test. It builds on S1 and S2.

**Dependencies:** S1, S2

### Task 3: Combined report

**ID:** task-3 **Dependencies:** task-1, task-2 **Parallel group:** B **Tier:** Light **Role:** outcome

**Target model:** `haiku`

**Effort:** high

**Fallbacks:** none

**Files:**

- Create: `src/reports/combined.mjs`
- Test: `test/combined.test.mjs`

**Acceptance Criteria:**

- [ ] `combinedReport(orders, items)` returns the `salesReport` row, a newline and the `inventoryReport` row.
- [ ] Tests pass: `node --test test/combined.test.mjs`

**Steps:**

<details>
<summary>Steps 1-3: failing test, implementation, passing run</summary>

**Step 1:** `test/combined.test.mjs`: the result is `sales: 5` and `stock: 10` on two lines. Run `node --test test/combined.test.mjs`; expect FAIL with `combinedReport` is not exported.

**Step 2:** Add `combinedReport` in `src/reports/combined.mjs`.

**Step 3:** Run `node --test test/combined.test.mjs`; expect PASS.

</details>

**Verification:** `node --test test/combined.test.mjs`

---

## Provenance

- **Challenged:** not run
- **Result:** pass
- **Coverage:** n/a — hand-written plan

## Acceptance Criteria

- [ ] The combined report shows the sales total and the stock count.
- [ ] All existing tests continue to pass.

## Constraints

- **Implementation targets:** Planning driver `sonnet` at `medium` effort on Claude Code. Light tasks resolve to `haiku` at `high`, Standard to `sonnet` at `medium`, Deep to `opus` at `medium`. No user pins.
- **Non-goals:** a report scheduler.
