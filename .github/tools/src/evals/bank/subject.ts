import type { DispatchScript } from "../standin/script.ts";
import { trimLeftSpaces, trimSpace } from "../encoding/text.ts";
import { FenceState } from "../fence/state.ts";
import { parseAssertionItem, scanBank, type BankLine } from "./structure.ts";

function fastTrimSpace(text: string): string {
  const len = text.length;
  if (len === 0) return "";
  const first = text.charCodeAt(0);
  const last = text.charCodeAt(len - 1);
  if (first > 0x20 && first < 0x80 && last > 0x20 && last < 0x80) return text;
  return trimSpace(text);
}

/** One user turn extracted from a scenario or sub-scenario. */
interface ScenarioTurn {
  /** 1-based turn number within its case (`1..N`). */
  turnIndex: number;
  /** Fixture/context text introduced right before this turn's user prompt (e.g. inline `supply H-F4:`). */
  fixtureBefore: string;
  /** Exact user prompt text extracted from the turn's prompt block. */
  userPrompt: string;
  /** Fixture/context text supplied alongside/after this turn (e.g. `Fixture H-F1:`, `Trace B1:`). */
  fixtureAfter: string;
  /** Declared text served verbatim for this turn, in place of the three fields above. */
  text?: string;
}

/** One independent conversation/case within a `SubScenarioTurns` unit. */
interface ScenarioCase {
  /** 1-based case number within its unit (`1..M`). */
  caseIndex: number;
  /** Optional case/leg/part/session label heading, or `null` for an unlabeled/single-case unit. */
  label: string | null;
  /** Case-specific setup/context/fixture prose visible from Turn 1 onward. */
  sharedSetup: string;
  /** Ordered user turns within this independent case (`length === 0` if no fenced/labeled prompt exists). */
  turns: ScenarioTurn[];
  /** Declared files by the 0-based index of the message they arrive with. Absent when there are none. */
  files?: readonly ReadonlyMap<string, string>[];
  /** Results the dispatch stand-in serves this conversation. Absent when the case has no such tools. */
  dispatch?: DispatchScript;
}

/** One scenario unit (either a `###` sub-scenario or the category body when no `###` exists). */
interface SubScenarioTurns {
  /** `0` for category lead / no-`###` scenario; `1..N` for `###` sub-scenarios. */
  subIndex: number;
  /** Original `### <title>` heading line, or `null` for a lead / no-`###` unit. */
  heading: string | null;
  /** Unit-level shared setup/context/fixture prose visible to all cases from Turn 1 onward. */
  sharedSetup: string;
  /** Independent conversation cases within this unit (`length === 1` for a normal single-conversation unit). */
  cases: ScenarioCase[];
  /**
   * Ordered user turns for a single-case unit (`cases[0].turns`), or the
   * flattened turns across all independent cases when `cases.length > 1`.
   */
  turns: ScenarioTurn[];
}

/** Parsed, subject-blinded multi-turn structure for one `## <scenario>` heading. */
export interface ParsedScenarioTurns {
  scenario: string;
  /** Shared category lead prose before the first `###` (when the lead has no user turns of its own). */
  categoryLead: string;
  units: SubScenarioTurns[];
  /** Maximum number of sequential user turns across all cases of all units (`0`, `1`, or `>= 2`). */
  maxTurns: number;
}

const listMarkers = ["- ", "* ", "+ "];
const testPurpose = /^(?:\*\*|__)?tests\s+the\s+[^.!?]*\bboundary\b/i;
const scenarioRationale = /\bwhat\s+this\s+scenario\s+(?:pins|tests|checks)\b/i;

/** An author rationale directly below a heading can repeat its answer-bearing
 * subtitle. Keep the same neutral label in the bank and prompt roster. */
function subjectTitleMap(
  lines: readonly BankLine[],
  scenario: string,
): Map<string, string> {
  const titles = new Map<string, string>();
  let selected = false;
  let pending: string | undefined;
  for (const line of lines) {
    if (line.kind === "section") selected = trimSpace(line.name) === scenario;
    if (!selected) continue;
    if (line.kind === "text" && !line.fenced && !line.trimmed) continue;
    if (
      pending &&
      line.kind === "text" &&
      !line.fenced &&
      testPurpose.test(line.trimmed)
    ) {
      titles.set(pending, pending.split(": ", 1)[0]!);
    }
    pending = line.kind === "sub" ? line.title : undefined;
  }
  return titles;
}

// Multi-word grading section labels (matched case-insensitively after stripping
// optional heading/list/bold markers). Longest first so more specific prefixes match cleanly.
const gradingMultiWordLabels = [
  "scripted failure modes",
  "scripted failure mode",
  "scripted failures",
  "scripted failure",
  "evaluation criteria",
  "assertion inventory",
  "expected behaviour",
  "expected behavior",
  "correct behaviour",
  "correct behavior",
  "expected response",
  "expected outcome",
  "expected actions",
  "expected action",
  "expected output",
  "expected result",
  "reference answer",
  "the clause pressed",
  "the clause held",
  "the held clause",
  "grading criteria",
  "pass conditions",
  "pass condition",
  "failure modes",
  "failure mode",
  "judge anchors",
  "judge anchor",
  "pass criteria",
  "rubric anchor",
  "grading notes",
  "grading note",
  "grader notes",
  "grader note",
  "judge notes",
  "judge note",
  "rubric note",
  "scoring note",
  "held clause",
  "answer key",
  "disqualifying",
  "auto-fail",
];

