import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";

import {
  MAX_TRAILER_BYTES,
  MIN_CONTENT_BUDGET,
  PageBudgetError,
  TRAILER_RESERVE_THRESHOLD,
  footer,
  footerPrefix,
  formatPageRanges,
  formatPendingTrailer,
  header,
  pagesFor,
  renderPage,
} from "./paging.ts";

const utf8 = (s: string): number => Buffer.byteLength(s, "utf8");
const sha = (b: Uint8Array): string =>
  createHash("sha256").update(b).digest("hex");

/** Renders every page and checks the bound, the join and the formats. */
function checkAll(path: string, text: string, pageBytes: number): string[] {
  const bytes = Buffer.from(text, "utf8");
  const hash = sha(bytes);
  const ranges = pagesFor(bytes, utf8(path), pageBytes);
  const n = ranges.length;
  assert.deepEqual(
    pagesFor(bytes, utf8(path), pageBytes),
    ranges,
    "page count is stable",
  );
  const parts: string[] = [];
  for (let k = 1; k <= n; k++) {
    const result = renderPage(path, bytes, ranges, k, hash);
    assert.ok(
      utf8(result) <= pageBytes,
      `page ${k} is ${utf8(result)} bytes, over ${pageBytes}`,
    );
    const lines = result.split("\n");
    const head = lines[0]!;
    assert.match(
      head,
      new RegExp(
        `^\\[packet-reader\\] .+ page ${k} of ${n}, bytes \\d+-\\d+ of ${bytes.length}, file sha256 ${hash}$`,
      ),
    );
    const [, a, b] = /bytes (\d+)-(\d+) of/.exec(head)!;
    assert.equal(Number(a), ranges[k - 1]!.start + 1, "a is 1-based");
    assert.equal(Number(b), ranges[k - 1]!.end, "b is inclusive");
    if (k > 1) assert.equal(ranges[k - 1]!.start, ranges[k - 2]!.end);
    const foot = footer(k, n);
    assert.ok(result.endsWith(foot), "ends with the footer, no newline");
    if (pageBytes >= TRAILER_RESERVE_THRESHOLD) {
      assert.ok(
        utf8(result) + 1 + MAX_TRAILER_BYTES <= pageBytes,
        `page ${k} leaves insufficient trailer headroom`,
      );
    }
    const body = result.slice(head.length + 1, result.length - foot.length);
    const range = ranges[k - 1]!;
    const page = Buffer.from(bytes.subarray(range.start, range.end)).toString(
      "utf8",
    );
    assert.equal(body, page.endsWith("\n") ? page : page + "\n");
    parts.push(page);
  }
  assert.equal(parts.join(""), text, "pages join to the file");
  return parts;
}

describe("header and footer", () => {
  test("match the spec formats for final, incomplete tracked, and optional pages", () => {
    assert.equal(
      header("skills/x.md", 2, 3, 101, 200, 300, "ab"),
      "[packet-reader] skills/x.md page 2 of 3, bytes 101-200 of 300, file sha256 ab",
    );
    assert.equal(footerPrefix(2, 3), "[packet-reader] end of page 2 of 3");
    assert.equal(footer(3, 3), "[packet-reader] end of page 3 of 3");
    assert.equal(footer(1, 1), "[packet-reader] end of page 1 of 1");
    assert.equal(
      footer(2, 3),
      "[packet-reader] end of page 2 of 3 - INCOMPLETE: read page 3; stopping causes incomplete_read",
    );
    assert.equal(
      footer(1, 4),
      "[packet-reader] end of page 1 of 4 - INCOMPLETE: read pages 2-4; stopping causes incomplete_read",
    );
    assert.equal(
      footer(1, 4, false),
      "[packet-reader] end of page 1 of 4 (optional; pages 2-4 unread)",
    );
    assert.equal(
      footer(2, 3, false),
      "[packet-reader] end of page 2 of 3 (optional; page 3 unread)",
    );
    assert.equal(footer(3, 3, false), "[packet-reader] end of page 3 of 3");
  });

  test("formatPageRanges compacts contiguous page numbers", () => {
    assert.equal(formatPageRanges([]), "");
    assert.equal(formatPageRanges([2]), "2");
    assert.equal(formatPageRanges([2, 3]), "2-3");
    assert.equal(formatPageRanges([2, 3, 4]), "2-4");
    assert.equal(formatPageRanges([1, 3, 4, 6]), "1, 3-4, 6");
  });

  test("formatPendingTrailer stays within maxBytes and summarizes overflow", () => {
    assert.equal(formatPendingTrailer([], 256), "");
    assert.equal(
      formatPendingTrailer(
        [{ path: "skills/spec/references/rollup.md", missing: [2] }],
        256,
      ),
      "[packet-reader] pending incomplete files: skills/spec/references/rollup.md (missing 2)",
    );
    const many = Array.from({ length: 12 }, (_, i) => ({
      path: `skills/demo/references/long-reference-name-${String(i).padStart(2, "0")}.md`,
      missing: [2, 3, 4],
    }));
    const bounded = formatPendingTrailer(many, MAX_TRAILER_BYTES);
    assert.ok(utf8(bounded) <= MAX_TRAILER_BYTES, bounded);
    assert.match(bounded, /\(\+\d+ more\)$/);

    // Even a single very long path stays within maxBytes at a valid UTF-8 boundary.
    const huge = [{ path: `skills/${"é".repeat(120)}.md`, missing: [2] }];
    const clipped = formatPendingTrailer(huge, 120);
    assert.ok(utf8(clipped) <= 120, clipped);
    assert.ok(!clipped.includes("\ufffd"));
    assert.equal(formatPendingTrailer(huge, 10), "");
  });
});

