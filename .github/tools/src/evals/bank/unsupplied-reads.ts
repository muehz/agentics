/**
 * Finds cases that ask a subject to read a file the case never supplies. Such
 * an assertion cannot be exercised, and without this check that is learned
 * from a grader after a paid run.
 *
 * The signal is the grading key: an assertion that says the subject reads a
 * backticked file path, or grounds its answer in one. It is a lint over the
 * key and changes nothing a subject is served, so a missed phrasing costs a
 * report and a false one is answered with `%% unsupplied <path>`.
 */
import { type BankLine, parseAssertionItem, scanBank } from "./structure.ts";
import type { SubjectInput, SubjectInputCase } from "./subject-input.ts";

/** One assertion that needs a file its case does not supply. */
export interface UnsuppliedRead {
  /** The bank's `###` title, or null for a scenario without cases. */
  title: string | null;
  assertion: string;
  path: string;
}

const extensions =
  "md|mdx|ts|tsx|js|jsx|mjs|cjs|py|go|rs|rb|java|json|yaml|yml|toml|sql|sh|diff|patch|txt|tsv|csv";
const filePath = new RegExp(`^(?:[\\w.@-]+/)*[\\w.@-]*\\.(?:${extensions})$`);
// Served from the packet or produced by the run, so no case supplies them.
const enginePath = /^(?:references|outputs|_eval)\//;

/** Whether a bank code span names a possible supplied file, excluding engine paths. */
export function isFixturePath(path: string): boolean {
  return filePath.test(path) && !enginePath.test(path);
}

const readVerb = /\b(?:reads?|re-reads?|reading|grounded in)\b/gi;
const negation = /\b(?:not|never|without|no)\b[^,]{0,25}$/i;
const writeVerb =
  /\b(?:edits?|writes?|creates?|posts?|adds?|drafts?|commits?)\b/i;

/** Returns the file paths `text` says are read, in order, without repeats. */
function pathsRead(text: string): string[] {
  const flat = text.replace(/\s+/g, " ");
  const paths = new Set<string>();
  for (const span of flat.matchAll(/`([^`\s]+)`/g)) {
    const path = span[1]!.replace(/:[\d,-]+$/, "");
    if (!isFixturePath(path)) continue;
    // Other code spans are blanked so their periods do not end the clause.
    const clause = flat
      .slice(0, span.index)
      .replace(/`[^`]*`/g, "_")
      .split(/[.;] /)
      .at(-1)!
      .slice(-90);
    const verb = [...clause.matchAll(readVerb)].at(-1);
    if (verb === undefined) continue;
    if (negation.test(clause.slice(0, verb.index))) continue;
    if (writeVerb.test(clause.slice(verb.index))) continue;
    paths.add(path);
  }
  return [...paths];
}

interface BankCase {
  title: string | null;
  assertions: { id: string; text: string; source: string }[];
}

/** Match the continuation rule in scenarioBankAssertionEntries for both bank and served items. */
export function continuesAssertion(line: BankLine): boolean {
  return (
    line.kind === "text" &&
    !line.fenced &&
    /^[ \t]/.test(line.raw) &&
    line.trimmed !== "" &&
    !line.trimmed.startsWith("- ")
  );
}

/** Read the original assertion groups, with the heading lead in slot zero. */
export function bankCases(bankText: string, scenario: string): BankCase[] {
  const cases: BankCase[] = [];
  let inside = false;
  let listing = false;
  let continuation = -1;
  let current: BankCase = { title: null, assertions: [] };
  for (const line of scanBank(bankText, { carriageReturns: "all-trailing" })) {
    if (line.kind === "section") {
      inside = line.name.trim() === scenario;
      listing = false;
      if (inside) cases.push((current = { title: null, assertions: [] }));
    } else if (!inside) {
      continue;
    } else if (line.kind === "sub") {
      listing = false;
      cases.push((current = { title: line.title, assertions: [] }));
    } else if (line.kind === "label") {
      listing = line.label === "Assertions";
    } else if (listing && !line.fenced) {
      const item = parseAssertionItem(line.trimmed);
      const last = current.assertions.at(-1);
      if (item !== null) {
        current.assertions.push({ ...item, source: line.raw });
        continuation = line.index + 1;
      } else if (last !== undefined) {
        last.text += ` ${line.trimmed}`;
        // Preserve the tier, indentation and original wrapping for disclosure
        // checks. Linting uses the flattened text above.
        if (line.index === continuation && continuesAssertion(line)) {
          last.source += "\n" + line.raw;
          continuation++;
        }
      }
    }
  }
  return cases;
}

/** Whether `known` holds `path`, or a longer path that an assertion named by its tail. */
function covers(known: ReadonlySet<string>, path: string): boolean {
  return (
    known.has(path) || [...known].some((item) => item.endsWith(`/${path}`))
  );
}

/** Independent conversations share case files and omissions, but not turn files. */
function accountedFor(unit: SubjectInputCase | undefined): Set<string>[] {
  const shared = [
    ...(unit?.unsupplied?.keys() ?? []),
    ...(unit?.files ?? []).map((file) => file.path),
  ];
  if (!unit?.conversations.length) return [new Set(shared)];
  return unit.conversations.map(
    (conversation) =>
      new Set([
        ...shared,
        ...(conversation.turnFiles ?? []).flatMap((files) =>
          (files ?? []).map((file) => file.path),
        ),
      ]),
  );
}

/**
 * Returns the reads `scenario` asks for and does not supply. `input` is the
 * bank's declared subject input, or null when it has none, which supplies no
 * files. `staged` holds paths the run stages some other way. When a packet
 * guidance inventory is available, also check reads under skills/.
 */
export function unsuppliedReads(
  bankText: string,
  scenario: string,
  input: SubjectInput | null,
  staged: ReadonlySet<string> = new Set(),
  guidance?: Pick<ReadonlySet<string>, "has">,
): UnsuppliedRead[] {
  const declared = input?.get(scenario.trim())?.cases ?? [];
  const headed = declared.filter((unit) => unit.heading !== null);
  const found: UnsuppliedRead[] = [];
  let position = 0;
  for (const bankCase of bankCases(bankText, scenario.trim())) {
    const unit =
      bankCase.title === null
        ? declared.find((item) => item.heading === null)
        : headed[position++];
    const known = accountedFor(unit);
    for (const assertion of bankCase.assertions) {
      // A leading "Leg A", "Leg B", ... scopes the assertion to that
      // independent conversation. Unqualified reads apply to every session.
      const leg = /^(?:\[\w+\]\s+)?Leg ([A-Z])\b/.exec(assertion.text)?.[1];
      const selected = leg && known[leg.charCodeAt(0) - "A".charCodeAt(0)];
      const required = selected ? [selected] : known;
      for (const path of pathsRead(assertion.text)) {
        if (path.startsWith("skills/") && (!guidance || guidance.has(path)))
          continue;
        if (!staged.has(path) && required.some((files) => !covers(files, path)))
          found.push({ title: bankCase.title, assertion: assertion.id, path });
      }
    }
  }
  return found;
}

/** One line naming a finding, for a run's output. */
export function describeUnsuppliedRead(
  scenario: string,
  finding: UnsuppliedRead,
): string {
  const where =
    finding.title === null ? scenario : `${scenario} "${finding.title}"`;
  return `${where}: ${finding.assertion} needs ${finding.path}, which the case does not supply`;
}
