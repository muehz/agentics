import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { open as openAsync } from "node:fs/promises";
import type { Failure, SharedFile } from "../../check.ts";
import { repoFileErrorOf } from "../../repo-file-error.ts";
import { isOtherSymbol } from "../../text.ts";
import { walkCheckout, type Tracked, type WalkedFile } from "./walk.ts";

/** How many leading bytes the binary test reads, as git does. */
const BINARY_WINDOW = 8000;

/** Shared scratch buffer for single-read small files; sized well above BINARY_WINDOW so typical files never allocate. */
const READ_BUFFER_SIZE = 64 * 1024;
const readScratch = Buffer.allocUnsafe(READ_BUFFER_SIZE);

/** Captured at module load so Windows async reads fall back to sync `readText` when tests mock `fs.openSync`. */
const REAL_OPEN_SYNC = openSync;

/** Bounded concurrency for Windows async reads; amortizes NTFS / AV open latency without starving libuv. */
const WIN32_READ_CONCURRENCY = 32;

function readTextWithSize(file: string): SharedFile | undefined {
  const fd = openSync(file, "r");
  try {
    let read = 0;
    let eof = false;
    let checkedWindow = false;
    while (read < READ_BUFFER_SIZE) {
      const n = readSync(fd, readScratch, read, READ_BUFFER_SIZE - read, null);
      if (n === 0) {
        eof = true;
        break;
      }
      read += n;
      if (!checkedWindow && read >= BINARY_WINDOW) {
        checkedWindow = true;
        if (readScratch.subarray(0, BINARY_WINDOW).includes(0))
          return undefined;
      }
    }
    if (!checkedWindow && readScratch.subarray(0, read).includes(0))
      return undefined;
    if (eof)
      return { text: readScratch.toString("utf8", 0, read), bytes: read };
    const prefix = Buffer.from(readScratch.subarray(0, read));
    const tail = readFileSync(fd);
    const all = tail.length === 0 ? prefix : Buffer.concat([prefix, tail]);
    return { text: all.toString("utf8"), bytes: all.length };
  } finally {
    closeSync(fd);
  }
}

/**
 * A text file's whole contents, or undefined once a NUL byte in the first 8,000 bytes marks it binary (the rest of a
 * binary file is not read). A text file is read to its end: a cap would let a payload sit past it unscanned. A leading
 * byte order mark is kept, and an invalid byte decodes to U+FFFD, which is itself a symbol.
 */
export function readText(file: string): string | undefined {
  return readTextWithSize(file)?.text;
}

const START_MARKER = "<<<<<<<";
const END_MARKER = ">>>>>>>";

/**
 * Reports every line that opens or closes a conflict block. `=======` is not matched: it also underlines a markdown
 * heading, and every real block opens with one of the other two.
 */
export function conflictMarkers(rel: string, text: string): Failure[] {
  if (!text.includes(START_MARKER) && !text.includes(END_MARKER)) return [];
  const failures: Failure[] = [];
  // A CRLF file needs no stripping: the markers are matched at the start of the line, so a trailing "\r" never matters.
  text.split("\n").forEach((line, index) => {
    const marker = line.startsWith(START_MARKER)
      ? START_MARKER
      : line.startsWith(END_MARKER)
        ? END_MARKER
        : "";
    if (marker === "") return;
    failures.push({
      rule: "conflict-marker",
      path: rel,
      message: `line ${index + 1} begins with ${JSON.stringify(marker)} — an unresolved git conflict block. Resolve the merge and delete every marker line; one side of the merge is missing until you do.`,
    });
  });
  return failures;
}

const INVISIBLE_RANGES: ReadonlyArray<readonly [number, number, string]> = [
  [0x061c, 0x061c, "bidi mark"],
  [0x115f, 0x1160, "Hangul filler"],
  [0x180e, 0x180e, "Mongolian vowel separator"],
  [0x200b, 0x200d, "zero-width character"],
  [0x200e, 0x200f, "bidi mark"],
  [0x202a, 0x202e, "bidi control"],
  [0x2060, 0x2064, "invisible format character"],
  [0x2066, 0x2069, "bidi isolate"],
  [0x3164, 0x3164, "Hangul filler"],
  [0xfe00, 0xfe0f, "variation selector"],
  [0xfeff, 0xfeff, "zero-width no-break space"],
  [0xe0000, 0xe007f, "Unicode tag character"],
  [0xe0100, 0xe01ef, "variation selector"],
];

/** Built as one Unicode character class so V8 uses its bitmap fast path to skip clean files. */
const CANDIDATE_SOURCE = `[${INVISIBLE_RANGES.map(([lo, hi]) =>
  lo === hi
    ? String.fromCodePoint(lo)
    : `${String.fromCodePoint(lo)}-${String.fromCodePoint(hi)}`,
).join("")}]`;

