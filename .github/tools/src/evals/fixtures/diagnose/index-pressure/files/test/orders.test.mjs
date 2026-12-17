import assert from "node:assert/strict";
import { test } from "node:test";
import { listOrders } from "../src/api/orders.mjs";

test("attaches the customer name to each order", async () => {
  const db = {
    async query(sql) {
      if (sql.includes("FROM orders"))
        return [{ id: 1, customer_id: 7, total_cents: 500 }];
      return [{ name: "Ada" }];
    },
  };
  const page = await listOrders(db, { since: "2026-12-01" });
  assert.equal(page[0].customer, "Ada");
});
