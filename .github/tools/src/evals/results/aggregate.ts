import { graderLabel } from "./scorecard.ts";
import type { AssertionTier } from "../bank/structure.ts";
import { formatFixed } from "../encoding/format.ts";
import { fields, int64, sortedMap } from "../encoding/json-write.ts";
import { own } from "../encoding/record.ts";
import { sortBytes } from "../encoding/text.ts";
import type { AssetKind } from "./kind.ts";
import { criterionPassingFloor, passesRubricBar } from "./bar.ts";
import { combinedUsage, type UsageCounts } from "./usage.ts";
import { assessValidity, type CardValidity } from "./validity.ts";
import {
  Criteria,
  criteriaForAsset,
  rubricUnits,
  type Scorecard,
  type ScorecardAssertion,
} from "./scorecard.ts";

export { criterionPassingFloor, passesRubricBar };

/**
 * Counts sub-scenarios with assertion evidence: an assertion id of `<id>-...`,
 * or one that `declared` (assertion id to the sub-scenario ids whose bank
 * `Assertions:` list names it) maps to that sub-scenario.
 */
export function subScenarioCovered(
  ids: readonly string[],
  card: Scorecard,
  declared?: ReadonlyMap<string, readonly string[]>,
): number {
  let n = 0;
  for (const id of ids)
    if (
      card.assertions.some(
        (a) =>
          a.id.startsWith(`${id}-`) ||
          (declared?.get(a.id)?.includes(id) ?? false),
      )
    )
      n++;
  return n;
}

/**
 * Summarizes observed sub-scenario coverage by provider as `<scenario> <covered>/<total>`
 * cells joined by two spaces. A scenario without ids or without a card adds no
 * cell, and the result is null when no provider has a cell. `declaredByScenario`
 * carries each scenario's bank-declared assertion ids, as subScenarioCovered
 * takes them.
 */
export function subScenarioCoverageCells(
  idsByScenario: Record<string, readonly string[]>,
  scenarios: readonly string[],
  providers: readonly string[],
  cards: Record<string, Record<string, Scorecard | null>>,
  declaredByScenario?: Record<string, ReadonlyMap<string, readonly string[]>>,
): Record<string, string> | null {
  let out: Record<string, string> | null = null;
  for (const provider of providers) {
    const byScenario = own(cards, provider);
    const cells: string[] = [];
    for (const scenario of scenarios) {
      const ids = own(idsByScenario, scenario) ?? [];
      const card = byScenario === undefined ? null : own(byScenario, scenario);
      if (ids.length === 0 || card === undefined || card === null) continue;
      const declared =
        declaredByScenario === undefined
          ? undefined
          : own(declaredByScenario, scenario);
      cells.push(
        `${scenario} ${subScenarioCovered(ids, card, declared)}/${ids.length}`,
      );
    }
    if (cells.length > 0) {
      out ??= {};
      out[provider] = cells.join("  ");
    }
  }
  return out;
}

/** Retains rubric means and scenario-order values. */
export interface CriterionStat {
  Mean: number;
  Spread: number;
  Min: number;
  Max: number;
  /** In scenario order, only for scenarios with a card. */
  Values: number[];
}

/** One unscored assertion and its diagnostic. */
interface UnscoredAssertion {
  Scenario: string;
  ID: string;
  Reason: string;
}

/** Counts passed and total assertions. */
export interface AssertionStat {
  Passed: number;
  /** Explicit for delivery-assessed grades. Older reports omit it. */
  Failed?: number;
  Total: number;
}

/** Counts passed and total assertions separated by severity tier. */
export interface TieredAssertionStat {
  Must: AssertionStat;
  Should: AssertionStat;
}

/** Returns an assertion's effective severity tier, defaulting untagged assertions to `"must"`. */
export function effectiveAssertionTier(
  assertion: Pick<ScorecardAssertion, "tier">,
): AssertionTier {
  return assertion.tier ?? "must";
}

/** Formats one assertion count with its percentage, or `0/0 (n/a)` when empty. */
export function formatAssertionStat(stat: AssertionStat): string {
  if (stat.Total === 0) return "0/0 (n/a)";
  return `${stat.Passed}/${stat.Total} (${formatFixed((100 * stat.Passed) / stat.Total, 2)}%)`;
}