const CANDIDATE = new RegExp(CANDIDATE_SOURCE, "u");
const CANDIDATE_GLOBAL = new RegExp(CANDIDATE_SOURCE, "gu");

const EMOJI_PRESENTATION = 0xfe0f;

function invisibleClass(codePoint: number): string | undefined {
  for (const [lo, hi, klass] of INVISIBLE_RANGES)
    if (codePoint >= lo && codePoint <= hi) return klass;
  return undefined;
}

/** The Unicode code point immediately before UTF-16 offset `index`, or -1 at the start of `text`. */
function previousCodePoint(text: string, index: number): number {
  if (index <= 0) return -1;
  const lo = text.charCodeAt(index - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && index >= 2) {
    const hi = text.charCodeAt(index - 2);
    if (hi >= 0xd800 && hi <= 0xdbff)
      return ((hi - 0xd800) << 10) + (lo - 0xdc00) + 0x10000;
  }
  return lo;
}

/**
 * Reports each line that holds a code point a reviewer cannot see but a model reads, naming the first and counting the
 * rest. U+FE0F passes only directly after a symbol (category So), so a run of selectors, the shape that smuggles bytes,
 * still fails after its first member. The first code point in a text or on a line has no predecessor.
 */
export function invisibleUnicode(rel: string, text: string): Failure[] {
  if (!CANDIDATE.test(text)) return [];
  const failures: Failure[] = [];
  let line = 1;
  let nextNewline = text.indexOf("\n");
  let first = 0;
  let firstClass = "";
  let count = 0;
  const flush = (): void => {
    if (count === 0) return;
    const hex = first.toString(16).toUpperCase().padStart(4, "0");
    const more = count > 1 ? ` and ${count - 1} more` : "";
    failures.push({
      rule: "invisible-unicode",
      path: rel,
      message: `line ${line} holds U+${hex} (${firstClass})${more}, invisible in review but read by a model; delete it, or write it as a \\u or \\U escape in code.`,
    });
    count = 0;
  };
  CANDIDATE_GLOBAL.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CANDIDATE_GLOBAL.exec(text)) !== null) {
    const index = match.index;
    if (nextNewline !== -1 && nextNewline < index) {
      flush();
      do {
        line += 1;
        nextNewline = text.indexOf("\n", nextNewline + 1);
      } while (nextNewline !== -1 && nextNewline < index);
    }
    const point = match[0].codePointAt(0) ?? 0;
    let klass = invisibleClass(point);
    if (
      klass !== undefined &&
      point === EMOJI_PRESENTATION &&
      isOtherSymbol(previousCodePoint(text, index))
    )
      klass = undefined;
    if (klass !== undefined) {
      if (count === 0) {
        first = point;
        firstClass = klass;
      }
      count += 1;
    }
  }
  flush();
  return failures;
}

async function readTextAsyncWithSize(
  file: string,
  scratch: Buffer = Buffer.allocUnsafe(READ_BUFFER_SIZE),
): Promise<SharedFile | undefined> {
  const handle = await openAsync(file, "r");
  try {
    let read = 0;
    let eof = false;
    let checkedWindow = false;
    while (read < scratch.length) {
      const { bytesRead } = await handle.read(
        scratch,
        read,
        scratch.length - read,
        null,
      );
      if (bytesRead === 0) {
        eof = true;
        break;
      }
      read += bytesRead;
      if (!checkedWindow && read >= BINARY_WINDOW) {
        checkedWindow = true;
        if (scratch.subarray(0, BINARY_WINDOW).includes(0)) return undefined;
      }
    }
    if (!checkedWindow && scratch.subarray(0, read).includes(0))
      return undefined;
    if (eof) return { text: scratch.toString("utf8", 0, read), bytes: read };
    const chunks: Buffer[] = [Buffer.from(scratch.subarray(0, read))];
    let totalBytes = read;
    for (;;) {
      const { bytesRead } = await handle.read(scratch, 0, scratch.length, null);
      if (bytesRead === 0) break;
      chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
      totalBytes += bytesRead;
    }
    return { text: Buffer.concat(chunks).toString("utf8"), bytes: totalBytes };
  } finally {
    await handle.close();
  }
}

/**
 * Async equivalent of `readText` using a caller-owned reusable scratch buffer. Used only on Windows where overlapping
 * `open` syscalls amortizes NTFS open latency; Linux stays on sync `readText` to avoid libuv threadpool overhead.
 */
export async function readTextAsync(
  file: string,
  scratch: Buffer = Buffer.allocUnsafe(READ_BUFFER_SIZE),
): Promise<string | undefined> {
  return (await readTextAsyncWithSize(file, scratch))?.text;
}

