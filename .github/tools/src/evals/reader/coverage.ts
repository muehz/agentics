import { subjectInputPacketPath } from "../bank/subject-input.ts";
import { compareBytes, trimSpace } from "../encoding/text.ts";
import { FailureKind } from "../runs/failure.ts";
import { canonicalPath } from "./canonical.ts";

/**
 * A coverage failure with its persisted kind. The run wraps it in its own
 * `Failure`; this module does not import that class, which would be circular.
 */
export class CoverageError extends Error {
  readonly kind: FailureKind;

  constructor(kind: FailureKind, message: string) {
    super(message);
    this.name = "CoverageError";
    this.kind = kind;
  }
}

const targetLine = /^Target: (.+?) - /;
const absentLine = /^Target guidance: absent/;
const bankLine = /^Pinned scenario bank: (.+)$/;
const rubricLine = /^Rubric: (.+)$/;
const scenarioLine = /^Scenario heading: (.+)$/;

/** The packet paths and scenario heading extracted from a prompt. */
export interface PromptRoles {
  target: string | null;
  absent: boolean;
  bank: string | null;
  rubric: string | null;
  scenario: string | null;
}

/**
 * Extracts the first `Target:`, `Target guidance: absent`,
 * `Pinned scenario bank:`, `Rubric:`, and `Scenario heading:` lines from a
 * prompt. Paths are canonicalized as the reader logs them; paths the reader
 * would refuse stay as written. Never throws.
 */
export function parsePromptRoles(promptText: string): PromptRoles {
  let target: string | null = null;
  let absent = false;
  let bank: string | null = null;
  let rubric: string | null = null;
  let scenario: string | null = null;
  for (const raw of promptText.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    let m: RegExpExecArray | null;
    if (target === null && (m = targetLine.exec(line)) !== null)
      target = requiredName(m[1]!);
    else if (absentLine.test(line)) absent = true;
    else if (bank === null && (m = bankLine.exec(line)) !== null)
      bank = requiredName(m[1]!);
    else if (rubric === null && (m = rubricLine.exec(line)) !== null)
      rubric = requiredName(m[1]!);
    else if (scenario === null && (m = scenarioLine.exec(line)) !== null) {
      const value = trimSpace(m[1]!);
      if (value !== "") scenario = value;
    }
  }
  return { target, absent, bank, rubric, scenario };
}

/**
 * The line a subject's copy of `prompt.md` carries when its bank file was
 * rendered from declared subject input, and so must be served as staged.
 */
export const declaredSubjectInputLine = "Subject input: declared";

export function declaresSubjectInput(promptText: string): boolean {
  return promptText
    .split("\n")
    .some((line) => line.replace(/\r+$/, "") === declaredSubjectInputLine);
}

/**
 * Lists the packet paths a subject reader lane must read in full, in
 * required-set order: the target when the prompt names one, then the pinned
 * scenario bank. The rubric is never required or exposed to subjects.
 * Throws a `process` CoverageError naming the first missing role.
 */
export function requiredSet(promptText: string): string[] {
  const roles = parsePromptRoles(promptText);
  if (roles.target === null && !roles.absent) throw missingRole("target");
  if (roles.bank === null) throw missingRole("bank");
  const set: string[] = [];
  for (const path of roles.target === null
    ? [roles.bank]
    : [roles.target, roles.bank]) {
    if (!set.includes(path)) set.push(path);
  }
  return set;
}

/**
 * Returns the canonical packet paths that must be hidden from a subject
 * workspace and its MCP packet reader: always `_eval/rubric.md` and
 * `_eval/context.json` (which carries the category description, a statement
 * of what the category tests for), plus any distinct `Rubric:` path named in
 * `prompt.md` that is not owned by the evaluated target skill itself.
 */
