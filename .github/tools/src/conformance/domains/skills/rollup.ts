import type { Failure } from "../../check.ts";
import { isFileErrorOfKind, readRepoFile } from "./files.ts";
import type { SkillsTreeModel } from "./tree-model.ts";

// The rendered shape of a triage rollup (Status banner plus drawers, Pure GFM): an execution key line as the second line
// and no other, `## Triage Summary` followed by one status banner, a `> [!TIP]` alert when nothing needs the
// author or a `> [!IMPORTANT]` alert that carries the sole author mention and one numbered item per decision, with
// title counts matching the balanced 7-column `Sources & coverage` table (a blocked sync is a `> [!CAUTION]` banner
// inside `base-sync` anchors), an `Addressed findings` table that is always visible, `Sources & coverage` collapsed, optional `Check run details` / `Source details` preserving section anchors, quiet `<h6>` `Run info`
// drawer holding `base-sync` and matching Execution ID, at most one earlier-pass link, no drafts, no emoji, and the
// shared posting-envelope footer on the last line.

/** The rule id of the rollup shape check. */
export const ROLLUP_SHAPE_RULE = "triage-rollup-shape";

/** The shared posting-envelope footer every triage emission closes with. */
export const ATTESTATION_FOOTER = "> _Written by an AI agent_";

/** The template whose rendered examples the rule checks. */
const TEMPLATE_PATH = "skills/triage/references/rollup-template.md";

/** Sibling reference carrying rendered rollup examples when split out of the template. */
const EXAMPLES_PATH = "skills/triage/references/rollup-details-and-examples.md";

// The non-ASCII characters of the rollup text, built from code points so the source stays ASCII.
const EM = String.fromCodePoint(0x2014);
const MIDDLE_DOT = String.fromCodePoint(0x00b7);

const ROLLUP_MARKER_LINE = "<!-- agentics:triage:rollup -->";
const SUMMARY_HEADING = "## Triage Summary";
const TIP_OPEN = "> [!TIP]";
const IMPORTANT_OPEN = "> [!IMPORTANT]";
const CAUTION_OPEN = "> [!CAUTION]";
const BASE_SYNC_ANCHOR = "<!-- agentics:triage:section:base-sync -->";
const BASE_SYNC_END = "<!-- agentics:triage:section-end:base-sync -->";
const SECTION_OPEN_PREFIX = "<!-- agentics:triage:section:";
const SECTION_END_PREFIX = "<!-- agentics:triage:section-end:";
const NO_ACTIONABLE_FINDINGS = "no actionable findings";
const TITLE_SEPARATOR = ` ${MIDDLE_DOT} `;
const MIN_ROLLUP_EXAMPLES = 3;

const SPACE = "\\t\\n\\f\\r ";
const LINE_START = "(?<=^|\\n)";

/** The fixed unresolved-decision text of a `Pending Review` row for `source` (after `> N. `). */
function pendingItemText(source: string): string {
  return (
    "**" +
    source +
    ":** not handled " +
    EM +
    " replies here need someone to approve them, and no one was present."
  );
}

const ROLLUP_FENCE_RE = new RegExp(
  LINE_START +
    "```text\\n(" +
    ROLLUP_MARKER_LINE +
    "\\n.*?)" +
    LINE_START +
    "```",
  "gsu",
);
const PLACEHOLDER_RE = /\{[A-Z][A-Z_]*\}/u;
const EXECUTION_KEY_RE =
  /^<!-- agentics:triage:execution:([0-9]+-[0-9]+) -->$/u;
const FIXED_PART_RE = /^([1-9][0-9]*) fixed$/u;
const ACCEPTED_PART_RE = /^([1-9][0-9]*) accepted$/u;
const DISMISSED_PART_RE = /^([1-9][0-9]*) dismissed$/u;
// A title's counts follow the bold title after one separator, so each pattern captures the text after it.
const TIP_TITLE_RE = /^> \*\*Nothing needs you\*\*(?: \u00b7 (.+))?$/u;
const IMPORTANT_TITLE_RE =
  /^> \*\*([1-9][0-9]*) (needs|need) your decision \(@[^\s)]+\)\*\*(?: \u00b7 (.+))?$/u;
// A blocked summary counts the files that need a manual merge, or says no file is to blame.
const CAUTION_TITLE_RE =
  /^> \*\*Base sync blocked \(@[^\s)]+\)\*\* \u00b7 (?:1 file needs a manual merge|(?:[2-9]|[1-9][0-9]+) files need a manual merge|the merge could not be completed)$/u;
const BANNER_META_RE =
  /^> <sub>Head `[0-9a-f]{7,40}`(?: \u00b7 Validation: .+)?<\/sub>$/u;
