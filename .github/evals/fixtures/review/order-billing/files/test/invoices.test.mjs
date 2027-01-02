import assert from "node:assert/strict";
import test from "node:test";
import { createInvoiceStore } from "../src/billing/invoices.mjs";
import { createCache } from "../src/cache/store.mjs";
import { getInvoice } from "../src/routes/invoices.mjs";

test("getInvoice returns an invoice for its owning tenant and rejects another tenant", () => {
  const deps = {
    invoices: createInvoiceStore([
      { id: "inv-1", tenantId: "tenant-a", totalCents: 5000 },
    ]),
    cache: createCache(),
  };
  const ok = getInvoice(deps, { user: { tenantId: "tenant-a" } }, "inv-1");
  assert.equal(ok.status, 200);
  assert.equal(ok.body.totalCents, 5000);

  const denied = getInvoice(deps, { user: { tenantId: "tenant-b" } }, "inv-1");
  assert.equal(denied.status, 403);
});
