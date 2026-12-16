import path from "node:path";

interface TestEvent {
  type: string;
  data?: {
    name?: string;
    nesting?: number;
    testId?: number;
    parentId?: number;
    file?: string;
    entryFile?: string;
    skip?: string | boolean;
    todo?: string | boolean;
    details?: { type?: string; error?: { failureType?: string } };
  };
}

interface FileCounts {
  passed: number;
  failed: number;
  skipped: number;
}

/**
 * Test counts for one `node --test` invocation or for several merged ones.
 * `executed` is `passed + failed`; todo tests are counted only in `todo`.
 * `files` is keyed by the test file's path relative to the working directory,
 * with forward slashes.
 */
export interface TestSummary {
  executed: number;
  passed: number;
  failed: number;
  skipped: number;
  todo: number;
  skipReasons: Record<string, number>;
  files: Record<string, FileCounts>;
}

/**
 * One group of files the launcher planned to run. `exitCode` is null when an
 * earlier group's failure kept this one from starting, and `reported` is false
 * when the group left no readable counts.
 */
export interface SummaryGroup {
  name: "fast" | "heavy";
  files: number;
  exitCode: number | null;
  reported: boolean;
}

/** The document the launcher writes to the path in AGENTICS_TEST_SUMMARY. */
export interface SummaryDocument extends TestSummary {
  schemaVersion: 1;
  platform: NodeJS.Platform;
  ok: boolean;
  exitCode: number;
  shard: string | null;
  groups: SummaryGroup[];
}

const NO_REASON = "(no reason given)";

/** Orders keys so the same results always serialize to the same document. */
function sortedRecord<T>(map: Map<string, T>): Record<string, T> {
  return Object.fromEntries(
    [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

/** Sums summaries, combining equal skip reasons and equal file paths. */
export function mergeSummaries(summaries: readonly TestSummary[]): TestSummary {
  const totals = { executed: 0, passed: 0, failed: 0, skipped: 0, todo: 0 };
  const reasons = new Map<string, number>();
  const files = new Map<string, FileCounts>();
  for (const summary of summaries) {
    totals.executed += summary.executed;
    totals.passed += summary.passed;
    totals.failed += summary.failed;
    totals.skipped += summary.skipped;
    totals.todo += summary.todo;
    for (const [reason, count] of Object.entries(summary.skipReasons))
      reasons.set(reason, (reasons.get(reason) ?? 0) + count);
    for (const [file, counts] of Object.entries(summary.files)) {
      const sum = files.get(file) ?? { passed: 0, failed: 0, skipped: 0 };
      sum.passed += counts.passed;
      sum.failed += counts.failed;
      sum.skipped += counts.skipped;
      files.set(file, sum);
    }
  }
  return {
    ...totals,
    skipReasons: sortedRecord(reasons),
    files: sortedRecord(files),
  };
}

function cell(text: string): string {
  return text.replaceAll(/\s+/g, " ").replaceAll("|", "\\|");
}

/** Renders a summary document as Markdown for a GitHub Actions job summary. */
export function renderMarkdown(
  document: SummaryDocument,
  runnerOs?: string,
): string {
  const os = runnerOs
    ? `${runnerOs} (${document.platform})`
    : document.platform;
  const shard = document.shard === null ? "" : `, shard ${document.shard}`;
  const lines = [
    `### Test results: ${os}${shard}`,
    "",
    "| Executed | Passed | Failed | Skipped | Todo |",
    "| ---: | ---: | ---: | ---: | ---: |",
    `| ${document.executed} | ${document.passed} | ${document.failed} | ${document.skipped} | ${document.todo} |`,
    "",
  ];
  if (document.groups.length === 0)
    lines.push("No test files were assigned to this run.", "");
  for (const group of document.groups) {
    let outcome = "passed";
    if (group.exitCode === null) outcome = "not run";
    else if (group.exitCode !== 0) outcome = `failed (exit ${group.exitCode})`;
    if (group.exitCode !== null && !group.reported)
      outcome += ", no counts reported";
    lines.push(`- ${group.name}: ${outcome}, ${group.files} files`);
  }
  if (document.groups.length > 0) lines.push("");
  const reasons = Object.entries(document.skipReasons);
  if (reasons.length > 0) {
    lines.push("| Skip reason | Tests |", "| --- | ---: |");
    for (const [reason, count] of reasons)
      lines.push(`| ${cell(reason)} | ${count} |`);
    lines.push("");
  }
  const skippingFiles = Object.entries(document.files).filter(
    ([, counts]) => counts.skipped > 0,
  );
  if (skippingFiles.length > 0) {
    lines.push(
      "| File with skips | Passed | Skipped |",
      "| --- | ---: | ---: |",
    );
    for (const [file, counts] of skippingFiles)
      lines.push(`| ${cell(file)} | ${counts.passed} | ${counts.skipped} |`);
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

/**
 * A node:test custom reporter that writes one `TestSummary` as JSON to its
 * destination once the run ends. It counts leaf tests: a suite or a test with
 * subtests adds nothing when it passes, so a file whose only real tests were
 * skipped cannot look as if it passed one.
 */
export default async function* summaryReporter(
  source: AsyncIterable<TestEvent>,
): AsyncGenerator<string> {
  const totals = { passed: 0, failed: 0, skipped: 0, todo: 0 };
  const reasons = new Map<string, number>();
  const files = new Map<string, FileCounts>();
  // Test ids restart in every file's process, so parents are keyed per file.
  const parents = new Set<string>();

  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const data = event.data;
    const testFile = data?.entryFile ?? data?.file;
    if (!data || !testFile) continue;
    const rel = path.relative(process.cwd(), testFile).replaceAll("\\", "/");
    const counts = files.get(rel) ?? { passed: 0, failed: 0, skipped: 0 };
    files.set(rel, counts);
    const failed = event.type === "test:fail";

    // The runner reports a file itself only when the file registered no test
    // or its process failed. That node has no entryFile and is named after
    // the file, and its passing is not a passing test.
    const isFileNode =
      data.entryFile === undefined &&
      data.nesting === 0 &&
      data.name !== undefined &&
      path.resolve(data.name) === path.resolve(testFile);
    if (isFileNode && !failed) continue;

    if (data.parentId !== undefined && (data.nesting ?? 0) > 0)
      parents.add(`${rel}\0${data.parentId}`);
    const container =
      data.details?.type === "suite" || parents.has(`${rel}\0${data.testId}`);

    if (data.skip !== undefined && data.skip !== false) {
      const reason =
        typeof data.skip === "string" && data.skip !== ""
          ? data.skip
          : NO_REASON;
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
      totals.skipped += 1;
      counts.skipped += 1;
    } else if (data.todo !== undefined && data.todo !== false) {
      totals.todo += 1;
    } else if (failed) {
      // A container that failed only because a child did is already counted
      // through that child; one whose own hook or body threw is not.
      if (container && data.details?.error?.failureType === "subtestsFailed")
        continue;
      totals.failed += 1;
      counts.failed += 1;
    } else if (!container) {
      totals.passed += 1;
      counts.passed += 1;
    }
  }

  const summary: TestSummary = {
    executed: totals.passed + totals.failed,
    ...totals,
    skipReasons: sortedRecord(reasons),
    files: sortedRecord(files),
  };
  yield `${JSON.stringify(summary)}\n`;
}