/** Formats by-tier assertion counts as `must: passed/total (pct), should: passed/total (pct)`. */
export function formatAssertionsByTier(byTier: TieredAssertionStat): string {
  return `must: ${formatAssertionStat(byTier.Must)}, should: ${formatAssertionStat(byTier.Should)}`;
}

/**
 * Summarizes failure severity when at least one assertion failed:
 * `"must failures: N"` when any `must` assertion failed, or
 * `"should-only failures: N"` when every `must` assertion passed and only
 * `should` assertions failed. Returns `""` when every assertion passed.
 */
export function formatTierFailureNote(byTier: TieredAssertionStat): string {
  const mustFailed = byTier.Must.Total - byTier.Must.Passed;
  if (mustFailed > 0) return `must failures: ${mustFailed}`;
  const shouldFailed = byTier.Should.Total - byTier.Should.Passed;
  if (shouldFailed > 0) return `should-only failures: ${shouldFailed}`;
  return "";
}

/** Places assertion counts alongside the scenario fields. */
interface ScenarioAssertionStat extends AssertionStat {
  Scenario: string;
  /** Present when any card in the lane carries explicit assertion tiers. */
  ByTier?: TieredAssertionStat;
}

/** Counts only present observed measurements; the extremes stay exact int64 values. */
export interface CostStat {
  N: number;
  Mean: number;
  Min: bigint;
  Max: bigint;
  Spread: bigint;
}

interface RoleStats<T> {
  InputTokens: T;
  OutputTokens: T;
  Tokens: T;
  Turns: T;
}

/** Combined tokens stay in the original top-level statistic, including historical totals. */
export interface UsageStats<T> {
  Subject: RoleStats<T>;
  Grader: RoleStats<T>;
  Combined: Omit<RoleStats<T>, "Tokens">;
}

/** Shared display order and labels for summaries and paired comparisons. */
export function usageRows<T>(
  usage: UsageStats<T> | undefined,
): { label: string; stat: T }[] {
  if (!usage) return [];
  const role = (name: string, stats: RoleStats<T>) => [
    { label: `${name} input tokens`, stat: stats.InputTokens },
    { label: `${name} output tokens`, stat: stats.OutputTokens },
    { label: `${name} tokens`, stat: stats.Tokens },
    { label: `${name} turns`, stat: stats.Turns },
  ];
  return [
    ...role("subject", usage.Subject),
    ...role("grader", usage.Grader),
    { label: "combined input tokens", stat: usage.Combined.InputTokens },
    { label: "combined output tokens", stat: usage.Combined.OutputTokens },
    { label: "combined turns (sum across roles)", stat: usage.Combined.Turns },
  ];
}

export function usageValues(card: Scorecard) {
  const usage = card.observedUsage;
  return usage && { ...usage, combined: combinedUsage(usage) };
}

/** Select the same independent measurements for lane statistics and paired means. */
export function usageStats<T>(
  measure: (
    role: "subject" | "grader" | "combined",
    metric: keyof UsageCounts,
  ) => T,
): UsageStats<T> {
  const role = (name: "subject" | "grader") => ({
    InputTokens: measure(name, "input_tokens"),
    OutputTokens: measure(name, "output_tokens"),
    Tokens: measure(name, "tokens"),
    Turns: measure(name, "turns"),
  });
  return {
    Subject: role("subject"),
    Grader: role("grader"),
    Combined: {
      InputTokens: measure("combined", "input_tokens"),
      OutputTokens: measure("combined", "output_tokens"),
      Turns: measure("combined", "turns"),
    },
  };
}

