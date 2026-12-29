import { graderLabels } from "../../results/aggregate.ts";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { formatFixed } from "../../encoding/format.ts";
import { encodeByteString } from "../../encoding/byte-string.ts";
import type { AssertionAdjudication } from "../../results/adjudication.ts";
import {
  formatAssertionsByTier,
  formatTierFailureNote,
  retainedCardCount,
  usageRows,
  type CostStat,
  type Lane,
  type TieredAssertionStat,
} from "../../results/aggregate.ts";
import {
  EffortMismatch,
  requireSameEffortByProvider,
  scorecardGradingMethod,
  selectedScorecards,
  type ConfigurationComparison,
  type GradingMethod,
} from "../../results/comparison.ts";
import type { Scorecard } from "../../results/scorecard.ts";
import { formatCost, type ReportSink } from "../markdown/render.ts";
import type {
  Configuration,
  Criterion,
  Data,
  Material,
  Observation,
  ReportAdjudicatedAssertion,
} from "../types.ts";
import {
  adjudicationJson,
  comparisonJson,
  laneJson,
  scorecardJson,
} from "../wire.ts";
import {
  executeTemplate,
  TrustedHtml,
  type TemplateFunctions,
  type Value,
} from "./template-eval.ts";
import { parseTemplate, type Template } from "./template-parse.ts";

export type { ReportSink };

/** Options a test can use to render a template other than the bundled one. */
export interface ViewOptions {
  /** The template source; CRLF line ends are normalized before it is used. */
  template?: string;
}

const scriptOpen = "<script>";
const scriptClose = "</script>";

let bundledSource: string | undefined;

/** The bundled viewer template is read once. */
function bundledTemplate(): string {
  bundledSource ??= readFileSync(
    new URL("./templates/view.html", import.meta.url),
    "utf8",
  );
  return bundledSource;
}

interface PreparedTemplate {
  template: Template;
  scriptHash: string;
}

const prepared = new Map<string, PreparedTemplate>();

/**
 * Normalizes line ends, hashes the one static script for the page's
 * Content-Security-Policy and parses the template. HTML parsers normalize CRLF
 * before CSP hashing, so the hash covers the LF text the page will emit,
 * including when a Windows checkout gave the template CRLF line ends. Captured
 * evidence is data and never part of the hashed script.
 */
function prepare(source: string): PreparedTemplate {
  // Keyed by the source as given, so a CRLF copy is normalized and hashed on
  // its own and never answered from the entry of its LF twin.
  const cached = prepared.get(source);
  if (cached !== undefined) return cached;
  const normalized = source.replaceAll("\r\n", "\n");
  const open = normalized.indexOf(scriptOpen);
  const rest = open === -1 ? "" : normalized.slice(open + scriptOpen.length);
  const close = rest.indexOf(scriptClose);
  if (open === -1 || close === -1)
    throw new Error("bundled viewer script missing");
  const digest = createHash("sha256")
    .update(rest.slice(0, close), "utf8")
    .digest("base64");
  const result = {
    template: parseTemplate(normalized),
    scriptHash: `sha256-${digest}`,
  };
  prepared.set(source, result);
  return result;
}

// ---------------------------------------------------------------------------
// Presentation helpers
// ---------------------------------------------------------------------------

/** Replaces malformed bytes and NUL in text-table cells. */
const replacementRune = String.fromCodePoint(0xfffd);

function isByteMarker(unit: string): boolean {
  if (unit.length !== 1) return false;
  const code = unit.charCodeAt(0);
  return code >= 0xdc80 && code <= 0xdcff;
}

/**
 * Use simple uppercase mapping, which yields one code point. Keep the
 * character when it has no single-code-point uppercase mapping. The few
 * characters whose simple mapping exists beside a longer full mapping (Greek
 * with iota subscript) differ; scenario and configuration names do not use them.
 */
function upperRune(rune: string): string {
  const upper = rune.toUpperCase();
  return Array.from(upper).length === 1 ? upper : rune;
}

