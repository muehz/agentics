import { own, put } from "../encoding/record.ts";
import { fields, sortedMap } from "../encoding/json-write.ts";
import { terminalLiteral } from "../encoding/text.ts";
import {
  usageStats,
  usageValues,
  usageWire,
  type UsageStats,
} from "./aggregate.ts";
import { type Scorecard, type ScorecardGrading } from "./scorecard.ts";

/** Retains paired current, control, and delta means. */
export interface ComparisonMean {
  N: number;
  Current: number;
  Control: number;
  Delta: number;
}

/** Retains matching scenario pairs and their missing evidence. */
export interface ConfigurationComparison {
  Configuration: string;
  Provider: string;
  /** Separate grader model shared by the paired cards; omitted when equal to subject model. */
  GraderProvider?: string;
  GraderModel?: string;
  /** The skill criteria in rubric order; null when the input rubric was null. */
  Rubric: string[] | null;
  Complete: boolean;
  Pairs: number;
  Expected: number;
  Criteria: Record<string, ComparisonMean>;
  DurationMS: ComparisonMean;
  Tokens: ComparisonMean;
  Usage?: UsageStats<ComparisonMean>;
  /** Null when no flag was raised. */
  Flags: string[] | null;
  /** Null when every scenario paired. */
  Missing: string[] | null;
}

/** Cards by provider, then by scenario. */
export type ScorecardsByProvider = Record<
  string,
  Record<string, Scorecard | null>
>;

/** The provenance of a selected model score. */
export type GradingMethod = ScorecardGrading["method"];

export class GradingMethodMismatch extends Error {
  readonly methods: readonly [string, string];

  constructor(first: string, second: string) {
    super(`incompatible grading methods: ${first} and ${second}`);
    this.name = "GradingMethodMismatch";
    this.methods = [first, second];
  }
}

/** Observation grades and cards without scores carry no model grading method. */
export function scorecardGradingMethod(
  card: Scorecard | null,
): GradingMethod | null {
  if (
    card === null ||
    card.observation !== null ||
    Object.keys(card.scores).length === 0
  )
    return null;
  if (card.grading === undefined || card.grading === null)
    throw new Error(
      'model-scored card requires grading with method "separate-provider-v1"',
    );
  if (card.grading.method !== "separate-provider-v1")
    throw new Error(
      `grading.method must be "separate-provider-v1", got ${terminalLiteral(card.grading.method)}`,
    );
  return card.grading.method;
}

/** Traverses the accepted card sets in the caller's selection order. */
export function* selectedScorecards(
  ...selections: readonly ScorecardsByProvider[]
): IterableIterator<Scorecard | null> {
  for (const cards of selections)
    for (const lane of Object.values(cards)) yield* Object.values(lane);
}

/** Checks the entire scoring selection before any score is consumed. */
export function requireSameGradingMethod(
  cards: Iterable<Scorecard | null>,
): GradingMethod | null {
  let method: GradingMethod | null = null;
  for (const card of cards) {
    const next = scorecardGradingMethod(card);
    if (next === null) continue;
    if (method !== null && next !== method)
      throw new GradingMethodMismatch(method, next);
    method = next;
  }
  return method;
}

/** Identifies which stage of a provider lane an effort level applies to. */
export type EffortRole = "subject" | "grader";

/** Human-readable label for an omitted or legacy default effort level. */
export const UNSPECIFIED_EFFORT = "unspecified/default";

/** Subject and grader effort levels recorded for one provider lane or scorecard. */
export interface LaneEffort {
  readonly subject?: string;
  readonly grader?: string;
}

/** Describes one effort parity mismatch between a baseline and candidate. */
export interface EffortMismatchDetail {
  readonly provider: string;
  readonly role: EffortRole;
  readonly baseline: string;
  readonly candidate: string;
}

/** Normalizes an optional effort level to `undefined` when omitted or empty. */
export function normalizeEffort(effort?: string): string | undefined {
  return effort !== undefined && effort !== "" ? effort : undefined;
}

/** Formats an optional effort level for diagnostics, naming omitted levels explicitly. */
export function formatEffort(effort?: string): string {
  return normalizeEffort(effort) ?? UNSPECIFIED_EFFORT;
}

/** Extracts subject and grader effort from a scored model card. */
export function scorecardEffort(card: Scorecard | null): LaneEffort | null {
  if (
    card === null ||
    card.observation !== null ||
    Object.keys(card.scores).length === 0
  )
    return null;
  return {
    subject: normalizeEffort(card.grading?.subject.effort),
    grader: normalizeEffort(card.grading?.grader.effort),
  };
}

/**
 * Compares baseline and candidate subject and grader effort for one provider
 * lane. Missing/unspecified effort differs from any explicit effort.
 */
