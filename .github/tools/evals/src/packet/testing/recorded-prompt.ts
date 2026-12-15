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
