import { graderLabels } from "../../results/aggregate.ts";
import { encodeByteString } from "../../encoding/byte-string.ts";
import { formatFixed } from "../../encoding/format.ts";
import { own } from "../../encoding/record.ts";
import {
  formatAssertionsByTier,
  formatAssertionStat,
  formatTierFailureNote,
  retainedCardCount,
  usageRows,
  type AssertionStat,
  type CostStat,
} from "../../results/aggregate.ts";
import type { Data } from "../types.ts";
import {
  adjudicatedRowsJson,
  adjudicationJson,
  comparisonJson,
  laneJson,
  scorecardJson,
} from "../wire.ts";

const backtick = 0x60;

/** The part of a writer a render needs; a Node stream and the verb sinks satisfy it. */
export interface ReportSink {
  write(chunk: Uint8Array): unknown;
}

/** Counts the observed measurements of a cost statistic against the cards that could hold one. */
export function formatCost(stat: CostStat, cards: number): string {
  if (stat.N === 0) return `mean n/a, spread n/a (0/${cards} present)`;
  return `mean ${formatFixed(stat.Mean, 2)}, spread ${stat.Spread} (${stat.N}/${cards} present)`;
}

/** Prints assertion counts and percentages. A zero total yields `NaN%`. */
export function formatAssertions(stat: AssertionStat): string {
  return `${stat.Passed}/${stat.Total} (${formatFixed((100 * stat.Passed) / stat.Total, 2)}%)`;
}

/** Prints an integer with an explicit sign. */
function signed(value: number): string {
  return value >= 0 ? `+${value}` : String(value);
}