export function findEffortMismatches(
  provider: string,
  baseline: LaneEffort,
  candidate: LaneEffort,
): EffortMismatchDetail[] {
  const mismatches: EffortMismatchDetail[] = [];
  const baselineSubject = normalizeEffort(baseline.subject);
  const candidateSubject = normalizeEffort(candidate.subject);
  if (baselineSubject !== candidateSubject)
    mismatches.push({
      provider,
      role: "subject",
      baseline: formatEffort(baselineSubject),
      candidate: formatEffort(candidateSubject),
    });
  const baselineGrader = normalizeEffort(baseline.grader);
  const candidateGrader = normalizeEffort(candidate.grader);
  if (baselineGrader !== candidateGrader)
    mismatches.push({
      provider,
      role: "grader",
      baseline: formatEffort(baselineGrader),
      candidate: formatEffort(candidateGrader),
    });
  return mismatches;
}

/** Formats effort parity mismatches naming provider, role, baseline effort, and candidate effort. */
export function formatEffortMismatches(
  mismatches: readonly EffortMismatchDetail[],
): string {
  return mismatches
    .map(
      (m) =>
        `${terminalLiteral(m.provider)} ${m.role} effort differs (baseline ${terminalLiteral(m.baseline)}, candidate ${terminalLiteral(m.candidate)})`,
    )
    .join("; ");
}

/** Refuses comparing or combining scorecards with mismatched subject or grader effort. */
export class EffortMismatch extends Error {
  readonly mismatches: readonly EffortMismatchDetail[];
  readonly provider: string;
  readonly role: EffortRole;
  readonly baseline: string;
  readonly candidate: string;

  constructor(mismatches: readonly EffortMismatchDetail[], context?: string) {
    const first = mismatches[0]!;
    const detail = formatEffortMismatches(mismatches);
    super(
      context !== undefined
        ? `incompatible effort for ${context}: ${detail}`
        : `incompatible effort: ${detail}`,
    );
    this.name = "EffortMismatch";
    this.mismatches = [...mismatches];
    this.provider = first.provider;
    this.role = first.role;
    this.baseline = first.baseline;
    this.candidate = first.candidate;
  }
}

/**
 * Checks that all scored model cards for the same provider share identical
 * subject and grader effort, returning the observed effort per provider.
 */
export function requireSameEffortByProvider(
  cards: Iterable<Scorecard | null>,
): Record<string, LaneEffort> {
  const seen = new Map<string, LaneEffort>();
  for (const card of cards) {
    const effort = scorecardEffort(card);
    if (card === null || effort === null) continue;
    const prior = seen.get(card.provider);
    if (prior === undefined) {
      seen.set(card.provider, effort);
      continue;
    }
    const mismatches = findEffortMismatches(card.provider, prior, effort);
    if (mismatches.length > 0) throw new EffortMismatch(mismatches);
  }
  const out: Record<string, LaneEffort> = {};
  for (const [provider, effort] of seen) put(out, provider, effort);
  return out;
}

function card(
  cards: ScorecardsByProvider,
  provider: string,
  scenario: string,
): Scorecard | null {
  const byScenario = own(cards, provider);
  return (byScenario === undefined ? null : own(byScenario, scenario)) ?? null;
}

const emptyMean = (): ComparisonMean => ({
  N: 0,
  Current: 0,
  Control: 0,
  Delta: 0,
});

/** Updates the running means in place: N first, then each mean by its increment. */
function add(
  m: ComparisonMean,
  current: number,
  control: number,
  delta: number,
): void {
  m.N++;
  m.Current += (current - m.Current) / m.N;
  m.Control += (control - m.Control) / m.N;
  m.Delta += (delta - m.Delta) / m.N;
}

function addCostPair(
  m: ComparisonMean,
  current: bigint | null,
  control: bigint | null,
): void {
  if (current === null || control === null) return;
  // Subtract the paired integers first to preserve unit deltas near the int64 maximum.
  add(
    m,
    Number(current),
    Number(control),
    Number(BigInt.asIntN(64, current - control)),
  );
}

/**
 * Compares only scenarios with cards on both sides. A scenario listed twice
 * counts twice, and an unscored criterion counts as 0.
 */