/**
 * Changes presentation only; stored identities and feedback keys stay exact.
 * Each malformed byte becomes U+FFFD.
 */
export function viewLabel(value: string): string {
  switch (value) {
    case "happy":
      return "Happy path";
    case "edge":
      return "Edge case";
    case "with_skill":
      return "With skill";
    case "without_skill":
      return "Without skill";
  }
  const spaced = value.replaceAll("_", " ").replaceAll("-", " ");
  if (spaced === "") return spaced;
  const runes = Array.from(spaced, (unit) =>
    isByteMarker(unit) ? replacementRune : unit,
  );
  return upperRune(runes[0]!) + runes.slice(1).join("");
}

function viewMinimum(card: Scorecard): number {
  let result = 5;
  for (const value of Object.values(card.scores ?? {}))
    if (value < result) result = value;
  return result;
}

function bytewise(a: string, b: string): number {
  return Buffer.compare(encodeByteString(a), encodeByteString(b));
}

/** Escapes the six HTML syntax bytes used by the template helper. */
const textTemplateTable: Readonly<Record<string, string>> = {
  "\0": replacementRune,
  '"': "&#34;",
  "'": "&#39;",
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
};

function textTemplateEscape(text: string): string {
  return text.replace(/[\0"'&<>]/g, (char) => textTemplateTable[char]!);
}

// ---------------------------------------------------------------------------
// The template's view of the report
// ---------------------------------------------------------------------------

/*
 * Project the report onto the template's field names. Use `bigint` for
 * counts so the template prints decimal integers. The functions that marshal JSON or read scores
 * need the real model, not the projection, so each projected object that has
 * one is registered against it for this render.
 */

type Model =
  | { kind: "data"; data: Data }
  | { kind: "card"; card: Scorecard }
  | { kind: "lane"; lane: Lane }
  | { kind: "cost"; stat: CostStat; unscored: number }
  | { kind: "tiered"; stat: TieredAssertionStat }
  | { kind: "comparison"; comparison: ConfigurationComparison }
  | { kind: "adjudication"; adjudication: AssertionAdjudication };

type View = { [key: string]: Value };

class Projector {
  readonly models = new WeakMap<object, Model>();

  private tag(view: View, model: Model): View {
    this.models.set(view, model);
    return view;
  }

  private list<T>(
    items: readonly T[] | null,
    project: (item: T) => Value,
  ): Value {
    return items === null ? null : items.map(project);
  }

  data(data: Data): View {
    return this.tag(
      {
        Results: data.Results,
        Coverage: data.Coverage,
        Complete: data.Complete,
        Diagnostics: data.Diagnostics,
        Run: {
          Comparisons: this.list(data.Run.Comparisons, (c) =>
            this.comparison(c),
          ),
        },
        Configurations: this.list(data.Configurations, (c) =>
          this.configuration(c),
        ),
        Previous: data.Previous === null ? null : this.data(data.Previous),
      },
      { kind: "data", data },
    );
  }

  private configuration(c: Configuration): View {
    return {
      Name: c.Name,
      Leaf: { Lanes: c.Leaf.Lanes.map((lane) => this.lane(lane)) },
      Observations: this.list(c.Observations, (o) => this.observation(o)),
      SubScenarioCoverage:
        c.SubScenarioCoverage === null
          ? null
          : new Map(Object.entries(c.SubScenarioCoverage)),
    };
  }

  private cost(stat: CostStat, unscored: number): View {
    return this.tag(
      {
        N: BigInt(stat.N),
        Mean: stat.Mean,
        Min: stat.Min,
        Max: stat.Max,
        Spread: stat.Spread,
      },
      { kind: "cost", stat, unscored },
    );
  }

  private tiered(stat: TieredAssertionStat): View {
    return this.tag(
      {
        Must: {
          Passed: BigInt(stat.Must.Passed),
          Total: BigInt(stat.Must.Total),
        },
        Should: {
          Passed: BigInt(stat.Should.Passed),
          Total: BigInt(stat.Should.Total),
        },
      },
      { kind: "tiered", stat },
    );
  }

  private lane(lane: Lane): View {
    const cards = retainedCardCount(lane);
    const unscored = lane.Unscored ?? [];
    return this.tag(
      {
        Provider: lane.Provider,
        RequestedModel: lane.RequestedModel,
        GraderModels: lane.GraderModels ? graderLabels(lane) : null,
        ReportedModels: lane.ReportedModels,
        N: BigInt(lane.N),
        Overall: lane.Overall,
        MinScenario: lane.MinScenario,
        Verdict: lane.Verdict,
        ByCriterion: new Map(
          Object.entries(lane.ByCriterion).map(
            ([name, stat]): [string, Value] => [
              name,
              {
                Mean: stat.Mean,
                Spread: BigInt(stat.Spread),
                Min: BigInt(stat.Min),
                Max: BigInt(stat.Max),
              },
            ],
          ),
        ),
        Missing: lane.Missing,
        Diagnostics: unscored.length
          ? [
              ...(lane.Diagnostics ?? []),
              ...unscored.map((name) => "Unscored scenario " + name),
            ]
          : lane.Diagnostics,
        Assertions: {
          Passed: BigInt(lane.Assertions.Passed),
          Total: BigInt(lane.Assertions.Total),
        },
        AssertionsByTier:
          lane.AssertionsByTier === undefined
            ? null
            : this.tiered(lane.AssertionsByTier),
        ScenarioAssertions: this.list(lane.ScenarioAssertions, (s) => ({
          Scenario: s.Scenario,
          Passed: BigInt(s.Passed),
          Total: BigInt(s.Total),
          ByTier: s.ByTier === undefined ? null : this.tiered(s.ByTier),
        })),
        DurationMS: this.cost(lane.DurationMS, unscored.length),
        Tokens: this.cost(lane.Tokens, unscored.length),
        Usage: usageRows(lane.Usage).map(({ label, stat }) => ({
          Label: label,
          Cost: formatCost(stat, cards),
        })),
      },
      { kind: "lane", lane },
    );
  }

  private comparison(c: ConfigurationComparison): View {
    const mean = (m: ConfigurationComparison["DurationMS"]): View => ({
      N: BigInt(m.N),
      Current: m.Current,
      Control: m.Control,
      Delta: m.Delta,
    });
    const usageMean = (m: ConfigurationComparison["Tokens"]): View => ({
      N: BigInt(m.N),
      Current: formatFixed(m.Current, 2),
      Control: formatFixed(m.Control, 2),
      Delta: formatFixed(m.Delta, 2, true),
    });
    return this.tag(
      {
        Configuration: c.Configuration,
        Provider: c.Provider,
        Complete: c.Complete,
        Pairs: BigInt(c.Pairs),
        Expected: BigInt(c.Expected),
        Missing: c.Missing,
        Flags: c.Flags,
        Criteria: new Map(
          Object.entries(c.Criteria).map(([name, m]): [string, Value] => [
            name,
            mean(m),
          ]),
        ),
        DurationMS: mean(c.DurationMS),
        Tokens: c.Usage ? usageMean(c.Tokens) : mean(c.Tokens),
        Usage: usageRows(c.Usage).map(({ label, stat }) => ({
          Label: label,
          Expected: BigInt(c.Expected),
          ...usageMean(stat),
        })),
      },
      { kind: "comparison", comparison: c },
    );
  }

  private card(card: Scorecard): View {
    return this.tag(
      {
        HighestRisk: card.highestRisk,
        TopFix: card.topFix,
        Recommendation: card.recommendation,
      },
      { kind: "card", card },
    );
  }

  private observation(o: Observation): View {
    return {
      Scenario: o.Scenario,
      Provider: o.Provider,
      RequestedModel: o.RequestedModel,
      GraderModel: o.GraderModel ?? "",
      FeedbackKey: o.FeedbackKey,
      Excluded: o.Excluded,
      SemanticStatus: o.SemanticStatus,
      AdjudicationStatus: o.AdjudicationStatus,
      PreviousStatus: o.PreviousStatus,
      PreviousComparable:
        o.PreviousCriteria !== null || o.PreviousStatus === "compatible",
      Adjudication:
        o.Adjudication === null
          ? null
          : this.tag(
              {
                Reviewer: o.Adjudication.reviewer,
                ReviewerKind: o.Adjudication.reviewerKind,
                Summary: o.Adjudication.summary,
              },
              { kind: "adjudication", adjudication: o.Adjudication },
            ),
      AdjudicatedAssertions: {
        Passed: BigInt(o.AdjudicatedAssertions.Passed),
        Total: BigInt(o.AdjudicatedAssertions.Total),
      },
      AdjudicatedRows: this.list(
        o.AdjudicatedRows,
        (row: ReportAdjudicatedAssertion): View => ({
          ID: row.ID,
          Text: row.Text,
          OriginalPassed: row.OriginalPassed,
          FinalPassed: row.FinalPassed,
          Reason: row.Reason,
          Evidence: row.Evidence,
        }),
      ),
      PreviousCard: o.PreviousCard === null ? null : this.card(o.PreviousCard),
      PreviousCriteria: this.list(
        o.PreviousCriteria,
        (row: Criterion): View => ({
          Name: row.Name,
          Current: BigInt(row.Current),
          Previous: BigInt(row.Previous),
          Delta: BigInt(row.Delta),
          Highlight: row.Highlight,
        }),
      ),
      Card: o.Card === null ? null : this.card(o.Card),
      Materials: this.list(o.Materials, (m: Material): View => ({
        Label: m.Label,
        Path: m.Path,
        Text: m.Text,
        Available: m.Available,
      })),
    };
  }
}

// ---------------------------------------------------------------------------
// Template functions
// ---------------------------------------------------------------------------

function functions(
  models: WeakMap<object, Model>,
  scriptHash: string,
): TemplateFunctions {
  const model = <K extends Model["kind"]>(
    value: Value,
    kind: K,
  ): Extract<Model, { kind: K }> => {
    const found =
      typeof value === "object" && value !== null
        ? models.get(value)
        : undefined;
    if (found === undefined || found.kind !== kind)
      throw new Error(`expected a ${kind} value`);
    return found as Extract<Model, { kind: K }>;
  };
  const integer = (value: Value): number => {
    if (typeof value === "bigint") return Number(value);
    if (typeof value === "number") return value;
    throw new Error("expected an integer");
  };
  const text = (value: Value): string => {
    if (typeof value !== "string") throw new Error("expected a string");
    return value;
  };

  return {
    scriptHash: () => scriptHash,
    signed(value) {
      const n = integer(value);
      return n >= 0 ? `+${n}` : String(n);
    },
    json(value) {
      if (typeof value !== "object" || value === null)
        throw new Error("cannot marshal a non-model value");
      const found = models.get(value);
      switch (found?.kind) {
        case "card":
          return scorecardJson(found.card);
        case "lane":
          return laneJson(found.lane);
        case "comparison":
          return comparisonJson(found.comparison);
        case "adjudication":
          return adjudicationJson(found.adjudication);
        default:
          throw new Error("cannot marshal a value with no model");
      }
    },
    // The viewer template supplies the scored count. Retained unscored
    // cards can also carry measurements.
    cost(value, scored) {
      const { stat, unscored } = model(value, "cost");
      return formatCost(stat, integer(scored) + unscored);
    },
    tierSummary(value) {
      if (value === null || value === undefined) return "";
      const stat = model(value, "tiered").stat;
      const note = formatTierFailureNote(stat);
      const suffix = note !== "" ? `; ${note}` : "";
      return ` (${formatAssertionsByTier(stat)}${suffix})`;
    },
    readable: (value) => viewLabel(text(value)),
    overview: (root) => summarize(model(root, "data").data),
    cardAverage(card) {
      const scores = Object.values(model(card, "card").card.scores ?? {});
      if (scores.length === 0) return "n/a";
      const sum = scores.reduce((total, value) => total + value, 0);
      return formatFixed(sum / scores.length, 1);
    },
    minimum: (card) => BigInt(viewMinimum(model(card, "card").card)),
    // An empty cell prints nothing, so a lane without coverage renders
    // byte-identically to a page that never made the call.
    coverageNote(coverage, provider) {
      const cells =
        coverage instanceof Map ? (coverage.get(text(provider)) ?? "") : "";
      if (cells === "") return new TrustedHtml("");
      return new TrustedHtml(
        `<p>Sub-scenario coverage (informational): ${textTemplateEscape(text(cells))}</p>\n`,
      );
    },
    lowest(card) {
      const real = model(card, "card").card;
      const least = viewMinimum(real);
      return Object.entries(real.scores ?? {})
        .filter(([, value]) => value === least)
        .map(([name]) => viewLabel(name))
        .sort(bytewise)
        .join(" and ");
    },
  };
}

/** Shows a range rather than averaging distinct configuration/provider results. */
function summarize(data: Data): View {
  const configurations = data.Configurations ?? [];
  const methods = new Set<GradingMethod>();
  let accepted = 0;
  const cards = [
    ...selectedScorecards(...configurations.map((c) => c.Leaf.Cards)),
  ];
  for (const card of cards) {
    if (card === null) continue;
    accepted++;
    const method = scorecardGradingMethod(card);
    if (method !== null) methods.add(method);
  }
  let comparable = methods.size <= 1;
  if (comparable) {
    try {
      requireSameEffortByProvider(cards);
    } catch (cause) {
      if (!(cause instanceof EffortMismatch)) throw cause;
      comparable = false;
    }
  }
  const qualities = new Set<string>();
  const scenarios = new Set<string>();
  const providers = new Set<string>();
  let observed = 0;
  let low = 0;
  let high = 0;
  let haveScore = false;
  for (const config of configurations) {
    for (const o of config.Observations ?? []) {
      scenarios.add(o.Scenario);
      providers.add(o.Provider);
    }
    if (!comparable) continue;
    for (const lane of config.Leaf.Lanes) {
      observed += retainedCardCount(lane);
      if (lane.N === 0) continue;
      qualities.add(lane.Verdict);
      if (!haveScore || lane.Overall < low) low = lane.Overall;
      if (!haveScore || lane.Overall > high) high = lane.Overall;
      haveScore = true;
    }
  }
  let quality = "Unavailable";
  if (qualities.size === 1) quality = viewLabel([...qualities][0]!);
  else if (qualities.size > 1) quality = "Mixed results";
  let score = "n/a";
  if (haveScore) {
    score = formatFixed(low, 1);
    if (low !== high) score = `${formatFixed(low, 1)}–${formatFixed(high, 1)}`;
  }
  return {
    Comparable: comparable,
    Quality: quality,
    Score: score,
    Observed: BigInt(comparable ? observed : accepted),
    Scenarios: BigInt(scenarios.size),
    Providers: BigInt(providers.size),
  };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/**
 * Builds the offline HTML report for prepared evidence. It performs no
 * selection or file access beyond reading the bundled template once. A value
 * that cannot be written as JSON, or a template defect, throws before any byte
 * is returned, so a caller never holds a partial page.
 */
export function renderViewHtml(data: Data, options: ViewOptions = {}): Buffer {
  const { template, scriptHash } = prepare(
    options.template ?? bundledTemplate(),
  );
  const projector = new Projector();
  const root = projector.data(data);
  return executeTemplate(
    template,
    root,
    functions(projector.models, scriptHash),
  );
}

/**
 * Writes the page to a sink in one write. A sink that reports fewer bytes than
 * it was given fails with `short write`; a sink that reports no count (a Node
 * stream) is trusted.
 */
export function render(
  w: ReportSink,
  data: Data,
  options: ViewOptions = {},
): void {
  const body = renderViewHtml(data, options);
  const written = w.write(body);
  if (typeof written === "number" && written !== body.length)
    throw new Error("short write");
}