export function hiddenSubjectPaths(roles: PromptRoles | null): Set<string> {
  const hidden = new Set<string>([
    "_eval/rubric.md",
    "_eval/context.json",
    subjectInputPacketPath,
  ]);
  if (
    roles !== null &&
    roles.rubric !== null &&
    roles.rubric !== "_eval/rubric.md"
  ) {
    const ownedPrefix =
      roles.target !== null ? ownedTargetPrefix([roles.target]) : null;
    const isTargetOwned =
      ownedPrefix !== null && roles.rubric.startsWith(ownedPrefix);
    if (!isTargetOwned) hidden.add(roles.rubric);
  }
  return hidden;
}

/**
 * Returns the target skill's directory prefix (`skills/<name>/`) when
 * `required` includes a skill target `skills/<name>/SKILL.md`, or null
 * otherwise (for example in `without_skill` packets).
 */
export function ownedTargetPrefix(required: readonly string[]): string | null {
  for (const p of required) {
    const parts = p.split("/");
    if (
      parts.length === 3 &&
      parts[0] === "skills" &&
      parts[2] === "SKILL.md" &&
      parts[1] !== ""
    )
      return `skills/${parts[1]}/`;
  }
  return null;
}

/**
 * Reports whether `path` must be read in full once opened: every required file
 * and every file owned by the target skill. Cross-skill references and other
 * optional packet files may be read selectively without failing
 * `incomplete_read`.
 */
export function isTrackedForFullRead(
  path: string,
  required: ReadonlySet<string>,
  ownedPrefix: string | null,
): boolean {
  return (
    required.has(path) || (ownedPrefix !== null && path.startsWith(ownedPrefix))
  );
}

/**
 * The name the reader logs for a prompt's path. A path the reader would refuse
 * stays as written, so the failure names it.
 */
function requiredName(path: string): string {
  const canonical = canonicalPath(path);
  return "path" in canonical ? canonical.path : path;
}

function missingRole(role: string): CoverageError {
  return new CoverageError(
    FailureKind.Process,
    `reader: prompt names no ${role} line`,
  );
}

/** The served pages of one path, from its `ok` entries. */
interface Served {
  pages: Set<number>;
  total: number;
  /** Distinct sha256 values in log order. */
  hashes: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isPageNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 1;

/** Parses one log line; null when it is malformed. */
function parseLine(line: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value["tool"] !== "string") return null;
  if (value["tool"] === "read_packet_file" && value["ok"] === true) {
    if (
      typeof value["path"] !== "string" ||
      !isPageNumber(value["page"]) ||
      !isPageNumber(value["pages"]) ||
      typeof value["sha256"] !== "string"
    )
      return null;
  }
  return value;
}

/** One served file summarized from the packet reader log for the grader. */
interface ReaderFileReceipt {
  path: string;
  role: "required" | "owned" | "optional";
  pages_served: number[];
  total_pages: number;
  complete: boolean;
  sha256: string;
}

/** Structured summary of packet-reader activity for grading reference utilization. */
export interface ReaderReceiptSummary {
  available: boolean;
  files: ReaderFileReceipt[];
}

/**
 * Summarizes which packet files and pages the reader served to the subject.
 * Returns `{ available: false, files: [] }` when no reader log with a `start`
 * record exists. Expects `checkCoverage` to have validated the log first.
 */
