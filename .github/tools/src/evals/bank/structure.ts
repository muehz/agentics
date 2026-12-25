import { FenceState } from "../fence/state.ts";
import { trimSpace } from "../encoding/text.ts";

function fastTrimSpace(text: string): string {
  const len = text.length;
  if (len === 0) return "";
  const first = text.charCodeAt(0);
  const last = text.charCodeAt(len - 1);
  if (first > 0x20 && first < 0x80 && last > 0x20 && last < 0x80) return text;
  return trimSpace(text);
}

/**
 * How a reader strips carriage returns before splitting a bank into lines:
 * `keep` leaves them, `crlf` removes one before each line feed, and
 * `all-trailing` removes every trailing one from every line, the last included.
 */
export type CarriageReturns = "keep" | "crlf" | "all-trailing";

/**
 * One bank line, classified without reader policy. `raw` is the line after the
 * carriage-return mode; a fenced line is always `text`.
 */
export type BankLine =
  | { kind: "section"; index: number; raw: string; name: string }
  | { kind: "sub"; index: number; raw: string; title: string; bare: boolean }
  | {
      kind: "label";
      index: number;
      raw: string;
      trimmed: string;
      label: "Assertions" | "Artifacts" | "Workspace";
    }
  | {
      kind: "text";
      index: number;
      raw: string;
      trimmed: string;
      fenced: boolean;
      fenceOpened: boolean;
      fenceClosed: boolean;
    };

/**
 * Splits a bank on line feeds and classifies each line as a `## ` section, a
 * `###` sub-scenario heading, an `Assertions:` or `Artifacts:` label, or text.
 * It selects no section, ends no list and throws nothing; readers decide that.
 */
export function scanBank(
  text: string,
  options: { carriageReturns: CarriageReturns },
): BankLine[] {
  const mode = options.carriageReturns;
  const source =
    mode === "crlf" && text.includes("\r\n")
      ? text.replaceAll("\r\n", "\n")
      : text;
  const lines = source.split("\n");
  const fence = new FenceState();
  const out: BankLine[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const raw =
      mode === "all-trailing" && line.endsWith("\r")
        ? line.replace(/\r+$/, "")
        : line;
    const wasOpen = fence.open();
    const fenced = fence.step(raw);
    const isOpen = fence.open();
    const trimmed = fastTrimSpace(raw);
    if (!fenced) {
      if (raw.startsWith("## ")) {
        out.push({ kind: "section", index, raw, name: raw.slice(3) });
        continue;
      }
      if (raw === "###" || raw.startsWith("### ")) {
        const title = fastTrimSpace(raw.slice(3));
        out.push({ kind: "sub", index, raw, title, bare: raw === "###" });
        continue;
      }
      if (
        trimmed === "Assertions:" ||
        trimmed === "Artifacts:" ||
        trimmed === "Workspace:"
      ) {
        const label =
          trimmed === "Assertions:"
            ? "Assertions"
            : trimmed === "Artifacts:"
              ? "Artifacts"
              : "Workspace";
        out.push({ kind: "label", index, raw, trimmed, label });
        continue;
      }
    }
    out.push({
      kind: "text",
      index,
      raw,
      trimmed,
      fenced,
      fenceOpened: !wasOpen && isOpen,
      fenceClosed: wasOpen && !isOpen,
    });
  }
  return out;
}

/** Severity tier for a bank assertion (`must` is default when unlabelled). */
export type AssertionTier = "must" | "should";

/** Result of parsing an optional leading `[must]` or `[should]` tier tag from assertion text. */
export type ParsedAssertionTier =
  | { ok: true; tier: AssertionTier; explicit: boolean; text: string }
  | { ok: false; error: string };

/**
 * Splits a trimmed `- **<id>:** <text>` item at its first `:**`, trimming both
 * sides; empty parts are kept. Anything else is null.
 */
export function parseAssertionItem(
  trimmed: string,
): { id: string; text: string } | null {
  if (!trimmed.startsWith("- **")) return null;
  const tail = trimmed.slice(4);
  const split = tail.indexOf(":**");
  if (split < 0) return null;
  return {
    id: trimSpace(tail.slice(0, split)),
    text: trimSpace(tail.slice(split + 3)),
  };
}

const malformedTierAliases = new Set([
  "must",
  "should",
  "may",
  "shall",
  "must-not",
  "should-not",
  "required",
  "optional",
  "recommended",
  "critical",
  "high",
  "medium",
  "low",
  "blocker",
  "major",
  "minor",
  "nice-to-have",
  "p0",
  "p1",
  "p2",
  "p3",
]);

function looksLikeTierTag(rawTag: string): boolean {
  const normalized = trimSpace(rawTag).toLowerCase();
  return (
    malformedTierAliases.has(normalized) ||
    /^(?:tier|severity)\s*:/.test(normalized)
  );
}

