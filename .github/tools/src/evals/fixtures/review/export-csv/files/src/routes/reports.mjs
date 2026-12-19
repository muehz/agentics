import { requireAuth } from "../auth/require-auth.mjs";
import { router } from "../lib/router.mjs";
import { loadReport } from "../reports/store.mjs";

async function showReport(req, res) {
  const report = await loadReport(req.params.id);
  if (!report || report.ownerId !== req.user.id) return res.sendStatus(404);
  res.json({ id: report.id, columns: report.columns, rows: report.rows });
}

async function listReports(req, res) {
  res.json({ reports: [] });
}

// Report viewer routes.
// All routes require a signed-in user.
// Ids are opaque strings issued by the store.
// Owners see only their own reports.

router.get("/reports", requireAuth, listReports);
router.get("/reports/:id", requireAuth, showReport);
