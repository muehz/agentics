export function parseRetryAfterSeconds(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^[0-9]+$/.test(trimmed)) return null;
  return Number.parseInt(trimmed, 10);
}
