/** Check the grader's governing passages and its own packet-reader receipts. */
import { parseAssertionItem, scanBank } from "../bank/structure.ts";
import {
  isJSONNumber,
  parseStrict,
  type JSONValue,
} from "../encoding/json-read.ts";
import { digest } from "../evidence/validate.ts";
import {
  ownedTargetPrefix,
  type ReaderReceiptSummary,
} from "../reader/coverage.ts";
import { pagesFor } from "../reader/paging.ts";
import type {
  CriterionDeclarations,
  CriterionEvidence,
} from "../results/criterion-evidence.ts";
import type { CriterionSources } from "./criterion-sources.ts";
import type { SubjectCaseEvidence } from "./grading-evidence.ts";
import { markdownQuotes } from "./quote-match.ts";

/** The subject determines which additional references are relevant, never whether the grader read them. */
export function requiredGuidance(
  target: string | undefined,
  summaries: readonly (ReaderReceiptSummary | undefined)[],
) {
  const required = new Set<string>();
  if (target) {
    required.add(target);
    const prefix = ownedTargetPrefix([target]);
    for (const summary of summaries) {
      if (!summary?.available || !prefix) continue;
      for (const file of summary.files)
        if (file.path.startsWith(prefix)) required.add(file.path);
    }
  }
  return [...required].sort();
}

type Matcher = ReturnType<typeof markdownQuotes>;
type Reader = { log: string | null; pageBytes: number };
type Receipt = Record<string, JSONValue>;
type Coverage = CriterionDeclarations & { reads: "observed" | "unobserved" };

function integer(value: JSONValue | undefined) {
  return isJSONNumber(value) && /^\d+$/.test(value.text)
    ? Number(value.text)
    : NaN;
}

// A subject summary unions pages and keeps the first hash and maximum page
// count. Inspect each raw receipt so a later read cannot conceal a conflict.
function graderReads(reader: Reader, sources: CriterionSources) {
  const served = new Map<string, Receipt[]>();
  let started = false;
  let invalid = false;
  try {
    for (const line of reader.log?.split("\n") ?? []) {
      if (!line) continue;
      const event = parseStrict(Buffer.from(line));
      if (
        !event ||
        typeof event !== "object" ||
        Array.isArray(event) ||
        isJSONNumber(event) ||
        typeof event.tool !== "string"
      ) {
        invalid = true;
        break;
      }
      if (event.tool === "start") {
        if (integer(event.pageBytes) !== reader.pageBytes) invalid = true;
        started = true;
      }
      if (event.tool !== "read_packet_file" || event.ok !== true) continue;
      if (typeof event.path !== "string") {
        invalid = true;
        break;
      }
      const records = served.get(event.path) ?? [];
      records.push(event);
      served.set(event.path, records);
    }
  } catch {
    invalid = true;
  }

  function check(source: string) {
    if (invalid) return "reader_contradiction";
    if (!started) return "reader_unavailable";
    const records = served.get(source);
    if (!records) return "reader_unread";
    const frozen = sources.read(source);
    if (!frozen) return "reader_contradiction";
    // The packet reader pages and hashes the text it decodes, so malformed
    // UTF-8 is measured as the U+FFFD it serves. Citations still bind to the
    // frozen bytes.
    const bytes = Buffer.from(frozen.toString("utf8"));
    const hash = digest(bytes);
    const pages = pagesFor(bytes, Buffer.byteLength(source), reader.pageBytes);
    const seen = new Set<number>();
    for (const record of records) {
      const page = integer(record.page);
      const range = pages[page - 1];
      if (
        !range ||
        integer(record.pages) !== pages.length ||
        record.sha256 !== hash ||
        (record.bytes !== undefined &&
          integer(record.bytes) !== range.end - range.start)
      )
        return "reader_contradiction";
      seen.add(page);
    }
    if (seen.size !== pages.length) return "reader_partial";
  }
  return { started: started && !invalid, check };
}