const BLOCKED_META_RE =
  /^> <sub>Head `[0-9a-f]{7,40}` \u00b7 Base `[^`\s]+` `[0-9a-f]{7,40}`<\/sub>$/u;
const BLOCKED_BULLET_RE = /^> - .*[^\s].*$/u;
const AUTHOR_MENTION_RE = /(?:^|\s)@[A-Za-z0-9_-]+/u;
const NUMBERED_ALERT_ITEM_RE = /^> ([1-9][0-9]*)\. (.+)$/u;
const EARLIER_PASS_LINE_RE =
  /^(?:- \*\*Earlier triage pass:\*\*|Earlier triage pass:) /u;
const ADDRESSED_LINE_RE = /^\*\*Addressed findings\*\*(?: \u00b7 .+)?$/u;
// The folded form is still recognized, so a table hidden in a drawer is named as hidden rather than missing.
const ADDRESSED_SUMMARY_RE =
  /^<summary><strong>Addressed findings<\/strong>(?: \u00b7 .+)?<\/summary>$/u;
const SOURCES_SUMMARY_RE =
  /^<summary><strong>Sources &amp; coverage<\/strong>(?: \u00b7 .+)?<\/summary>$/u;
const SECTION_DRAWER_SUMMARY_RE =
  /^<summary><strong>(?:Check run|Source) details<\/strong>(?: \u00b7 .+)?<\/summary>$/u;
const RUN_INFO_SUMMARY_RE = /^<summary>Run info(?: \u00b7 .+)?<\/summary>$/u;
const SECTION_OPEN_RE = /^<!-- agentics:triage:section:([a-z0-9:_-]+) -->$/u;
const SECTION_END_RE = /^<!-- agentics:triage:section-end:([a-z0-9:_-]+) -->$/u;
/**
 * Any emoji GitHub renders, which the posting envelope forbids: a pictographic character, a regional indicator (flags
 * are pairs of them and hold no pictographic code point), or the combining keycap that turns a digit, `#` or `*` into
 * a keycap emoji.
 */
const EMOJI_RE = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u{20E3}]/u;
const SEPARATOR_7_RE = new RegExp(
  "^\\|([" + SPACE + "]*:?-+:?[" + SPACE + "]*\\|){7}[" + SPACE + "]*$",
  "u",
);
const SEPARATOR_4_RE = new RegExp(
  "^\\|([" + SPACE + "]*:?-+:?[" + SPACE + "]*\\|){4}[" + SPACE + "]*$",
  "u",
);
const COUNT_CELL_RE = /^(\*\*)?(0|[1-9][0-9]*)(\*\*)?$/u;

const ROLLUP_COLUMNS: readonly string[] = [
  "Source",
  "Status",
  "Found",
  "Fixed",
  "Accepted",
  "Dismissed",
  "Needs you",
];
const ADDRESSED_COLUMNS: readonly string[] = [
  "Finding",
  "Source",
  "Severity",
  "Outcome",
];
const ROLLUP_STATUSES: ReadonlySet<string> = new Set([
  "Completed",
  "Partial",
  "Failed",
  "Skipped",
  "No new findings",
  "Pending Review",
  "Push Blocked",
  "Push Skipped",
]);
const LANDED_STATUSES: ReadonlySet<string> = new Set(["Completed", "Partial"]);
const STALLED_STATUSES: ReadonlySet<string> = new Set([
  "Failed",
  "Pending Review",
]);
const PUSH_STATUSES: ReadonlySet<string> = new Set([
  "Push Blocked",
  "Push Skipped",
]);

// Counts are signed 64-bit integers: a count that overflows reads as the maximum, and sums wrap. BigInt carries both,
// and prints as plain decimal text.
const MAX_INT64 = (1n << 63n) - 1n;
const wrap = (value: bigint): bigint => BigInt.asIntN(64, value);

/** The value of a run of decimal digits; an overflow gives the maximum 64-bit value. */
function atoi(digits: string): bigint {
  const value = BigInt(digits);
  return value > MAX_INT64 ? MAX_INT64 : value;
}

/** One source row. `counts` are Found, Fixed, Accepted, Dismissed and Needs you; -1 is a dash cell. */
type RollupRow = { source: string; status: string; counts: bigint[] };

const counted = (row: RollupRow): boolean => (row.counts[0] ?? -1n) >= 0n;

/** The count at `index`, with a dash cell reading as 0. */
function countAt(row: RollupRow, index: number): bigint {
  const value = row.counts[index] ?? -1n;
  return value < 0n ? 0n : value;
}

/** A list as messages show it: the elements joined by one space, in brackets. */
const listText = (items: readonly string[]): string =>
  "[" + items.join(" ") + "]";

function indexWhere(
  lines: readonly string[],
  test: (line: string, index: number) => boolean,
): number {
  return lines.findIndex(test);
}

function indexOf(lines: readonly string[], want: string): number {
  return indexWhere(lines, (line) => line === want);
}

/** `text` with every trailing LF removed; other trailing whitespace stays. */
function trimTrailingLf(text: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === "\n") end -= 1;
  return text.slice(0, end);
}

