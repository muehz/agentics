import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import path from "node:path";
import { isNotExist } from "../platform/fs-error.ts";
import { trimLeftSpaces, trimSpace } from "../encoding/text.ts";
import {
  parseAssertionItem,
  parseAssertionTier,
  scanBank,
  type BankLine,
} from "../bank/structure.ts";
import { EVALS_SKILLS_DIR } from "../repo/eval-paths.ts";
import { immediateDirs, readRepoFile, type Failure } from "./rules.ts";

const requiredBankHeadings = [
  "happy",
  "edge",
  "routing_boundary",
  "adversarial",
];

/** Repository-relative directory for pinned skill banks and their README. */
export const skillBankDir = EVALS_SKILLS_DIR;

/** Audits the scenario-bank README and every shipped skill's pinned bank. */
export function bankRules(repoRoot: string): Failure[] {
  const failures: Failure[] = [];
  const readme = `${skillBankDir}/README.md`;
  try {
    statSync(path.join(repoRoot, readme));
  } catch {
    failures.push({
      rule: "eval-bank-readme",
      path: readme,
      message: "scenario-bank directory README is missing",
    });
  }
  const skills = immediateDirs(repoRoot, "skills");
  if (skills.length === 0)
    throw new Error(
      "skills: no skill directories found — nothing to audit for eval banks",
    );
  for (const skill of skills)
    failures.push(...checkBankWithRoster(repoRoot, skill, skills));
  return failures;
}

/**
 * Checks only the named skill's bank. It reads the bank, the bank's tolerated
 * file when one exists, and the names of the directories under `skills/`, and
 * audits no other checkout file.
 */
export function checkBank(repoRoot: string, skill: string): Failure[] {
  return checkBankWithRoster(repoRoot, skill, undefined);
}

/**
 * One content violation of a bank, identified by the five fields a tolerated
 * file lists for it, with the message the rule reports.
 */
export interface BankViolation {
  rule: string;
  category: string;
  /** The sub-scenario title. */
  scenario: string;
  /** The first 16 hexadecimal characters of the SHA-256 of the normalised body. */
  digest: string;
  /** `/<name>` for a skill-name violation, and `-` for every other rule. */
  detail: string;
  message: string;
}

/**
 * Returns the named bank's content violations in report order, before its
 * tolerated file is applied. A missing bank has none.
 */
export function bankViolations(
  repoRoot: string,
  skill: string,
): BankViolation[] {
  const violations: BankViolation[] = [];
  for (const finding of bankFindings(repoRoot, skill, undefined) ?? [])
    if (finding.violation !== undefined) violations.push(finding.violation);
  return violations;
}

/**
 * A cycle preflight can run on a checkout that holds one bank and no skills
 * directory, so a missing directory is an empty roster rather than an error.
 */
function skillRoster(repoRoot: string): string[] {
  try {
    return immediateDirs(repoRoot, "skills");
  } catch (error) {
    if (isNotExist(error)) return [];
    throw error;
  }
}

/** One sub-scenario of a category: the unit every content check works on. */
interface SubScenario {
  category: string;
  title: string;
  body: string;
}

/**
 * A content failure together with the sub-scenario it was found in. The
 * sub-scenario stays attached so a caller can identify the violation by its
 * text rather than by its position in the bank.
 */
interface ContentViolation extends SubScenario {
  rule: string;
  message: string;
  /** The `<name>` of the reported `/<name>`; set only for a skill-name violation. */
  name?: string;
}

const leadTitle = "(lead)";
const untitledTitle = "(untitled)";

/** A failure of the bank itself; a content failure also carries its violation. */
interface BankFinding {
  failure: Failure;
  violation?: BankViolation;
}

function checkBankWithRoster(
  repoRoot: string,
  skill: string,
  knownRoster: string[] | undefined,
): Failure[] {
  const findings = bankFindings(repoRoot, skill, knownRoster);
  if (findings === undefined)
    return [
      {
        rule: "eval-bank-present",
        path: `${skillBankDir}/${skill}.md`,
        message: `missing pinned scenario bank for skill '${skill}'`,
      },
    ];
  return applyTolerated(repoRoot, skill, findings);
}