/** Scope grading-key passages to the original case numbers, including sliced banks. */
export function bankRuleScope(
  bank: string,
  ids: readonly string[],
  cases: readonly SubjectCaseEvidence[],
) {
  const matcher = (text: string) => markdownQuotes(text, { prompts: true });
  // The runner adds the tags, which would make the notes between them HTML.
  const messages = new Map(
    cases.map(({ id, turns }) => [
      id,
      turns.map(({ message }) =>
        matcher(message.replaceAll(/^<\/?context>$/gm, "")),
      ),
    ]),
  );
  const numbered = ids.filter((id) => id !== "s0");
  const lines = bank.split(/\r?\n/);
  const scanned = scanBank(bank, { carriageReturns: "all-trailing" });
  const section = scanned.findIndex((line) => line.kind === "section");
  const starts = scanned
    .slice(section)
    .filter((line) => line.kind === "sub")
    .map((line) => line.index);
  const leadEnd = starts[0] ?? lines.length;
  const leadCase = cases.some(({ id }) => id === "s0" || id.startsWith("s0."));
  const sharedEnd =
    scanned
      .slice(section, leadEnd)
      .find(
        (line) =>
          line.kind === "label" || (leadCase && line.kind === "section"),
      )?.index ?? leadEnd;
  const common = matcher(lines.slice(0, sharedEnd).join("\n"));
  const units = new Map<string, { text: Matcher; assertions: Matcher[] }>();
  for (const [index, start] of [section, ...starts].entries()) {
    const end = starts[index] ?? lines.length;
    const id =
      index === 0 ? "s0" : numbered.length ? numbered[index - 1] : `s${index}`;
    if (!id) continue;
    const assertions: string[] = [];
    let inAssertions = false;
    let continuation = false;
    for (const line of scanned.slice(start, end)) {
      if (line.kind === "label") inAssertions = line.label === "Assertions";
      if (!inAssertions || line.kind !== "text" || line.fenced) {
        continuation = false;
        continue;
      }
      // Match the bank inventory's indented continuations but keep the exact bytes.
      if (parseAssertionItem(line.trimmed)) {
        assertions.push(lines[line.index]!);
        continuation = true;
      } else if (
        continuation &&
        line.trimmed &&
        /^[ \t]/.test(line.raw) &&
        !line.trimmed.startsWith("- ")
      ) {
        assertions[assertions.length - 1] += "\n" + lines[line.index]!;
      } else continuation = false;
    }
    units.set(id, {
      text: matcher(lines.slice(start, end).join("\n")),
      assertions: assertions.map(matcher),
    });
  }

  return (
    { case: id, turn }: CriterionEvidence["observation"],
    quote: string,
  ) => {
    if (common(quote)) return true;
    const base = id.split(".")[0]!;
    const unit = units.get(base);
    if (!unit?.text(quote)) return false;
    const turns = messages.get(id);
    // Assertions govern the whole case. A request inside a shared block must
    // also have reached this particular conversation by the observed turn.
    return (
      (base === id && turns?.length === 1) ||
      unit.assertions.some((matches) => matches(quote)) ||
      turns?.slice(0, turn).some((matches) => matches(quote))
    );
  };
}

function ruleGap(
  entry: CriterionEvidence,
  sources: CriterionSources,
  guidance: ReadonlySet<string>,
  bankRule: ReturnType<typeof bankRuleScope>,
  matchers: Map<string, Matcher>,
) {
  const kinds = new Set(entry.rules.map((rule) => rule.kind));
  if (!kinds.has("rubric")) return { code: "missing_rubric" };
  if (entry.basis === "bank" && !kinds.has("bank"))
    return { code: "missing_bank" };
  if (entry.basis === "skill" && !kinds.has("guidance"))
    return { code: "missing_guidance" };
  for (const { kind, source, quote } of entry.rules) {
    if (
      kind === "guidance"
        ? !guidance.has(source)
        : source !== `_eval/${kind}.md`
    )
      return sources.failure("rule_source", source);
    let matches = matchers.get(source);
    if (!matches) {
      const bytes = sources.read(source);
      if (!bytes) return sources.failure("rule_quote", source);
      matches = source.endsWith(".md")
        ? markdownQuotes(bytes, { prompts: true })
        : (text) => bytes.includes(text);
      matchers.set(source, matches);
    }
    if (
      !matches(quote) ||
      (kind === "bank" && !bankRule(entry.observation, quote))
    )
      return sources.failure("rule_quote", source);
  }
}

/** Bind a check to the frozen packet. Omit reader only for direct-file graders. */
export function graderCoverage(
  sources: CriterionSources,
  required: readonly string[],
  guidance: ReadonlySet<string>,
  bankRule: ReturnType<typeof bankRuleScope>,
) {
  return (bound: CriterionDeclarations, reader?: Reader): Coverage => {
    const receipts = reader && graderReads(reader, sources);
    const result: Coverage = {
      records: {},
      gaps: [...bound.gaps],
      reads: receipts?.started ? "observed" : "unobserved",
    };
    const checked = new Map<string, string | undefined>();
    const matchers = new Map<string, Matcher>();
    for (const [criterion, entry] of Object.entries(bound.records)) {
      if (entry.basis === "unresolved") continue;
      let gap = ruleGap(entry, sources, guidance, bankRule, matchers);
      if (!gap && receipts) {
        for (const path of [
          ...required,
          entry.observation.source,
          ...entry.rules.map((rule) => rule.source),
        ]) {
          if (!checked.has(path)) checked.set(path, receipts.check(path));
          const code = checked.get(path);
          if (code) {
            gap = sources.failure(code, path);
            break;
          }
        }
      }
      if (gap) result.gaps.push({ criterion, ...gap });
      else result.records[criterion] = entry;
    }
    return result;
  };
}
