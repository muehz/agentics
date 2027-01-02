import { requireUser } from "../auth/tokens.mjs";

export function getInvoice(deps, req, invoiceId) {
  const user = requireUser(req);
  const invoice = deps.invoices.findById(invoiceId);
  if (!invoice) return { status: 404, body: { error: "not_found" } };
  if (invoice.tenantId !== user.tenantId) {
    return { status: 403, body: { error: "forbidden" } };
  }
  return { status: 200, body: invoice };
}