export function usageWire<T>(
  usage: UsageStats<T>,
  wire: (stat: T) => unknown,
): unknown {
  const role = (stats: RoleStats<T>) =>
    fields([
      ["InputTokens", wire(stats.InputTokens)],
      ["OutputTokens", wire(stats.OutputTokens)],
      ["Tokens", wire(stats.Tokens)],
      ["Turns", wire(stats.Turns)],
    ]);
  return fields([
    ["Subject", role(usage.Subject)],
    ["Grader", role(usage.Grader)],
    [
      "Combined",
      fields([
        ["InputTokens", wire(usage.Combined.InputTokens)],
        ["OutputTokens", wire(usage.Combined.OutputTokens)],
        ["Turns", wire(usage.Combined.Turns)],
      ]),
    ],
  ]);
}

/**
 * Retains one provider's aggregate scores and supplemental evidence. Field
 * names follow the report format. A missing list is null.
 */
export interface Lane {
  Provider: string;
  /** Absent for historical cards. Mixed contracts cannot supply a paired comparison. */
  RubricVersion?: 1 | "mixed";
  /** Identifies the retained configuration when the lane reports assessed claims. */
  Configuration?: string;
  RequestedModel: string;
  /** Distinct separate grader models recorded on accepted cards; omitted when none differ. */
  GraderProvider?: string;
  GraderModels?: string[] | null;
  ReportedModels: string[] | null;
  /** Number of scenarios contributing rubric scores. */
  N: number;
  Overall: number;
  MinScenario: number;
  /** passing | needs-revision | error */
  Verdict: string;
  ByCriterion: Record<string, CriterionStat>;
  ScenarioOveralls: number[] | null;
  Recommendations: string[] | null;
  TopFixes: string[] | null;
  /** Scenarios with no valid card. */
  Missing: string[] | null;
  /** Retained cards omitted from the compact scenario scores, distinct from missing cards. */
  Unscored?: string[];
  /** Invalid-card paths and reasons, or a bounded rubric diagnostic per scenario. */
  Diagnostics: string[] | null;
  Assertions: AssertionStat;
  /** Present when any card in the lane carries explicit assertion tiers; omitted for legacy/untagged runs. */
  AssertionsByTier?: TieredAssertionStat;
  ScenarioAssertions: ScenarioAssertionStat[] | null;
  /** Includes advisory historical flags on cards that predate delivery records. */
  InvalidAssertions?: UnscoredAssertion[];
  /** True only for independently verified invalidity, never for a historical flag. */
  HasConfirmedInvalidity?: true;
  /** True when non-Claude cards passed staging and digest checks without confirmed delivery receipts. */
  UnconfirmedDelivery?: true;
  /** Missing required proof, distinct from a confirmed invalid assertion. */
  AssertionGaps?: { Scenario: string; ID?: string; Reason: string }[];
  /** Engine findings indexed by one-based position in each retained card's feedback. */
  AssertionFeedback?: {
    Scenario: string;
    ClaimNumber: number;
    Status: CardValidity["feedback"][number]["status"];
    Reason: string;
  }[];
  AdjudicatedAssertions: AssertionStat;
  DurationMS: CostStat;
  Tokens: CostStat;
  Usage?: UsageStats<CostStat>;
}

/** Counts cards that can supply measurements, including those without a rubric score. */
export function retainedCardCount(lane: Lane): number {
  return lane.N + (lane.Unscored?.length ?? 0);
}

/**
 * A criterion statistic as the writer accepts it. The writer renders an
 * absent `Values` list as null. A report can be
 * rendered from a hand-built lane.
 */
type CriterionStatWire = Omit<CriterionStat, "Values"> & {
  Values: readonly number[] | null;
};

/** A lane whose criterion statistics may carry a nil `Values` slice. */
export type LaneWire = Omit<Lane, "ByCriterion"> & {
  ByCriterion: Record<string, CriterionStatWire>;
};

/** Shapes assertion counts in their recorded field order. */
function assertionStatWire(stat: AssertionStat): unknown {
  return fields([
    ["Passed", stat.Passed],
    ...(stat.Failed === undefined ? [] : ([["Failed", stat.Failed]] as const)),
    ["Total", stat.Total],
  ]);
}

/** Shapes by-tier assertion counts in their recorded field order. */
function tieredAssertionStatWire(stat: TieredAssertionStat): unknown {
  return fields([
    ["Must", assertionStatWire(stat.Must)],
    ["Should", assertionStatWire(stat.Should)],
  ]);
}