/** Reads and checks the bank; a missing bank is `undefined`. */
function bankFindings(
  repoRoot: string,
  skill: string,
  knownRoster: string[] | undefined,
): BankFinding[] | undefined {
  const bankRel = `${skillBankDir}/${skill}.md`;
  let text: string;
  try {
    text = readRepoFile(repoRoot, bankRel);
  } catch (error) {
    if (isNotExist(error)) return undefined;
    throw new Error(`skills: reading ${bankRel}: ${(error as Error).message}`, {
      cause: error,
    });
  }
  const findings: BankFinding[] = [];
  const fail = (rule: string, message: string) =>
    findings.push({ failure: { rule, path: bankRel, message } });
  // The runner matches headings exactly, including a retained carriage return.
  const scanned = scanBank(text, { carriageReturns: "keep" });
  const lines = scanned.map((line) => line.raw);
  const canonical = new Set(requiredBankHeadings);
  const seenCanonical = new Set<string>();
  const headings: { name: string; line: number }[] = [];
  let firstCanonical = -1;
  for (const line of scanned) {
    if (line.kind !== "section") continue;
    headings.push({ name: line.name, line: line.index });
    if (canonical.has(line.name)) {
      seenCanonical.add(line.name);
      if (firstCanonical === -1) firstCanonical = line.index;
    }
  }
  for (const heading of requiredBankHeadings) {
    if (!seenCanonical.has(heading))
      fail("eval-bank-heading", `missing required heading '## ${heading}'`);
  }
  const categories: { name: string; body: string }[] = [];
  for (const [i, heading] of headings.entries()) {
    if (!canonical.has(heading.name))
      fail(
        "eval-bank-category",
        `noncanonical top-level category heading '## ${heading.name}'`,
      );
    if (firstCanonical === -1 || heading.line < firstCanonical) continue;
    const end = headings[i + 1]?.line ?? lines.length;
    categories.push({
      name: heading.name,
      body: lines.slice(heading.line + 1, end).join("\n"),
    });
  }
  const acceptedSlashNames = new Set([
    ...(knownRoster ?? skillRoster(repoRoot)),
    ...declaredNonSkills(
      lines
        .slice(0, firstCanonical === -1 ? lines.length : firstCanonical)
        .join("\n"),
    ),
  ]);
  const seen = new Set<string>();
  const earlierBodies = new Map<string, SubScenario>();
  for (const category of categories) {
    if (!canonical.has(category.name)) continue;
    if (seen.has(category.name))
      fail(
        "eval-bank-heading-duplicate",
        `duplicate canonical heading '## ${category.name}'`,
      );
    seen.add(category.name);
    if (trimSpace(category.body) === "") {
      fail(
        "eval-bank-category-empty",
        `category '${category.name}' has an empty body`,
      );
      continue;
    }
    if (completedFenceCount(category.body) === 0) {
      fail(
        "eval-bank-category-request",
        `category '${category.name}' has no fenced user request`,
      );
      // The category failure already names the defect, so its sub-scenarios
      // are neither checked nor offered as the earlier side of a duplicate.
      continue;
    }
    const bareMultiPrompt = bareMultiPromptMessage(
      category.name,
      category.body,
    );
    if (bareMultiPrompt !== null)
      fail("eval-bank-bare-multi-prompt", bareMultiPrompt);
    for (const detail of categoryAssertionTierErrors(
      category.name,
      category.body,
    )) {
      fail("eval-bank-assertion-tier", detail);
    }
    for (const violation of contentViolations(
      subScenarios(category.name, category.body),
      acceptedSlashNames,
      earlierBodies,
    ))
      findings.push({
        failure: {
          rule: violation.rule,
          path: bankRel,
          message: violation.message,
        },
        violation: {
          rule: violation.rule,
          category: violation.category,
          scenario: violation.title,
          digest: bodyDigest(violation.body),
          detail: violation.name === undefined ? "-" : `/${violation.name}`,
          message: violation.message,
        },
      });
  }
  return findings;
}

/**
 * Hashes a sub-scenario body so that rewrapping its lines keeps the digest and
 * any other edit changes it. Only space, tab, carriage return and line feed
 * are whitespace here: a no-break space or a vertical tab is hashed as written.
 */
function bodyDigest(body: string): string {
  let normalised = "";
  let gap = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      gap = true;
      continue;
    }
    // A run becomes one space only between two kept characters, which also
    // removes the leading and trailing runs.
    if (gap && normalised !== "") normalised += " ";
    gap = false;
    normalised += ch;
  }
  return createHash("sha256")
    .update(normalised, "utf8")
    .digest("hex")
    .slice(0, 16);
}

