import path from "node:path";

interface TestEvent {
  type: string;
  data?: {
    nesting?: number;
    file?: string;
    details?: { duration_ms?: number };
  };
}

interface FileTiming {
  sumMs: number;
  tests: number;
  fails: number;
}

/**
 * A lightweight node:test custom reporter enabled by AGENTICS_TEST_PROFILE=1.
 * Emits a top-25 slowest test-file summary to its destination stream.
 */
export default async function* profileReporter(
  source: AsyncIterable<TestEvent>,
): AsyncGenerator<string> {
  const files = new Map<string, FileTiming>();
  const startedAt = Date.now();
  for await (const event of source) {
    if (
      (event.type !== "test:pass" && event.type !== "test:fail") ||
      event.data?.nesting !== 0 ||
      !event.data.file
    ) {
      continue;
    }
    const rel = path
      .relative(process.cwd(), event.data.file)
      .replaceAll("\\", "/");
    const entry = files.get(rel) ?? { sumMs: 0, tests: 0, fails: 0 };
    entry.sumMs += event.data.details?.duration_ms ?? 0;
    entry.tests += 1;
    if (event.type === "test:fail") entry.fails += 1;
    files.set(rel, entry);
  }
  const rows = [...files.entries()]
    .map(([file, entry]) => ({ file, ...entry }))
    .sort((a, b) => b.sumMs - a.sumMs);
  const wallSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  const totalSec = (
    rows.reduce((sum, row) => sum + row.sumMs, 0) / 1000
  ).toFixed(1);
  yield `\n[test-profile] ${rows.length} files, wall ${wallSec}s, sum ${totalSec}s (top 25):\n`;
  for (const row of rows.slice(0, 25)) {
    const sec = (row.sumMs / 1000).toFixed(2).padStart(7);
    const count = String(row.tests).padStart(3);
    const failNote = row.fails > 0 ? `, ${row.fails} fail` : "";
    yield `  ${sec}s (${count} tests${failNote})  ${row.file}\n`;
  }
}