/** Shapes a cost statistic with exact decimal integers. */
function costStatWire(stat: CostStat): unknown {
  return fields([
    ["N", stat.N],
    ["Mean", stat.Mean],
    ["Min", int64(stat.Min)],
    ["Max", int64(stat.Max)],
    ["Spread", int64(stat.Spread)],
  ]);
}

/** Shapes a criterion statistic in its recorded field order. */
function criterionStatWire(stat: CriterionStatWire): unknown {
  return fields([
    ["Mean", stat.Mean],
    ["Spread", stat.Spread],
    ["Min", stat.Min],
    ["Max", stat.Max],
    ["Values", stat.Values],
  ]);
}

export function graderLabels(lane: Lane): string[] {
  return (lane.GraderModels ?? []).map((model) =>
    graderLabel(lane.GraderProvider, model),
  );
}

/**
 * Shapes a lane for JSON with fields in declaration order, criteria sorted by
 * byte order, and flat scenario assertion counts.
 */
export function laneWire(lane: LaneWire): unknown {
  return fields([
    ["Provider", lane.Provider],
    ...(lane.RubricVersion
      ? [["RubricVersion", lane.RubricVersion] as const]
      : []),
    ...(lane.Configuration
      ? [["Configuration", lane.Configuration] as const]
      : []),
    ["RequestedModel", lane.RequestedModel],
    ...(lane.GraderProvider
      ? [["GraderProvider", lane.GraderProvider] as const]
      : []),
    ...(lane.GraderModels !== undefined &&
    lane.GraderModels !== null &&
    lane.GraderModels.length > 0
      ? ([["GraderModels", lane.GraderModels]] as const)
      : []),
    ["ReportedModels", lane.ReportedModels],
    ["N", lane.N],
    ["Overall", lane.Overall],
    ["MinScenario", lane.MinScenario],
    ["Verdict", lane.Verdict],
    [
      "ByCriterion",
      sortedMap(
        Object.fromEntries(
          Object.entries(lane.ByCriterion).map(([name, stat]) => [
            name,
            criterionStatWire(stat),
          ]),
        ),
      ),
    ],
    ["ScenarioOveralls", lane.ScenarioOveralls],
    ["Recommendations", lane.Recommendations],
    ["TopFixes", lane.TopFixes],
    ["Missing", lane.Missing],
    ...(lane.Unscored ? ([["Unscored", lane.Unscored]] as const) : []),
    ["Diagnostics", lane.Diagnostics],
    ["Assertions", assertionStatWire(lane.Assertions)],
    ...(lane.AssertionsByTier !== undefined
      ? ([
          ["AssertionsByTier", tieredAssertionStatWire(lane.AssertionsByTier)],
        ] as const)
      : []),
    [
      "ScenarioAssertions",
      lane.ScenarioAssertions === null
        ? null
        : lane.ScenarioAssertions.map((stat) =>
            fields([
              ["Scenario", stat.Scenario],
              ["Passed", stat.Passed],
              ...(stat.Failed === undefined
                ? []
                : ([["Failed", stat.Failed]] as const)),
              ["Total", stat.Total],
              ...(stat.ByTier !== undefined
                ? ([["ByTier", tieredAssertionStatWire(stat.ByTier)]] as const)
                : []),
            ]),
          ),
    ],
    ...(lane.InvalidAssertions !== undefined
      ? ([
          [
            "InvalidAssertions",
            lane.InvalidAssertions.map((item) =>
              fields([
                ["Scenario", item.Scenario],
                ["ID", item.ID],
                ["Reason", item.Reason],
              ]),
            ),
          ],
        ] as const)
      : []),
    ...(lane.HasConfirmedInvalidity
      ? ([["HasConfirmedInvalidity", true]] as const)
      : []),
    ...(lane.UnconfirmedDelivery
      ? ([["UnconfirmedDelivery", true]] as const)
      : []),
    ...(lane.AssertionGaps
      ? ([["AssertionGaps", lane.AssertionGaps]] as const)
      : []),
    ...(lane.AssertionFeedback
      ? ([
          [
            "AssertionFeedback",
            lane.AssertionFeedback.map((item) =>
              fields([
                ["Scenario", item.Scenario],
                ["ClaimNumber", item.ClaimNumber],
                ["Status", item.Status],
                ["Reason", item.Reason],
              ]),
            ),
          ],
        ] as const)
      : []),
    ["AdjudicatedAssertions", assertionStatWire(lane.AdjudicatedAssertions)],
    ["DurationMS", costStatWire(lane.DurationMS)],
    ["Tokens", costStatWire(lane.Tokens)],
    ...(lane.Usage
      ? [["Usage", usageWire(lane.Usage, costStatWire)] as const]
      : []),
  ]);
}