const toleratedFields = ["rule", "category", "scenario", "digest", "detail"];
const toleratedRules = [
  "eval-bank-scenario-request",
  "eval-bank-scenario-criterion",
  "eval-bank-scenario-duplicate",
  "eval-bank-skill-name",
  "eval-bank-inventory-partial",
];

/**
 * Drops the violations the bank's tolerated file lists, then reports that
 * file's own failures after every failure of the bank.
 */
function applyTolerated(
  repoRoot: string,
  skill: string,
  findings: BankFinding[],
): Failure[] {
  const bankFailures = findings.map((finding) => finding.failure);
  const toleratedRel = `${skillBankDir}/${skill}.tolerated.tsv`;
  let text: string;
  try {
    text = readRepoFile(repoRoot, toleratedRel);
  } catch (error) {
    if (isNotExist(error)) return bankFailures;
    throw new Error(
      `skills: reading ${toleratedRel}: ${(error as Error).message}`,
      { cause: error },
    );
  }
  const lines = text.split("\n");
  // The text after a final line feed is not a line.
  if (lines[lines.length - 1] === "") lines.pop();
  const entries: { line: number; fields: string[]; used: boolean }[] = [];
  const malformed: Failure[] = [];
  const reject = (message: string) =>
    malformed.push({
      rule: "eval-bank-tolerated-format",
      path: toleratedRel,
      message,
    });
  if (dropCarriageReturn(lines[0] ?? "") !== toleratedFields.join("\t"))
    reject(
      `tolerated line 1 is not the header; expected ${toleratedFields.join(", ")} separated by tabs`,
    );
  for (let i = 1; i < lines.length; i++) {
    const fields = dropCarriageReturn(lines[i]!).split("\t");
    if (fields.length !== toleratedFields.length)
      reject(
        `tolerated line ${i + 1} has ${fields.length} fields; expected ${toleratedFields.length}`,
      );
    else if (!toleratedRules.includes(fields[0]!))
      reject(`tolerated line ${i + 1} names unknown rule '${fields[0]}'`);
    else entries.push({ line: i + 1, fields, used: false });
  }
  // A malformed file may have lost the entry an author meant, so none of its
  // entries is applied and none is called stale.
  if (malformed.length > 0) return [...bankFailures, ...malformed];
  const failures: Failure[] = [];
  for (const finding of findings) {
    const violation = finding.violation;
    const entry =
      violation === undefined
        ? undefined
        : entries.find(
            (candidate) =>
              !candidate.used &&
              candidate.fields[0] === violation.rule &&
              candidate.fields[1] === violation.category &&
              candidate.fields[2] === violation.scenario &&
              candidate.fields[3] === violation.digest &&
              candidate.fields[4] === violation.detail,
          );
    // An entry tolerates one violation, so a repeated entry is left stale.
    if (entry === undefined) failures.push(finding.failure);
    else entry.used = true;
  }
  for (const entry of entries)
    if (!entry.used)
      failures.push({
        rule: "eval-bank-tolerated-stale",
        path: toleratedRel,
        message: `tolerated entry ${entry.line} matches no violation; delete it`,
      });
  return failures;
}