/**
 * Parses an optional leading `[must]` or `[should]` severity tier tag from an
 * assertion's text and strips the tag when present. Unlabelled assertions
 * default to `tier: "must"` with `explicit: false`. Leading Markdown links
 * (inline `[label](url)` and reference-style `[label][ref]`, `[label][]`,
 * `[label]`) and other non-tier bracket syntax are preserved as untagged text;
 * malformed tier-like tags (wrong case, padding, missing whitespace, unclosed
 * `[must`/`[should`, or unsupported severity aliases) are rejected.
 */
export function parseAssertionTier(rawText: string): ParsedAssertionTier {
  const text = trimSpace(rawText);
  if (!text.startsWith("[") || /^\[[^\]]*\](?:\(|\[)/.test(text)) {
    return { ok: true, tier: "must", explicit: false, text };
  }
  const close = text.indexOf("]");
  if (close === -1) {
    if (/^\[\s*(?:must|should)\b/i.test(text)) {
      return {
        ok: false,
        error:
          'malformed assertion tier tag: unclosed "[" (expected [must] or [should])',
      };
    }
    return { ok: true, tier: "must", explicit: false, text };
  }
  const rawTag = text.slice(1, close);
  const rest = text.slice(close + 1);
  if (rawTag === "must" || rawTag === "should") {
    if (rest !== "" && !/^\s/.test(rest)) {
      return {
        ok: false,
        error: `malformed assertion tier tag "[${rawTag}]": must be followed by whitespace and assertion text`,
      };
    }
    return {
      ok: true,
      tier: rawTag,
      explicit: true,
      text: trimSpace(rest),
    };
  }
  if ((rest === "" || /^\s/.test(rest)) && looksLikeTierTag(rawTag)) {
    return {
      ok: false,
      error: `malformed assertion tier tag "[${rawTag}]": expected [must] or [should]`,
    };
  }
  return { ok: true, tier: "must", explicit: false, text };
}

function sliceLineRange(
  rawLines: readonly string[],
  start: number,
  end: number,
): string {
  if (start >= end) return "";
  const joined = rawLines.slice(start, end).join("\n");
  return end < rawLines.length ? `${joined}\n` : joined;
}

/**
 * Slices a scenario bank to its preamble (everything before the first unfenced
 * `## ` heading) plus the selected `## <scenario>` section(s), preserving exact
 * line endings and every line inside the preamble and selected section(s)
 * (including `###` sub-scenarios, `Assertions:`, `Artifacts:`, and fenced
 * blocks). Returns null when `scenario` is blank or no matching unfenced
 * `## <scenario>` heading exists.
 */
export function sliceBankScenario(
  text: string,
  scenario: string,
): string | null {
  const target = trimSpace(scenario);
  if (target === "") return null;
  const scanned = scanBank(text, { carriageReturns: "all-trailing" });
  const sections: { index: number; name: string }[] = [];
  for (const line of scanned) {
    if (line.kind === "section")
      sections.push({ index: line.index, name: trimSpace(line.name) });
  }
  if (!sections.some((s) => s.name === target)) return null;

  const rawLines = text.split("\n");
  const parts: string[] = [sliceLineRange(rawLines, 0, sections[0]!.index)];
  for (let i = 0; i < sections.length; i++) {
    if (sections[i]!.name !== target) continue;
    const end =
      i + 1 < sections.length ? sections[i + 1]!.index : rawLines.length;
    parts.push(sliceLineRange(rawLines, sections[i]!.index, end));
  }
  return parts.join("");
}

/** One `###` sub-scenario heading within a scenario section, with its original 1-based index. */
interface SubScenarioSpec {
  /** Original 1-based index of this `###` sub-scenario within the heading (`1..N`). */
  index: number;
  /** Trimmed heading title, or `"(untitled)"` for a bare `###` (matching `bankSubScenarios`). */
  title: string;
}

/** One sliced sub-scenario chunk of a large `## <scenario>` heading. */
export interface BankSubScenarioChunk {
  /** 1-based chunk number (`1..chunkCount`). */
  chunkIndex: number;
  /** Total number of chunks produced for this heading. */
  chunkCount: number;
  /** Original 1-based `###` sub-scenarios included in this chunk. */
  subScenarios: SubScenarioSpec[];
  /** True only on chunk 1 when the heading has non-blank lead text before its first `###`. */
  includesLeadSlot: boolean;
  /** Sliced bank Markdown: preamble + `## <scenario>` + lead text + this chunk's `###` blocks. */
  bankText: string;
}

/**
 * Splits a large `## <scenario>` heading into contiguous chunks of at most
 * `chunkSize` unfenced `###` sub-scenarios while preserving exact line endings,
 * the bank preamble (before the first `## `), and any category lead text
 * (between `## <scenario>` and the first `###`).
 *
 * Returns `null` (leaving single-shot execution unchanged) when:
 * - `chunkSize` is `<= 0` or not a safe integer,
 * - `scenario` is blank or does not match exactly one unfenced `## <scenario>` heading,
 * - the heading declares an unfenced `Artifacts:` label, or
 * - the heading has `<= chunkSize` unfenced `###` sub-scenarios (including zero).
 *
 * When category lead text itself declares an unfenced `Assertions:` block,
 * chunk 1 keeps the full lead (including lead assertions and the `s0` slot),
 * while chunks 2..N keep only the shared lead prose before `Assertions:` so
 * lead assertions are never duplicated across chunks.
 */
/**
 * Splits a pre-scanned `## <scenario>` heading into contiguous chunks of at
 * most `chunkSize` unfenced `###` sub-scenarios, avoiding a redundant `scanBank`.
 */
export function sliceBankSubScenariosFromScan(
  rawLines: readonly string[],
  scanned: readonly BankLine[],
  scenario: string,
  chunkSize: number,
): BankSubScenarioChunk[] | null {
  if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) return null;
  const target = trimSpace(scenario);
  if (target === "") return null;

  const sections: { index: number; name: string }[] = [];
  for (const line of scanned) {
    if (line.kind === "section")
      sections.push({ index: line.index, name: trimSpace(line.name) });
  }
  const matchIndices: number[] = [];
  for (let i = 0; i < sections.length; i++) {
    if (sections[i]!.name === target) matchIndices.push(i);
  }
  if (matchIndices.length !== 1) return null;

  const matchIdx = matchIndices[0]!;
  const sectionStart = sections[matchIdx]!.index;
  const sectionEnd =
    matchIdx + 1 < sections.length
      ? sections[matchIdx + 1]!.index
      : rawLines.length;

  const subs: { lineIndex: number; index: number; title: string }[] = [];
  for (let i = sectionStart + 1; i < sectionEnd; i++) {
    const line = scanned[i]!;
    if (
      line.kind === "label" &&
      (line.label === "Artifacts" || line.label === "Workspace")
    )
      return null;
    if (line.kind === "sub") {
      subs.push({
        lineIndex: line.index,
        index: subs.length + 1,
        title: line.title || "(untitled)",
      });
    }
  }
  if (subs.length <= chunkSize) return null;

  const firstSubLine = subs[0]!.lineIndex;
  let hasLeadText = false;
  let leadAssertionsLine = -1;
  for (let i = sectionStart + 1; i < firstSubLine; i++) {
    const line = scanned[i]!;
    if (line.kind === "label") {
      hasLeadText = true;
      if (line.label === "Assertions" && leadAssertionsLine === -1) {
        leadAssertionsLine = line.index;
      }
    } else if (line.kind === "text" && line.trimmed !== "") {
      hasLeadText = true;
    }
  }

  const preamble = sliceLineRange(rawLines, 0, sections[0]!.index);
  const fullLead = sliceLineRange(rawLines, sectionStart, firstSubLine);
  const sharedLead =
    leadAssertionsLine === -1
      ? fullLead
      : sliceLineRange(rawLines, sectionStart, leadAssertionsLine);

  const chunkCount = Math.ceil(subs.length / chunkSize);
  const chunks: BankSubScenarioChunk[] = [];
  for (let c = 0; c < chunkCount; c++) {
    const start = c * chunkSize;
    const end = Math.min(start + chunkSize, subs.length);
    const slice = subs.slice(start, end);
    const blockStart = slice[0]!.lineIndex;
    const blockEnd = end < subs.length ? subs[end]!.lineIndex : sectionEnd;
    const chunkIndex = c + 1;
    const headerAndLead = chunkIndex === 1 ? fullLead : sharedLead;
    chunks.push({
      chunkIndex,
      chunkCount,
      subScenarios: slice.map(({ index, title }) => ({ index, title })),
      includesLeadSlot: hasLeadText && chunkIndex === 1,
      bankText:
        preamble +
        headerAndLead +
        sliceLineRange(rawLines, blockStart, blockEnd),
    });
  }
  return chunks;
}

export function sliceBankSubScenarios(
  text: string,
  scenario: string,
  chunkSize: number,
): BankSubScenarioChunk[] | null {
  if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) return null;
  const target = trimSpace(scenario);
  if (target === "") return null;
  const scanned = scanBank(text, { carriageReturns: "all-trailing" });
  return sliceBankSubScenariosFromScan(
    text.split("\n"),
    scanned,
    target,
    chunkSize,
  );
}
