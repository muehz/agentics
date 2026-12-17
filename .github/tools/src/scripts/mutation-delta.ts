/** Applies the current equivalence ledger and compares weekly mutation survivor counts. */
import fs from "node:fs";
import {
  comparable,
  type SurvivorGroup,
  type WeeklyRecord,
} from "./mutation-record.ts";
import { defaultRoster, type Roster } from "./mutation-weekly.ts";

type Identity = Omit<SurvivorGroup, "count" | "lines">;
type EquivalenceEntry = Identity & { reason: string };

/** A fully validated equivalence ledger or the issue that prevents using it. */
export type WeeklyLedger =
  | { status: "valid"; entries: readonly EquivalenceEntry[] }
  | { status: "invalid"; issue: string };

type ComparedGroup = SurvivorGroup & {
  newCount: number;
  existingCount: number;
};

/**
 * Survivor groups after applying a valid ledger. An invalid ledger leaves all groups intact.
 * Incomplete evidence remains unclassified and omits stale entries. Complete evidence lists
 * unmatched entries as stale and classifies counts when a comparable prior record exists.
 */
export type WeeklyClassification =
  | {
      status: "invalid-ledger";
      issue: string;
      groups: readonly SurvivorGroup[];
    }
  | {
      status: "unclassified";
      groups: readonly SurvivorGroup[];
      equivalent: number;
      stale?: readonly EquivalenceEntry[];
    }
  | {
      status: "compared";
      groups: readonly ComparedGroup[];
      equivalent: number;
      stale: readonly EquivalenceEntry[];
    };

function invalidLedger(message: string, index?: number): WeeklyLedger {
  const location = index === undefined ? "" : ` entry ${index + 1}`;
  return {
    status: "invalid",
    issue: `weekly equivalence ledger${location}: ${message}`,
  };
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Read the current ledger and reject the entire file if any entry is invalid. An entry may name only a tool the roster
 * runs.
 */
export function readWeeklyLedger(
  file: string,
  { tools }: Roster = defaultRoster,
): WeeklyLedger {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(file);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return invalidLedger("missing file");
    return invalidLedger("unreadable file");
  }

  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return invalidLedger("malformed JSON");
  }
  if (!Array.isArray(value)) return invalidLedger("expected an array");

  const entries: EquivalenceEntry[] = [];
  for (const [index, entry] of (value as unknown[]).entries()) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry))
      return invalidLedger("expected a record", index);
    const { tool, file, mutator, source, reason } = entry as Record<
      string,
      unknown
    >;
    if ((tool !== "gremlins" && tool !== "stryker") || !tools.includes(tool))
      return invalidLedger("invalid tool", index);
    if (!nonblank(file)) return invalidLedger("invalid file", index);
    if (!nonblank(mutator)) return invalidLedger("invalid mutator", index);
    if (typeof source !== "string")
      return invalidLedger("invalid source", index);
    if (!nonblank(reason)) return invalidLedger("invalid reason", index);
    entries.push({ tool, file, mutator, source: source.trim(), reason });
  }
  return { status: "valid", entries };
}

function keyOf({ tool, file, mutator, source }: Identity) {
  return JSON.stringify([tool, file, mutator, source]);
}

/** Compare a selected prior record under the current ledger, preserving current display lines. */
export function classifyWeeklySurvivors(
  current: WeeklyRecord,
  ledger: WeeklyLedger,
  prior?: WeeklyRecord,
): WeeklyClassification {
  if (ledger.status === "invalid")
    return {
      status: "invalid-ledger",
      issue: ledger.issue,
      groups: current.survivors,
    };

  const equivalentKeys = new Set(ledger.entries.map(keyOf));
  const matched = new Set<string>();
  const groups: SurvivorGroup[] = [];
  let equivalent = 0;
  for (const group of current.survivors) {
    const key = keyOf(group);
    if (equivalentKeys.has(key)) {
      matched.add(key);
      equivalent += group.count;
    } else {
      groups.push(group);
    }
  }

  if (!current.complete) return { status: "unclassified", groups, equivalent };

  const stale = ledger.entries.filter((entry) => !matched.has(keyOf(entry)));
  if (!prior || !comparable(current, prior))
    return { status: "unclassified", groups, equivalent, stale };

  const priorCounts = new Map<string, number>();
  for (const group of prior.survivors) {
    const key = keyOf(group);
    if (!equivalentKeys.has(key)) priorCounts.set(key, group.count);
  }
  return {
    status: "compared",
    groups: groups.map((group) => {
      const existingCount = Math.min(
        group.count,
        priorCounts.get(keyOf(group)) ?? 0,
      );
      return { ...group, existingCount, newCount: group.count - existingCount };
    }),
    equivalent,
    stale,
  };
}