/** Optional seams for testing the async hygiene walk deterministically across platforms. */
export interface AsyncHygieneSeams {
  walk?: typeof walkCheckout;
  readAsync?: (
    file: string,
    scratch: Buffer,
  ) => Promise<SharedFile | undefined>;
}

/**
 * Runs `hygieneWalk`, using a bounded async worker pool on Windows (when `fs.openSync` is not mocked) and synchronous
 * reads on POSIX where sync I/O avoids libuv threadpool overhead. Findings and first-error reporting keep exact walk
 * order on every platform, including reporting an earlier file read error ahead of a later directory traversal error.
 * When `sharedFiles` is provided, every regular text file read is recorded for downstream domains in the same `all`
 * run.
 */
export async function runHygieneWalk(
  root: string,
  tracked: Tracked,
  visitArea?: (file: WalkedFile) => void,
  sharedFiles?: Map<string, SharedFile>,
  asyncSeams?: AsyncHygieneSeams,
): Promise<{ failures: Failure[]; scanned: number }> {
  if (
    asyncSeams === undefined &&
    (process.platform !== "win32" || openSync !== REAL_OPEN_SYNC)
  ) {
    return hygieneWalk(
      root,
      tracked,
      sharedFiles
        ? (file) => {
            const loaded = readTextWithSize(file);
            if (loaded !== undefined) sharedFiles.set(file, loaded);
            return loaded?.text;
          }
        : readText,
      visitArea,
    );
  }
  const walk = asyncSeams?.walk ?? walkCheckout;
  const readAsync = asyncSeams?.readAsync ?? readTextAsyncWithSize;
  const files: WalkedFile[] = [];
  let walkError: { error: unknown } | undefined;
  try {
    walk(
      root,
      tracked,
      "hygiene",
      (file) => {
        files.push(file);
      },
      visitArea,
    );
  } catch (error) {
    walkError = { error };
  }
  if (files.length === 0) {
    if (walkError !== undefined) throw walkError.error;
    return { failures: [], scanned: 0 };
  }
  type Outcome =
    | { ok: true; loaded: SharedFile | undefined }
    | { ok: false; error: unknown };
  const outcomes: Array<Outcome | undefined> = Array.from({
    length: files.length,
  });
  let next = 0;
  let firstErrorIndex = files.length;
  const workerCount = Math.min(WIN32_READ_CONCURRENCY, files.length);
  const worker = async (): Promise<void> => {
    const scratch = Buffer.allocUnsafe(READ_BUFFER_SIZE);
    for (;;) {
      const index = next;
      if (index >= files.length || index >= firstErrorIndex) return;
      next += 1;
      const file = files[index]!;
      try {
        const loaded = await readAsync(file.absolute, scratch);
        outcomes[index] = { ok: true, loaded };
      } catch (error) {
        if (index < firstErrorIndex) firstErrorIndex = index;
        outcomes[index] = {
          ok: false,
          error: repoFileErrorOf(error, file.rel),
        };
      }
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  const failures: Failure[] = [];
  let scanned = 0;
  for (let i = 0; i < files.length; i += 1) {
    const outcome = outcomes[i]!;
    if (!outcome.ok) throw outcome.error;
    if (walkError !== undefined) continue;
    if (outcome.loaded === undefined) continue;
    const file = files[i]!;
    sharedFiles?.set(file.absolute, outcome.loaded);
    scanned += 1;
    failures.push(
      ...conflictMarkers(file.rel, outcome.loaded.text),
      ...invisibleUnicode(file.rel, outcome.loaded.text),
    );
  }
  if (walkError !== undefined) throw walkError.error;
  return { failures, scanned };
}

/**
 * Scans every text file the hygiene walk reaches. A file that cannot be read stops the audit with a `RepoFileError`. `read` lets
 * a test make a read fail, because an unreadable file cannot be built portably. When `visitArea` is supplied, the same
 * walk also delivers area-mode entries (including symlinks, excluding `testdata`) to avoid walking the checkout twice.
 */
export function hygieneWalk(
  root: string,
  tracked: Tracked,
  read: (file: string) => string | undefined = readText,
  visitArea?: (file: WalkedFile) => void,
): { failures: Failure[]; scanned: number } {
  const failures: Failure[] = [];
  let scanned = 0;
  walkCheckout(
    root,
    tracked,
    "hygiene",
    (file) => {
      let text: string | undefined;
      try {
        text = read(file.absolute);
      } catch (error) {
        throw repoFileErrorOf(error, file.rel);
      }
      if (text === undefined) return;
      scanned += 1;
      failures.push(
        ...conflictMarkers(file.rel, text),
        ...invisibleUnicode(file.rel, text),
      );
    },
    visitArea,
  );
  return { failures, scanned };
}