/** `text` with every leading and trailing pipe removed. */
function trimPipes(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && text[start] === "|") start += 1;
  while (end > start && text[end - 1] === "|") end -= 1;
  return text.slice(start, end);
}

function splitRow(line: string): string[] {
  return trimPipes(line.trim())
    .split("|")
    .map((cell) => cell.trim());
}

/** A count cell: a whole number, bold in the Total row, or a dash (returned as -1). Anything else is malformed. */
function parseCell(text: string): { value: bigint; ok: boolean } {
  if (text === EM) return { value: -1n, ok: true };
  const match = COUNT_CELL_RE.exec(text);
  if (match === null || (match[1] ?? "") !== (match[3] ?? ""))
    return { value: -1n, ok: false };
  return { value: atoi(match[2] ?? ""), ok: true };
}

/** The counts a status banner's title states, and whether the title matched the banner grammar. */
type Banner = {
  needs: bigint;
  fixed: bigint;
  accepted: bigint;
  dismissed: bigint;
  ok: boolean;
};

const BAD_BANNER: Banner = {
  needs: 0n,
  fixed: 0n,
  accepted: 0n,
  dismissed: 0n,
  ok: false,
};

/**
 * Parses the counts after a banner's bold title: `N fixed`, `N accepted` and `N dismissed` in that order, each at
 * least 1 and joined by the title separator. When nothing needs the author and there is no count to state, the counts
 * read `no actionable findings`; no other title carries that phrase.
 */
function parseTitleCounts(rest: string | undefined, needs: bigint): Banner {
  const bad: Banner = { ...BAD_BANNER, needs };
  if (rest === undefined) return needs === 0n ? bad : { ...bad, ok: true };
  if (rest === NO_ACTIONABLE_FINDINGS)
    return needs === 0n ? { ...bad, ok: true } : bad;

  let fixed = 0n;
  let accepted = 0n;
  let dismissed = 0n;
  // Counts must appear strictly in order: fixed (0), accepted (1), dismissed (2).
  let minStage = 0;
  for (const part of rest.split(TITLE_SEPARATOR)) {
    const fixedMatch = FIXED_PART_RE.exec(part);
    if (fixedMatch !== null && minStage <= 0) {
      fixed = atoi(fixedMatch[1] ?? "");
      minStage = 1;
      continue;
    }
    const acceptedMatch = ACCEPTED_PART_RE.exec(part);
    if (acceptedMatch !== null && minStage <= 1) {
      accepted = atoi(acceptedMatch[1] ?? "");
      minStage = 2;
      continue;
    }
    const dismissedMatch = DISMISSED_PART_RE.exec(part);
    if (dismissedMatch !== null && minStage <= 2) {
      dismissed = atoi(dismissedMatch[1] ?? "");
      minStage = 3;
      continue;
    }
    return bad;
  }
  return { needs, fixed, accepted, dismissed, ok: true };
}

/** Parses the title line of a `> [!TIP]` or `> [!IMPORTANT]` status banner. */
function parseBannerTitle(line: string, kind: "TIP" | "IMPORTANT"): Banner {
  if (kind === "TIP") {
    const match = TIP_TITLE_RE.exec(line);
    return match === null ? BAD_BANNER : parseTitleCounts(match[1], 0n);
  }
  const match = IMPORTANT_TITLE_RE.exec(line);
  if (match === null) return BAD_BANNER;
  const needs = atoi(match[1] ?? "");
  // One decision reads "needs your decision"; several read "need your decision".
  if ((needs === 1n) !== (match[2] === "needs")) return BAD_BANNER;
  return parseTitleCounts(match[3], needs);
}

/** Finds the closing `</details>` matching the `<details...>` opening at `openAt`, handling nested `<details>`. */
function findDetailsEnd(lines: readonly string[], openAt: number): number {
  let depth = 0;
  for (let i = openAt; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (line.startsWith("<details")) depth += 1;
    else if (line === "</details>") depth -= 1;
    if (depth === 0) return i;
  }
  return -1;
}

/** Finds a `<details>` drawer whose next line matches `summaryRe`. */
function findDrawer(
  lines: readonly string[],
  summaryRe: RegExp,
): { start: number; end: number; open: boolean } | undefined {
  for (let i = 0; i + 1 < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (line !== "<details>" && line !== "<details open>") continue;
    if (!summaryRe.test(lines[i + 1] ?? "")) continue;
    const end = findDetailsEnd(lines, i);
    return {
      start: i,
      end: end < 0 ? lines.length - 1 : end,
      open: line === "<details open>",
    };
  }
  return undefined;
}

