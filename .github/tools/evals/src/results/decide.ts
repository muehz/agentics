import { compareBytes } from "../encoding/text.ts";
import {
  STRICT_CRITERION_PASSING_FLOOR,
  criterionPassingFloor,
} from "./bar.ts";
import type { ComparisonMean, ConfigurationComparison } from "./comparison.ts";
import { instantBefore, parseRfc3339 } from "./rfc3339.ts";

export { criterionPassingFloor };

/** The measured default noise floor for comparison drops. */
export const DecideDefaultFloor = 0.5;

/** Identifies the evidence for the default floor. */
export const DecideFloorSource =
  "default: 2026-09 re-eval sweep, 108 same-content pairs";

/** Prevents equality at a bar or floor from flagging on floating point error. */
export const DecideTolerance = 1e-9;

/** The strict (default/safety) minimum passing score for a skill criterion. */
export const DecideSkillBar = STRICT_CRITERION_PASSING_FLOOR;

/** Marks a comparison row that crosses no decision threshold. */
export const DecideOK = "ok";
/** Marks a row that crossed its absolute score bar. */
export const DecideFlagBar = "flag bar";
/** Marks a row whose score dropped beyond the measured noise floor. */
export const DecideFlagDrop = "flag drop";

/** Means the evidence supports retaining the current asset. */
export const DecideKeep = "keep";
/** Means the same lane and row flagged in both runs. */
export const DecideRevert = "revert";
/** Means evidence is incomplete or a flag lacks confirmation. */
export const DecideRunAgain = "run again";

/** Explains the independent repeat required to confirm a flag. */
export const DecideConfirmHint =
  "a flag counts only when a second run of the same content flags the same lane and row; run the cycle again and pass it with --confirm";

/** One lane's judgment on one rubric row. */
export interface DecideRow {
  Lane: string;
  Row: string;
  Current: number;
  Control: number;
  Delta: number;
  Bar: number;
  Flag: string;
}

/** One run's comparison judgments and completeness. */
export interface DecideRun {
  /** "run" or "confirm". */
  Label: string;
  Dir: string;
  /** The cycle record's started_at. */
  StartedAt: string;
  /** Why the run cannot be judged; empty when complete. */
  Incomplete: string;
  Rows: DecideRow[];
}

/** The verdict, its reasons, and the eligible stamp source. */
export interface DecideResult {
  Verdict: string;
  Reasons: string[];
  /** Empty unless the verdict is keep. */
  StampFrom: string;
}

/** Checks an absolute bar crossing before a drop beyond the floor. */
export function decideFlag(
  current: number,
  control: number,
  delta: number,
  bar: number,
  floor: number,
): string {
  if (control >= bar - DecideTolerance && current < bar - DecideTolerance)
    return DecideFlagBar;
  if (delta < -floor - DecideTolerance) return DecideFlagDrop;
  return DecideOK;
}

const zeroMean: ComparisonMean = { N: 0, Current: 0, Control: 0, Delta: 0 };

/**
 * Judges each criterion of the comparison's rubric against its passing bar
 * (`criterionPassingFloor`). A criterion without a mean uses zero.
 */
export function decideRows(
  lane: string,
  c: Pick<ConfigurationComparison, "Rubric" | "Criteria">,
  floor: number,
): DecideRow[] {
  return (c.Rubric ?? []).map((criterion) => {
    const m = Object.hasOwn(c.Criteria, criterion)
      ? c.Criteria[criterion]!
      : zeroMean;
    const bar = criterionPassingFloor(criterion);
    return {
      Lane: lane,
      Row: criterion,
      Current: m.Current,
      Control: m.Control,
      Delta: m.Delta,
      Bar: bar,
      Flag: decideFlag(m.Current, m.Control, m.Delta, bar, floor),
    };
  });
}

/** Selects the rows carrying a flag. */
export function decideFlagged(r: DecideRun): DecideRow[] {
  return r.Rows.filter((row) => row.Flag !== DecideOK);
}

/** Renders the reason an isolated flag needs another run. */
export function decideUnconfirmed(label: string, row: DecideRow): string {
  return `unconfirmed: ${row.Lane} ${row.Row} ${row.Flag} in ${label}`;
}

/**
 * Compares RFC 3339 timestamps as instants, falling back to byte order
 * when either does not parse.
 */
export function decideStartedBefore(a: string, b: string): boolean {
  const ta = parseRfc3339(a);
  const tb = parseRfc3339(b);
  if (ta === null || tb === null) return compareBytes(a, b) < 0;
  return instantBefore(ta, tb);
}

/** Selects the latest eligible stamp source, favoring the later input on ties. */
export function decideLatest(runs: readonly DecideRun[]): string {
  let best = runs[0]!;
  for (const r of runs.slice(1))
    if (!decideStartedBefore(r.StartedAt, best.StartedAt)) best = r;
  return best.Dir;
}

/** Requires the same lane and row to flag in two runs before reverting. */
export function decideVerdict(runs: readonly DecideRun[]): DecideResult {
  const incomplete = runs
    .filter((r) => r.Incomplete !== "")
    .map((r) => `${r.Label} incomplete: ${r.Incomplete}`);
  if (incomplete.length > 0)
    return { Verdict: DecideRunAgain, Reasons: incomplete, StampFrom: "" };
  const first = runs[0]!;
  if (runs.length === 1) {
    const flags = decideFlagged(first);
    if (flags.length === 0)
      return {
        Verdict: DecideKeep,
        Reasons: [`no flags in ${first.Label}`],
        StampFrom: first.Dir,
      };
    return {
      Verdict: DecideRunAgain,
      Reasons: [
        ...flags.map((row) => decideUnconfirmed(first.Label, row)),
        DecideConfirmHint,
      ],
      StampFrom: "",
    };
  }
  const second = runs[1]!;
  // A JSON pair key cannot collide the way a joined string could when a lane
  // or row contains the separator.
  const key = (row: DecideRow) => JSON.stringify([row.Lane, row.Row]);
  const again = new Map<string, DecideRow>();
  for (const row of decideFlagged(second)) again.set(key(row), row);
  const confirmed: string[] = [];
  const unconfirmed: string[] = [];
  for (const row of decideFlagged(first)) {
    const other = again.get(key(row));
    if (other === undefined) {
      unconfirmed.push(decideUnconfirmed(first.Label, row));
      continue;
    }
    confirmed.push(
      `confirmed: ${row.Lane} ${row.Row} (${first.Label} ${row.Flag}, ${second.Label} ${other.Flag})`,
    );
  }
  if (confirmed.length > 0)
    return { Verdict: DecideRevert, Reasons: confirmed, StampFrom: "" };
  for (const row of decideFlagged(second))
    unconfirmed.push(decideUnconfirmed(second.Label, row));
  return {
    Verdict: DecideKeep,
    Reasons: [...unconfirmed, "no lane and row flagged in both runs"],
    StampFrom: decideLatest(runs),
  };
}
