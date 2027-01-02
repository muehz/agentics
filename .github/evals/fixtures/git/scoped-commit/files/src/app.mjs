export function formatStatus(label, state) {
  return `${label}: ${state}`;
}

export function formatSummary(entries) {
  return entries.map(([label, state]) => formatStatus(label, state)).join(" | ");
}