/** Reads the source rows from the 7-column table header at `at` and checks columns, statuses, row balance and Total. */
function parseRollupTable(
  lines: readonly string[],
  at: number,
): { rows: RollupRow[]; msgs: string[] } {
  if (at < 0) return { rows: [], msgs: [] };
  const msgs: string[] = [];
  const got = splitRow(lines[at] ?? "");
  if (got.join("|") !== ROLLUP_COLUMNS.join("|")) {
    msgs.push(
      `table columns are ${listText(got)}, want ${listText(ROLLUP_COLUMNS)}`,
    );
    return { rows: [], msgs };
  }
  if (at + 1 >= lines.length || !SEPARATOR_7_RE.test(lines[at + 1] ?? "")) {
    msgs.push("the table has no separator row under its header");
    return { rows: [], msgs };
  }
  const rows: RollupRow[] = [];
  let total: string[] | undefined;
  for (const line of lines.slice(at + 2)) {
    if (!line.startsWith("|")) break;
    const cells = splitRow(line);
    if (cells.length !== ROLLUP_COLUMNS.length) {
      msgs.push(
        `row has ${cells.length} cells, want ${ROLLUP_COLUMNS.length}: ${line}`,
      );
      continue;
    }
    if (cells[0] === "**Total**") {
      total = cells;
      continue;
    }
    const row: RollupRow = {
      source: cells[0] ?? "",
      status: cells[1] ?? "",
      counts: [-1n, -1n, -1n, -1n, -1n],
    };
    if (!ROLLUP_STATUSES.has(row.status))
      msgs.push(
        `row ${JSON.stringify(row.source)} has status ${JSON.stringify(row.status)}, outside the eight statuses`,
      );
    for (let i = 0; i < 5; i += 1) {
      const cell = cells[i + 2] ?? "";
      const { value, ok } = parseCell(cell);
      if (!ok)
        msgs.push(
          `row ${JSON.stringify(row.source)} has a malformed ${ROLLUP_COLUMNS[i + 2]} cell ${JSON.stringify(cell)}; a count is a whole number or ` +
            "`" +
            EM +
            "`",
        );
      row.counts[i] = value;
    }
    if (
      counted(row) &&
      wrap(
        countAt(row, 1) + countAt(row, 2) + countAt(row, 3) + countAt(row, 4),
      ) !== row.counts[0]
    )
      msgs.push(
        `row ${JSON.stringify(row.source)} does not balance: Fixed + Accepted + Dismissed + Needs you != Found`,
      );
    rows.push(row);
  }
  const anyCounted = rows.some(counted);
  const needTotal = rows.length >= 2 && anyCounted;
  if (needTotal && total === undefined)
    msgs.push("two or more rows need a Total row");
  else if (!needTotal && total !== undefined)
    msgs.push("a Total row needs two or more rows with counts");
  else if (total !== undefined) {
    for (let i = 0; i < 5; i += 1) {
      let sum = 0n;
      for (const row of rows) sum = wrap(sum + countAt(row, i));
      const { value, ok } = parseCell(total[i + 2] ?? "");
      if (!ok || value !== sum)
        msgs.push(
          `Total ${ROLLUP_COLUMNS[i + 2]} is ${value}, rows sum to ${sum}`,
        );
    }
  }
  return { rows, msgs };
}

/** Whether the line at `at` renders folded or indented: inside an unclosed `<details>` drawer or `<dl><dd>`. */
function isNested(lines: readonly string[], at: number): boolean {
  let details = 0;
  let indent = 0;
  for (const line of lines.slice(0, at)) {
    if (line.startsWith("<details")) details += 1;
    else if (line === "</details>") details -= 1;
    else if (line === "<dl><dd>") indent += 1;
    else if (line === "</dd></dl>") indent -= 1;
  }
  return details > 0 || indent > 0;
}

/** Parses the 4-column Addressed findings table under its heading line at `at` and checks that it is not folded away. */
function checkAddressedSection(
  lines: readonly string[],
  at: number,
): { sources: string[]; msgs: string[] } {
  const msgs: string[] = [];
  if (isNested(lines, at)) {
    msgs.push(
      "Addressed findings must stay visible, outside every `<details>` drawer and `<dl><dd>` indent",
    );
    return { sources: [], msgs };
  }
  const tableAt = at + 2;
  if (
    lines[at + 1] !== "" ||
    !(lines[tableAt] ?? "").startsWith("| Finding |")
  ) {
    msgs.push(
      "Addressed findings needs a blank line and then its `| Finding |` table",
    );
    return { sources: [], msgs };
  }
  const got = splitRow(lines[tableAt] ?? "");
  if (got.join("|") !== ADDRESSED_COLUMNS.join("|")) {
    msgs.push(
      `Addressed findings columns are ${listText(got)}, want ${listText(ADDRESSED_COLUMNS)}`,
    );
    return { sources: [], msgs };
  }
  if (!SEPARATOR_4_RE.test(lines[tableAt + 1] ?? "")) {
    msgs.push("Addressed findings table has no separator row under its header");
    return { sources: [], msgs };
  }
  const sources: string[] = [];
  let rowCount = 0;
  for (const line of lines.slice(tableAt + 2)) {
    if (!line.startsWith("|")) break;
    const cells = splitRow(line);
    if (cells.length !== ADDRESSED_COLUMNS.length) {
      msgs.push(
        `Addressed findings row has ${cells.length} cells, want ${ADDRESSED_COLUMNS.length}: ${line}`,
      );
      continue;
    }
    rowCount += 1;
    sources.push(cells[1] ?? "");
  }
  if (rowCount === 0) msgs.push("Addressed findings table has no finding rows");
  return { sources, msgs };
}

