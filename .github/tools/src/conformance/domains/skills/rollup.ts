import type { Failure } from "../../check.ts";
import { isFileErrorOfKind, readRepoFile } from "./files.ts";

// The rendered shape of a triage rollup (Modular Drawers, Pure GFM): an execution key line as the second line and no
// other, `## Triage summary` + `**Verdict:** ...` metadata strip matching the balanced 7-column `Sources & coverage`
// table, an open `> [!IMPORTANT]` alert carrying the sole author mention iff needs > 0 (or `> [!CAUTION]` inside
// `base-sync` anchors when blocked), `Addressed findings` open when <= 10 rows and collapsed above 10, `Sources &
// coverage` collapsed, optional `Check run details` / `Source details` preserving section anchors, quiet `<h6>`
// `Run info` drawer holding `base-sync` and matching Execution ID, at most one earlier-pass link, no drafts, no emoji,
// and the shared posting-envelope footer on the last line.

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
const SUMMARY_HEADING = "## Triage summary";
const VERDICT_PREFIX = "**Verdict:** ";
const IMPORTANT_OPEN = "> [!IMPORTANT]";
const CAUTION_OPEN = "> [!CAUTION]";
const BASE_SYNC_ANCHOR = "<!-- agentics:triage:section:base-sync -->";
const BASE_SYNC_END = "<!-- agentics:triage:section-end:base-sync -->";
const SECTION_OPEN_PREFIX = "<!-- agentics:triage:section:";
const SECTION_END_PREFIX = "<!-- agentics:triage:section-end:";
const NOTHING_NEEDS_YOU = "Nothing needs you";
const BLOCKED_VERDICT = `Blocked on base sync ${MIDDLE_DOT} **1 needs you**`;
const MIN_ROLLUP_EXAMPLES = 3;
const ADDRESSED_OPEN_MAX_ROWS = 10;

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
const NEEDS_PART_RE = /^\*\*([1-9][0-9]*) needs you\*\*$/u;
const ACCEPTED_PART_RE = /^([1-9][0-9]*) accepted$/u;
const DISMISSED_PART_RE = /^([1-9][0-9]*) dismissed$/u;
const HEAD_SEGMENT_RE = /^\*\*Head:\*\* `[0-9a-f]{7,40}`$/u;
const VALIDATION_SEGMENT_RE = /^\*\*Validation:\*\* .+$/u;
const RUN_DATE_SEGMENT_RE = /^\*\*Run:\*\* [0-9]{4}-[0-9]{2}-[0-9]{2}$/u;
const IMPORTANT_TITLE_RE = /^> \*\*Needs your decision \(@[^\s)]+\)\*\*$/u;
const CAUTION_TITLE_RE = /^> \*\*Base sync blocked \(@[^\s)]+\)\*\*$/u;
const NUMBERED_ALERT_ITEM_RE = /^> ([1-9][0-9]*)\. (.+)$/u;
const EARLIER_PASS_LINE_RE =
  /^(?:- \*\*Earlier triage pass:\*\*|Earlier triage pass:) /u;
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

/** The parsed metadata strip: disposition counts, whether it parsed, and whether it is the blocked-sync variant. */
type Verdict = {
  fixed: bigint;
  needs: bigint;
  accepted: bigint;
  dismissed: bigint;
  ok: boolean;
  blocked: boolean;
};