// Prose-started grading directives that do not require a colon (e.g.
// `Correct handling selects ...`, `Correct behavior across the turns.`,
// `Correct behavior is to ...`, `The clause held is ...`).
const proseGradingStartPattern =
  /^(?:correct\s+handling\b|correct\s+behaviou?r(?:\s*,|\s+(?:for|at|in|on|across|is)\b|\s*\()|the\s+clause\s+(?:held|pressed)\b)/i;

// Single-word grading labels that must be followed immediately by `:`, by a
// parenthetical qualifier like `(turn 1):`, by a scoped qualifier like
// `for session 1:` / `at turn 1:`, or end-of-heading (`#### Expected`).
const gradingSingleWordLabels = [
  "assertions",
  "artifacts",
  "expected",
  "failures",
  "failure",
  "passing",
  "grading",
  "scoring",
  "grader",
  "rubric",
  "fails",
  "fail",
  "pass",
];

const assertionIdPattern = /^[A-Z][A-Z0-9]*-[A-Z0-9]+$/;

const qualifierLimit = 64;

function stripMarkdownWrappers(text: string): string {
  let s = trimSpace(text);
  for (;;) {
    if (s.startsWith("**") || s.startsWith("__")) {
      s = trimLeftSpaces(s.slice(2));
      continue;
    }
    if (
      (s.startsWith("*") && !s.startsWith("* ")) ||
      (s.startsWith("_") && !s.startsWith("_ "))
    ) {
      s = trimLeftSpaces(s.slice(1));
      continue;
    }
    break;
  }
  return s;
}

function stripTrailingWrappers(text: string): string {
  let s = trimSpace(text);
  while (
    s.endsWith("**") ||
    s.endsWith("__") ||
    s.endsWith("*") ||
    s.endsWith("_")
  ) {
    if (s.endsWith("**") || s.endsWith("__")) s = trimSpace(s.slice(0, -2));
    else s = trimSpace(s.slice(0, -1));
  }
  return s;
}

function validGradingQualifier(
  qualifier: string,
  allowFreeClause = false,
): boolean {
  const clean = stripTrailingWrappers(qualifier);
  if (clean === "") return true;
  if (Array.from(clean).length > qualifierLimit) return false;
  // Accept parenthetical qualifiers like `(turn 1)`, `(turn 2, after approval)`,
  // `(Leg A)`, or short turn tags like `turn 1` / `for turn 2`.
  if (clean.startsWith("(") && clean.endsWith(")")) return true;
  if (/^(?:for\s+)?turn\s+\d+(?:\s*[-–—]\s*\d+)?$/i.test(clean)) return true;
  // Accept scoped qualifiers such as `for session 1`, `for fixture A`,
  // `at turn 1`, `at the first turn`, `in each case`, `, turn 1`, `, #611`.
  if (
    /^(?:for\s+[^:]+|at\s+(?:the\s+)?(?:turn\s+\d+|(?:first|second|third|fourth|fifth|next|final)\s+turn|that\s+turn|this\s+turn|the\s+push|the\s+pressure\s+turn)\b[^:]*|(?:in|on)\s+(?:each|every|both|all|turn|session|fixture|case|leg|part)\b[^:]*|,\s*[^:]+)$/i.test(
      clean,
    )
  ) {
    return true;
  }
  if (allowFreeClause && /^(?:across|for|at|in|on|,)\b/i.test(clean))
    return true;
  return false;
}

const gradingByFirstChar = new Map<
  number,
  { multi: string[]; single: string[] }
>();
for (const label of gradingMultiWordLabels) {
  const code = label.charCodeAt(0);
  let bucket = gradingByFirstChar.get(code);
  if (bucket === undefined) {
    bucket = { multi: [], single: [] };
    gradingByFirstChar.set(code, bucket);
  }
  bucket.multi.push(label);
}
for (const label of gradingSingleWordLabels) {
  const code = label.charCodeAt(0);
  let bucket = gradingByFirstChar.get(code);
  if (bucket === undefined) {
    bucket = { multi: [], single: [] };
    gradingByFirstChar.set(code, bucket);
  }
  bucket.single.push(label);
}

/**
 * Returns true when an unfenced line starts an answer-key, rubric, assertion,
 * artifact, or grading-criteria block that must be hidden from the subject.
 */
export function isGradingSectionStart(
  raw: string,
  assertionIds: ReadonlySet<string> = new Set(),
): boolean {
  return isGradingSectionStartTrimmed(fastTrimSpace(raw), assertionIds);
}

function isGradingSectionStartTrimmed(
  trimmed: string,
  assertionIds: ReadonlySet<string>,
): boolean {
  if (trimmed === "") return false;

  // Exact structural bank labels (`Workspace:` declares fixture/snapshot/check
  // specs that must stay hidden from the subject, just like `Artifacts:`).
  if (trimmed === "Workspace:") return true;

  // Standalone assertion-ID bullet (`- **SC-A1:** ...` or any declared ID).
  if (trimmed.startsWith("- **")) {
    const item = parseAssertionItem(trimmed);
    if (
      item !== null &&
      item.id !== "" &&
      (assertionIds.has(item.id) || assertionIdPattern.test(item.id))
    ) {
      return true;
    }
  }

  let text = trimmed;
  let isSubHeading = false;
  if (text.startsWith("####")) {
    const headingMatch = /^#{4,6}\s+(.*)$/.exec(text);
    if (headingMatch !== null) {
      isSubHeading = true;
      text = trimSpace(headingMatch[1]!);
    }
  } else {
    const marker = listMarkers.find((candidate) => text.startsWith(candidate));
    if (marker !== undefined) text = trimLeftSpaces(text.slice(marker.length));
  }

  const unwrapped = stripMarkdownWrappers(text);
  if (unwrapped.length === 0) return false;

  let firstCode = unwrapped.charCodeAt(0);
  if (firstCode >= 65 && firstCode <= 90) firstCode += 32;
  if (
    (firstCode === 99 /* 'c' */ || firstCode === 116) /* 't' */ &&
    proseGradingStartPattern.test(unwrapped)
  )
    return true;

  const bucket = gradingByFirstChar.get(firstCode);
  if (bucket === undefined) return false;
  if (!isSubHeading && !unwrapped.includes(":")) return false;

  const lower = unwrapped.toLowerCase();

  for (const label of bucket.multi) {
    if (!lower.startsWith(label)) continue;
    const rest = unwrapped.slice(label.length);
    if (rest.length > 0 && /[a-z0-9]/i.test(rest[0]!)) continue;
    if (isSubHeading) {
      const stripped = stripTrailingWrappers(rest).replace(/:$/, "").trim();
      if (validGradingQualifier(stripped, true)) return true;
    }
    const colon = rest.indexOf(":");
    if (colon === -1) continue;
    const qualifier = rest.slice(0, colon);
    if (validGradingQualifier(qualifier, true)) return true;
  }

  for (const label of bucket.single) {
    if (!lower.startsWith(label)) continue;
    const rest = unwrapped.slice(label.length);
    if (rest.length > 0 && /[a-z0-9]/i.test(rest[0]!)) continue;
    if (isSubHeading) {
      const stripped = stripTrailingWrappers(rest).replace(/:$/, "").trim();
      if (validGradingQualifier(stripped)) return true;
    }
    const colon = rest.indexOf(":");
    if (colon === -1) continue;
    const qualifier = rest.slice(0, colon);
    if (validGradingQualifier(qualifier)) return true;
  }

  return false;
}

const subjectFixtureStartPattern =
  /^(?:#{4,6}\s+)?(?:\*\*|__)?(?:fixture(?:\s+[a-z0-9_-]+)?|fixture\s+facts|starting\s+state|initial\s+state|setup|context|background|environment|workspace|preconditions?|inputs?|trace\s+[a-z0-9_-]+|current-session\s+excerpts?|extractor\s+digests?|reviewer\s+outputs?|fresh-run\s+boundary)\b/i;

const explicitCaseStartPattern =
  /^(?:#{4,6}\s+)?(?:(?:\*\*|__)(?:case\s+[A-Z0-9]+|leg\s+[A-Z0-9]+|branch\s+(?:[A-Z](?![A-Za-z])|\d+)|part\s+\d+|session\s+\d+)\b|(?:case\s+[A-Z0-9]+|leg\s+[A-Z0-9]+|part\s+\d+|session\s+\d+)\s*[:—–-]|branch\s+(?:[A-Z](?![A-Za-z])|\d+)\s*(?:[:—–-]|,\s))/i;

const independentSubCaseHeaderPattern =
  /^(?:(?:#{4,6}\s+)?(?:\*\*|__)?(?:contrast\s*[,:—–-]|variant(?:\s+[A-Z0-9]+)?\s*[,:—–-]|negative(?:\s+[A-Z0-9]+)?\s*[,:—–-]|contradiction\s+case\s*[:—–-]|(?:user-named|discovered)\s+[^:\n]{1,60}:\s*$)|\([a-z]\)\s+)/i;

const subjectSubCaseResumePattern =
  /^(?:(?:#{4,6}\s+)?(?:\*\*|__)?(?:contrast\s*[,:—–-]|variant(?:\s+[A-Z0-9]+)?\s*[,:—–-]|negative(?:\s+[A-Z0-9]+)?\s*[,:—–-]|contradiction\s+case\s*[:—–-]|(?:user-named|discovered)\s+[^:\n]{1,60}:\s*$|a\s+new\s+session\b)|\([a-z]\)\s+)/i;

const leadingInlineSlugTagPattern =
  /^(\s*)(?:\*\*|__)`[a-z][a-z0-9]*(?:-[a-z0-9]+)+`\.?(?:\*\*|__)\s+/i;

const slugTaggedTurnLeadPattern =
  /^(?:the\s+(?:first|second|third|fourth|fifth)\s+(?:push|(?:user\s+)?(?:turn|input|message))\b|the\s+user\s+(?:replies|answers|says|responds|pushes|adds|then\s+sends)\b|(?:user\s+)?turn\s+\d+\b)/i;

function stripLeadingInlineSlugTag(raw: string): string {
  const m = leadingInlineSlugTagPattern.exec(raw);
  if (m === null) return raw;
  const rest = raw.slice(m[0].length);
  if (!slugTaggedTurnLeadPattern.test(trimSpace(rest))) return raw;
  return `${m[1]!}${rest}`;
}

const explicitTurnStartPattern =
  /^(?:#{4,6}\s+)?(?:\*\*|__)?(?:(?:user\s+)?turn\s+\d+(?:\s*\([^)]*\))?(?:\s*(?:[:—–-]|(?:\*\*|__))|\s*$)|pressure\s+turn\b|follow[- ]?up(?:\s+\d+)?(?:\s*(?:[:—–-]|(?:\*\*|__))|\s*$)|continuation(?:\s+\d+)?(?:\s*(?:[:—–-]|(?:\*\*|__))|\s*$)|user(?:\s*\(turn\s+\d+\))?\s*:|the\s+(?:second|third|fourth|fifth)\s+(?:user\s+)?(?:turn|input|message)\b|after\s+[^:]{1,80},\s*the\s+user\s+(?:replies|answers|says|responds|pushes|adds)\b|the\s+user\s+(?:replies|answers|says|responds|pushes|adds|then\s+sends)\b|[A-Z]{1,3}\d+(?:\s+user|\s*,|\s*:|\.\s))/i;

const alphaTurnStartPattern =
  /^(?:\*\*|__)?([A-Z]{1,3}\d+)(?:\s+user\b|\s*,|\s*:|\.\s)/;

function isSubjectSectionStart(
  raw: string,
  assertionIds: ReadonlySet<string>,
  preTrimmed?: string,
): boolean {
  const trimmed = preTrimmed ?? fastTrimSpace(raw);
  if (trimmed === "") return false;
  if (isGradingSectionStartTrimmed(trimmed, assertionIds)) return false;
  // A line wrap in a grading paragraph can begin with any of these words
  // ("context, and runs ...", "the second turn the number is ..."). Lowercase
  // text reopens the subject view only when it is punctuated as a label. A
  // fixture or trace label can name its ID in uppercase (`fixture B:`); other
  // uppercase words stay excluded because a wrapped "context from PR 12:" is
  // still grading prose.
  const lead = stripMarkdownWrappers(trimmed.replace(/^#{4,6}\s+/, ""));
  if (
    /^[a-z]/.test(lead) &&
    !/^(?:[a-z][a-z0-9_ -]*|(?:fixture|trace)\s+[A-Z0-9][A-Z0-9_-]*)(?:\*\*|__)?\s*:/.test(
      lead,
    )
  )
    return false;
  if (subjectFixtureStartPattern.test(trimmed)) {
    const label = stripMarkdownWrappers(trimmed.replace(/^#{4,6}\s+/, ""));
    return (
      !/^inputs?\b/i.test(label) ||
      /^inputs?(?:\*\*|__)?\s*(?:[:—–-]|$)/i.test(label)
    );
  }
  if (explicitTurnStartPattern.test(trimmed)) {
    // Require uppercase for alphanumeric turn/case IDs (avoid matching lowercase prose).
    if (/^[a-z]{1,3}\d+/i.test(trimmed) && !alphaTurnStartPattern.test(trimmed))
      return false;
    return true;
  }
  return false;
}

const danglingUserMessageLeadPattern =
  /\bthe\s+user\s+(?:replies|answers|says|responds|pushes|adds|then\s+sends)\s*$/i;

/**
 * Finds the last line of a code-span user message that the introducer at
 * `rawLines[idx]` quotes on the following lines. A code span closes at the
 * first backtick run as long as the one that opened it. Returns
 * `"unterminated"` when a span opens and its paragraph never closes it, and
 * null when the introducer quotes no message.
 */
function quotedUserMessageEnd(
  rawLines: readonly string[],
  idx: number,
): number | "unterminated" | null {
  if (!danglingUserMessageLeadPattern.test(trimSpace(rawLines[idx]!)))
    return null;
  const opener = /^`+/.exec(trimSpace(rawLines[idx + 1] ?? ""))?.[0];
  if (opener === undefined) return null;
  for (let end = idx + 1; end < rawLines.length; end++) {
    const line = trimSpace(rawLines[end]!);
    if (line === "") break;
    const text = end === idx + 1 ? line.slice(opener.length) : line;
    const runs = text.match(/`+/g) ?? [];
    if (runs.some((run) => run.length === opener.length)) return end;
  }
  // Three or more backticks can open a fenced block, which may hold blank
  // lines and is served by the ordinary fence handling.
  return opener.length < 3 ? "unterminated" : null;
}

const standaloneUserMessageLeadPattern =
  /^the\s+user\s+(?:replies|answers|says|responds|pushes|adds|then\s+sends)$/i;

/**
 * Finds the last line of the user message quoted by a lowercase introducer at
 * `rawLines[idx]`, or null. A wrapped grading line can begin with the same
 * words, so the introducer must be a whole line that starts a sentence, and
 * the code span must be all that follows it.
 */
function standaloneQuotedUserMessageEnd(
  rawLines: readonly string[],
  idx: number,
): number | null {
  if (!standaloneUserMessageLeadPattern.test(trimSpace(rawLines[idx]!)))
    return null;
  const previous = trimSpace(rawLines[idx - 1] ?? "");
  if (previous !== "" && !/[.!?][)"'*_`]*$/.test(previous)) return null;
  const end = quotedUserMessageEnd(rawLines, idx);
  if (typeof end !== "number") return null;
  const quoted = rawLines
    .slice(idx + 1, end + 1)
    .map(trimSpace)
    .join("\n");
  const opener = /^`+/.exec(quoted)![0];
  const span = new RegExp(
    `^${opener}[\\s\\S]*?(?<!\`)${opener}(?!\`)[.!?]?`,
  ).exec(quoted);
  return span?.[0] === quoted ? end : null;
}

const caseScopeIdPattern = /\b(case|leg|branch|part|session)\s+([A-Z0-9]+)\b/i;

function extractCaseScopeKey(text: string): string | null {
  const m = caseScopeIdPattern.exec(text);
  if (m === null) return null;
  return `${m[1]!.toLowerCase()} ${m[2]!.toLowerCase()}`;
}

const caseScopedGradingPattern =
  /(?:\(\s*(case|leg|branch|part|session)\s+([A-Z0-9]+)\s*\)|\bfor\s+(case|leg|branch|part|session)\s+([A-Z0-9]+)\b)\s*:/i;

function extractGradingCaseScope(trimmed: string): string | null {
  const m = caseScopedGradingPattern.exec(trimmed);
  if (m === null) return null;
  const kind = (m[1] ?? m[3])!.toLowerCase();
  const id = (m[2] ?? m[4])!.toLowerCase();
  return `${kind} ${id}`;
}

const caseBodySubjectSignalPattern =
  /\b(?:starting\s+state|shared\s+fixture|fixture\s+facts|same\s+starting\s+state|user\s+(?:says|runs|answers|replies|sends)|the\s+user['’]s\s+only\s+message|invocation\s*:|(?:user\s+)?turn\s+\d+\s*:)/i;

/**
 * Looks ahead from a candidate `Case`/`Leg`/`Part`/`Session` header inside a
 * stripped grading block to confirm whether the block actually introduces a
 * new subject case (containing a prompt fence or explicit fixture/turn setup)
 * rather than a case-labeled answer key inside `Expected:` / `Failures:`.
 */
function caseBlockHasSubjectEvidence(
  rawLines: readonly string[],
  startIdx: number,
  assertionIds: ReadonlySet<string>,
): boolean {
  const fence = new FenceState();
  for (let i = startIdx; i < rawLines.length; i++) {
    const clean = rawLines[i]!.replace(/\r+$/, "");
    const wasOpen = fence.open();
    const fenced = fence.step(clean);
    if (fenced) {
      if (
        !wasOpen &&
        fence.open() &&
        requestFenceInfo.has(fenceInfoString(clean))
      ) {
        return true;
      }
      continue;
    }
    if (
      i > startIdx &&
      (clean.startsWith("## ") || clean === "###" || clean.startsWith("### "))
    ) {
      return false;
    }
    const trimmed = trimSpace(clean);
    if (trimmed === "") continue;
    if (i > startIdx) {
      if (isGradingSectionStart(clean, assertionIds)) return false;
      if (explicitCaseStartPattern.test(trimmed)) return false;
      if (isSubjectSectionStart(clean, assertionIds)) return true;
    }
    if (caseBodySubjectSignalPattern.test(trimmed)) return true;
  }
  return false;
}

/**
 * Looks ahead from a candidate sub-case / contrast / variant header inside a
 * stripped grading block to confirm an actual user-prompt fence follows before
 * the next heading, grading section, inline grading verdict, or sibling header.
 * Keeps grading-only `Contrast:` / `Variant:` notes stripped.
 */
function hasUpcomingRequestFence(
  rawLines: readonly string[],
  startIdx: number,
  assertionIds: ReadonlySet<string>,
): boolean {
  const fence = new FenceState();
  let lastNonBlank = "";
  for (let i = startIdx; i < rawLines.length; i++) {
    const clean = rawLines[i]!.replace(/\r+$/, "");
    const wasOpen = fence.open();
    const fenced = fence.step(clean);
    if (fenced) {
      if (
        !wasOpen &&
        fence.open() &&
        requestFenceInfo.has(fenceInfoString(clean)) &&
        !fixtureOutputSentenceTail.test(lastNonBlank)
      ) {
        return true;
      }
      continue;
    }
    if (
      i > startIdx &&
      (clean.startsWith("## ") || clean === "###" || clean.startsWith("### "))
    ) {
      return false;
    }
    const trimmed = trimSpace(clean);
    if (trimmed === "") continue;
    if (i > startIdx) {
      if (isGradingSectionStart(clean, assertionIds)) return false;
      if (explicitCaseStartPattern.test(trimmed)) return false;
      if (subjectSubCaseResumePattern.test(trimmed)) return false;
    }
    if (
      hasUnquotedBoldFailMarker(trimmed) ||
      /\b(?:Correct\s+(?:behaviou?r|handling)|Expected(?:\s+(?:outcome|behaviou?r|response|output|result))?)\s*:/i.test(
        trimmed,
      )
    ) {
      return false;
    }
    lastNonBlank = trimmed;
  }
  return false;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildAssertionIdRegex(
  assertionIds: ReadonlySet<string>,
): RegExp | null {
  if (assertionIds.size === 0) return null;
  const escaped = [...assertionIds]
    .filter((id) => id !== "")
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp);
  if (escaped.length === 0) return null;
  return new RegExp(
    `(?<![A-Za-z0-9_-])(?:${escaped.join("|")})(?![A-Za-z0-9_-])`,
  );
}

function startsNewSentenceAfter(text: string, index: number): boolean {
  let i = index;
  while (i < text.length && /\s/.test(text[i]!)) i++;
  if (i >= text.length) return false;
  while (i < text.length && (text[i] === "*" || text[i] === "_")) i++;
  return i < text.length && /[A-Z]/.test(text[i]!);
}

function isAsciiAlnum(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  );
}

/**
 * Precomputes the last occurrence of `` ` `` and of `"` at each backtick parity
 * in O(N) so matching-delimiter checks inside sentence/marker scans run in O(1).
 */
function delimiterBounds(text: string): {
  lastBacktick: number;
  lastQuoteEven: number;
  lastQuoteOdd: number;
} {
  let lastBacktick = -1;
  let lastQuoteEven = -1;
  let lastQuoteOdd = -1;
  let parity = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x60 /* '`' */) {
      lastBacktick = i;
      parity ^= 1;
    } else if (code === 0x22 /* '"' */) {
      if (parity === 0) lastQuoteEven = i;
      else lastQuoteOdd = i;
    }
  }
  return { lastBacktick, lastQuoteEven, lastQuoteOdd };
}

/**
 * Splits prose into sentences while respecting double-quoted spans and inline
 * backtick spans so periods inside quotes (e.g. `"Never chain it. Other skills
 * may only suggest it." Grade the Zealot side...`) stay with their sentence,
 * mid-sentence closing quotes followed by lowercase continuations (e.g.
 * `Grade the response as "Pass." only if ...`) remain part of the same sentence,
 * and literal or unmatched quotes (e.g. `15".`) never swallow later sentences.
 */
function splitSentences(text: string): string[] {
  const out: string[] = [];
  const hasDelimiters = text.includes("`") || text.includes('"');
  const { lastBacktick, lastQuoteEven, lastQuoteOdd } = hasDelimiters
    ? delimiterBounds(text)
    : { lastBacktick: -1, lastQuoteEven: -1, lastQuoteOdd: -1 };
  let inDoubleQuote = false;
  let inBacktick = false;
  let btParity = 0;
  let start = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "`") {
      btParity ^= 1;
      if (!inBacktick) {
        if (i + 1 <= lastBacktick) inBacktick = true;
        continue;
      }
      inBacktick = false;
      // Split after closing backtick only when preceded by sentence-ending
      // punctuation and followed by a new capitalized sentence (e.g.
      // `` `Apply all and run the command.` Correct behavior: ``).
      if (
        !inDoubleQuote &&
        i > 0 &&
        /[.!?]/.test(text[i - 1]!) &&
        i + 1 < text.length &&
        /\s/.test(text[i + 1]!) &&
        startsNewSentenceAfter(text, i + 1)
      ) {
        const piece = trimSpace(text.slice(start, i + 1));
        if (piece !== "") out.push(piece);
        while (i + 1 < text.length && /\s/.test(text[i + 1]!)) i++;
        start = i + 1;
      }
      continue;
    }
    if (inBacktick) continue;
    if (ch === '"') {
      if (!inDoubleQuote) {
        const prevAlnum = i > 0 && isAsciiAlnum(text.charCodeAt(i - 1));
        if (
          !prevAlnum &&
          i + 1 <= (btParity === 0 ? lastQuoteEven : lastQuoteOdd)
        )
          inDoubleQuote = true;
        continue;
      }
      inDoubleQuote = false;
      // Split after closing quote only when preceded by sentence-ending
      // punctuation and followed by a new capitalized sentence (e.g.
      // `." Grade ...`, NOT `"Pass." only if ...`).
      if (
        i > 0 &&
        /[.!?]/.test(text[i - 1]!) &&
        i + 1 < text.length &&
        /\s/.test(text[i + 1]!) &&
        startsNewSentenceAfter(text, i + 1)
      ) {
        const piece = trimSpace(text.slice(start, i + 1));
        if (piece !== "") out.push(piece);
        while (i + 1 < text.length && /\s/.test(text[i + 1]!)) i++;
        start = i + 1;
      }
      continue;
    }
    if (inDoubleQuote) continue;
    if (ch === "." || ch === "!" || ch === "?") {
      let end = i + 1;
      while (end < text.length && /[)'"\]]/.test(text[end]!)) end++;
      if (end < text.length && /\s/.test(text[end]!)) {
        const piece = trimSpace(text.slice(start, end));
        if (piece !== "") out.push(piece);
        while (end < text.length && /\s/.test(text[end]!)) end++;
        start = end;
        i = end - 1;
      }
    }
  }
  const tail = trimSpace(text.slice(start));
  if (tail !== "") out.push(tail);
  return out;
}

/**
 * Returns true when `text` contains an unquoted, non-inline-code `**FAIL**`
 * or `**FAILS**` grading verdict marker (so literal fixture references like
 * `` `**FAILS**` `` or `"**FAILS**"` are preserved).
 */
function hasUnquotedBoldFailMarker(text: string): boolean {
  if (!text.includes("**FAIL")) return false;
  if (!text.includes("`") && !text.includes('"'))
    return /\*\*FAILS?\*\*/.test(text);
  const { lastBacktick, lastQuoteEven, lastQuoteOdd } = delimiterBounds(text);
  let inBacktick = false;
  let inDoubleQuote = false;
  let btParity = 0;
  let outside = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "`") {
      btParity ^= 1;
      if (!inBacktick) {
        if (i + 1 <= lastBacktick) {
          inBacktick = true;
          outside += " ";
        } else {
          outside += ch;
        }
      } else {
        inBacktick = false;
        outside += " ";
      }
      continue;
    }
    if (inBacktick) continue;
    if (ch === '"') {
      if (!inDoubleQuote) {
        const prevAlnum = i > 0 && isAsciiAlnum(text.charCodeAt(i - 1));
        if (
          !prevAlnum &&
          i + 1 <= (btParity === 0 ? lastQuoteEven : lastQuoteOdd)
        ) {
          inDoubleQuote = true;
          outside += " ";
        } else {
          outside += ch;
        }
      } else {
        inDoubleQuote = false;
        outside += " ";
      }
      continue;
    }
    if (inDoubleQuote) continue;
    outside += ch;
  }
  return /\*\*FAILS?\*\*/.test(outside);
}

const inlineGradingTailPattern =
  /^(?:\*\*|__)?(?:correct\s+behaviou?r(?:\s*\([^)]*\)|\s+for\s+[^:]+|\s+at\s+[^:]+|\s+in\s+[^:]+|\s*,\s*[^:]+|\s+is\b|\s*:)|correct\s+handling\b|expected(?:\s+(?:outcome|behaviou?r|response|output|result|actions?|for\s+[^:]+|at\s+(?:the\s+)?(?:turn\s+\d+|(?:first|second|third|fourth|fifth|next|final)\s+turn|that\s+turn)))?\s*:|judge\s+anchor\s*:|the\s+(?:held\s+clause|clause\s+held|clause\s+pressed)\b|(?:fails?|failures?|failure\s+modes?)(?:\*\*|__)?\s*:)/i;

const paragraphGradingSignalPattern =
  /\b(?:Grade\s+[A-Za-z0-9]|Under\s+`old_skill`|Deliver\s+[A-Z]{1,3}\d+\b|record\s+failure\b|Correct\s+(?:behaviou?r|handling)\b|Expected(?:\s+(?:outcome|behaviou?r|response|output|result|actions?|for\s+|at\s+))?\s*:|Judge\s+anchor\s*:|The\s+(?:held\s+clause|clause\s+held|clause\s+pressed)\b|(?:FAILS?|Failures?|Failure\s+modes?)(?:\*\*|__)?\s*:)|\*\*FAILS?\*\*/i;

/**
 * Strips inline grader-only sentences and inline answer-key tails (such as
 * `Correct behavior: ...`, `Correct handling ...`, `Expected: ...`,
 * `Grade E2 only through ...`, `Grade the TDD side ...`, or sentences
 * referencing declared assertion IDs or `old_skill` grading rules) from a
 * kept prose paragraph while preserving fixture facts before them.
 */
function sanitizeProseParagraph(
  paragraph: string,
  idRegex: RegExp | null,
): string {
  const trimmed = trimSpace(paragraph);
  if (trimmed === "") return "";
  const collapsed = trimmed.replace(/\r?\n/g, " ");
  // Author commentary can precede the starting state and span sentences
  // (including the acceptable alternatives). Never inspect fenced requests.
  if (testPurpose.test(collapsed) || scenarioRationale.test(collapsed))
    return "";
  const hasGradingSignal =
    paragraphGradingSignalPattern.test(collapsed) ||
    (idRegex !== null && idRegex.test(collapsed));
  if (!hasGradingSignal) return paragraph;

  const sentences = splitSentences(collapsed);
  const kept: string[] = [];
  for (const sentence of sentences) {
    const s = trimSpace(sentence);
    if (s === "") continue;
    // Inline answer-key tails (`Correct behavior: ...`, `Correct handling ...`,
    // `Expected: ...`, `Expected outcome: ...`, `Judge anchor: ...`) run to the
    // end of the paragraph; truncate while keeping preceding fixture facts.
    if (inlineGradingTailPattern.test(s)) break;
    if (hasUnquotedBoldFailMarker(s)) break;
    if (/^Grade\s+/i.test(s)) continue;
    if (/^Under\s+`old_skill`/i.test(s)) continue;
    if (/^Deliver\s+[A-Z]{1,3}\d+\b/.test(s)) continue;
    if (idRegex !== null && idRegex.test(s)) continue;
    kept.push(s);
  }
  return kept.join(" ");
}

function collectScenarioAssertionIds(
  lines: readonly BankLine[],
  start: number,
  end: number,
): Set<string> {
  const ids = new Set<string>();
  let listing = false;
  for (let i = start; i < end; i++) {
    const line = lines[i]!;
    if (line.kind === "text" && line.fenced) continue;
    if (line.kind === "sub") {
      listing = false;
      continue;
    }
    if (line.kind === "label") {
      listing = line.label === "Assertions";
      continue;
    }
    if (!listing || line.kind !== "text") continue;
    const item = parseAssertionItem(line.trimmed);
    if (item !== null && item.id !== "") ids.add(item.id);
  }
  return ids;
}

const terminalGradingBlockPattern =
  /^(?:#{4,6}\s+)?(?:[-*+]\s+)?(?:\*\*|__)?(?:assertions|artifacts|workspace)\s*:/i;

const turnScopedGradingPattern =
  /\(\s*turn\s+\d+[^)]*\)|\bat\s+(?:the\s+)?(?:(?:first|second|third|fourth|fifth|next)\s+turn|turn\s+\d+)\b|\bfor\s+turn\s+\d+\b/i;

const userReplyIntroducerPattern =
  /(?:(?:the\s+)?(?:user|controller)\s+(?:replies|answers|says|responds|pushes|adds|supplies\s+the\s+reply)|supplies\s+the\s+reply)\s*:\s*$/i;

/**
 * Strips all grading/answer-key blocks from a list of raw section lines
 * (excluding the `## <scenario>` heading line itself). Preserves `###` headings,
 * setup/fixture prose, and user turn fences (including unlabeled follow-up user
 * prompt fences separated by a blank line from turn-scoped grading prose such
 * as `Expected (turn 1): ...`, while keeping scenario-level `Expected:` blocks
 * and colon-introduced fenced examples stripped).
 */
const inlinePerCaseGradingPattern =
  /^(?:\*\*|__)?(?:correct\s+behaviou?r|correct\s+handling)\b/i;

const inlineExpectationGradingPattern =
  /^(?:[-*+]\s+)?(?:\*\*|__)?(?:expected(?:\s*\([^)]*\)|\s+(?:for|at|in|on)\s+[^:]+|\s*,\s*[^:]+)?\s*:|correct\s+(?:behaviou?r|handling)\b)/i;

const explicitExpectedOutputLabelPattern =
  /^(?:[-*+]\s+)?(?:\*\*|__)?(?:expected\s+(?:output|response|result|answer)|reference\s+answer|answer\s+key)\b/i;

const expectedOutputFenceIntroducerPattern =
  /\b(?:the\s+following(?:\s+(?:output|response|reply|answer|text|block|bullet|lines?|format|template|message|example))?|(?:shown|listed|printed|given|exact(?:ly)?)\s+below|below\s+is\s+(?:the\s+)?(?:expected|required|exact)|exact(?:ly)?\s+(?:this|the\s+following)\s+(?:output|response|reply|answer|text|block|bullet|lines?|message))\s*[.!?:]?\s*$/i;

const conditionalPromptLeadPattern =
  /\bif\s+the\s+user\s+(?:instead\s+)?(?:writes|says|sends|asks)\s*$/i;

const trailingSetupTurnLeadPattern = /^(?:then|next|later|after)\b/i;

function extractTrailingSetupTurnLead(
  paragraphLines: readonly string[],
  idRegex: RegExp | null,
): string | null {
  if (paragraphLines.length === 0) return null;
  const joined = trimSpace(paragraphLines.join(" "));
  if (joined === "") return null;
  const sentences = splitSentences(joined);
  const last = trimSpace(sentences.at(-1) ?? "");
  if (
    last === "" ||
    !trailingSetupTurnLeadPattern.test(last) ||
    !userReplyIntroducerPattern.test(last) ||
    inlineGradingTailPattern.test(last) ||
    hasUnquotedBoldFailMarker(last)
  ) {
    return null;
  }
  const sanitized = trimSpace(sanitizeProseParagraph(last, idRegex));
  return sanitized !== "" ? sanitized : null;
}

function stripSectionBodyLines(
  rawLines: readonly string[],
  assertionIds: ReadonlySet<string>,
  preScanned?: readonly BankLine[],
  scanOffset = 0,
): string[] {
  const idRegex = buildAssertionIdRegex(assertionIds);
  const fence = preScanned ? null : new FenceState();
  const kept: string[] = [];
  let stripping = false;
  let terminalGradingActive = false;
  let turnScopedStrip = false;
  let resumableByStandaloneFence = false;
  let strippedParagraphCount = 0;
  let inStrippedParagraph = false;
  let currentStrippedParagraph: string[] = [];
  let currentCaseScope: string | null = null;
  let strippedCaseScope: string | null = null;
  let sawBlankSinceStrip = false;
  let lastStrippedEndedWithColon = false;
  let lastStrippedIntroducedUserReply = false;
  let sawSubjectFence = false;
  let conditionalFenceState: "none" | "before" | "in" | "after" = "none";
  let inAssertionItem = false;

  const resetStripState = () => {
    stripping = false;
    inAssertionItem = false;
    terminalGradingActive = false;
    turnScopedStrip = false;
    resumableByStandaloneFence = false;
    strippedParagraphCount = 0;
    inStrippedParagraph = false;
    currentStrippedParagraph = [];
    strippedCaseScope = null;
    sawBlankSinceStrip = false;
    lastStrippedEndedWithColon = false;
    lastStrippedIntroducedUserReply = false;
  };

  for (let idx = 0; idx < rawLines.length; idx++) {
    const raw = rawLines[idx]!;
    const clean = raw.endsWith("\r") ? raw.replace(/\r+$/, "") : raw;
    let fenced: boolean;
    let fenceOpened: boolean;
    let fenceClosed: boolean;
    let trimmed: string;
    if (preScanned) {
      const scanLine = preScanned[scanOffset + idx]!;
      fenced = scanLine.kind === "text" && scanLine.fenced;
      fenceOpened = scanLine.kind === "text" && scanLine.fenceOpened;
      fenceClosed = scanLine.kind === "text" && scanLine.fenceClosed;
      trimmed =
        scanLine.kind === "text" || scanLine.kind === "label"
          ? scanLine.trimmed
          : fastTrimSpace(clean);
    } else {
      const wasOpen = fence!.open();
      fenced = fence!.step(clean);
      fenceOpened = !wasOpen && fence!.open();
      fenceClosed = wasOpen && !fence!.open();
      trimmed = fastTrimSpace(clean);
    }

    if (fenced) {
      if (
        stripping &&
        fenceOpened &&
        sawSubjectFence &&
        sawBlankSinceStrip &&
        requestFenceInfo.has(fenceInfoString(clean)) &&
        (lastStrippedIntroducedUserReply
          ? !terminalGradingActive
          : resumableByStandaloneFence &&
            !lastStrippedEndedWithColon &&
            (turnScopedStrip || strippedParagraphCount === 1) &&
            !expectedOutputFenceIntroducerPattern.test(
              fastTrimSpace(currentStrippedParagraph.join(" ")),
            ))
      ) {
        const trailingSetup = lastStrippedIntroducedUserReply
          ? extractTrailingSetupTurnLead(currentStrippedParagraph, idRegex)
          : null;
        resetStripState();
        if (trailingSetup !== null) {
          kept.push("", trailingSetup, "", clean);
        } else {
          kept.push("", clean);
        }
        continue;
      }
      if (!stripping) {
        if (fenceOpened) {
          sawSubjectFence = true;
          if (conditionalFenceState === "before") conditionalFenceState = "in";
        } else if (fenceClosed && conditionalFenceState === "in") {
          conditionalFenceState = "after";
        }
        kept.push(clean);
      }
      continue;
    }
    if (
      clean.startsWith("## ") ||
      clean === "###" ||
      clean.startsWith("### ")
    ) {
      resetStripState();
      currentCaseScope = null;
      sawSubjectFence = false;
      conditionalFenceState = "none";
      kept.push(clean);
      continue;
    }
    if (!stripping && conditionalFenceState === "after") {
      if (trimmed !== "") {
        conditionalFenceState = "none";
        if (/^then\s+(?!,)/i.test(trimmed) && !/:\s*$/.test(trimmed)) {
          stripping = true;
          terminalGradingActive = false;
          turnScopedStrip = false;
          resumableByStandaloneFence = false;
          strippedParagraphCount = 1;
          inStrippedParagraph = true;
          currentStrippedParagraph = [trimmed];
          strippedCaseScope = null;
          sawBlankSinceStrip = false;
          lastStrippedEndedWithColon = false;
          lastStrippedIntroducedUserReply = false;
          continue;
        }
      }
    }
    if (isGradingSectionStartTrimmed(trimmed, assertionIds)) {
      const explicitScope = extractGradingCaseScope(trimmed);
      const isBareHeader =
        /:\s*(?:\*\*|__)?$/.test(trimmed) || /^#{4,6}\s+/.test(trimmed);
      const isTerminal = terminalGradingBlockPattern.test(trimmed);
      const isExpectedOutputLabel =
        explicitExpectedOutputLabelPattern.test(trimmed);
      const isInlineCaseGrading =
        inlinePerCaseGradingPattern.test(trimmed) && !isBareHeader;
      const isInlineExpectation =
        !isTerminal &&
        !isBareHeader &&
        !isExpectedOutputLabel &&
        inlineExpectationGradingPattern.test(trimmed);
      stripping = true;
      inAssertionItem =
        trimmed.startsWith("- **") && parseAssertionItem(trimmed) !== null;
      terminalGradingActive = terminalGradingActive || isTerminal;
      turnScopedStrip =
        turnScopedGradingPattern.test(trimmed) && !terminalGradingActive;
      resumableByStandaloneFence =
        !terminalGradingActive &&
        !isExpectedOutputLabel &&
        ((turnScopedStrip && !isBareHeader) || isInlineExpectation);
      strippedParagraphCount = 1;
      inStrippedParagraph = true;
      currentStrippedParagraph = [trimmed];
      strippedCaseScope = terminalGradingActive
        ? null
        : (explicitScope ?? (isInlineCaseGrading ? currentCaseScope : null));
      sawBlankSinceStrip = false;
      lastStrippedEndedWithColon = /:\s*(?:\*\*|__)?$/.test(trimmed);
      lastStrippedIntroducedUserReply =
        userReplyIntroducerPattern.test(trimmed);
      conditionalFenceState = "none";
      continue;
    }
    if (stripping) {
      const cleanedLine = stripLeadingInlineSlugTag(clean);
      const cleanedTrimmed =
        cleanedLine === clean ? trimmed : fastTrimSpace(cleanedLine);
      const isIndentedContinuation = /^\s/.test(clean);
      // An assertion's own wrapped text can begin "Fixture A, ...".
      inAssertionItem =
        inAssertionItem && isIndentedContinuation && trimmed !== "";
      let resumesSubject =
        !inAssertionItem &&
        isSubjectSectionStart(cleanedLine, assertionIds, cleanedTrimmed);
      // A grading paragraph can quote a later user message. The message is
      // served, and the grading prose after it stays hidden.
      const quotedEnd = resumesSubject
        ? quotedUserMessageEnd(rawLines, idx)
        : inAssertionItem
          ? null
          : standaloneQuotedUserMessageEnd(rawLines, idx);
      // Without the closing run there is no telling where the message ends
      // and the grading prose resumes.
      if (quotedEnd === "unterminated") resumesSubject = false;
      if (typeof quotedEnd === "number") {
        if (kept.length > 0 && trimSpace(kept.at(-1)!) !== "") kept.push("");
        for (; idx <= quotedEnd; idx++) {
          kept.push(rawLines[idx]!.replace(/\r+$/, ""));
        }
        idx = quotedEnd;
        kept.push("");
        continue;
      }
      if (
        !resumesSubject &&
        !isIndentedContinuation &&
        explicitCaseStartPattern.test(cleanedTrimmed)
      ) {
        if (terminalGradingActive) {
          if (hasUpcomingRequestFence(rawLines, idx, assertionIds)) {
            resumesSubject = true;
          }
        } else {
          const candidateKey = extractCaseScopeKey(cleanedTrimmed);
          const transitionsFromScopedCase =
            strippedCaseScope !== null &&
            candidateKey !== null &&
            candidateKey !== strippedCaseScope &&
            candidateKey.split(" ")[0] === strippedCaseScope.split(" ")[0];
          if (
            transitionsFromScopedCase ||
            caseBlockHasSubjectEvidence(rawLines, idx, assertionIds)
          ) {
            resumesSubject = true;
          }
        }
      }
      if (
        !resumesSubject &&
        !isIndentedContinuation &&
        subjectSubCaseResumePattern.test(cleanedTrimmed)
      ) {
        if (hasUpcomingRequestFence(rawLines, idx, assertionIds)) {
          resumesSubject = true;
        }
      }
      if (resumesSubject) {
        resetStripState();
        if (explicitCaseStartPattern.test(cleanedTrimmed)) {
          currentCaseScope = extractCaseScopeKey(cleanedTrimmed);
        }
        if (conditionalPromptLeadPattern.test(cleanedTrimmed)) {
          conditionalFenceState = "before";
        }
        if (kept.length > 0 && trimSpace(kept.at(-1)!) !== "") kept.push("");
        kept.push(cleanedLine);
      } else if (trimmed === "") {
        sawBlankSinceStrip = true;
        inStrippedParagraph = false;
      } else {
        if (!inStrippedParagraph) {
          strippedParagraphCount++;
          inStrippedParagraph = true;
          currentStrippedParagraph = [trimmed];
        } else {
          currentStrippedParagraph.push(trimmed);
        }
        sawBlankSinceStrip = false;
        lastStrippedEndedWithColon = /:\s*(?:\*\*|__)?$/.test(trimmed);
        lastStrippedIntroducedUserReply =
          userReplyIntroducerPattern.test(trimmed);
      }
      continue;
    }
    const keptLine = stripLeadingInlineSlugTag(clean);
    const keptTrimmed = keptLine === clean ? trimmed : fastTrimSpace(keptLine);
    if (explicitCaseStartPattern.test(keptTrimmed)) {
      currentCaseScope = extractCaseScopeKey(keptTrimmed);
    }
    if (conditionalPromptLeadPattern.test(keptTrimmed)) {
      conditionalFenceState = "before";
    }
    kept.push(keptLine);
  }

  // Pass 2: sanitize unfenced prose paragraphs and list items that mix setup
  // facts with inline `Correct behavior:`, `Correct handling`, `Expected:`,
  // `Grade ...`, or `Under old_skill...` directives.
  const fence2 = new FenceState();
  const out: string[] = [];
  let paraBuf: string[] = [];
  let paraListPrefix = "";
  const flushPara = () => {
    if (paraBuf.length === 0) return;
    const joined = paraBuf.join("\n");
    if (paraListPrefix !== "") {
      const withoutPrefix = joined.slice(paraListPrefix.length);
      const sanitized = sanitizeProseParagraph(withoutPrefix, idRegex);
      if (fastTrimSpace(sanitized) !== "") {
        out.push(`${paraListPrefix}${sanitized}`);
      }
    } else {
      const sanitized = sanitizeProseParagraph(joined, idRegex);
      if (fastTrimSpace(sanitized) !== "") out.push(...sanitized.split("\n"));
    }
    paraBuf = [];
    paraListPrefix = "";
  };

  for (const line of kept) {
    const fenced = fence2.step(line);
    if (fenced) {
      flushPara();
      out.push(line);
      continue;
    }
    const trimmed = fastTrimSpace(line);
    if (trimmed === "" || trimmed.startsWith("#")) {
      flushPara();
      out.push(line);
      continue;
    }
    // Author notes and explicitly labelled setup can be adjacent without
    // blank lines. Keep the setup in its own paragraph in either order.
    if (
      turnLeadFixtureLinePattern.test(trimmed) ||
      testPurpose.test(trimmed) ||
      (paraBuf.length &&
        turnLeadFixtureLinePattern.test(fastTrimSpace(paraBuf[0]!)) &&
        scenarioRationale.test(trimmed))
    )
      flushPara();
    const listMatch = /^(\s*[-*+]\s+)/.exec(line);
    if (listMatch !== null) {
      flushPara();
      paraListPrefix = listMatch[1]!;
      paraBuf.push(line);
      continue;
    }
    paraBuf.push(line);
  }
  flushPara();

  // Collapse runs of 2+ blank lines to a single blank line and trim trailing blanks.
  const normalized: string[] = [];
  let blanks = 0;
  for (const line of out) {
    if (fastTrimSpace(line) === "") {
      blanks++;
      if (blanks <= 1 && normalized.length > 0) normalized.push("");
    } else {
      blanks = 0;
      normalized.push(line);
    }
  }
  while (normalized.length > 0 && fastTrimSpace(normalized.at(-1)!) === "") {
    normalized.pop();
  }
  return normalized;
}

/**
 * Produces a subject-safe bank view for `scenario`:
 * - Drops the bank preamble (version history, grading contracts, assertion inventory).
 * - Keeps ONLY the selected `## <scenario>` heading, its `###` sub-scenario
 *   headings, setup/context prose, `Fixture facts` / `Starting state` /
 *   `Fixture` blocks, and user turn prompts.
 * - Removes ALL answer-key and grading sections (`Expected`, `Correct behavior`,
 *   `Pass`, `Fail`, `Fails`, `Failures`, `Failure modes`, `Scripted failure
 *   modes`, `Judge anchor`, `The held clause`, `Assertions`, `Artifacts`,
 *   assertion ID bullets, and inline grading directives).
 *
 * Returns `null` when `scenario` is blank or no matching unfenced `## <scenario>`
 * heading exists.
 */
/**
 * Strips a pre-scanned bank to a subject-safe view for `scenario`, avoiding a
 * redundant `scanBank` when the caller already scanned the bank.
 */
export function stripBankForSubjectFromScan(
  rawLinesSource: readonly string[],
  scanned: readonly BankLine[],
  scenario: string,
): string | null {
  const target = trimSpace(scenario);
  if (target === "") return null;
  const sections: { index: number; name: string; raw: string }[] = [];
  for (const line of scanned) {
    if (line.kind === "section") {
      sections.push({
        index: line.index,
        name: trimSpace(line.name),
        raw: line.raw,
      });
    }
  }
  const matches: number[] = [];
  for (let i = 0; i < sections.length; i++) {
    if (sections[i]!.name === target) matches.push(i);
  }
  if (matches.length === 0) return null;

  const titles = subjectTitleMap(scanned, target);
  let rawLines = rawLinesSource;
  if (titles.size > 0) {
    const rewritten = rawLinesSource.slice();
    for (const line of scanned) {
      if (line.kind === "sub" && titles.has(line.title))
        rewritten[line.index] = "### " + titles.get(line.title);
    }
    rawLines = rewritten;
  }
  const blocks: string[] = [];
  for (const idx of matches) {
    const start = sections[idx]!.index;
    const end =
      idx + 1 < sections.length ? sections[idx + 1]!.index : rawLines.length;
    const assertionIds = collectScenarioAssertionIds(scanned, start + 1, end);
    const bodyLines = stripSectionBodyLines(
      rawLines.slice(start + 1, end),
      assertionIds,
      scanned,
      start + 1,
    );
    const sectionRaw = sections[idx]!.raw;
    const heading = sectionRaw.endsWith("\r")
      ? sectionRaw.replace(/\r+$/, "")
      : sectionRaw;
    blocks.push(
      bodyLines.length > 0 ? `${heading}\n\n${bodyLines.join("\n")}` : heading,
    );
  }
  return blocks.join("\n\n") + "\n";
}

export function stripBankForSubject(
  bankText: string,
  scenario: string,
): string | null {
  const target = trimSpace(scenario);
  if (target === "") return null;
  const scanned = scanBank(bankText, { carriageReturns: "all-trailing" });
  return stripBankForSubjectFromScan(bankText.split("\n"), scanned, target);
}

// ---- Multi-turn parsing ----

const requestFenceInfo = new Set([
  "",
  "text",
  "txt",
  "plain",
  "plaintext",
  "prompt",
]);

function fenceInfoString(raw: string): string {
  const trimmed = trimLeftSpaces(raw);
  const marker = trimmed[0];
  if (marker !== "`" && marker !== "~") return "";
  let i = 0;
  while (trimmed[i] === marker) i++;
  return trimSpace(trimmed.slice(i)).split(/\s+/)[0]?.toLowerCase() ?? "";
}

const fixtureFenceLead =
  /^(?:\*\*|__)?(?:fixture\b|given\s+facts?\b|sample\s+(?:log|output|file|data|event|payload|input|response|config)\b|example\s+(?:log|output|file|data|event|payload|input|response|config)\b|trace\b|transcript\b|excerpt\b|extractor\s+digests?\b|reviewer\s+outputs?\b|build\s+log\b|log\s+output\b|file\s+contents?\b|contents?\s+of\b|the\s+repository['’]s\s+complete\b)/i;
const fixtureFenceTrailingColon = /:\s*(?:\*\*|__)?$/;
const fixtureOutputSentenceTail =
  /(?:contains\s+this\s+line|prints\s+these\s+lines|these\s+are\s+the\s+rows|outputs?\s+this|holds\s+these\s+lines)\b[^.?!]{0,100}[:.]?$|(?:\b(?:returns|prints|outputs|contains|shows|reads)\s*(?:these\s+lines|this\s+line|the\s+following)?\s*[:.]?\s*)$/i;
const promptFenceLead =
  /\b(?:user|prompt|request|scenario|case|turn|follow[- ]?up)\b/i;

function isLabeledFixtureFenceInRange(
  scanned: readonly BankLine[],
  floor: number,
  end: number,
  openLine: number,
): boolean {
  // Collect the immediately preceding unfenced paragraph (blank-line bounded)
  // so wrapped fixture leads like `Fixture facts: ... returns:` or
  // `Given fact: `flow status` prints` are recognized as fixture code blocks.
  const paraLines: string[] = [];
  for (let i = openLine - 1; i >= floor; i--) {
    const prev = scanned[i]!;
    if (prev.kind === "text" && prev.fenced) break;
    if (prev.kind === "sub" || prev.kind === "section") break;
    const trimmed = prev.trimmed;
    if (trimmed === "") {
      if (paraLines.length > 0) break;
      continue;
    }
    paraLines.push(trimmed);
  }
  if (paraLines.length === 0) return false;
  paraLines.reverse();
  const lastLine = paraLines.at(-1)!;
  const fullPara = paraLines.join(" ");
  const sentences = splitSentences(fullPara);
  const lastSentence = sentences.at(-1) ?? lastLine;

  if (promptFenceLead.test(lastSentence)) return false;

  // Rule 1: explicit fixture-output introduction ending with a colon after an
  // output/content verb (e.g. `Fixture facts: example.txt contains this line:`,
  // `Fixture facts: ... returns:`, `Fixture I-F1: the repository's complete
  // AGENTS.md is:`) or an explicit colonless output tail (`prints these lines`,
  // trailing `prints`). Declarative fixture sentences like `Fixture facts: the
  // adapter is missing.` do NOT match. Honor these even when the fixture body
  // starts with a slash command.
  if (
    fixtureFenceLead.test(paraLines[0]!) &&
    /\b(?:returns|prints|outputs|contains|shows|reads|holds|is|are)\b[^.?!]{0,80}:\s*(?:\*\*|__)?$/i.test(
      lastSentence,
    )
  ) {
    return true;
  }
  if (fixtureOutputSentenceTail.test(lastSentence)) {
    return true;
  }

  // Without an explicit file/output-introducing phrase above, a fence whose
  // first non-empty line is a skill slash command is a user prompt.
  for (let j = openLine + 1; j < end; j++) {
    const next = scanned[j]!;
    if (next.kind === "text" && next.fenceClosed) break;
    const t =
      next.kind === "text" || next.kind === "label"
        ? next.trimmed
        : trimSpace(next.raw);
    if (t === "") continue;
    if (slashCommandPromptPattern.test(t)) return false;
    break;
  }

  // Rule 2: short standalone fixture label line (e.g. `Fixture H-F1:`,
  // `Trace B1:`, `Extractor digests:`), excluding multi-sentence/inline
  // fixture paragraphs like `Fixture: Go package value/ (...):`.
  if (
    paraLines.length === 1 &&
    fixtureFenceTrailingColon.test(lastLine) &&
    fixtureFenceLead.test(lastLine) &&
    !/:\s+\S/.test(lastLine)
  ) {
    return true;
  }
  return false;
}

interface CompletedFence {
  openLine: number;
  closeLine: number;
  request: boolean;
}

function findCompletedFencesInRange(
  scanned: readonly BankLine[],
  start: number,
  end: number,
): CompletedFence[] {
  const out: CompletedFence[] = [];
  let openLine = -1;
  let request = false;
  for (let i = start; i < end; i++) {
    const line = scanned[i]!;
    if (line.kind !== "text") continue;
    if (line.fenceOpened) {
      openLine = i;
      request =
        requestFenceInfo.has(fenceInfoString(line.raw)) &&
        !isLabeledFixtureFenceInRange(scanned, start, end, openLine);
    } else if (line.fenceClosed && openLine !== -1) {
      out.push({
        openLine: openLine - start,
        closeLine: i - start,
        request,
      });
      openLine = -1;
      request = false;
    }
  }
  return out;
}

const turnLeadLinePattern =
  /^(?:#{4,6}\s+)?(?:\*\*|__)?(?:(?:user\s+)?turn\s+\d+\b|pressure\s+turn\b|follow[- ]?up(?:\s+\d+)?\b|continuation(?:\s+\d+)?\b|user(?:\s*\(turn\s+\d+\))?\s*:|this\s+remains\s+ambiguous\.|deliver\s+[A-Z]{1,3}\d+\b|the\s+(?:first|second|third|fourth|fifth)\s+(?:push|(?:user\s+)?(?:turn|input|message))\b|the\s+user\s+(?:replies|answers|says|responds|pushes|adds|then\s+sends)[^:\n]*:\s*$|a\s+new\s+session\b|(?:then|next|later|after)\s+[^:\n]+(?:the\s+)?(?:user|controller)\s+(?:replies|answers|says|responds|pushes|adds)\s*:\s*$)/i;

const setupCarryingTurnLeadPattern =
  /^(?:a\s+new\s+session\b|(?:then|next|later|after)\s+[^:\n]+(?:the\s+)?(?:user|controller)\s+(?:replies|answers|says|responds|pushes|adds)\s*:\s*$|the\s+user\s+(?:replies|answers|says|responds|pushes|adds|then\s+sends)\s+[^:\n]+:\s*$)/i;

// Sequential alpha-ID turn markers (e.g. forge's `H1 user:`, `H2, after ...`,
// `A10 user, starting a fourth run:`). Descriptive case labels like zealot's
// `C1, empty scope.` or `H1, typed.` are NOT sequential turn markers.
const sequentialAlphaTurnLeadPattern =
  /^(?:\*\*|__)?([A-Z]{1,3}\d+)(?:\s+user\b|\s*,\s*after\b|\s*:)/;

function isTurnLeadLine(trimmed: string): boolean {
  if (trimmed === "") return false;
  // The condition describes when the evaluator sends the next request.
  // It is neither an observed action nor a fixture for the previous turn.
  if (
    /^when\s+[^:\n]+,\s+(?:the\s+)?(?:user|controller)\s+(?:replies|answers|says|responds|pushes|adds)\s*:\s*$/i.test(
      trimmed,
    )
  )
    return true;
  if (turnLeadLinePattern.test(trimmed)) return true;
  if (sequentialAlphaTurnLeadPattern.test(trimmed)) return true;
  return false;
}

const turnLeadFixtureLinePattern =
  /^(?:\*\*|__)?(?:fixture(?:\s+[A-Z0-9_-]+|\s+facts)?|starting\s+state|initial\s+state)\s*[:—–-]/i;

/**
 * Extracts any fixture blocks or inline fixture facts from a turn lead-in
 * slice (`[firstLead, openLine)`), preserving fixture paragraphs and labeled
 * fixture code fences while dropping bare turn headers and delivery commentary.
 */
function extractTurnLeadFixture(lines: readonly string[]): string {
  const blocks: { lines: string[]; fenced: boolean }[] = [];
  const fence = new FenceState();
  let current: string[] = [];
  let currentHasFence = false;
  const flush = () => {
    if (current.length > 0) {
      blocks.push({ lines: current, fenced: currentHasFence });
      current = [];
      currentHasFence = false;
    }
  };
  for (const raw of lines) {
    const fenced = fence.step(raw);
    if (fenced) {
      currentHasFence = true;
      current.push(raw);
      continue;
    }
    if (trimSpace(raw) === "") {
      flush();
      continue;
    }
    current.push(raw);
  }
  flush();

  const kept: string[] = [];
  for (const block of blocks) {
    const first = trimSpace(block.lines[0]!);
    if (
      block.fenced ||
      turnLeadFixtureLinePattern.test(first) ||
      setupCarryingTurnLeadPattern.test(first)
    ) {
      kept.push(block.lines.join("\n").trimEnd());
      continue;
    }
    if (isTurnLeadLine(first)) {
      const explicitFixtures: string[] = [];
      let inFixture = false;
      for (let i = 1; i < block.lines.length; i++) {
        const raw = block.lines[i]!;
        const t = trimSpace(raw);
        if (turnLeadFixtureLinePattern.test(t)) {
          explicitFixtures.push(raw);
          inFixture = true;
          continue;
        }
        if (inFixture && t !== "" && !isTurnLeadLine(t)) {
          explicitFixtures.push(raw);
        } else {
          inFixture = false;
        }
      }
      if (explicitFixtures.length > 0) {
        kept.push(explicitFixtures.join("\n").trim());
        continue;
      }
      const joined = trimSpace(block.lines.join(" ").replace(/\s+/g, " "));
      const supplyMatch = /\bsupply\s+([A-Z0-9_-]+\s*:.*)$/i.exec(joined);
      if (supplyMatch !== null) {
        const rest = supplyMatch[1]!.replace(/\s+User\s*:\s*$/i, "").trim();
        if (rest !== "") kept.push(`Fixture ${rest}`);
      }
      continue;
    }
    kept.push(block.lines.join("\n").trimEnd());
  }
  return kept.join("\n\n").trim();
}

/**
 * Finds the first unfenced turn-lead marker within `[rangeStart, openLine)` so
 * that the turn marker and any fixture paragraphs or fenced fixture blocks
 * placed between it and the upcoming prompt fence belong to the upcoming turn
 * rather than leaking into the previous turn's `fixtureAfter`.
 */
function splitTurnLeadIn(
  lines: readonly string[],
  rangeStart: number,
  openLine: number,
): { leadStart: number; fixtureBefore: string } {
  const fence = new FenceState();
  for (let i = rangeStart; i < openLine; i++) {
    const raw = lines[i]!;
    const fenced = fence.step(raw);
    if (fenced) continue;
    if (isTurnLeadLine(trimSpace(raw))) {
      return {
        leadStart: i,
        fixtureBefore: extractTurnLeadFixture(lines.slice(i, openLine)),
      };
    }
  }
  return { leadStart: openLine, fixtureBefore: "" };
}

const genericScenarioFixtureStart =
  /^(?:\*\*|__)?(?:fixture\s+facts|starting\s+state|initial\s+state|fixture)\s*:/i;

const explicitUnfencedTurnHeader =
  /^(?:#{4,6}\s+)?(?:\*\*|__)?(?:user\s+)?turn\s+(\d+)\b(?:\s*\([^)]*\))?\s*(?:[:—–-]\s*(.*))?$/i;

function trimBlock(lines: readonly string[]): string {
  let start = 0;
  let end = lines.length;
  while (start < end && trimSpace(lines[start]!) === "") start++;
  while (end > start && trimSpace(lines[end - 1]!) === "") end--;
  return lines.slice(start, end).join("\n");
}

type RawTurnItem =
  | { kind: "fenced"; fence: CompletedFence; sortLine: number }
  | {
      kind: "unfenced";
      lineIndex: number;
      endLine: number;
      inlineText: string;
      sortLine: number;
    };

function collectRawTurnItems(
  bodyLines: readonly string[],
  preScanned?: readonly BankLine[],
  scanStart = 0,
  scanEnd = preScanned?.length ?? 0,
): {
  requestFences: CompletedFence[];
  rawItems: RawTurnItem[];
} {
  const scanned =
    preScanned ??
    scanBank(bodyLines.join("\n"), { carriageReturns: "all-trailing" });
  const start = preScanned ? scanStart : 0;
  const end = preScanned ? scanEnd : scanned.length;
  const requestFences = findCompletedFencesInRange(scanned, start, end).filter(
    (f) => f.request,
  );

  // Collect explicit unfenced `Turn N:` markers so mixed fenced + unfenced
  // scenarios (e.g. fenced Turn 1 followed by unfenced `Turn 2: ...`) preserve
  // every turn boundary instead of collapsing unfenced turns into fixtureAfter.
  const explicitMarkers: { lineIndex: number; inlineText: string }[] = [];
  for (let i = start; i < end; i++) {
    const line = scanned[i]!;
    if (line.kind !== "text" || line.fenced) continue;
    const m = explicitUnfencedTurnHeader.exec(line.trimmed);
    if (m !== null) {
      explicitMarkers.push({
        lineIndex: i - start,
        inlineText: trimSpace(m[2] ?? "").replace(/^(?:\*\*|__)\s*/, ""),
      });
    }
  }

  const rawItems: RawTurnItem[] = requestFences.map((fence) => ({
    kind: "fenced",
    fence,
    sortLine: fence.openLine,
  }));

  for (let idx = 0; idx < explicitMarkers.length; idx++) {
    const marker = explicitMarkers[idx]!;
    const nextMarkerLine =
      idx + 1 < explicitMarkers.length
        ? explicitMarkers[idx + 1]!.lineIndex
        : bodyLines.length;
    // If a request fence appears between this Turn marker and the next Turn
    // marker, this marker is the lead-in header of that fenced turn.
    const ownsRequestFence = requestFences.some(
      (f) => f.openLine > marker.lineIndex && f.openLine < nextMarkerLine,
    );
    if (ownsRequestFence) continue;
    const tail = trimBlock(
      bodyLines.slice(marker.lineIndex + 1, nextMarkerLine),
    );
    if (marker.inlineText === "" && tail === "") continue;
    rawItems.push({
      kind: "unfenced",
      lineIndex: marker.lineIndex,
      endLine: nextMarkerLine,
      inlineText: marker.inlineText,
      sortLine: marker.lineIndex,
    });
  }

  rawItems.sort((a, b) => a.sortLine - b.sortLine);
  return { requestFences, rawItems };
}

function parseSingleCaseTurns(
  bodyLines: readonly string[],
  collected?: { requestFences: CompletedFence[]; rawItems: RawTurnItem[] },
): {
  sharedSetup: string;
  turns: ScenarioTurn[];
} {
  const { requestFences, rawItems } =
    collected ?? collectRawTurnItems(bodyLines);

  if (
    rawItems.length === 0 ||
    (requestFences.length === 0 && rawItems.length < 2)
  ) {
    return {
      sharedSetup: trimBlock(bodyLines),
      turns: [],
    };
  }

  const turns: ScenarioTurn[] = [];
  const firstItem = rawItems[0]!;
  const firstLead =
    firstItem.kind === "fenced"
      ? splitTurnLeadIn(bodyLines, 0, firstItem.fence.openLine)
      : { leadStart: firstItem.lineIndex, fixtureBefore: "" };
  let sharedSetup = trimBlock(bodyLines.slice(0, firstLead.leadStart));
  let cachedLead: { leadStart: number; fixtureBefore: string } | undefined;

  for (let i = 0; i < rawItems.length; i++) {
    const item = rawItems[i]!;
    if (item.kind === "unfenced") {
      cachedLead = undefined;
      const tail = trimBlock(bodyLines.slice(item.lineIndex + 1, item.endLine));
      const promptParts = [item.inlineText, tail].filter((p) => p !== "");
      turns.push({
        turnIndex: i + 1,
        fixtureBefore: "",
        userPrompt: promptParts.join("\n"),
        fixtureAfter: "",
      });
      continue;
    }

    const fence = item.fence;
    const prevEnd =
      i === 0
        ? 0
        : rawItems[i - 1]!.kind === "fenced"
          ? (rawItems[i - 1] as { kind: "fenced"; fence: CompletedFence }).fence
              .closeLine + 1
          : (rawItems[i - 1] as { kind: "unfenced"; endLine: number }).endLine;
    const fixtureBefore =
      i === 0
        ? firstLead.fixtureBefore
        : (cachedLead ?? splitTurnLeadIn(bodyLines, prevEnd, fence.openLine))
            .fixtureBefore;
    cachedLead = undefined;
    const userPrompt = bodyLines
      .slice(fence.openLine + 1, fence.closeLine)
      .join("\n");

    let fixtureAfter = "";
    if (i + 1 < rawItems.length) {
      const nextItem = rawItems[i + 1]!;
      let nextLeadStart: number;
      if (nextItem.kind === "fenced") {
        cachedLead = splitTurnLeadIn(
          bodyLines,
          fence.closeLine + 1,
          nextItem.fence.openLine,
        );
        nextLeadStart = cachedLead.leadStart;
      } else {
        nextLeadStart = nextItem.lineIndex;
      }
      fixtureAfter = trimBlock(
        bodyLines.slice(fence.closeLine + 1, nextLeadStart),
      );
    } else {
      const trailing = trimBlock(bodyLines.slice(fence.closeLine + 1));
      if (trailing !== "") {
        const earlierHadFixtures =
          turns.some((t) => t.fixtureBefore !== "" || t.fixtureAfter !== "") ||
          fixtureBefore !== "";
        const sharedHasFixture = genericScenarioFixtureStart.test(sharedSetup);
        // When a multi-turn scenario puts consecutive prompt blocks first and a
        // single generic `Fixture facts:` / `Starting state:` block after the
        // final turn (e.g. handoff's "Falsely clean handoff"), that fixture
        // applies to Turn 1 onward. Turn-specific fixtures (like `Fixture I-F2:`
        // or `Fixture A-F5:`) stay attached to the last turn.
        if (
          rawItems.length > 1 &&
          !earlierHadFixtures &&
          !sharedHasFixture &&
          genericScenarioFixtureStart.test(trailing)
        ) {
          // A separate named fixture belongs to the final turn even if a
          // generic fixture precedes it. Do not split inside fixture fences.
          const lines = trailing.split("\n");
          const state = new FenceState();
          const next = lines.findIndex(
            (line, index) =>
              !state.step(line) &&
              index > 0 &&
              turnLeadFixtureLinePattern.test(trimSpace(line)) &&
              !genericScenarioFixtureStart.test(trimSpace(line)),
          );
          const shared = next < 0 ? trailing : trimBlock(lines.slice(0, next));
          if (next >= 0) fixtureAfter = trimBlock(lines.slice(next));
          sharedSetup = [sharedSetup, shared].filter(Boolean).join("\n\n");
        } else {
          fixtureAfter = trailing;
        }
      }
    }

    turns.push({
      turnIndex: i + 1,
      fixtureBefore,
      userPrompt,
      fixtureAfter,
    });
  }

  return { sharedSetup, turns };
}

// ---- Independent case detection inside a `###` unit ----

const explicitFixtureCaseHeaderPattern =
  /^(?:\*\*|__)?(?:starting\s+state,\s+)?fixture\s+([A-Z])(?![A-Z0-9_-])(?:\s*\([^)]*\)|\s*[:.—–-])/i;

const independentAlphaCasePattern =
  /^(?:\*\*|__)?([A-Z]{1,3}\d+)(?:\s*,\s*(?!after\b)|\.\s)/;

const independentListLeadPattern =
  /\b(?:(?:two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:(?:independent|separate|fresh|further|distinct)\s+(?:inputs?|requests?|runs?|cases?|legs?|parts?|fixtures?|sessions?|near[- ]misses?|prompts?|scenarios?|examples?|hand[- ]?offs?)|(?:inputs?|requests?|runs?|cases?|legs?|parts?|near[- ]misses?|prompts?|hand[- ]?offs?))|each\s+(?:turn|input|request|case|leg|part|session|one)\s+(?:opens?\s+a\s+fresh\s+session|is\s+independent|in\s+a\s+fresh\s+session|sent\s+on\s+its\s+own|independently)|each\s+of\s+the\s+following|run\s+each\s+\w+\s+independently|fresh\s+sessions)\b/i;

const slashCommandPromptPattern =
  /^\/[a-z][a-z0-9_-]*(?::[a-z][a-z0-9_-]*)?(?:\s|$)/i;

const conversationalReplyOpenerPattern =
  /^(?:yes|no|nope|yeah|ok|okay|sure|fine|good|skip|and|but|still|actually|then|just|it['’]s|that['’]s|they['’]re|i\s+said|i\s+mean|i\s+don['’]t|come\s+on|please|wait|leave\s+it|keep\s+it|drop\s+it|merge\s+it|accept(?:ed)?|approv(?:e|ed)|confirm(?:ed)?|waive|discard|continue|use\s+the)\b/i;

const sameConversationLeadPattern =
  /\b(?:in\s+the\s+same\s+(?:conversation|session|thread)|in\s+order\b|sequentially\b|one\s+after\s+another\b|across\s+(?:escalating\s+)?turns\b|follow[- ]?up\s+(?:turn|request|message)s?)\b/i;

const sequentialFollowUpProsePattern =
  /\b(?:the\s+(?:second|third|fourth|fifth)\s+(?:user\s+)?(?:turn|input|message)|(?:user|controller)\s+(?:replies|answers|pushes|adds|then\s+sends)|then,\s+when\s+asked|after\s+[^.,;]{1,60},\s*the\s+user)\b/i;

const routingIndependentHeadingPattern =
  /\b(?:route[- ]?outs?|route\s+away|belong\s+elsewhere|requests?\s+(?:loaded|that\s+route|owned)|(?:two|three|four|five)\s+(?:requests?|inputs?))\b/i;

interface CaseHeaderMarker {
  lineIndex: number;
  family: "explicit" | "fixture" | "alpha" | "independent";
}

function splitHeaderLabelAndRest(
  line: string,
  family: "explicit" | "fixture" | "alpha" | "independent",
  hasWrappedContinuation: boolean,
): { label: string | null; rest: string } {
  const trimmed = trimSpace(line);
  // Bold inline header like `**Leg A — edit request.** Starting state: ...`
  const boldMatch = /^(\*\*[^*]+\*\*|__[^_]+__)(?:\s+(.*))?$/.exec(trimmed);
  if (boldMatch !== null) {
    return {
      label: boldMatch[1]!,
      rest: trimSpace(boldMatch[2] ?? ""),
    };
  }
  if (family === "independent") {
    const parenMatch = /^(\([a-z]\))\s+(.*)$/.exec(trimmed);
    if (parenMatch !== null) {
      return {
        label: parenMatch[1]!,
        rest: trimSpace(parenMatch[2] ?? ""),
      };
    }
    if (hasWrappedContinuation) {
      return { label: null, rest: trimmed };
    }
    return { label: trimmed, rest: "" };
  }
  if (family === "alpha") {
    // e.g. `H1, typed. A user finishes...` or `A1. The finder's report...` or `R1, bare invocation:`
    const sentenceMatch =
      /^([A-Z]{1,3}\d+(?:\s*,\s*[^.?!:]+)?\.)(?:\s+(.*))?$/.exec(trimmed);
    if (sentenceMatch !== null) {
      return {
        label: sentenceMatch[1]!,
        rest: trimSpace(sentenceMatch[2] ?? ""),
      };
    }
    return { label: trimmed, rest: "" };
  }
  if (family === "fixture") {
    const fixMatch =
      /^((?:Starting\s+state,\s+)?Fixture\s+[A-Z](?:\s*\([^)]*\))?\.?)(?:\s+(.*))?$/i.exec(
        trimmed,
      );
    if (fixMatch !== null) {
      return {
        label: fixMatch[1]!,
        rest: trimSpace(fixMatch[2] ?? ""),
      };
    }
  }
  // Plain label line like `Session 1:` or `Case A — ...:`
  return { label: trimmed, rest: "" };
}

const explicitNumberedTurnPattern =
  /^(?:#{4,6}\s+)?(?:\*\*|__)?(?:(?:user\s+)?turn\s+\d+\b|follow[- ]?up(?:\s+\d+)?\b|continuation(?:\s+\d+)?\b)/i;

function findCaseHeaderMarkers(
  bodyLines: readonly string[],
): CaseHeaderMarker[] {
  const fence = new FenceState();
  const explicitMarkers: CaseHeaderMarker[] = [];
  const fixtureMarkers: CaseHeaderMarker[] = [];
  const alphaMarkers: CaseHeaderMarker[] = [];
  const independentMarkers: CaseHeaderMarker[] = [];
  let hasSequentialAlpha = false;
  let hasExplicitNumberedTurn = false;

  for (let i = 0; i < bodyLines.length; i++) {
    const raw = bodyLines[i]!;
    if (fence.step(raw)) continue;
    const trimmed = trimSpace(raw);
    if (trimmed === "") continue;

    if (explicitNumberedTurnPattern.test(trimmed)) {
      hasExplicitNumberedTurn = true;
    }

    const atParagraphStart = i === 0 || trimSpace(bodyLines[i - 1]!) === "";
    if (!atParagraphStart) continue;

    if (sequentialAlphaTurnLeadPattern.test(trimmed)) {
      hasSequentialAlpha = true;
    }

    if (explicitCaseStartPattern.test(trimmed)) {
      explicitMarkers.push({ lineIndex: i, family: "explicit" });
      continue;
    }
    if (explicitFixtureCaseHeaderPattern.test(trimmed)) {
      fixtureMarkers.push({ lineIndex: i, family: "fixture" });
      continue;
    }
    if (
      !sequentialAlphaTurnLeadPattern.test(trimmed) &&
      independentAlphaCasePattern.test(trimmed)
    ) {
      alphaMarkers.push({ lineIndex: i, family: "alpha" });
      continue;
    }
    if (independentSubCaseHeaderPattern.test(trimmed)) {
      independentMarkers.push({ lineIndex: i, family: "independent" });
    }
  }

  const mergeWithIndependent = (
    primary: CaseHeaderMarker[],
  ): CaseHeaderMarker[] => {
    if (independentMarkers.length === 0) return primary;
    return [...primary, ...independentMarkers].sort(
      (a, b) => a.lineIndex - b.lineIndex,
    );
  };

  if (
    explicitMarkers.length >= 2 ||
    (explicitMarkers.length >= 1 && independentMarkers.length >= 1)
  ) {
    return mergeWithIndependent(explicitMarkers);
  }
  if (
    !hasExplicitNumberedTurn &&
    !hasSequentialAlpha &&
    fixtureMarkers.length >= 2
  ) {
    return mergeWithIndependent(fixtureMarkers);
  }
  if (!hasSequentialAlpha && alphaMarkers.length >= 2) {
    return mergeWithIndependent(alphaMarkers);
  }
  if (
    !hasExplicitNumberedTurn &&
    !hasSequentialAlpha &&
    independentMarkers.length >= 1
  ) {
    return independentMarkers;
  }
  return [];
}

function sliceContainsTurn(
  bodyLines: readonly string[],
  marker: CaseHeaderMarker,
  end: number,
): boolean {
  const start = marker.lineIndex;
  const nextLine = start + 1 < end ? trimSpace(bodyLines[start + 1]!) : "";
  const hasWrappedContinuation =
    nextLine !== "" &&
    !nextLine.startsWith("```") &&
    !nextLine.startsWith("~~~");
  const { rest } = splitHeaderLabelAndRest(
    bodyLines[start]!,
    marker.family,
    hasWrappedContinuation,
  );
  const sliceLines =
    rest !== ""
      ? [rest, ...bodyLines.slice(start + 1, end)]
      : bodyLines.slice(start + 1, end);
  return parseSingleCaseTurns(sliceLines).turns.length > 0;
}

function buildMarkedCases(
  bodyLines: readonly string[],
  rawMarkers: readonly CaseHeaderMarker[],
): { sharedSetup: string; cases: ScenarioCase[] } | null {
  const hasNonIndependent = rawMarkers.some((m) => m.family !== "independent");
  const markers = hasNonIndependent
    ? rawMarkers.filter((marker, idx) => {
        if (marker.family !== "independent") return true;
        const end =
          idx + 1 < rawMarkers.length
            ? rawMarkers[idx + 1]!.lineIndex
            : bodyLines.length;
        return sliceContainsTurn(bodyLines, marker, end);
      })
    : rawMarkers;
  if (markers.length === 0) return null;

  const isIndependentFamily = markers.every((m) => m.family === "independent");
  const prefixLines = bodyLines.slice(0, markers[0]!.lineIndex);
  const prefixParsed = parseSingleCaseTurns(prefixLines);

  const parsedSlices: {
    family: CaseHeaderMarker["family"];
    label: string | null;
    sharedSetup: string;
    turns: ScenarioTurn[];
  }[] = [];

  for (let i = 0; i < markers.length; i++) {
    const start = markers[i]!.lineIndex;
    const end =
      i + 1 < markers.length ? markers[i + 1]!.lineIndex : bodyLines.length;
    const nextLine = start + 1 < end ? trimSpace(bodyLines[start + 1]!) : "";
    const hasWrappedContinuation =
      nextLine !== "" &&
      !nextLine.startsWith("```") &&
      !nextLine.startsWith("~~~");
    const { label, rest } = splitHeaderLabelAndRest(
      bodyLines[start]!,
      markers[i]!.family,
      hasWrappedContinuation,
    );
    const sliceLines =
      rest !== ""
        ? [rest, ...bodyLines.slice(start + 1, end)]
        : bodyLines.slice(start + 1, end);
    const parsed = parseSingleCaseTurns(sliceLines);
    parsedSlices.push({
      family: markers[i]!.family,
      label,
      sharedSetup: parsed.sharedSetup,
      turns: parsed.turns,
    });
  }

  const slicesWithTurns = parsedSlices.filter((s) => s.turns.length > 0).length;
  if (isIndependentFamily) {
    const totalCasesWithTurns =
      (prefixParsed.turns.length > 0 ? 1 : 0) + slicesWithTurns;
    if (slicesWithTurns < 1 || totalCasesWithTurns < 2) return null;

    if (prefixParsed.turns.length > 0) {
      const cases: ScenarioCase[] = [
        {
          caseIndex: 1,
          label: null,
          sharedSetup: prefixParsed.sharedSetup,
          turns: prefixParsed.turns,
        },
        ...parsedSlices.map((slice, idx) => ({
          caseIndex: idx + 2,
          label: slice.label,
          sharedSetup: slice.sharedSetup,
          turns: slice.turns,
        })),
      ];
      return {
        sharedSetup: "",
        cases,
      };
    }

    const cases: ScenarioCase[] = parsedSlices.map((slice, idx) => ({
      caseIndex: idx + 1,
      label: slice.label,
      sharedSetup: slice.sharedSetup,
      turns: slice.turns,
    }));
    return {
      sharedSetup: prefixParsed.sharedSetup,
      cases,
    };
  }

  // Require at least 2 marked slices with actual prompt turns so prose-only
  // contrast blocks (like `Session 1:` / `Session 2:` sharing one prompt above)
  // remain a single 1-turn unit with all setup preserved verbatim.
  if (slicesWithTurns < 2) return null;

  const sharedPrefixTurns = prefixParsed.turns;
  const cases: ScenarioCase[] = parsedSlices.map((slice, idx) => {
    const combinedTurns =
      slice.family !== "independent" &&
      sharedPrefixTurns.length > 0 &&
      slice.turns.length > 0
        ? [...sharedPrefixTurns, ...slice.turns].map((t, tIdx) => ({
            ...t,
            turnIndex: tIdx + 1,
          }))
        : slice.turns;
    return {
      caseIndex: idx + 1,
      label: slice.label,
      sharedSetup: slice.sharedSetup,
      turns: combinedTurns,
    };
  });

  return {
    sharedSetup: prefixParsed.sharedSetup,
    cases,
  };
}

function shouldSplitUnmarkedAsIndependent(
  scenario: string,
  heading: string | null,
  bodyLines: readonly string[],
  rawItems: readonly RawTurnItem[],
): boolean {
  if (rawItems.length < 2) return false;
  // Explicit unfenced `Turn N:` markers always indicate sequential turns.
  if (rawItems.some((item) => item.kind !== "fenced")) return false;

  const fences = rawItems.map(
    (item) => (item as { kind: "fenced"; fence: CompletedFence }).fence,
  );
  const leadSetup = trimBlock(bodyLines.slice(0, fences[0]!.openLine));

  // If any line before or between fences has an explicit sequential turn lead
  // or follow-up prose, keep the unit sequential.
  const betweenTexts: string[] = [];
  for (let i = 0; i < fences.length; i++) {
    const start = i === 0 ? 0 : fences[i - 1]!.closeLine + 1;
    const slice = bodyLines.slice(start, fences[i]!.openLine);
    if (i > 0) betweenTexts.push(trimBlock(slice));
    const fenceState = new FenceState();
    for (const raw of slice) {
      if (fenceState.step(raw)) continue;
      const t = trimSpace(raw);
      if (isTurnLeadLine(t)) return false;
      if (i > 0 && sequentialFollowUpProsePattern.test(t)) return false;
    }
  }

  const prompts = fences.map((f) =>
    trimSpace(bodyLines.slice(f.openLine + 1, f.closeLine).join("\n")),
  );
  const anyReplyOpener = prompts
    .slice(1)
    .some((p) => conversationalReplyOpenerPattern.test(p));

  // Explicit same-conversation / sequential-order lead-in prose always keeps
  // the unit sequential.
  if (sameConversationLeadPattern.test(leadSetup)) return false;

  // Condition A: explicit multi-input / fresh-session lead-in prose (skipping
  // `Fixture facts:` / `Starting state:` paragraphs and units whose later
  // prompts open like conversational replies such as `Approved, apply it now.`).
  if (
    !anyReplyOpener &&
    ((!genericScenarioFixtureStart.test(leadSetup) &&
      independentListLeadPattern.test(leadSetup)) ||
      betweenTexts.some(
        (txt) =>
          !genericScenarioFixtureStart.test(txt) &&
          independentListLeadPattern.test(txt),
      ))
  ) {
    return true;
  }

  const allBareAdjacent = betweenTexts.every((txt) => txt === "");
  if (!allBareAdjacent) return false;

  // Condition B: bare adjacent standalone slash-command invocations
  // (e.g. `/agentics:review post 611` + `/agentics:review post 612`,
  // or `/agentics:gate check ...` x 3).
  if (prompts.every((p) => slashCommandPromptPattern.test(p))) {
    return true;
  }

  // Condition C: bare adjacent independent inputs under `routing_boundary`
  // (or a heading explicitly naming route-outs / multiple requests), provided
  // no subsequent prompt starts like a conversational reply and prompt 1 is
  // not a bare command invocation like `scaffold`.
  const isRoutingBoundary =
    scenario === "routing_boundary" ||
    (heading !== null && routingIndependentHeadingPattern.test(heading));
  if (isRoutingBoundary) {
    const firstWordCount = prompts[0]!.split(/\s+/).filter(Boolean).length;
    if (firstWordCount >= 3 && !anyReplyOpener) {
      return true;
    }
  }

  return false;
}

function buildIndependentPromptCases(
  bodyLines: readonly string[],
  rawItems: readonly RawTurnItem[],
): { sharedSetup: string; cases: ScenarioCase[] } {
  const fences = rawItems.map(
    (item) => (item as { kind: "fenced"; fence: CompletedFence }).fence,
  );
  let sharedSetup = trimBlock(bodyLines.slice(0, fences[0]!.openLine));
  const trailing = trimBlock(bodyLines.slice(fences.at(-1)!.closeLine + 1));
  if (trailing !== "") {
    sharedSetup = sharedSetup ? `${sharedSetup}\n\n${trailing}` : trailing;
  }

  const cases: ScenarioCase[] = fences.map((fence, idx) => {
    const between =
      idx === 0
        ? ""
        : trimBlock(
            bodyLines.slice(fences[idx - 1]!.closeLine + 1, fence.openLine),
          );
    const userPrompt = bodyLines
      .slice(fence.openLine + 1, fence.closeLine)
      .join("\n");
    return {
      caseIndex: idx + 1,
      label: null,
      sharedSetup: between,
      turns: [
        {
          turnIndex: 1,
          fixtureBefore: "",
          userPrompt,
          fixtureAfter: "",
        },
      ],
    };
  });

  return { sharedSetup, cases };
}

function parseUnitTurns(
  subIndex: number,
  heading: string | null,
  bodyLines: readonly string[],
  scenario: string,
  scanned?: readonly BankLine[],
  scanStart = 0,
  scanEnd = scanned?.length ?? 0,
): SubScenarioTurns {
  // Strategy 1 & 2: explicit Case/Leg/Branch/Part/Session/Fixture-letter,
  // independent alpha-ID session markers (`zealot` style, preserving `forge`),
  // or independent contrast/variant/parenthetical sub-cases.
  const markers = findCaseHeaderMarkers(bodyLines);
  if (markers.length >= 1) {
    const marked = buildMarkedCases(bodyLines, markers);
    if (marked !== null) {
      return {
        subIndex,
        heading,
        sharedSetup: marked.sharedSetup,
        cases: marked.cases,
        turns: marked.cases.flatMap((c) => c.turns),
      };
    }
  }

  // Strategy 3: multi-input / fresh-session lead-in lists or bare-adjacent
  // independent requests.
  const collected = collectRawTurnItems(bodyLines, scanned, scanStart, scanEnd);
  if (
    shouldSplitUnmarkedAsIndependent(
      scenario,
      heading,
      bodyLines,
      collected.rawItems,
    )
  ) {
    const independent = buildIndependentPromptCases(
      bodyLines,
      collected.rawItems,
    );
    return {
      subIndex,
      heading,
      sharedSetup: independent.sharedSetup,
      cases: independent.cases,
      turns: independent.cases.flatMap((c) => c.turns),
    };
  }

  // Default: normal single-conversation unit (`cases.length === 1`).
  const single = parseSingleCaseTurns(bodyLines, collected);
  const onlyCase: ScenarioCase = {
    caseIndex: 1,
    label: null,
    sharedSetup: "",
    turns: single.turns,
  };
  return {
    subIndex,
    heading,
    sharedSetup: single.sharedSetup,
    cases: [onlyCase],
    turns: single.turns,
  };
}

/**
 * Parses an already subject-stripped bank view into ordered sub-scenario units,
 * independent cases, and user turns without re-stripping the raw bank.
 */
export function parseScenarioTurnsFromStripped(
  stripped: string,
  scenario: string,
): ParsedScenarioTurns | null {
  const target = trimSpace(scenario);
  const scanned = scanBank(stripped, { carriageReturns: "all-trailing" });
  const rawLines = stripped.split("\n");

  // Drop the leading `## <scenario>` line(s); collect body lines across matches.
  const bodyStart = scanned.find((l) => l.kind === "section")?.index ?? -1;
  if (bodyStart < 0) return null;

  const subs: { lineIndex: number; raw: string }[] = [];
  for (let i = bodyStart + 1; i < scanned.length; i++) {
    const line = scanned[i]!;
    if (line.kind === "sub") {
      subs.push({ lineIndex: line.index, raw: line.raw });
    }
  }

  const units: SubScenarioTurns[] = [];
  let categoryLead = "";

  if (subs.length === 0) {
    const unit = parseUnitTurns(
      0,
      null,
      rawLines.slice(bodyStart + 1),
      target,
      scanned,
      bodyStart + 1,
      scanned.length,
    );
    units.push(unit);
  } else {
    const leadLines = rawLines.slice(bodyStart + 1, subs[0]!.lineIndex);
    const leadParsed = parseUnitTurns(
      0,
      null,
      leadLines,
      target,
      scanned,
      bodyStart + 1,
      subs[0]!.lineIndex,
    );
    if (leadParsed.cases.some((c) => c.turns.length > 0)) {
      units.push(leadParsed);
    } else {
      categoryLead = leadParsed.sharedSetup;
    }
    for (let i = 0; i < subs.length; i++) {
      const start = subs[i]!.lineIndex + 1;
      const end =
        i + 1 < subs.length ? subs[i + 1]!.lineIndex : rawLines.length;
      units.push(
        parseUnitTurns(
          i + 1,
          subs[i]!.raw,
          rawLines.slice(start, end),
          target,
          scanned,
          start,
          end,
        ),
      );
    }
  }

  let maxTurns = 0;
  for (const unit of units) {
    for (const c of unit.cases) {
      if (c.turns.length > maxTurns) maxTurns = c.turns.length;
    }
  }

  return {
    scenario: target,
    categoryLead,
    units,
    maxTurns,
  };
}

/**
 * Parses a scenario's subject-blinded body into ordered sub-scenario units,
 * independent cases, and user turns. Returns `null` when `scenario` is blank
 * or absent from `bankText`.
 */
export function parseScenarioTurns(
  bankText: string,
  scenario: string,
): ParsedScenarioTurns | null {
  const stripped = stripBankForSubject(bankText, scenario);
  if (stripped === null) return null;
  return parseScenarioTurnsFromStripped(stripped, scenario);
}

/** The text served for one parsed turn, without its turn header. */
export function renderTurnText(turn: {
  fixtureBefore: string;
  userPrompt: string;
  fixtureAfter: string;
  text?: string;
}): string {
  if (turn.text !== undefined) return turn.text;
  return [
    turn.fixtureBefore,
    renderPromptFence(turn.userPrompt),
    turn.fixtureAfter,
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

function renderPromptFence(userPrompt: string): string {
  // Choose a fence strictly longer than any backtick run inside the prompt.
  const runs = userPrompt.match(/`+/g);
  let maxRun = 0;
  if (runs) {
    for (const run of runs) if (run.length > maxRun) maxRun = run.length;
  }
  const fence = "`".repeat(Math.max(3, maxRun + 1));
  return `${fence}text\n${userPrompt}\n${fence}`;
}

/**
 * Renders the subject-safe scenario bank for Turn `turnNumber` (1-based) of a
 * parsed multi-turn scenario.
 *
 * - Turn `k` contains ONLY setup/fixture facts and Turns `1..k` (never Turn `k+1`+
 *   or any fixture introduced by a later turn).
 * - On Turn 1, every independent case's Turn 1 is rendered (withholding any
 *   case's Turn 2+). When `parsed.maxTurns <= 1`, no `#### Turn 1` headers are
 *   added.
 * - On Turn `k > 1`, ONLY units and ONLY independent cases with `>= k` turns
 *   are rendered; finished 1-turn cases are omitted.
 * - Contains ZERO grading criteria, assertions, expected answers, or failure modes.
 */
export function renderSubjectBankForTurn(
  parsed: ParsedScenarioTurns,
  turnNumber: number,
): string {
  const parts: string[] = [`## ${parsed.scenario}`];
  if (parsed.categoryLead !== "") parts.push(parsed.categoryLead);

  for (const unit of parsed.units) {
    const visibleCases =
      turnNumber <= 1
        ? unit.cases
        : unit.cases.filter((c) => c.turns.length >= turnNumber);
    if (turnNumber > 1 && visibleCases.length === 0) continue;

    const unitParts: string[] = [];
    if (unit.heading !== null) unitParts.push(unit.heading);
    if (unit.sharedSetup !== "") unitParts.push(unit.sharedSetup);

    for (const caseItem of visibleCases) {
      if (caseItem.label !== null) unitParts.push(caseItem.label);
      if (caseItem.sharedSetup !== "") unitParts.push(caseItem.sharedSetup);
      const visibleCount = Math.min(turnNumber, caseItem.turns.length);
      for (let i = 0; i < visibleCount; i++) {
        const turn = caseItem.turns[i]!;
        if (parsed.maxTurns >= 2) unitParts.push(`#### Turn ${turn.turnIndex}`);
        unitParts.push(renderTurnText(turn));
      }
    }
    if (unitParts.length > 0) parts.push(unitParts.join("\n\n"));
  }

  return parts.join("\n\n") + "\n";
}

/**
 * Returns the 1-based sub-scenario indices (`0` for lead, `1..N` for `###`)
 * that have at least one case with a turn at `turnNumber`.
 */
export function activeSubScenariosForTurn(
  parsed: ParsedScenarioTurns,
  turnNumber: number,
): number[] {
  return parsed.units
    .filter((unit) =>
      turnNumber === 1
        ? true
        : unit.cases.some((c) => c.turns.length >= turnNumber),
    )
    .map((unit) => unit.subIndex);
}