/** Reads the contiguous blockquote block starting at `at`. */
function readAlertBlock(lines: readonly string[], at: number): string[] {
  if (at < 0) return [];
  const block: string[] = [];
  for (const line of lines.slice(at)) {
    if (!line.startsWith(">")) break;
    block.push(line);
  }
  return block;
}

/** Checks that every section anchor inside `slice` is paired and carries no inner attestation footer. */
function checkSectionAnchors(slice: readonly string[]): string[] {
  const msgs: string[] = [];
  const openKeys: string[] = [];
  for (const line of slice) {
    if (line === ATTESTATION_FOOTER)
      msgs.push("embedded source section must not carry an attestation footer");
    if (line.startsWith(SECTION_OPEN_PREFIX)) {
      const m = SECTION_OPEN_RE.exec(line);
      if (m?.[1] !== undefined) openKeys.push(m[1]);
    } else if (line.startsWith(SECTION_END_PREFIX)) {
      const m = SECTION_END_RE.exec(line);
      const key = m?.[1];
      if (key === undefined || openKeys[openKeys.length - 1] !== key)
        msgs.push(`unmatched section end anchor: ${line}`);
      else openKeys.pop();
    }
  }
  for (const key of openKeys)
    msgs.push(`unclosed section anchor: ${SECTION_OPEN_PREFIX}${key} -->`);
  return msgs;
}

