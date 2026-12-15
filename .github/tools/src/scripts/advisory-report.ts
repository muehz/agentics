// Read a maintainer-supplied advisory summary without contacting the provider.
// The trusted supplier attests to the invocation. This reader checks consistency only.
import { spawnSync } from "node:child_process";

const version = "v1.8.0";
const revision = process.env.AGX_ADVISORY_DATA_REVISION;

function matchesContext(report: Record<string, unknown>): boolean {
  const { CI, GITHUB_ACTIONS, GITHUB_EVENT_NAME, GITHUB_SHA } = process.env;
  if (GITHUB_ACTIONS === "true") {
    return (
      report.context === "schedule" &&
      GITHUB_EVENT_NAME === "schedule" &&
      GITHUB_SHA === report.sha
    );
  }
  return (
    report.context === "maintainer" &&
    CI === undefined &&
    GITHUB_ACTIONS === undefined &&
    GITHUB_EVENT_NAME === undefined &&
    GITHUB_SHA === undefined
  );
}

function verified(report: Record<string, unknown>): boolean {
  if (
    !matchesContext(report) ||
    report.invocation !== "actual" ||
    report.tool !== "govulncheck" ||
    report.module !== "golang.org/x/vuln" ||
    report.version !== version ||
    !revision ||
    report.dataRevision !== revision ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(revision) ||
    !Number.isFinite(Date.parse(revision)) ||
    new Date(revision).toISOString().slice(0, 19) !== revision.slice(0, 19)
  )
    return false;
  const git = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" });
  return (
    git.status === 0 &&
    typeof report.sha === "string" &&
    /^[0-9a-f]{40}$/.test(report.sha) &&
    report.sha === git.stdout.trim()
  );
}

function readReport(): Record<string, unknown> | undefined {
  try {
    const raw = process.env.AGX_ADVISORY_REPORT ?? "";
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const fields = [
      "context",
      "invocation",
      "tool",
      "module",
      "version",
      "sha",
      "dataRevision",
      "outcome",
    ];
    // This flat schema permits no commas in keys or values. Count separators too,
    // since JSON.parse silently keeps only the last value of a duplicate field.
    if (
      raw.split(",").length !== fields.length ||
      Object.keys(value).length !== fields.length ||
      !fields.every((key) => Object.hasOwn(value, key))
    )
      return;
    return value as Record<string, unknown>;
  } catch {
    // A JSON parse error may quote private report contents.
    return;
  }
}

const report = readReport();
const outcome = report && verified(report) ? report.outcome : undefined;
const identity = `govulncheck ${version}, data ${revision}`;
if (outcome === "confirmed") {
  console.error(
    `advisories: confirmed findings (${identity}). Review the maintainer report.`,
  );
  process.exitCode = 1;
} else if (outcome === "unavailable") {
  console.error(
    `advisories: service unavailable (${identity}). Retry after service recovery.`,
  );
  process.exitCode = 2;
} else if (outcome === "clean") {
  console.log(`advisories: clean (${identity})`);
} else {
  console.error(
    "advisories: evidence unavailable. Verify the report, invocation, checkout and data revision.",
  );
  process.exitCode = 2;
}