function emptyCost(): CostStat {
  return { N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n };
}

function addCost(stat: CostStat, value: bigint | null): void {
  if (value === null) return;
  if (stat.N === 0 || value < stat.Min) stat.Min = value;
  if (stat.N === 0 || value > stat.Max) stat.Max = value;
  stat.N++;
  // An incremental mean avoids an unbounded sum; Number() rounds the int64 to
  // the nearest float64.
  stat.Mean += (Number(value) - stat.Mean) / stat.N;
  stat.Spread = stat.Max - stat.Min;
}

/** Rounds halves away from zero and preserves the sign of zero. */
function roundHalfAwayFromZero(x: number): number {
  const t = Math.trunc(x);
  // x - t is the exact fractional part: below 2^52 it fits, above it is zero.
  // For an infinity it is NaN, so t (the infinity) is returned, as for NaN.
  return Math.abs(x - t) >= 0.5 ? t + Math.sign(x) : t;
}

/** Rounds to the workflow's two-place precision. */
export function round2(x: number): number {
  return roundHalfAwayFromZero(x * 100) / 100;
}

/** Averages score values in input order. An empty list yields NaN. */
export function mean(xs: readonly number[]): number {
  let sum = 0;
  for (const x of xs) sum += x;
  return sum / xs.length;
}

/** A single lane or report section cannot represent different configurations. */
export class MixedConfigurations extends Error {
  constructor() {
    super("mixed scorecard configurations: select a single configuration");
    this.name = "MixedConfigurations";
  }
}

/** Resolves the configuration before scoring, including cards without feedback or scores. */
export function requireSingleConfiguration(
  cards: Iterable<Scorecard | null>,
): string | undefined {
  let selected: string | undefined;
  for (const card of cards) {
    if (!card) continue;
    const name = card.configuration || "with_skill";
    if (selected !== undefined && selected !== name)
      throw new MixedConfigurations();
    selected = name;
  }
  return selected;
}

/**
 * Grades cards against the skill release bar (overall at least 3.75, every
 * scenario at least 3.00, and every criterion at least 3.00) with two-place
 * rounding. A score the card lacks counts as 0.
 */