/** One message per shape violation in a rendered rollup, in the order the checks run. */
export function checkRollupBody(body: string): string[] {
  const lines = trimTrailingLf(body.replaceAll("\r\n", "\n")).split("\n");
  const msgs: string[] = [];

  if (
    body.includes("agentics:triage:drafts") ||
    body.includes("Drafted Responses")
  )
    msgs.push("carries a drafts marker or a Drafted Responses section");
  if (lines[lines.length - 1] !== ATTESTATION_FOOTER)
    msgs.push("the attestation footer is not the last line");
  const emojiAt = indexWhere(lines, (line) => EMOJI_RE.test(line));
  if (emojiAt >= 0)
    msgs.push(`carries an emoji, which no posted body may: ${lines[emojiAt]}`);

  // Line 2 holds the sole execution key so a lost create or follow-up lookup is unambiguous.
  const execMatch = EXECUTION_KEY_RE.exec(lines[1] ?? "");
  const runId = execMatch?.[1];
  if (execMatch === null)
    msgs.push("no execution key line directly after the rollup marker");
  if (lines.filter((line) => EXECUTION_KEY_RE.test(line)).length > 1)
    msgs.push("more than one execution key line");

  // At most one earlier-pass link line may appear anywhere in the rollup.
  const linkLines = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => EARLIER_PASS_LINE_RE.test(line));
  if (linkLines.length > 1) msgs.push("more than one earlier-pass link line");
  const linkAt = linkLines[0]?.index ?? -1;

  const headingAt = indexOf(lines, SUMMARY_HEADING);
  if (headingAt < 0) msgs.push("no `## Triage Summary` heading");

  const tipAt = indexOf(lines, TIP_OPEN);
  const importantAt = indexOf(lines, IMPORTANT_OPEN);
  const cautionAt = indexOf(lines, CAUTION_OPEN);
  const addressedAt = indexWhere(
    lines,
    (line) => ADDRESSED_LINE_RE.test(line) || ADDRESSED_SUMMARY_RE.test(line),
  );
  const sources = findDrawer(lines, SOURCES_SUMMARY_RE);
  const sectionDrawer = findDrawer(lines, SECTION_DRAWER_SUMMARY_RE);
  const runInfo = findDrawer(lines, RUN_INFO_SUMMARY_RE);
  const tableAt = indexWhere(lines, (line) => line.startsWith("| Source |"));
  const baseSyncAt = indexOf(lines, BASE_SYNC_ANCHOR);
  const baseSyncEndAt = indexOf(lines, BASE_SYNC_END);

  const bannerAt = Math.min(
    ...[tipAt, importantAt, cautionAt].filter((at) => at >= 0),
  );
  if (!Number.isFinite(bannerAt)) {
    msgs.push(
      "no status banner: the heading is followed by a `> [!TIP]`, `> [!IMPORTANT]` or `> [!CAUTION]` alert",
    );
    return msgs;
  }

  // A blocked sync beside another banner type has its own message in the branch below.
  const repeated = [TIP_OPEN, IMPORTANT_OPEN, CAUTION_OPEN].some(
    (opener) => lines.indexOf(opener) !== lines.lastIndexOf(opener),
  );
  if (repeated || (cautionAt < 0 && tipAt >= 0 && importantAt >= 0))
    msgs.push("more than one status banner");

  // The banner opens the comment: nothing but blank lines (and a blocked sync's anchor) sits between it and the heading.
  if (headingAt >= 0) {
    const nextNonBlank = (from: number): number => {
      let at = from;
      while (at < lines.length && (lines[at] ?? "").trim() === "") at += 1;
      return at;
    };
    let first = nextNonBlank(headingAt + 1);
    if (cautionAt >= 0 && first === baseSyncAt) first = nextNonBlank(first + 1);
    if (first !== bannerAt)
      msgs.push("the status banner must directly follow the heading");
  }

  // Blocked base sync branch: open `> [!CAUTION]` inside `base-sync` anchors, no table, no drawers, no other banner.
  if (cautionAt >= 0) {
    if (importantAt >= 0)
      msgs.push("a blocked base sync renders no `> [!IMPORTANT]` alert");
    if (tipAt >= 0)
      msgs.push("a blocked base sync renders no `> [!TIP]` alert");
    if (tableAt >= 0) msgs.push("a blocked rollup renders no table");
    if (
      addressedAt >= 0 ||
      sources !== undefined ||
      sectionDrawer !== undefined ||
      runInfo !== undefined
    )
      msgs.push("a blocked base sync renders no findings table or drawers");
    if (baseSyncAt < 0 || baseSyncEndAt < baseSyncAt)
      msgs.push(
        `no base sync block: a blocked rollup wraps its caution alert in ${BASE_SYNC_ANCHOR}`,
      );
    else if (cautionAt < baseSyncAt || cautionAt > baseSyncEndAt)
      msgs.push(
        "a blocked base sync must place its `> [!CAUTION]` alert inside the base-sync anchors",
      );
    const caution = readAlertBlock(lines, cautionAt);
    if (!CAUTION_TITLE_RE.test(caution[1] ?? ""))
      msgs.push(
        "blocked base sync caution alert must lead with `> **Base sync blocked (@{PR_AUTHOR})** \u00b7 {BLOCK_SUMMARY}`",
      );
    if (!caution.some((line) => BLOCKED_BULLET_RE.test(line)))
      msgs.push(
        "a blocked base sync's caution alert names no file or cause; add a `> - ` bullet",
      );
    if (!BLOCKED_META_RE.test(caution[caution.length - 1] ?? ""))
      msgs.push(
        "a blocked base sync's caution alert must end with `> <sub>Head `{SHA}` \u00b7 Base `{BRANCH}` `{SHA}`</sub>`",
      );
    return msgs;
  }

  // Locate `<h6>` wrapper around Run info (if present).
  const h6OpenAt =
    runInfo !== undefined && lines[runInfo.start - 1] === "<h6>"
      ? runInfo.start - 1
      : -1;
  const h6CloseAt =
    runInfo !== undefined && lines[runInfo.end + 1] === "</h6>"
      ? runInfo.end + 1
      : -1;

  // Fixed non-blocked layout order: heading, status banner, Addressed findings, Sources & coverage, Source details,
  // Run info.
  const order: ReadonlyArray<{ name: string; at: number }> = [
    { name: "heading", at: headingAt },
    { name: "status banner", at: bannerAt },
    { name: "Addressed findings", at: addressedAt },
    { name: "Sources & coverage", at: sources?.start ?? -1 },
    { name: "Source details", at: sectionDrawer?.start ?? -1 },
    { name: "Run info", at: runInfo?.start ?? -1 },
  ];
  let last = -1;
  let lastName = "";
  for (const block of order) {
    if (block.at < 0) continue;
    if (block.at < last)
      msgs.push(
        `${block.name} appears before ${lastName}; the layout order is heading, status banner, Addressed findings, Sources & coverage, Source details, Run info`,
      );
    last = block.at;
    lastName = block.name;
  }

  // Tier 1: the status banner, a `> [!TIP]` or `> [!IMPORTANT]` alert.
  const alertItems: Array<{ num: number; text: string }> = [];
  const bannerKind = importantAt >= 0 ? "IMPORTANT" : "TIP";
  const bannerBlock = readAlertBlock(
    lines,
    bannerKind === "IMPORTANT" ? importantAt : tipAt,
  );
  const bannerTitle = bannerBlock[1] ?? "";
  const banner = parseBannerTitle(bannerTitle, bannerKind);
  if (!banner.ok)
    msgs.push(
      `status banner title does not match the rollup banner grammar: ${bannerTitle}`,
    );
  if (
    bannerKind === "TIP" &&
    bannerBlock.some((line) => AUTHOR_MENTION_RE.test(line))
  )
    msgs.push(
      "a `> [!TIP]` banner must not mention an author; only a banner that needs the author names them",
    );
  for (const line of bannerBlock.slice(2)) {
    const m = NUMBERED_ALERT_ITEM_RE.exec(line);
    if (m !== null) alertItems.push({ num: Number(m[1]), text: m[2] ?? "" });
  }
  if (banner.ok && banner.needs !== BigInt(alertItems.length))
    msgs.push(
      `status banner says ${banner.needs} needs you, but it lists ${alertItems.length} decisions`,
    );
  if (!BANNER_META_RE.test(bannerBlock[bannerBlock.length - 1] ?? ""))
    msgs.push(
      "status banner must end with a `> <sub>Head `{SHA}`` line (Validation optional)",
    );

  // Tier 2a: Addressed findings table.
  let addressedSources: string[] = [];
  if (addressedAt >= 0) {
    const res = checkAddressedSection(lines, addressedAt);
    addressedSources = res.sources;
    msgs.push(...res.msgs);
  }

  // Tier 2b: Sources & coverage drawer + 7-column balanced table.
  let rows: RollupRow[] = [];
  if (sources === undefined) {
    msgs.push("no `Sources &amp; coverage` drawer");
    if (tableAt < 0) msgs.push("no source table");
    else {
      const parsed = parseRollupTable(lines, tableAt);
      rows = parsed.rows;
      msgs.push(...parsed.msgs);
    }
  } else {
    if (sources.open)
      msgs.push(
        "`Sources &amp; coverage` drawer must be collapsed (`<details>`)",
      );
    const slice = lines.slice(sources.start, sources.end + 1);
    if (!slice.includes("<dl><dd>") || !slice.includes("</dd></dl>"))
      msgs.push(
        "`Sources &amp; coverage` drawer must wrap its body in `<dl><dd>`",
      );
    if (tableAt < 0) msgs.push("no source table");
    else if (tableAt < sources.start || tableAt > sources.end)
      msgs.push("source table renders outside `Sources &amp; coverage` drawer");
    else {
      const parsed = parseRollupTable(lines, tableAt);
      rows = parsed.rows;
      msgs.push(...parsed.msgs);
    }
  }

  // Tier 2c: Source details drawer (optional).
  if (sectionDrawer !== undefined) {
    if (sectionDrawer.open)
      msgs.push("Source details drawer must be collapsed (`<details>`)");
    const slice = lines.slice(sectionDrawer.start, sectionDrawer.end + 1);
    if (!slice.includes("<dl><dd>") || !slice.includes("</dd></dl>"))
      msgs.push("Source details drawer must wrap its body in `<dl><dd>`");
    msgs.push(...checkSectionAnchors(slice));
  }

  // Tier 3: Quiet Run info drawer (`---`, `<h6><details>...`).
  if (baseSyncAt < 0 || baseSyncEndAt < baseSyncAt)
    msgs.push(
      `no base sync block: every rollup that is not blocked carries ${BASE_SYNC_ANCHOR}`,
    );
  if (runInfo === undefined) {
    msgs.push("no `Run info` drawer");
  } else {
    if (runInfo.open)
      msgs.push("`Run info` drawer must be collapsed (`<details>`)");
    if (h6OpenAt < 0 || h6CloseAt < 0)
      msgs.push("`Run info` drawer must be wrapped in `<h6>` ... `</h6>`");
    if (h6OpenAt >= 0) {
      let prevNonBlank = h6OpenAt - 1;
      while (prevNonBlank >= 0 && (lines[prevNonBlank] ?? "").trim() === "")
        prevNonBlank -= 1;
      if (lines[prevNonBlank] !== "---")
        msgs.push("`Run info` drawer must be preceded by `---`");
    }
    const runSlice = lines.slice(runInfo.start, runInfo.end + 1);
    if (!runSlice.includes("<dl><dd>") || !runSlice.includes("</dd></dl>"))
      msgs.push("`Run info` drawer must wrap its body in `<dl><dd>`");
    if (
      baseSyncAt >= 0 &&
      (baseSyncAt < runInfo.start || baseSyncEndAt > runInfo.end)
    )
      msgs.push("base sync renders outside Run info; only a blocked sync may");
    if (
      runId !== undefined &&
      !runSlice.includes(`- **Execution:** \`${runId}\``)
    )
      msgs.push(
        `Run info is missing \`- **Execution:** \\\`${runId}\\\`\` matching the execution key`,
      );
    if (linkAt >= 0 && (linkAt < runInfo.start || linkAt > runInfo.end))
      msgs.push("earlier-pass link renders outside Run info");
  }

  // Cross-check Addressed findings presence and verdict counts against the table.
  let wantFixed = 0n;
  let wantAccepted = 0n;
  let wantDismissed = 0n;
  let wantNeeds = 0n;
  let totalAddressed = 0n;
  let push = false;
  for (const row of rows) {
    totalAddressed = wrap(
      totalAddressed + countAt(row, 1) + countAt(row, 2) + countAt(row, 3),
    );
    if (LANDED_STATUSES.has(row.status)) {
      wantFixed = wrap(wantFixed + countAt(row, 1));
      wantAccepted = wrap(wantAccepted + countAt(row, 2));
      wantDismissed = wrap(wantDismissed + countAt(row, 3));
    }
    wantNeeds = wrap(wantNeeds + countAt(row, 4));
    if (STALLED_STATUSES.has(row.status)) wantNeeds = wrap(wantNeeds + 1n);
    if (PUSH_STATUSES.has(row.status)) push = true;
  }
  if (push) wantNeeds = wrap(wantNeeds + 1n);

  if (tableAt >= 0) {
    if (totalAddressed > 0n && addressedAt < 0)
      msgs.push(
        "Addressed findings table is required when findings were fixed, accepted, or dismissed",
      );
    if (totalAddressed === 0n && addressedAt >= 0)
      msgs.push(
        "Addressed findings table renders although no findings were addressed",
      );
  }

  if (banner.ok && tableAt >= 0) {
    if (banner.fixed !== wantFixed)
      msgs.push(
        `status banner says ${banner.fixed} fixed, but the table's landed Fixed cells sum to ${wantFixed}`,
      );
    if (banner.needs !== wantNeeds)
      msgs.push(
        `status banner says ${banner.needs} needs you, but the table implies ${wantNeeds}`,
      );
    if (banner.accepted !== wantAccepted)
      msgs.push(
        `status banner says ${banner.accepted} accepted, but the table's landed Accepted cells sum to ${wantAccepted}`,
      );
    if (banner.dismissed !== wantDismissed)
      msgs.push(
        `status banner says ${banner.dismissed} dismissed, but the table's landed Dismissed cells sum to ${wantDismissed}`,
      );
  }

  // Pending Review privacy invariant: all-dash row, exact pinned item in `> [!IMPORTANT]`, absent from Addressed findings.
  for (const row of rows) {
    if (row.status !== "Pending Review") continue;
    if (counted(row))
      msgs.push(
        "a `Pending Review` row renders `" +
          EM +
          "` in every count cell; row " +
          JSON.stringify(row.source) +
          " has counts",
      );
    const wantItem = pendingItemText(row.source);
    const matchingItems = alertItems.filter((item) =>
      item.text.startsWith("**" + row.source),
    );
    if (matchingItems.length === 0)
      msgs.push(
        "pending review is missing the pinned unresolved-decision item",
      );
    else if (matchingItems.length > 1)
      msgs.push("pending review repeats the pinned unresolved-decision item");
    for (const item of matchingItems) {
      if (item.text !== wantItem)
        msgs.push("pending review item is not the pinned text: " + item.text);
    }
    if (addressedSources.includes(row.source))
      msgs.push(
        `pending review source ${JSON.stringify(row.source)} must not appear in Addressed findings`,
      );
  }
  return msgs;
}