const fenceCloseCache: Buffer[] = [];
function closeFenceBuffer(length: number): Buffer {
  let cached = fenceCloseCache[length];
  if (cached === undefined) {
    cached = Buffer.from(`\n${"`".repeat(length)}\n\n`);
    fenceCloseCache[length] = cached;
  }
  return cached;
}

/**
 * Accumulates the report as byte chunks. Evidence stays bytes end to end, so
 * text that is not valid UTF-8 reaches the output unchanged.
 */
class Chunks {
  readonly parts: Uint8Array[] = [];

  text(value: string): void {
    this.parts.push(encodeByteString(value));
  }

  /**
   * Writes a value as a fenced literal block. The fence is longer than every
   * backtick run in the value (and at least three), so hostile Markdown, HTML
   * and links stay literal code-block content.
   */
  literal(label: string, value: string | Uint8Array): void {
    const bytes = typeof value === "string" ? encodeByteString(value) : value;
    const buf = Buffer.isBuffer(bytes)
      ? bytes
      : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let longest = 0;
    let pos = buf.indexOf(backtick);
    while (pos !== -1) {
      let end = pos + 1;
      while (end < buf.length && buf[end] === backtick) end++;
      const run = end - pos;
      if (run > longest) longest = run;
      pos = buf.indexOf(backtick, end);
    }
    const fenceLen = Math.max(3, longest + 1);
    const fence = fenceLen === 3 ? "```" : "`".repeat(fenceLen);
    this.text(`${label}\n\n${fence}\n`);
    this.parts.push(buf);
    this.parts.push(closeFenceBuffer(fenceLen));
  }

  bytes(): Buffer {
    return Buffer.concat(this.parts);
  }
}

/**
 * Builds the Markdown for already prepared report data. A value that cannot be
 * written as JSON throws before any byte is returned, so a caller never holds
 * a partial report.
 */
export function renderMarkdown(d: Data): Buffer {
  const b = new Chunks();
  b.text("# Evaluation report\n\n");
  b.text(
    d.Complete
      ? "Execution completeness: complete\n\n"
      : "Execution completeness: incomplete\n\n",
  );
  b.text("Quality verdicts are independent of execution completeness.\n\n");
  b.literal("Results", d.Results);
  b.literal("Coverage", d.Coverage);
  if (d.Previous !== null) {
    b.literal("Previous run comparison", d.Previous.Results);
    for (const diagnostic of d.Previous.Diagnostics ?? [])
      b.literal("Previous diagnostic", diagnostic);
  }
  for (const diagnostic of d.Diagnostics ?? [])
    b.literal("Diagnostic", diagnostic);
  for (const c of d.Configurations ?? []) {
    b.text("## Configuration\n\n");
    b.literal("Name", c.Name);
    for (const l of c.Leaf.Lanes) {
      b.text("### Lane aggregate\n\n");
      b.literal(
        "Validated aggregate (shared quality verdict and exact statistics)",
        laneJson(l),
      );
      if (l.GraderModels && l.GraderModels.length > 0)
        b.literal("Grader model", graderLabels(l).join(", "));
      if (l.AssertionsByTier !== undefined) {
        const note = formatTierFailureNote(l.AssertionsByTier);
        const suffix = note !== "" ? ` (${note})` : "";
        b.literal(
          "Assertions by tier",
          `overall: ${formatAssertionStat(l.Assertions)}; ${formatAssertionsByTier(l.AssertionsByTier)}${suffix}`,
        );
      }
      const cards = retainedCardCount(l);
      b.literal("Observed duration_ms", formatCost(l.DurationMS, cards));
      b.literal("Observed tokens", formatCost(l.Tokens, cards));
      for (const { label, stat } of usageRows(l.Usage))
        b.literal(`Observed ${label}`, formatCost(stat, cards));
      const cells = own(c.SubScenarioCoverage ?? {}, l.Provider) ?? "";
      if (cells !== "")
        b.literal("Sub-scenario coverage (informational)", cells);
    }
    for (const o of c.Observations ?? []) {
      b.text("### Scenario observation\n\n");
      b.literal("Scenario", o.Scenario);
      b.literal("Provider", o.Provider);
      if (o.GraderModel !== undefined && o.GraderModel !== "")
        b.literal("Grader model", o.GraderModel);
      if (o.Card !== null && o.Card.observation !== null) {
        b.literal(
          "Behavioral evidence",
          "observed messages with validated assertion citations",
        );
        if (o.Excluded)
          b.literal(
            "Semantic review",
            `${o.SemanticStatus}; excluded from aggregate and comparisons`,
          );
        else
          b.literal(
            "Semantic review",
            "accepted independent review attestation; reviewer identity is not authenticated",
          );
      } else {
        b.literal(
          "Behavioral evidence",
          "unverified: no validated observed-subject record",
        );
      }
      if (o.AdjudicationStatus !== "")
        b.literal("Adjudication unavailable", o.AdjudicationStatus);
      if (o.Adjudication !== null) {
        b.literal(
          "Adjudicated assertions",
          `${formatAssertions(o.AdjudicatedAssertions)}; separate from grader scores and comparisons`,
        );
        b.literal(
          "Adjudication attribution",
          `${o.Adjudication.reviewer} (${o.Adjudication.reviewerKind}); independent attestation, not authenticated identity`,
        );
        b.literal(
          "Original and final assertion decisions",
          adjudicatedRowsJson(o.AdjudicatedRows),
        );
        b.literal("Adjudication receipt", adjudicationJson(o.Adjudication));
      }
      if (d.Previous !== null) {
        b.literal("Previous comparison status", o.PreviousStatus);
        if (o.PreviousCard !== null) {
          b.literal(
            "Previous validated scorecard",
            scorecardJson(o.PreviousCard),
          );
        }
        if (
          o.PreviousCard !== null &&
          (o.PreviousCriteria !== null || o.PreviousStatus === "compatible")
        ) {
          b.text(
            "Criterion | Current | Previous | Delta (current-minus-previous) | Highlight\n--- | --- | --- | --- | ---\n",
          );
          for (const row of o.PreviousCriteria ?? [])
            b.text(
              `${row.Name} | ${row.Current} | ${row.Previous} | ${signed(row.Delta)} | ${row.Highlight}\n`,
            );
          b.text("\n");
        }
      }
      if (o.Card === null) b.text("Scorecard: unavailable or invalid\n\n");
      else b.literal("Validated scorecard", scorecardJson(o.Card));
      for (const m of o.Materials ?? []) {
        b.literal(`${m.Label} path`, m.Path);
        b.literal(m.Label, m.Text);
      }
    }
  }
  b.text("## Configuration comparisons\n\n");
  for (const c of d.Run.Comparisons ?? []) {
    b.literal("Shared paired statistics and deltas", comparisonJson(c));
    if (c.DurationMS.N === 0)
      b.text("duration_ms: unavailable (0 observed pairs)\n\n");
    if (!c.Usage) {
      if (c.Tokens.N === 0)
        b.text("tokens: unavailable (0 observed pairs)\n\n");
      continue;
    }
    b.text(
      "Metric | Current | Control | Delta (current-minus-control) | Paired\n--- | --- | --- | --- | ---\n",
    );
    for (const { label, stat } of [
      { label: "tokens", stat: c.Tokens },
      ...usageRows(c.Usage),
    ]) {
      const values =
        stat.N === 0
          ? "n/a | n/a | n/a"
          : `${formatFixed(stat.Current, 2)} | ${formatFixed(stat.Control, 2)} | ${formatFixed(stat.Delta, 2, true)}`;
      b.text(`${label} | ${values} | ${stat.N}/${c.Expected}\n`);
    }
    b.text("\n");
  }
  return b.bytes();
}

/**
 * Writes the report to a sink in one write. A sink that reports fewer bytes
 * than it was given fails with `short write`; a sink that reports no count
 * (a Node stream) is trusted.
 */
export function render(w: ReportSink, d: Data): void {
  const body = renderMarkdown(d);
  const written = w.write(body);
  if (typeof written === "number" && written !== body.length)
    throw new Error("short write");
}