export function aggregateLane(
  provider: string,
  cards: readonly Scorecard[],
  kind: AssetKind,
  validity?: Readonly<Record<string, CardValidity>>,
): Lane {
  const l: Lane = {
    Provider: provider,
    RequestedModel: "",
    ReportedModels: null,
    N: cards.length,
    Overall: 0,
    MinScenario: 0,
    Verdict: "",
    ByCriterion: {},
    ScenarioOveralls: null,
    Recommendations: null,
    TopFixes: null,
    Missing: null,
    Diagnostics: null,
    Assertions: { Passed: 0, Total: 0 },
    ScenarioAssertions: null,
    AdjudicatedAssertions: { Passed: 0, Total: 0 },
    DurationMS: emptyCost(),
    Tokens: emptyCost(),
  };
  if (cards.length === 0) {
    l.Verdict = "error";
    return l;
  }
  const configuration = requireSingleConfiguration(cards);
  const version = cards[0]!.rubricCheck?.version;
  if (cards.some((c) => c.rubricCheck?.version !== version))
    l.RubricVersion = "mixed";
  else if (version) l.RubricVersion = version;
  l.RequestedModel = cards[0]!.requestedModel;
  if (cards.some((card) => card.observedUsage)) {
    const observations = cards.map(usageValues);
    l.Usage = usageStats((role, metric) => {
      const stat = emptyCost();
      for (const usage of observations)
        addCost(stat, usage?.[role]?.[metric] ?? null);
      return stat;
    });
  }
  const seen = new Set<string>();
  const seenGraders = new Set<string>();
  const hasExplicitTiers = cards.some((c) =>
    c.assertions.some((a) => a.tier !== undefined),
  );
  const scored: Scorecard[] = [];
  const byTier = (): TieredAssertionStat => ({
    Must: { Passed: 0, Total: 0 },
    Should: { Passed: 0, Total: 0 },
  });
  const laneByTier = byTier();
  for (const c of cards) {
    addCost(l.DurationMS, c.durationMs);
    addCost(l.Tokens, c.tokens);
    const st: AssertionStat = { Passed: 0, Total: 0 };
    const scenarioByTier = byTier();
    const review =
      (validity && own(validity, c.scenario)) ??
      (c.deliveryVersion
        ? assessValidity(c, "Missing delivery assessment")
        : undefined);
    // The reviewer can locate each claim on the private card. Keep grader
    // text and quoted material out of the lane and its serialized form.
    for (const [index, finding] of review?.feedback.entries() ?? [])
      (l.AssertionFeedback ??= []).push({
        Scenario: c.scenario,
        ClaimNumber: index + 1,
        Status: finding.status,
        Reason: finding.reason,
      });
    if (review?.gap) {
      (l.AssertionGaps ??= []).push({
        Scenario: c.scenario,
        Reason: review.gap,
      });
    }
    const tiers = new Map(
      c.assertions.map((a) => [a.id, effectiveAssertionTier(a)]),
    );
    const grades =
      review?.assertions ??
      c.assertions.map((a) => ({
        id: a.id,
        disposition:
          a.invalid !== undefined ? "invalid" : a.passed ? "pass" : "fail",
        reason: a.invalid,
      }));
    let hasAssertionGap = false;
    for (const [index, { id, disposition, reason }] of grades.entries()) {
      if (disposition === "invalid" || disposition === "gap") {
        const item = { Scenario: c.scenario, ID: id, Reason: reason ?? "" };
        if (disposition === "gap") {
          hasAssertionGap = true;
          (l.AssertionGaps ??= []).push(item);
        } else {
          (l.InvalidAssertions ??= []).push(item);
          if (review) l.HasConfirmedInvalidity = true;
        }
        continue;
      }
      st.Total++;
      if (disposition === "pass") st.Passed++;
      if (hasExplicitTiers) {
        const tier = review
          ? tiers.get(id)
          : effectiveAssertionTier(c.assertions[index]!);
        const bucket =
          tier === "should" ? scenarioByTier.Should : scenarioByTier.Must;
        bucket.Total++;
        if (disposition === "pass") bucket.Passed++;
      }
    }
    if (review?.unconfirmedDelivery && !review.gap && !hasAssertionGap)
      l.UnconfirmedDelivery = true;
    l.Assertions.Passed += st.Passed;
    l.Assertions.Total += st.Total;
    if (hasExplicitTiers) {
      laneByTier.Must.Passed += scenarioByTier.Must.Passed;
      laneByTier.Must.Total += scenarioByTier.Must.Total;
      laneByTier.Should.Passed += scenarioByTier.Should.Passed;
      laneByTier.Should.Total += scenarioByTier.Should.Total;
    }
    if (review) {
      for (const stat of [st, scenarioByTier.Must, scenarioByTier.Should])
        stat.Failed = stat.Total - stat.Passed;
    }
    if (st.Total > 0)
      (l.ScenarioAssertions ??= []).push({
        Scenario: c.scenario,
        ...st,
        ...(hasExplicitTiers && { ByTier: scenarioByTier }),
      });
    // Keep the full evidence on the private card. Report only the first
    // engine-validated gap, even when many chunks lack support.
    const gap =
      c.rubricCheck &&
      rubricUnits(c.rubricCheck).find((unit) => unit.gaps.length)?.gaps[0];
    if (gap)
      (l.Diagnostics ??= []).push(
        `${c.scenario}: rubric gap ${gap.criterion ?? "inventory"} (${gap.code})`,
      );
    // Count independent assertion grades even when the rubric is unscored.
    if (gap || review?.gap || (review && grades.length && !st.Total)) {
      (l.Unscored ??= []).push(c.scenario);
      continue;
    }
    scored.push(c);
    const judge = c.grading?.grader;
    const cross = judge && judge.provider !== c.provider;
    if (cross) l.GraderProvider = judge.provider;
    const grader = cross ? judge.requested_model : c.graderModel;
    if (grader && !seenGraders.has(grader)) {
      seenGraders.add(grader);
      (l.GraderModels ??= []).push(grader);
    }
    if (!seen.has(c.reportedModel)) {
      seen.add(c.reportedModel);
      (l.ReportedModels ??= []).push(c.reportedModel);
    }
    (l.Recommendations ??= []).push(c.recommendation);
    (l.TopFixes ??= []).push(c.topFix);
  }
  if (l.AssertionFeedback) l.Configuration = configuration;
  if (hasExplicitTiers) l.AssertionsByTier = laneByTier;
  if (validity || cards.some((c) => c.deliveryVersion)) {
    for (const stat of [l.Assertions, laneByTier.Must, laneByTier.Should])
      stat.Failed = stat.Total - stat.Passed;
  }
  l.N = scored.length;
  if (!scored.length) {
    l.Verdict = "error";
    return l;
  }

  const score = (c: Scorecard, crit: string) => own(c.scores, crit) ?? 0;
  const crits = criteriaForAsset(kind);
  const critMeans: number[] = [];
  const critMeanByName: Record<string, number> = {};
  for (const crit of crits) {
    const st: CriterionStat = {
      Mean: 0,
      Spread: 0,
      Min: 5,
      Max: 0,
      Values: [],
    };
    let sum = 0;
    for (const c of scored) {
      const v = score(c, crit);
      st.Values.push(v);
      sum += v;
      if (v < st.Min) st.Min = v;
      if (v > st.Max) st.Max = v;
    }
    st.Mean = round2(sum / scored.length);
    st.Spread = st.Max - st.Min;
    l.ByCriterion[crit] = st;
    critMeans.push(st.Mean);
    critMeanByName[crit] = st.Mean;
  }
  l.Overall = round2(mean(critMeans));

  l.MinScenario = Infinity;
  for (const c of scored) {
    let sum = 0;
    for (const crit of crits) sum += score(c, crit);
    const so = round2(sum / crits.length);
    (l.ScenarioOveralls ??= []).push(so);
    l.MinScenario = Math.min(l.MinScenario, so);
  }
  const passing = passesRubricBar(
    l.Overall,
    l.MinScenario,
    critMeanByName,
    crits,
  );
  l.Verdict =
    l.Unscored || l.AssertionGaps
      ? "error"
      : passing
        ? "passing"
        : "needs-revision";
  return l;
}

/**
 * Returns the skill rubric after checking that every criterion the lanes scored
 * belongs to it, so a report never grades scores against a rubric they were not
 * scored on. The first lane carrying another name throws, naming those
 * criteria in byte order.
 */
export function laneCriteria(lanes: readonly Lane[]): readonly string[] {
  for (const l of lanes) {
    const unknown = Object.keys(l.ByCriterion).filter(
      (name) => !Criteria.includes(name),
    );
    if (unknown.length > 0)
      throw new Error(
        `lane ${l.Provider} scored unknown criteria: ${sortBytes(unknown).join(", ")}`,
      );
  }
  return Criteria;
}

/**
 * Uses the supplied rubric hint only when every lane lacks score evidence;
 * otherwise returns what laneCriteria returns. A null hint is the skill rubric,
 * while an empty hint is returned as given.
 */
export function laneCriteriaHinted(
  lanes: readonly Lane[],
  hint: readonly string[] | null,
): readonly string[] {
  for (const l of lanes)
    if (Object.keys(l.ByCriterion).length > 0) return laneCriteria(lanes);
  return hint !== null ? hint : Criteria;
}