export function compareConfiguration(
  name: string,
  provider: string,
  rubric: readonly string[] | null,
  scenarios: readonly string[],
  current: ScorecardsByProvider,
  control: ScorecardsByProvider,
): ConfigurationComparison {
  const pairs: [string, Scorecard, Scorecard][] = [];
  const r: ConfigurationComparison = {
    Configuration: name,
    Provider: provider,
    Rubric: rubric === null ? null : [...rubric],
    Complete: false,
    Pairs: 0,
    Expected: scenarios.length,
    Criteria: {},
    DurationMS: emptyMean(),
    Tokens: emptyMean(),
    Flags: null,
    Missing: null,
  };
  for (const s of scenarios) {
    const a = card(current, provider, s);
    const b = card(control, provider, s);
    if (a === null || b === null) {
      (r.Missing ??= []).push(s);
      continue;
    }
    pairs.push([s, a, b]);
  }
  requireSameGradingMethod(pairs.flatMap(([, a, b]) => [a, b]));
  for (const [s, a, b] of pairs) {
    const candidateEffort = scorecardEffort(a);
    const baselineEffort = scorecardEffort(b);
    if (candidateEffort === null || baselineEffort === null) continue;
    const mismatches = findEffortMismatches(
      provider,
      baselineEffort,
      candidateEffort,
    );
    if (mismatches.length > 0)
      throw new EffortMismatch(mismatches, `${name}/${s}`);
  }
  let judge: ScorecardGrading["grader"] | undefined;
  for (const [, a, b] of pairs)
    for (const card of [a, b]) {
      if (scorecardGradingMethod(card) !== "separate-provider-v1") continue;
      const next = card.grading!.grader;
      judge ??= next;
      if (judge.provider !== next.provider)
        throw new Error("incompatible grader providers");
      if (judge.requested_model !== next.requested_model)
        throw new Error("incompatible grader models");
    }
  requireSameEffortByProvider(pairs.flatMap(([, a, b]) => [b, a]));
  if (judge && judge.provider !== provider) {
    r.GraderProvider = judge.provider;
    r.GraderModel = judge.requested_model;
  } else {
    for (const [, a, b] of pairs) {
      const grader = a.graderModel || b.graderModel;
      if (grader) {
        r.GraderModel = grader;
        break;
      }
    }
  }
  r.Pairs = pairs.length;
  // Rubric scores are small integers: retain exact sums so cancellation is a tie.
  const sums = new Map<string, { current: bigint; control: bigint }>();
  for (const [s, a, b] of pairs) {
    for (const criterion of rubric ?? []) {
      const x = own(a.scores, criterion) ?? 0;
      const y = own(b.scores, criterion) ?? 0;
      const sum = sums.get(criterion) ?? { current: 0n, control: 0n };
      sum.current = BigInt.asIntN(64, sum.current + BigInt(x));
      sum.control = BigInt.asIntN(64, sum.control + BigInt(y));
      sums.set(criterion, sum);
      if (x <= y)
        (r.Flags ??= []).push(
          `${s}/${criterion}: ${x < y ? "control-win" : "tie"}`,
        );
    }
    addCostPair(r.DurationMS, a.durationMs, b.durationMs);
    addCostPair(r.Tokens, a.tokens, b.tokens);
  }
  if (pairs.some(([, a, b]) => a.observedUsage || b.observedUsage)) {
    const observations = pairs.map(
      ([, a, b]) => [usageValues(a), usageValues(b)] as const,
    );
    r.Usage = usageStats((role, metric) => {
      const stat = emptyMean();
      for (const [a, b] of observations)
        addCostPair(
          stat,
          a?.[role]?.[metric] ?? null,
          b?.[role]?.[metric] ?? null,
        );
      return stat;
    });
  }
  const n = r.Pairs;
  r.Criteria = Object.fromEntries(
    [...sums].map(([criterion, sum]) => [
      criterion,
      {
        N: n,
        Current: Number(sum.current) / n,
        Control: Number(sum.control) / n,
        Delta: Number(BigInt.asIntN(64, sum.current - sum.control)) / n,
      },
    ]),
  );
  r.Complete = r.Pairs === r.Expected;
  return r;
}

const meanWire = (m: ComparisonMean) =>
  fields([
    ["N", m.N],
    ["Current", m.Current],
    ["Control", m.Control],
    ["Delta", m.Delta],
  ]);

/**
 * A comparison as the writer accepts it. Reports built by hand may supply
 * `null` for `Criteria`, which is rendered as JSON null.
 */
export type ComparisonWireInput = Omit<ConfigurationComparison, "Criteria"> & {
  Criteria: Record<string, ComparisonMean> | null;
};

/**
 * Shapes a comparison for JSON with fields in declaration order and criteria
 * sorted by key.
 */
export function comparisonWire(c: ComparisonWireInput): unknown {
  return fields([
    ["Configuration", c.Configuration],
    ["Provider", c.Provider],
    ...(c.GraderProvider
      ? [["GraderProvider", c.GraderProvider] as const]
      : []),
    ...(c.GraderModel !== undefined && c.GraderModel !== ""
      ? ([["GraderModel", c.GraderModel]] as const)
      : []),
    ["Rubric", c.Rubric],
    ["Complete", c.Complete],
    ["Pairs", c.Pairs],
    ["Expected", c.Expected],
    [
      "Criteria",
      c.Criteria === null
        ? null
        : sortedMap(
            Object.fromEntries(
              Object.entries(c.Criteria).map(([k, m]) => [k, meanWire(m)]),
            ),
          ),
    ],
    ["DurationMS", meanWire(c.DurationMS)],
    ["Tokens", meanWire(c.Tokens)],
    ...(c.Usage ? [["Usage", usageWire(c.Usage, meanWire)] as const] : []),
    ["Flags", c.Flags],
    ["Missing", c.Missing],
  ]);
}
