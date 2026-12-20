const reports = new Map();

export async function loadReport(id) {
  return reports.get(id);
}
