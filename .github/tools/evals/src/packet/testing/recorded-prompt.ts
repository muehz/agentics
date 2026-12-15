/**
 * Add the paging paragraph to prompt fixtures recorded before that requirement.
 * Insert it after the example that explains how packet links resolve. All
 * other bytes remain part of the expected output.
 *
 * The paragraph is written out here rather than imported from `prompt.ts`, so
 * that the comparison still checks the renderer's bytes. The core works on
 * bytes because recorded prompts can carry invalid UTF-8.
 */
import type { TreeEntry } from "../../encoding/vectors/fixture-inputs.ts";

const ANCHOR = Buffer.from(
  "For example, references/pr-mode.md in skills/triage/SKILL.md is skills/triage/references/pr-mode.md.",
);
const BLOCK = Buffer.from(
  "\n" +
    "Keep the output of each command under 30,000 bytes. Some providers silently cut the middle out of a longer output. Read\n" +
    "any file over 30,000 bytes in line ranges, one range per command, and never print several files in one command. A file\n" +
    "you have read only in part has not been read in full.\n" +
    "\n",
);
const PROMPT = Buffer.from("prompt.md").toString("base64");

/** Return a fresh Buffer copy of a recorded prompt without altering its bytes. */
export function withAgenticsPrompt(recorded: Uint8Array): Buffer {
  return Buffer.from(recorded);
}

/**
 * Insert the paging paragraph after the anchor line of a recorded prompt.
 * Throws unless the anchor occurs exactly once, ends its line, and the
 * recording does not already hold the paragraph.
 */
export function withPaging(recorded: Uint8Array): Buffer {
  const data = withAgenticsPrompt(recorded);
  if (data.includes(BLOCK.subarray(1, -1)))
    throw new Error("recorded Go prompt already holds the paging block");
  const found: number[] = [];
  for (
    let at = data.indexOf(ANCHOR);
    at >= 0;
    at = data.indexOf(ANCHOR, at + 1)
  )
    found.push(at);
  if (found.length !== 1)
    throw new Error(
      `recorded Go prompt holds the paging anchor ${found.length} times, not once`,
    );
  const end = found[0]! + ANCHOR.length;
  if (data[end] !== 0x0a)
    throw new Error("recorded Go prompt's paging anchor does not end its line");
  return Buffer.concat([
    data.subarray(0, end + 1),
    BLOCK,
    data.subarray(end + 1),
  ]);
}

/** Tree summaries with base64 names and data: the one prompt.md file gains the paragraph. */
export function withPagingTree(entries: readonly TreeEntry[]): TreeEntry[] {
  const count = entries.filter(
    (entry) => entry.name === PROMPT && entry.data !== undefined,
  ).length;
  if (count !== 1)
    throw new Error(`recorded Go tree holds ${count} prompt.md files, not 1`);
  return entries.map((entry) =>
    entry.name === PROMPT && entry.data !== undefined
      ? { ...entry, data: withPagingBase64(entry.data) }
      : entry,
  );
}

/** A path-to-base64 file record: prompt.md gains the paragraph. */
export function withPagingFiles(
  files: Readonly<Record<string, string>>,
): Record<string, string> {
  const prompt = files["prompt.md"];
  if (prompt === undefined)
    throw new Error("recorded Go tree has no prompt.md");
  return { ...files, "prompt.md": withPagingBase64(prompt) };
}

/** Apply the paging paragraph to a base64-encoded prompt. */
export function withPagingBase64(recorded: string): string {
  return withPaging(Buffer.from(recorded, "base64")).toString("base64");
}

/** Apply the paging paragraph to a UTF-8 prompt. */
export function withPagingText(recorded: string): string {
  return withPaging(Buffer.from(recorded, "utf8")).toString("utf8");
}

