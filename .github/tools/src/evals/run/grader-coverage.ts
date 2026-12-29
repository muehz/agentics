/** Check the grader's governing passages and its own packet-reader receipts. */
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
    const bytes = sources.read(source);
    if (!bytes) return "reader_contradiction";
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

function ruleGap(
  entry: CriterionEvidence,
  sources: CriterionSources,
  guidance: ReadonlySet<string>,
) {
  const kinds = new Set(entry.rules.map((rule) => rule.kind));
  if (!kinds.has("rubric")) return "missing_rubric";
  if (entry.basis === "bank" && !kinds.has("bank")) return "missing_bank";
  if (entry.basis === "skill" && !kinds.has("guidance"))
    return "missing_guidance";
  for (const { kind, source, quote } of entry.rules) {
    if (
      kind === "guidance"
        ? !guidance.has(source)
        : source !== `_eval/${kind}.md`
    )
      return "rule_source";
    if (!sources.read(source)?.includes(quote)) return "rule_quote";
  }
}

/** Bind a check to the frozen packet. Omit reader only for direct-file graders. */
export function graderCoverage(
  sources: CriterionSources,
  required: readonly string[],
  guidance: ReadonlySet<string>,
) {
  return (bound: CriterionDeclarations, reader?: Reader): Coverage => {
    const receipts = reader && graderReads(reader, sources);
    const result: Coverage = {
      records: {},
      gaps: [...bound.gaps],
      reads: receipts?.started ? "observed" : "unobserved",
    };
    const checked = new Map<string, string | undefined>();
    for (const [criterion, entry] of Object.entries(bound.records)) {
      if (entry.basis === "unresolved") continue;
      let code = ruleGap(entry, sources, guidance);
      if (!code && receipts) {
        for (const path of [
          ...required,
          entry.observation.source,
          ...entry.rules.map((rule) => rule.source),
        ]) {
          if (!checked.has(path)) checked.set(path, receipts.check(path));
          code = checked.get(path);
          if (code) break;
        }
      }
      if (code) result.gaps.push({ criterion, code });
      else result.records[criterion] = entry;
    }
    return result;
  };
}