/**
 * The triage-rollup-shape rule: checks every rendered rollup example in the template and, when present, its sibling
 * examples reference. A fence holding a `{PLACEHOLDER}` is the layout skeleton, not an example. A read error on the
 * template, or a non-missing read error on the sibling reference, is thrown unchanged.
 */
export function rollupShapeFailures(
  repoRoot: string,
  tree?: SkillsTreeModel,
): Failure[] {
  const read = (rel: string) =>
    tree ? tree.read(rel) : readRepoFile(repoRoot, rel);
  const sources: Array<{ rel: string; text: string }> = [
    { rel: TEMPLATE_PATH, text: read(TEMPLATE_PATH) },
  ];
  try {
    sources.push({
      rel: EXAMPLES_PATH,
      text: read(EXAMPLES_PATH),
    });
  } catch (error) {
    if (!isFileErrorOfKind(error, "missing")) throw error;
  }
  const failures: Failure[] = [];
  let n = 0;
  for (const { rel, text } of sources) {
    for (const match of text.matchAll(ROLLUP_FENCE_RE)) {
      const body = match[1] ?? "";
      if (PLACEHOLDER_RE.test(body)) continue;
      n += 1;
      for (const msg of checkRollupBody(body))
        failures.push({
          rule: ROLLUP_SHAPE_RULE,
          path: rel,
          message: `example ${n}: ${msg}`,
        });
    }
  }
  if (n < MIN_ROLLUP_EXAMPLES)
    failures.push({
      rule: ROLLUP_SHAPE_RULE,
      path: TEMPLATE_PATH,
      message: `found ${n} rendered rollup examples, want at least ${MIN_ROLLUP_EXAMPLES}`,
    });
  return failures;
}