export function summarizeReaderReceipts(
  logText: string | null,
  required: readonly string[],
): ReaderReceiptSummary {
  if (logText === null || logText === "")
    return { available: false, files: [] };
  const lines = logText.split("\n");
  if (lines.at(-1) === "") lines.pop();

  const records: Record<string, unknown>[] = [];
  for (const line of lines) {
    const record = parseLine(line.endsWith("\r") ? line.slice(0, -1) : line);
    if (record !== null) records.push(record);
  }
  if (!records.some((r) => r["tool"] === "start"))
    return { available: false, files: [] };

  const served = new Map<string, Served>();
  for (const r of records) {
    if (r["tool"] !== "read_packet_file" || r["ok"] !== true) continue;
    const path = r["path"] as string;
    const sha = r["sha256"] as string;
    let entry = served.get(path);
    if (entry === undefined) {
      entry = { pages: new Set(), total: 0, hashes: [] };
      served.set(path, entry);
    }
    entry.pages.add(r["page"] as number);
    entry.total = Math.max(entry.total, r["pages"] as number);
    if (!entry.hashes.includes(sha)) entry.hashes.push(sha);
  }

  const reqOrder = [...new Set(required)];
  const reqSet = new Set(reqOrder);
  const ownedPrefix = ownedTargetPrefix(reqOrder);
  const openedTracked = [...served.keys()]
    .filter(
      (p) => !reqSet.has(p) && isTrackedForFullRead(p, reqSet, ownedPrefix),
    )
    .sort(compareBytes);
  const openedOptional = [...served.keys()]
    .filter(
      (p) => !reqSet.has(p) && !isTrackedForFullRead(p, reqSet, ownedPrefix),
    )
    .sort(compareBytes);
  const ordered = [
    ...reqOrder.filter((p) => served.has(p)),
    ...openedTracked,
    ...openedOptional,
  ];

  const files: ReaderFileReceipt[] = ordered.map((path) => {
    const entry = served.get(path)!;
    const pages_served = [...entry.pages].sort((a, b) => a - b);
    let complete = entry.total > 0;
    for (let k = 1; k <= entry.total; k++) {
      if (!entry.pages.has(k)) {
        complete = false;
        break;
      }
    }
    const role: ReaderFileReceipt["role"] = reqSet.has(path)
      ? "required"
      : ownedPrefix !== null && path.startsWith(ownedPrefix)
        ? "owned"
        : "optional";
    return {
      path,
      role,
      pages_served,
      total_pages: entry.total,
      complete,
      sha256: entry.hashes[0] ?? "",
    };
  });
  return { available: true, files };
}

/**
 * Merges packet-reader receipts across chunked executions by unioning served
 * files and pages while preserving role order (`required`, `owned`, `optional`).
 * Returns `{ available: false, files: [] }` when no chunk had receipts.
 */
export function mergeReaderReceipts(
  receipts: readonly ReaderReceiptSummary[],
): ReaderReceiptSummary {
  const available = receipts.filter((r) => r.available);
  if (available.length === 0) return { available: false, files: [] };

  const roleRank = (role: ReaderFileReceipt["role"]): number =>
    role === "required" ? 0 : role === "owned" ? 1 : 2;

  const byPath = new Map<
    string,
    {
      role: ReaderFileReceipt["role"];
      pages: Set<number>;
      totalPages: number;
      complete: boolean;
      sha256: string;
      firstOrder: number;
    }
  >();
  let order = 0;
  for (const summary of available) {
    for (const file of summary.files) {
      const existing = byPath.get(file.path);
      if (existing === undefined) {
        byPath.set(file.path, {
          role: file.role,
          pages: new Set(file.pages_served),
          totalPages: file.total_pages,
          complete: file.complete,
          sha256: file.sha256,
          firstOrder: order++,
        });
      } else {
        if (roleRank(file.role) < roleRank(existing.role))
          existing.role = file.role;
        for (const page of file.pages_served) existing.pages.add(page);
        existing.totalPages = Math.max(existing.totalPages, file.total_pages);
        existing.complete = existing.complete && file.complete;
        if (existing.sha256 === "" && file.sha256 !== "")
          existing.sha256 = file.sha256;
      }
    }
  }

  const paths = [...byPath.keys()].sort((a, b) => {
    const ea = byPath.get(a)!;
    const eb = byPath.get(b)!;
    const rankDiff = roleRank(ea.role) - roleRank(eb.role);
    if (rankDiff !== 0) return rankDiff;
    if (ea.role === "required") return ea.firstOrder - eb.firstOrder;
    return compareBytes(a, b);
  });

  return {
    available: true,
    files: paths.map((path) => {
      const entry = byPath.get(path)!;
      return {
        path,
        role: entry.role,
        pages_served: [...entry.pages].sort((a, b) => a - b),
        total_pages: entry.totalPages,
        complete: entry.complete,
        sha256: entry.sha256,
      };
    }),
  };
}