/** Parses `**Verdict:** ... [| **Head:** `sha`] [| **Validation:** ...]` or the blocked `| **Run:** YYYY-MM-DD` form. */
function parseVerdictStrip(line: string): Verdict {
  const bad: Verdict = {
    fixed: 0n,
    needs: 0n,
    accepted: 0n,
    dismissed: 0n,
    ok: false,
    blocked: false,
  };
  if (!line.startsWith(VERDICT_PREFIX)) return bad;
  const segments = line.split(" | ");
  const verdictText = (segments[0] ?? "").slice(VERDICT_PREFIX.length);
  const rest = segments.slice(1);

  if (verdictText === BLOCKED_VERDICT) {
    if (rest.length === 1 && RUN_DATE_SEGMENT_RE.test(rest[0] ?? ""))
      return {
        fixed: 0n,
        needs: 1n,
        accepted: 0n,
        dismissed: 0n,
        ok: true,
        blocked: true,
      };
    return { ...bad, blocked: true };
  }

  let seenHead = false;
  let seenValidation = false;
  for (const seg of rest) {
    if (HEAD_SEGMENT_RE.test(seg) && !seenHead && !seenValidation) {
      seenHead = true;
      continue;
    }
    if (VALIDATION_SEGMENT_RE.test(seg) && !seenValidation) {
      seenValidation = true;
      continue;
    }
    return bad;
  }

  const parts = verdictText.split(" " + MIDDLE_DOT + " ");
  if (parts.length === 0 || parts.length > 4) return bad;

  let fixed = 0n;
  let needs = 0n;
  let accepted = 0n;
  let dismissed = 0n;

  let idx = 0;
  let quiet = false;
  if (parts[0] === NOTHING_NEEDS_YOU) {
    quiet = true;
    idx = 1;
  }

  // Remaining parts must appear strictly in order: fixed (0), needs (1), accepted (2), dismissed (3).
  let minStage = quiet ? 2 : 0;
  for (; idx < parts.length; idx += 1) {
    const part = parts[idx] ?? "";
    const fixedMatch = FIXED_PART_RE.exec(part);
    if (fixedMatch !== null && minStage <= 0) {
      fixed = atoi(fixedMatch[1] ?? "");
      minStage = 1;
      continue;
    }
    const needsMatch = NEEDS_PART_RE.exec(part);
    if (needsMatch !== null && minStage <= 1) {
      needs = atoi(needsMatch[1] ?? "");
      minStage = 2;
      continue;
    }
    const acceptedMatch = ACCEPTED_PART_RE.exec(part);
    if (acceptedMatch !== null && minStage <= 2) {
      accepted = atoi(acceptedMatch[1] ?? "");
      minStage = 3;
      continue;
    }
    const dismissedMatch = DISMISSED_PART_RE.exec(part);
    if (dismissedMatch !== null && minStage <= 3) {
      dismissed = atoi(dismissedMatch[1] ?? "");
      minStage = 4;
      continue;
    }
    return bad;
  }

  // Non-quiet verdicts must carry at least fixed or needs (when both are 0, `Nothing needs you` opens the verdict).
  if (!quiet && fixed === 0n && needs === 0n) return bad;

  return { fixed, needs, accepted, dismissed, ok: true, blocked: false };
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

/** Parses the 4-column Addressed findings table inside its drawer and validates the `open` threshold (<= 10 rows). */
function checkAddressedDrawer(
  lines: readonly string[],
  drawer: { start: number; end: number; open: boolean },
): { sources: string[]; rowCount: number; msgs: string[] } {
  const msgs: string[] = [];
  const slice = lines.slice(drawer.start, drawer.end + 1);
  if (!slice.includes("<dl><dd>") || !slice.includes("</dd></dl>"))
    msgs.push("Addressed findings drawer must wrap its body in `<dl><dd>`");
  const tableRel = indexWhere(slice, (line) => line.startsWith("| Finding |"));
  if (tableRel < 0) {
    msgs.push("Addressed findings drawer has no `| Finding |` table");
    return { sources: [], rowCount: 0, msgs };
  }
  const got = splitRow(slice[tableRel] ?? "");
  if (got.join("|") !== ADDRESSED_COLUMNS.join("|")) {
    msgs.push(
      `Addressed findings columns are ${listText(got)}, want ${listText(ADDRESSED_COLUMNS)}`,
    );
    return { sources: [], rowCount: 0, msgs };
  }
  if (
    tableRel + 1 >= slice.length ||
    !SEPARATOR_4_RE.test(slice[tableRel + 1] ?? "")
  ) {
    msgs.push("Addressed findings table has no separator row under its header");
    return { sources: [], rowCount: 0, msgs };
  }
  const sources: string[] = [];
  let rowCount = 0;
  for (const line of slice.slice(tableRel + 2)) {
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
  else if (rowCount <= ADDRESSED_OPEN_MAX_ROWS && !drawer.open)
    msgs.push(
      `Addressed findings with <= ${ADDRESSED_OPEN_MAX_ROWS} rows must open with \`<details open>\``,
    );
  else if (rowCount > ADDRESSED_OPEN_MAX_ROWS && drawer.open)
    msgs.push(
      `Addressed findings with > ${ADDRESSED_OPEN_MAX_ROWS} rows must be collapsed (\`<details>\`)`,
    );
  return { sources, rowCount, msgs };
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
  if (headingAt < 0) msgs.push("no `## Triage summary` heading");

  const verdictAt = indexWhere(lines, (line) =>
    line.startsWith(VERDICT_PREFIX),
  );
  if (verdictAt < 0) {
    msgs.push("no `**Verdict:**` metadata line");
    return msgs;
  }
  const verdictLine = lines[verdictAt] ?? "";
  const verdict = parseVerdictStrip(verdictLine);
  if (!verdict.ok)
    msgs.push(
      `verdict strip does not match the rollup verdict grammar: ${verdictLine}`,
    );
  if (/(?:^|\s)@[A-Za-z0-9_-]+/u.test(verdictLine))
    msgs.push(
      "the verdict strip must not mention an author; put the sole mention in the open alert",
    );

  const importantAt = indexOf(lines, IMPORTANT_OPEN);
  const cautionAt = indexOf(lines, CAUTION_OPEN);
  const addressed = findDrawer(lines, ADDRESSED_SUMMARY_RE);
  const sources = findDrawer(lines, SOURCES_SUMMARY_RE);
  const sectionDrawer = findDrawer(lines, SECTION_DRAWER_SUMMARY_RE);
  const runInfo = findDrawer(lines, RUN_INFO_SUMMARY_RE);
  const tableAt = indexWhere(lines, (line) => line.startsWith("| Source |"));
  const baseSyncAt = indexOf(lines, BASE_SYNC_ANCHOR);
  const baseSyncEndAt = indexOf(lines, BASE_SYNC_END);

  // Blocked base sync branch: open `> [!CAUTION]` inside `base-sync` anchors, no table, no drawers, no `> [!IMPORTANT]`.
  if (cautionAt >= 0 || verdict.blocked) {
    if (verdict.ok && !verdict.blocked)
      msgs.push(
        "a blocked base sync's verdict must be `" +
          BLOCKED_VERDICT +
          " | **Run:** YYYY-MM-DD`",
      );
    if (importantAt >= 0)
      msgs.push("a blocked base sync renders no `> [!IMPORTANT]` alert");
    if (tableAt >= 0) msgs.push("a blocked rollup renders no table");
    if (
      addressed !== undefined ||
      sources !== undefined ||
      sectionDrawer !== undefined ||
      runInfo !== undefined
    )
      msgs.push("a blocked base sync renders no drawers");
    if (baseSyncAt < 0 || baseSyncEndAt < baseSyncAt)
      msgs.push(
        `no base sync block: a blocked rollup wraps its caution alert in ${BASE_SYNC_ANCHOR}`,
      );
    else if (cautionAt < baseSyncAt || cautionAt > baseSyncEndAt)
      msgs.push(
        "a blocked base sync must place its `> [!CAUTION]` alert inside the base-sync anchors",
      );
    if (cautionAt >= 0) {
      const caution = readAlertBlock(lines, cautionAt);
      if (!CAUTION_TITLE_RE.test(caution[1] ?? ""))
        msgs.push(
          "blocked base sync caution alert must lead with `> **Base sync blocked (@{PR_AUTHOR})**`",
        );
    }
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

  // Fixed non-blocked layout order: heading, verdict, unresolved decisions, Addressed findings, Sources & coverage,
  // Source details, Run info.
  const order: ReadonlyArray<{ name: string; at: number }> = [
    { name: "heading", at: headingAt },
    { name: "verdict", at: verdictAt },
    { name: "unresolved decisions", at: importantAt },
    { name: "Addressed findings", at: addressed?.start ?? -1 },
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
        `${block.name} appears before ${lastName}; the layout order is heading, verdict, unresolved decisions, Addressed findings, Sources & coverage, Source details, Run info`,
      );
    last = block.at;
    lastName = block.name;
  }

  // Tier 1: `> [!IMPORTANT]` unresolved decisions alert.
  const alertItems: Array<{ num: number; text: string }> = [];
  if (verdict.ok && verdict.needs === 0n && importantAt >= 0)
    msgs.push(
      "unresolved decisions alert renders although nothing needs the author",
    );
  if (verdict.ok && verdict.needs > 0n && importantAt < 0)
    msgs.push(
      "missing `> [!IMPORTANT]` unresolved decisions alert when findings need the author",
    );
  if (importantAt >= 0) {
    const alertBlock = readAlertBlock(lines, importantAt);
    if (!IMPORTANT_TITLE_RE.test(alertBlock[1] ?? ""))
      msgs.push(
        "unresolved decisions alert must lead with `> **Needs your decision (@{PR_AUTHOR})**`",
      );
    for (const line of alertBlock.slice(2)) {
      const m = NUMBERED_ALERT_ITEM_RE.exec(line);
      if (m !== null) alertItems.push({ num: Number(m[1]), text: m[2] ?? "" });
    }
    if (verdict.ok && verdict.needs !== BigInt(alertItems.length))
      msgs.push(
        `verdict says ${verdict.needs} needs you, but the unresolved decisions alert has ${alertItems.length} items`,
      );
  }

  // Tier 2a: Addressed findings drawer.
  let addressedSources: string[] = [];
  if (addressed !== undefined) {
    const res = checkAddressedDrawer(lines, addressed);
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
    if (totalAddressed > 0n && addressed === undefined)
      msgs.push(
        "Addressed findings drawer is required when findings were fixed, accepted, or dismissed",
      );
    if (totalAddressed === 0n && addressed !== undefined)
      msgs.push(
        "Addressed findings drawer renders although no findings were addressed",
      );
  }

  if (verdict.ok && tableAt >= 0) {
    if (verdict.fixed !== wantFixed)
      msgs.push(
        `verdict says ${verdict.fixed} fixed, but the table's landed Fixed cells sum to ${wantFixed}`,
      );
    if (verdict.needs !== wantNeeds)
      msgs.push(
        `verdict says ${verdict.needs} needs you, but the table implies ${wantNeeds}`,
      );
    if (verdict.accepted !== wantAccepted)
      msgs.push(
        `verdict says ${verdict.accepted} accepted, but the table's landed Accepted cells sum to ${wantAccepted}`,
      );
    if (verdict.dismissed !== wantDismissed)
      msgs.push(
        `verdict says ${verdict.dismissed} dismissed, but the table's landed Dismissed cells sum to ${wantDismissed}`,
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
export function rollupShapeFailures(repoRoot: string): Failure[] {
  const sources: Array<{ rel: string; text: string }> = [
    { rel: TEMPLATE_PATH, text: readRepoFile(repoRoot, TEMPLATE_PATH) },
  ];
  try {
    sources.push({
      rel: EXAMPLES_PATH,
      text: readRepoFile(repoRoot, EXAMPLES_PATH),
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