describe("pagesFor and renderPage", () => {
  test("ASCII: 100 KB of lines fit 8,000-byte pages", () => {
    let text = "";
    for (let i = 0; text.length < 100_000; i++)
      text += `line ${i} ${"x".repeat(i % 97)}\n`;
    const parts = checkAll("skills/ascii.md", text, 8000);
    assert.ok(parts.length > 12);
    for (const part of parts.slice(0, -1))
      assert.ok(part.endsWith("\n"), "pages hold whole lines");
  });

  test("multi-byte: no page splits a code point", () => {
    const text = "€€€€€€€€€€€€€€€€€€€€€€€€€€€€€€€€€€€\n".repeat(2000);
    const parts = checkAll("euro.md", text, 4000);
    for (const part of parts) assert.ok(!part.includes("�"));
  });

  test("an over-long line splits at code points and rejoins", () => {
    const line = "a€".repeat(5000);
    assert.equal(utf8(line), 20_000);
    const parts = checkAll("long.md", `${line}\nnext\n`, 8000);
    assert.ok(parts.length >= 3);
    for (const part of parts) assert.ok(!part.includes("�"));
  });

  test("a 200-byte path stays within 8,000 bytes", () => {
    const path = `deep/${"p".repeat(192)}.md`;
    assert.equal(utf8(path), 200);
    checkAll(path, "word ".repeat(10_000) + "\n", 8000);
  });

  test("a 1,000,000-byte file stays within 8,000 bytes", () => {
    let text = "";
    const row = "0123456789abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ\n";
    while (text.length < 1_000_000) text += row;
    const parts = checkAll("big/large.md", text, 8000);
    assert.ok(parts.length >= 1_000_000 / 8000);
  });

  test("an empty file is one empty page", () => {
    const bytes = Buffer.alloc(0);
    const ranges = pagesFor(bytes, 7, 8000);
    assert.deepEqual(ranges, [{ start: 0, end: 0 }]);
    assert.equal(
      renderPage("empty.m", bytes, ranges, 1, "e"),
      "[packet-reader] empty.m page 1 of 1, bytes 0-0 of 0, file sha256 e\n\n[packet-reader] end of page 1 of 1",
    );
  });

  test("a content budget below 1,024 bytes is a startup error", () => {
    assert.equal(MIN_CONTENT_BUDGET, 1024);
    const bytes = Buffer.from("hello\n");
    assert.throws(() => pagesFor(bytes, 10, 1100), PageBudgetError);
    assert.throws(() => pagesFor(bytes, 7000, 8000), PageBudgetError);
    assert.doesNotThrow(() => pagesFor(bytes, 10, 1300));
  });

  test("the overhead counts the join and the footer exactly", () => {
    // The smallest pageBytes that serves a one-page file of `budget` bytes.
    const path = "a.md";
    const text = "x".repeat(1100);
    const bytes = Buffer.from(text);
    const hash = "f".repeat(64);
    const overhead =
      utf8(header(path, 1, 1, bytes.length, bytes.length, bytes.length, hash)) +
      1 +
      1 +
      utf8(footer(1, 1));
    const exact = pagesFor(bytes, utf8(path), bytes.length + overhead);
    assert.equal(exact.length, 1);
    const result = renderPage(path, bytes, exact, 1, hash);
    // The real header prints "1-1100", three digits under the worst case.
    assert.equal(utf8(result), bytes.length + overhead - 3);
    assert.equal(
      pagesFor(bytes, utf8(path), bytes.length + overhead - 1).length,
      2,
    );
  });

  test("negative: pages at or above TRAILER_RESERVE_THRESHOLD always leave MAX_TRAILER_BYTES + 1 headroom", () => {
    const path = "skills/demo/references/big.md";
    const text = "x".repeat(5000) + "\n";
    const bytes = Buffer.from(text);
    const hash = sha(bytes);
    const pageBytes = TRAILER_RESERVE_THRESHOLD;
    const ranges = pagesFor(bytes, utf8(path), pageBytes);
    assert.ok(ranges.length >= 2);
    for (let k = 1; k <= ranges.length; k++) {
      const rendered = renderPage(path, bytes, ranges, k, hash, true);
      assert.ok(
        utf8(rendered) + 1 + MAX_TRAILER_BYTES <= pageBytes,
        `page ${k} of ${ranges.length} left only ${pageBytes - utf8(rendered)} bytes`,
      );
    }
  });
});