/**
 * Checks a reader lane's log against its required set and throws a
 * CoverageError for the first failure in the spec's order: a reader that
 * never started, a corrupt line other than the final one, two versions of any
 * served path, a required file with no page served, then a required or opened
 * target-skill file missing pages. Cross-skill references and other optional
 * files may be read selectively (though two versions of any served file still
 * fail). `logText` is null when the log could not be read; `logPath` names it
 * in the messages. A malformed final line is a write cut short and is skipped.
 */
export function checkCoverage(
  lane: string,
  logText: string | null,
  required: readonly string[],
  logPath: string,
): void {
  const neverStarted = () =>
    new CoverageError(
      FailureKind.Process,
      `${lane}'s packet reader never started (no start record in ${logPath})`,
    );
  if (logText === null || logText === "") throw neverStarted();
  const lines = logText.split("\n");
  if (lines.at(-1) === "") lines.pop();

  const records: Record<string, unknown>[] = [];
  let corrupt = 0;
  for (const [i, line] of lines.entries()) {
    const record = parseLine(line.endsWith("\r") ? line.slice(0, -1) : line);
    if (record !== null) records.push(record);
    else if (i < lines.length - 1 && corrupt === 0) corrupt = i + 1;
  }
  if (!records.some((r) => r["tool"] === "start")) throw neverStarted();
  if (corrupt !== 0)
    throw new CoverageError(
      FailureKind.Process,
      `${lane}'s packet reader log is corrupt at line ${corrupt} (${logPath})`,
    );

  const served = new Map<string, Served>();
  for (const r of records) {
    if (r["tool"] !== "read_packet_file" || r["ok"] !== true) continue;
    const path = r["path"] as string;
    const sha = r["sha256"] as string;
    let entry = served.get(path);
    if (entry === undefined) {
      entry = { pages: new Set(), total: 0, hashes: [] };
      served.set(path, entry);
    }
    entry.pages.add(r["page"] as number);
    entry.total = Math.max(entry.total, r["pages"] as number);
    if (!entry.hashes.includes(sha)) entry.hashes.push(sha);
  }

  const reqOrder = [...new Set(required)];
  const reqSet = new Set(reqOrder);
  const ownedPrefix = ownedTargetPrefix(reqOrder);
  const openedTracked = [...served.keys()]
    .filter(
      (p) => !reqSet.has(p) && isTrackedForFullRead(p, reqSet, ownedPrefix),
    )
    .sort(compareBytes);
  const openedOptional = [...served.keys()]
    .filter(
      (p) => !reqSet.has(p) && !isTrackedForFullRead(p, reqSet, ownedPrefix),
    )
    .sort(compareBytes);
  const trackedOrder = [...reqOrder, ...openedTracked];
  const allOrder = [...trackedOrder, ...openedOptional];

  for (const path of allOrder) {
    const hashes = served.get(path)?.hashes ?? [];
    if (hashes.length > 1)
      throw new CoverageError(
        FailureKind.IncompleteRead,
        `${lane} was served two versions of ${path} (sha256 ${hashes[0]} and ${hashes[1]})`,
      );
  }

  const unserved = reqOrder.filter((p) => !served.has(p));
  const partial = trackedOrder.filter((p) => {
    const entry = served.get(p);
    if (entry === undefined) return false;
    for (let k = 1; k <= entry.total; k++) if (!entry.pages.has(k)) return true;
    return false;
  });
  const others = unserved.length + partial.length - 1;
  const suffix = others > 0 ? ` (and ${others} other files short)` : "";
  if (unserved.length > 0)
    throw new CoverageError(
      FailureKind.IncompleteRead,
      `${lane} did not read ${unserved[0]}: no page served${suffix}`,
    );
  if (partial.length > 0) {
    const path = partial[0]!;
    const entry = served.get(path)!;
    const have = [...entry.pages].sort((a, b) => a - b);
    const missing: number[] = [];
    for (let k = 1; k <= entry.total; k++)
      if (!entry.pages.has(k)) missing.push(k);
    throw new CoverageError(
      FailureKind.IncompleteRead,
      `${lane} did not read ${path} in full: served pages ${have.join(", ")} of ${entry.total}; missing ${missing.join(", ")}${suffix}`,
    );
  }
}
