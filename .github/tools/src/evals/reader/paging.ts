/**
 * Paging for the packet reader. A page's rendered result is the header line,
 * a newline, the page text, a newline unless the text ends with one, and the
 * footer line with no trailing newline (optionally followed by a newline and a
 * one-line pending-incomplete-files trailer). That whole result fits
 * `pageBytes`.
 */

/** The smallest content budget the reader will start with. */
export const MIN_CONTENT_BUDGET = 1024;

/** Maximum UTF-8 bytes of the one-line pending-incomplete-files trailer. */
export const MAX_TRAILER_BYTES = 256;

/**
 * Page sizes at or above this threshold reserve space for the pending-files
 * trailer (plus its leading newline) inside every page's budget so any page
 * can carry a trailer without exceeding `pageBytes`.
 */
export const TRAILER_RESERVE_THRESHOLD = 2048;

/** A page's byte range in the file, half-open. */
export interface PageRange {
  start: number;
  end: number;
}

/** One tracked file that still has unread pages in the current session. */
export interface PendingFile {
  path: string;
  missing: readonly number[];
}

/** The reader cannot fit its pages into `pageBytes`; it must not start. */
export class PageBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PageBudgetError";
  }
}

/** `a` is the 1-based first byte and `b` the last; an empty page is 0-0. */
export function header(
  path: string,
  k: number,
  n: number,
  a: number,
  b: number,
  total: number,
  sha256: string,
): string {
  return `[packet-reader] ${path} page ${k} of ${n}, bytes ${a}-${b} of ${total}, file sha256 ${sha256}`;
}

/** The start of every header of page `k` of `n` of `path`, up to the byte range. */
export function headerPrefix(path: string, k: number, n: number): string {
  return `[packet-reader] ${path} page ${k} of ${n},`;
}

/** The fixed prefix of every footer of page `k` of `n`. */
export function footerPrefix(k: number, n: number): string {
  return `[packet-reader] end of page ${k} of ${n}`;
}

/**
 * Renders the end-of-page footer line. When `k < n`, includes the remaining
 * page range; when `tracked` is true (default), asks for them before the answer.
 * A subject reads this line, so it does not name the check that enforces it.
 */
export function footer(k: number, n: number, tracked = true): string {
  const base = footerPrefix(k, n);
  if (k >= n) return base;
  const remaining = k + 1 === n ? `page ${n}` : `pages ${k + 1}-${n}`;
  if (!tracked) return `${base} (optional; ${remaining} unread)`;
  return `${base} - INCOMPLETE: read ${remaining} before answering`;
}

const utf8 = (s: string): number => Buffer.byteLength(s, "utf8");

/** Cuts `text` to at most `max` UTF-8 bytes at a code-point boundary. */
function truncateUtf8(text: string, max: number): string {
  if (max <= 0) return "";
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= max) return text;
  let cut = max;
  while (cut > 0 && (buf[cut]! & 0xc0) === 0x80) cut--;
  return buf.subarray(0, cut).toString("utf8");
}

/** Formats sorted ascending 1-based page numbers into compact ranges (e.g. `2-4, 6`). */
export function formatPageRanges(pages: readonly number[]): string {
  if (pages.length === 0) return "";
  const parts: string[] = [];
  let start = pages[0]!;
  let prev = start;
  for (let i = 1; i < pages.length; i++) {
    const cur = pages[i]!;
    if (cur === prev + 1) {
      prev = cur;
    } else {
      parts.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = prev = cur;
    }
  }
  parts.push(start === prev ? `${start}` : `${start}-${prev}`);
  return parts.join(", ");
}

const PENDING_PREFIX = "[packet-reader] pending incomplete files: ";

/**
 * Formats a concise one-line `pending incomplete files:` trailer bounded to
 * `maxBytes` UTF-8 bytes. Returns `""` when `pending` is empty or `maxBytes`
 * cannot even hold the prefix.
 */
export function formatPendingTrailer(
  pending: readonly PendingFile[],
  maxBytes: number,
): string {
  if (pending.length === 0) return "";
  if (maxBytes <= utf8(PENDING_PREFIX)) return "";
  const items = pending.map(
    ({ path, missing }) => `${path} (missing ${formatPageRanges(missing)})`,
  );
  const full = `${PENDING_PREFIX}${items.join(", ")}`;
  if (utf8(full) <= maxBytes) return full;

  const kept: string[] = [];
  for (let i = 0; i < items.length; i++) {
    const remaining = items.length - (i + 1);
    const suffix = remaining > 0 ? ` (+${remaining} more)` : "";
    const candidate = `${PENDING_PREFIX}${[...kept, items[i]!].join(", ")}${suffix}`;
    if (utf8(candidate) <= maxBytes) kept.push(items[i]!);
    else break;
  }
  if (kept.length > 0) {
    const remaining = items.length - kept.length;
    return `${PENDING_PREFIX}${kept.join(", ")} (+${remaining} more)`;
  }
  const overflow = items.length > 1 ? ` (+${items.length - 1} more)` : "";
  const bodyBudget =
    maxBytes - utf8(PENDING_PREFIX) - utf8(overflow) - utf8("...");
  if (bodyBudget > 0)
    return `${PENDING_PREFIX}${truncateUtf8(items[0]!, bodyBudget)}...${overflow}`;
  return truncateUtf8(`${PENDING_PREFIX}${items.length} file(s)`, maxBytes);
}