function comparePreorder(a: Buffer, b: Buffer): number {
  if (a.equals(b)) return 0;
  if (a.length === 0) return -1;
  if (b.length === 0) return 1;
  const partsA = splitSlash(a);
  const partsB = splitSlash(b);
  const min = Math.min(partsA.length, partsB.length);
  for (let i = 0; i < min; i++) {
    const cmp = Buffer.compare(partsA[i]!, partsB[i]!);
    if (cmp !== 0) return cmp;
  }
  return partsA.length - partsB.length;
}

function splitSlash(buf: Buffer): Buffer[] {
  const parts: Buffer[] = [];
  let start = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x2f) {
      parts.push(buf.subarray(start, i));
      start = i + 1;
    }
  }
  parts.push(buf.subarray(start));
  return parts;
}

/**
 * Normalize an `inputTree()` built against `.github/evals/` back to the legacy
 * `evals/` layout recorded in frozen Go binary-expectation fixtures.
 */
export function legacyRecordedInputTree(
  entries: readonly TreeEntry[],
): TreeEntry[] {
  const byName = new Map<string, { raw: Buffer; entry: TreeEntry }>();
  for (const entry of entries) {
    const raw = Buffer.from(entry.name, "base64");
    const text = raw.toString("latin1");
    if (
      entry.kind === "directory" &&
      (text === ".github" || text.endsWith("/.github"))
    ) {
      continue;
    }
    let mapped = raw;
    if (text === ".github/evals" || text.startsWith(".github/evals/")) {
      mapped = Buffer.from(text.slice(".github/".length), "latin1");
    } else if (
      text.endsWith("/.github/evals") ||
      text.includes("/.github/evals/")
    ) {
      mapped = Buffer.from(text.replace("/.github/evals", "/evals"), "latin1");
    }
    const key = mapped.toString("base64");
    if (!byName.has(key)) {
      byName.set(key, { raw: mapped, entry: { ...entry, name: key } });
    }
  }
  return [...byName.values()]
    .sort((a, b) => comparePreorder(a.raw, b.raw))
    .map((item) => item.entry);
}

/**
 * Adapt a recorded legacy packet `TreeEntry[]` from `evals/skills/` to
 * `.github/evals/skills/`, including `prompt.md` bank references.
 */
export function withMovedEvalTree(entries: readonly TreeEntry[]): TreeEntry[] {
  const byName = new Map<string, { raw: Buffer; entry: TreeEntry }>();
  let dirMode: number | undefined;
  let sawMovedBank = false;
  for (const entry of entries) {
    const raw = Buffer.from(entry.name, "base64");
    const text = raw.toString("latin1");
    if (text === "evals" && entry.kind === "directory") {
      dirMode = entry.mode;
      continue;
    }
    let mappedRaw = raw;
    let mappedEntry = entry;
    if (text === "evals/skills" || text.startsWith("evals/skills/")) {
      sawMovedBank = true;
      mappedRaw = Buffer.from(`.github/${text}`, "latin1");
      mappedEntry = { ...entry, name: mappedRaw.toString("base64") };
    } else if (text === "prompt.md" && entry.data !== undefined) {
      const prompt = Buffer.from(entry.data, "base64")
        .toString("latin1")
        .replaceAll("evals/skills/", ".github/evals/skills/");
      mappedEntry = {
        ...entry,
        data: Buffer.from(prompt, "latin1").toString("base64"),
      };
    }
    const key = mappedRaw.toString("base64");
    byName.set(key, { raw: mappedRaw, entry: mappedEntry });
  }
  if (sawMovedBank) {
    for (const dir of [".github", ".github/evals"]) {
      const raw = Buffer.from(dir, "latin1");
      const key = raw.toString("base64");
      if (!byName.has(key)) {
        const extra: TreeEntry = {
          name: key,
          kind: "directory",
          ...(dirMode !== undefined ? { mode: dirMode } : {}),
        };
        byName.set(key, { raw, entry: extra });
      }
    }
  }
  return [...byName.values()]
    .sort((a, b) => comparePreorder(a.raw, b.raw))
    .map((item) => item.entry);
}