function dropCarriageReturn(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

/**
 * Splits a category body into its sub-scenarios. Text before the first `###`
 * heading is shared setup unless it carries a request of its own.
 */
function subScenarios(category: string, body: string): SubScenario[] {
  const scanned = scanBank(body, { carriageReturns: "keep" });
  const lines = scanned.map((line) => line.raw);
  const starts: { title: string; line: number }[] = [];
  for (const line of scanned) {
    if (line.kind !== "sub") continue;
    starts.push({ title: line.title || untitledTitle, line: line.index });
  }
  const first = starts[0];
  if (first === undefined) return [{ category, title: leadTitle, body }];
  const result: SubScenario[] = [];
  const lead = lines.slice(0, first.line).join("\n");
  if (completedFenceCount(lead) > 0)
    result.push({ category, title: leadTitle, body: lead });
  for (const [i, start] of starts.entries()) {
    const end = starts[i + 1]?.line ?? lines.length;
    result.push({
      category,
      title: start.title,
      body: lines.slice(start.line + 1, end).join("\n"),
    });
  }
  return result;
}

/**
 * Reports one category's content violations by sub-scenario in file order.
 * `earlierBodies` carries the bodies already checked across the whole bank.
 */
function contentViolations(
  subs: SubScenario[],
  acceptedSlashNames: Set<string>,
  earlierBodies: Map<string, SubScenario>,
): ContentViolation[] {
  const facts = subs.map((sub) => bodyFacts(sub.body));
  const declaresInventory = facts.some((fact) => fact.inventory);
  const violations: ContentViolation[] = [];
  for (const [i, sub] of subs.entries()) {
    const fact = facts[i]!;
    const subject = `category '${sub.category}' sub-scenario '${sub.title}'`;
    const report = (rule: string, detail: string, name?: string) =>
      violations.push({
        ...sub,
        rule,
        message: `${subject} ${detail}`,
        ...(name === undefined ? {} : { name }),
      });
    if (completedFenceCount(sub.body) === 0)
      report("eval-bank-scenario-request", "has no fenced user request");
    if (!fact.criterion && !fact.inventory)
      report("eval-bank-scenario-criterion", "states no expected behaviour");
    const trimmed = trimSpace(sub.body);
    if (trimmed !== "") {
      const earlier = earlierBodies.get(trimmed);
      if (earlier === undefined) earlierBodies.set(trimmed, sub);
      else
        report(
          "eval-bank-scenario-duplicate",
          `repeats '${earlier.category}' sub-scenario '${earlier.title}'`,
        );
    }
    for (const name of fact.slashNames)
      if (!acceptedSlashNames.has(name))
        report(
          "eval-bank-skill-name",
          `names '/${name}', which is not a skill`,
          name,
        );
    if (declaresInventory && !fact.inventory)
      report(
        "eval-bank-inventory-partial",
        "has no assertion, but the category declares an inventory",
      );
  }
  return violations;
}

interface BodyFacts {
  criterion: boolean;
  inventory: boolean;
  slashNames: string[];
}

/** Reads a body's criterion line, assertion list and slash names, all outside fences. */
function bodyFacts(body: string): BodyFacts {
  const facts: BodyFacts = {
    criterion: false,
    inventory: false,
    slashNames: [],
  };
  let listing = false;
  for (const line of scanBank(body, { carriageReturns: "keep" })) {
    if (isFenced(line)) continue;
    const trimmed = trimSpace(line.raw);
    // An `Artifacts:` list uses the same item form, and the reader that grades
    // a scenario ends the assertion list there, so its items are no inventory.
    if (
      line.raw.startsWith("#") ||
      (line.kind === "label" &&
        (line.label === "Artifacts" || line.label === "Workspace"))
    )
      listing = false;
    else if (line.kind === "label") listing = true;
    else if (listing && isAssertionItem(trimmed)) facts.inventory = true;
    if (isCriterionLine(trimmed)) facts.criterion = true;
    for (const name of slashNames(line.raw))
      if (!facts.slashNames.includes(name)) facts.slashNames.push(name);
  }
  return facts;
}

/** A fence marker or a line inside a fence; the scan reports both as fenced text. */
function isFenced(line: BankLine): boolean {
  return line.kind === "text" && line.fenced;
}

function isAssertionItem(trimmed: string): boolean {
  const item = parseAssertionItem(trimmed);
  if (item === null || item.id === "" || item.text === "") return false;
  const parsed = parseAssertionTier(item.text);
  return parsed.ok && parsed.text !== "";
}

/** Reports malformed assertion tier tags inside unfenced `Assertions:` lists across a category. */
function categoryAssertionTierErrors(category: string, body: string): string[] {
  const errors: string[] = [];
  let title = leadTitle;
  let listing = false;
  for (const line of scanBank(body, { carriageReturns: "keep" })) {
    if (isFenced(line)) continue;
    if (line.kind === "sub") {
      title = line.title || untitledTitle;
      listing = false;
      continue;
    }
    const trimmed = trimSpace(line.raw);
    if (
      line.raw.startsWith("#") ||
      (line.kind === "label" &&
        (line.label === "Artifacts" || line.label === "Workspace"))
    ) {
      listing = false;
      continue;
    }
    if (line.kind === "label") {
      listing = true;
      continue;
    }
    if (!listing || !trimmed.startsWith("- **")) continue;
    const item = parseAssertionItem(trimmed);
    if (item === null || item.id === "") continue;
    const parsed = parseAssertionTier(item.text);
    const subject = `category '${category}' sub-scenario '${title}'`;
    if (!parsed.ok) {
      errors.push(`${subject} assertion '${item.id}' has ${parsed.error}`);
    } else if (parsed.explicit && parsed.text === "") {
      errors.push(
        `${subject} assertion '${item.id}' has tier tag '[${parsed.tier}]' with no assertion text`,
      );
    }
  }
  return errors;
}

const listMarkers = ["- ", "* ", "+ "];
const criterionLabels = [
  "Correct behavior",
  "Correct behaviour",
  "Expected",
  "Pass",
  "Fail",
  "Failure",
  "Failures",
];
// A label may carry a short qualifier such as "(turn 2)" before its colon. The
// limit keeps a sentence that merely opens with a label word from counting.
const criterionQualifierLimit = 40;

function criterionQualifier(trimmed: string): string | null {
  let text = trimmed;
  const marker = listMarkers.find((candidate) => text.startsWith(candidate));
  if (marker !== undefined) text = trimLeftSpaces(text.slice(marker.length));
  if (text.startsWith("**")) text = text.slice(2);
  for (const label of criterionLabels) {
    if (!text.startsWith(label)) continue;
    const colon = text.indexOf(":", label.length);
    if (colon === -1) continue;
    const qualifier = text.slice(label.length, colon);
    // Counted in code points, so both implementations agree on non-ASCII text.
    if (Array.from(qualifier).length <= criterionQualifierLimit)
      return qualifier;
  }
  return null;
}

function isCriterionLine(trimmed: string): boolean {
  return criterionQualifier(trimmed) !== null;
}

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

interface CompletedFence {
  openLine: number;
  closeLine: number;
  request: boolean;
}

const fixtureFenceLead =
  /^(?:\*\*|__)?(?:fixture\b|sample\s+(?:log|output|file|data|event|payload|input|response|config)\b|example\s+(?:log|output|file|data|event|payload|input|response|config)\b|trace\b|transcript\b|excerpt\b|extractor\s+digests?\b|reviewer\s+outputs?\b|build\s+log\b|log\s+output\b|file\s+contents?\b|contents?\s+of\b)/i;
const fixtureFenceTrailingColon = /:\s*(?:\*\*|__)?$/;
const promptFenceLead =
  /\b(?:user|prompt|request|scenario|case|turn|follow[- ]?up)\b/i;

function isLabeledFixtureFence(
  scanned: readonly BankLine[],
  openLine: number,
): boolean {
  for (let i = openLine - 1; i >= 0; i--) {
    const prev = scanned[i]!;
    if (isFenced(prev)) return false;
    const trimmed = trimSpace(prev.raw);
    if (trimmed === "") continue;
    if (prev.kind === "sub" || prev.kind === "section") return false;
    if (!fixtureFenceTrailingColon.test(trimmed)) return false;
    if (promptFenceLead.test(trimmed)) return false;
    return fixtureFenceLead.test(trimmed);
  }
  return false;
}

function completedFences(scanned: readonly BankLine[]): CompletedFence[] {
  const out: CompletedFence[] = [];
  let openLine = -1;
  let request = false;
  for (const line of scanned) {
    if (line.kind !== "text") continue;
    if (line.fenceOpened) {
      openLine = line.index;
      request =
        requestFenceInfo.has(fenceInfoString(line.raw)) &&
        !isLabeledFixtureFence(scanned, openLine);
    } else if (line.fenceClosed && openLine !== -1) {
      out.push({ openLine, closeLine: line.index, request });
      openLine = -1;
      request = false;
    }
  }
  return out;
}

const bareScenarioDivider =
  /^(?:[-*_]{3,}|(?:\*\*|__)(?:[Ss]cenario|[Pp]rompt|[Cc]ase)\b.*(?:\*\*|__):?$|(?:Scenario|Prompt|Case)\s+(?:\d+|[A-Z]\b|[A-Z]\d+)(?:\s*[:.—–-]|$))/;
const sequentialTurnMarker =
  /^(?:\*\*|__)?(?:turn\s+\d+|follow[- ]?up\b|continuation\b|[A-Z]{1,3}\d+\s*(?:user\b|[,:(—–-]))/i;

/**
 * Flags categories that place multiple independent bare prompts under one
 * `## <category>` heading without `###` sub-headings, or mix bare prompts
 * before `###` sub-headings with an `Assertions:` inventory. Legitimate
 * multi-turn single scenarios (with turn labels or turn-qualified criteria)
 * and single-prompt categories with fixture code blocks are accepted.
 */
function bareMultiPromptMessage(category: string, body: string): string | null {
  const scanned = scanBank(body, { carriageReturns: "keep" });
  const requestFences = completedFences(scanned).filter((f) => f.request);
  const firstSub = scanned.find((line) => line.kind === "sub");
  const hasInventory = bodyFacts(body).inventory;

  if (firstSub !== undefined) {
    const leadRequests = requestFences.filter(
      (f) => f.closeLine < firstSub.index,
    );
    if (leadRequests.length === 0) return null;
    const leadText = scanned
      .slice(0, firstSub.index)
      .map((line) => line.raw)
      .join("\n");
    const leadHasInventory = bodyFacts(leadText).inventory;
    if (leadRequests.length >= 2 || (leadHasInventory && hasInventory))
      return `category '${category}' mixes bare prompts before '###' sub-headings with an Assertions: inventory; move each prompt under its own '###' sub-heading`;
    return null;
  }

  if (requestFences.length < 2) return null;

  let sawNonTurnBetweenCriterion = false;
  let sawBareDivider = false;
  let sawTurnMarker = false;
  const firstClose = requestFences[0]!.closeLine;
  const lastOpen = requestFences[requestFences.length - 1]!.openLine;

  for (const line of scanned) {
    if (isFenced(line)) continue;
    const trimmed = trimSpace(line.raw);
    if (trimmed === "") continue;
    const qualifier = criterionQualifier(trimmed);
    if (qualifier !== null && /\bturn\b/i.test(qualifier)) sawTurnMarker = true;
    if (sequentialTurnMarker.test(trimmed)) sawTurnMarker = true;
    if (line.index > firstClose && line.index < lastOpen) {
      if (qualifier !== null && !/\bturn\b/i.test(qualifier))
        sawNonTurnBetweenCriterion = true;
      if (bareScenarioDivider.test(trimmed)) sawBareDivider = true;
    }
  }

  if (sawBareDivider)
    return `category '${category}' has multiple bare prompts without '###' sub-headings; use '###' sub-headings for each sub-scenario`;
  if (sawNonTurnBetweenCriterion && !sawTurnMarker)
    return `category '${category}' has multiple bare prompts separated by expected-behavior criteria without '###' sub-headings; give each sub-scenario a '###' heading`;
  if (hasInventory && !sawTurnMarker)
    return `category '${category}' has multiple bare prompts with a shared Assertions: inventory and no '###' sub-headings; give each sub-scenario a '###' heading with its own Assertions: list`;
  return null;
}

/** Returns the contents of the inline-code spans that open and close on one line. */
function codeSpans(line: string): string[] {
  const spans: string[] = [];
  const runEnd = (from: number) => {
    let end = from;
    while (line[end] === "`") end++;
    return end;
  };
  let i = 0;
  while (i < line.length) {
    if (line[i] !== "`") {
      i++;
      continue;
    }
    const contentStart = runEnd(i);
    const width = contentStart - i;
    // A span closes at the next backtick run of the same width.
    let close = -1;
    let j = contentStart;
    while (j < line.length) {
      if (line[j] !== "`") {
        j++;
        continue;
      }
      const end = runEnd(j);
      if (end - j === width) {
        close = j;
        break;
      }
      j = end;
    }
    if (close === -1) {
      i = contentStart;
      continue;
    }
    spans.push(line.slice(contentStart, close));
    i = close + width;
  }
  return spans;
}

// The name must end at a space or at the end of the span, so a path such as
// `/tmp/file` is not read as a skill invocation. The plugin-qualified forms
// `/agentics:<name>` and Codex's `$agentics:<name>` name the same skill.
const slashName = /^(?:\/(?:agentics:)?|\$agentics:)([a-z][a-z0-9-]*)(?: |$)/;

function slashNames(line: string): string[] {
  const names: string[] = [];
  for (const span of codeSpans(line)) {
    const name = slashName.exec(span)?.[1];
    if (name !== undefined) names.push(name);
  }
  return names;
}

const nonSkillsPrefix = "Not skills:";
const nonSkillName = /^\/([a-z][a-z0-9-]*)$/;

/** Reads the slash names a bank's header declares as deliberately not skills. */
function declaredNonSkills(header: string): string[] {
  const names: string[] = [];
  for (const line of scanBank(header, { carriageReturns: "keep" })) {
    if (isFenced(line) || !line.raw.startsWith(nonSkillsPrefix)) continue;
    for (const entry of line.raw.slice(nonSkillsPrefix.length).split(",")) {
      const name = nonSkillName.exec(trimSpace(entry))?.[1];
      if (name !== undefined) names.push(name);
    }
  }
  return names;
}

function completedFenceCount(body: string): number {
  let count = 0;
  for (const line of scanBank(body, { carriageReturns: "keep" }))
    if (line.kind === "text" && line.fenceClosed) count++;
  return count;
}