/** The newline after the header and the one that may precede the footer. */
const JOIN_BYTES = 2;

/**
 * The largest byte length any footer of an `n`-page file can have: when
 * `n === 1`, only the plain final footer is possible; when `n > 1`, the
 * tracked warning footer with `n`-digit bounds covers every `1 <= k <= n`.
 */
function maxFooterBytes(n: number): number {
  if (n <= 1) return utf8(footer(1, 1));
  return utf8(
    `${footerPrefix(n, n)} - INCOMPLETE: read pages ${n}-${n} before answering`,
  );
}

/** Bytes reserved for an optional `\n` + pending-files trailer. */
function trailerReserve(pageBytes: number): number {
  return pageBytes >= TRAILER_RESERVE_THRESHOLD ? MAX_TRAILER_BYTES + 1 : 0;
}

/**
 * The most bytes the header, joins, footer, and reserved trailer of any page
 * of an `n`-page, `total`-byte file can take: `k`, `a` and `b` never have more
 * digits than `n` and `total`.
 */
function overhead(
  pathBytes: number,
  n: number,
  total: number,
  pageBytes: number,
): number {
  const head = header("", n, n, total, total, total, "0".repeat(64));
  return (
    pathBytes +
    utf8(head) +
    JOIN_BYTES +
    maxFooterBytes(n) +
    trailerReserve(pageBytes)
  );
}

/**
 * Splits `bytes` into pages of at most `budget` bytes: whole lines, with a
 * line longer than the budget cut at code-point boundaries.
 */
function split(bytes: Uint8Array, budget: number): PageRange[] {
  const pages: PageRange[] = [];
  let start = 0;
  let pos = 0;
  while (pos < bytes.length) {
    const nl = bytes.indexOf(0x0a, pos);
    const lineEnd = nl < 0 ? bytes.length : nl + 1;
    if (lineEnd - start <= budget) {
      pos = lineEnd;
    } else if (pos > start) {
      pages.push({ start, end: pos });
      start = pos;
    } else {
      let cut = start + budget;
      while (cut > start && (bytes[cut]! & 0xc0) === 0x80) cut--;
      pages.push({ start, end: cut });
      start = pos = cut;
    }
  }
  if (pos > start || pages.length === 0) pages.push({ start, end: pos });
  return pages;
}

/**
 * Computes a file's pages so every rendered page (plus its reserved trailer
 * headroom when `pageBytes >= TRAILER_RESERVE_THRESHOLD`) fits `pageBytes`.
 * The overhead depends on the page count, so the count is iterated until
 * stable. Throws a PageBudgetError when the content budget falls below the
 * floor.
 */
export function pagesFor(
  bytes: Uint8Array,
  pathBytes: number,
  pageBytes: number,
): PageRange[] {
  let n = 1;
  for (;;) {
    const budget = pageBytes - overhead(pathBytes, n, bytes.length, pageBytes);
    if (budget < MIN_CONTENT_BUDGET)
      throw new PageBudgetError(
        `content budget ${budget} bytes is below ${MIN_CONTENT_BUDGET} (pageBytes ${pageBytes}, path ${pathBytes} bytes)`,
      );
    const pages = split(bytes, budget);
    if (pages.length <= n) return pages;
    n = pages.length;
  }
}

/** Renders page `k` (1-based) of `ranges`. */
export function renderPage(
  path: string,
  bytes: Uint8Array,
  ranges: readonly PageRange[],
  k: number,
  sha256: string,
  tracked = true,
): string {
  const n = ranges.length;
  const range = ranges[k - 1];
  if (range === undefined) throw new RangeError(`no page ${k} of ${n}`);
  const a = range.end > range.start ? range.start + 1 : 0;
  const text = Buffer.from(
    bytes.buffer,
    bytes.byteOffset + range.start,
    range.end - range.start,
  ).toString("utf8");
  const join = text.endsWith("\n") ? "" : "\n";
  return `${header(path, k, n, a, range.end, bytes.length, sha256)}\n${text}${join}${footer(k, n, tracked)}`;
}
