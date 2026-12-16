import { indentJson } from "../encoding/json-indent.ts";
import { fields, int64, marshal } from "../encoding/json-write.ts";
import type { AssertionAdjudication } from "../results/adjudication.ts";
import { laneWire, type LaneWire } from "../results/aggregate.ts";
import {
  comparisonWire,
  type ComparisonWireInput,
} from "../results/comparison.ts";
import {
  compactRaw,
  indentedScorecard,
  type ScorecardWireInput,
} from "../results/scorecard.ts";
import type { ReportAdjudicatedAssertion } from "./types.ts";

/*
 * JSON text for the values the Markdown and HTML renderers embed. It uses
 * two spaces of indentation, the declared field names and order, escapes for
 * `<`, `>` and `&`, no
 * trailing newline and no size limit. A failure (for example raw evidence that
 * is not JSON) throws before any text is returned, so a caller never holds a
 * partial block.
 */

/** Indents a value already shaped for the ordered JSON writer. */
export function wireText(wire: unknown): string {
  return indentJson(marshal(wire));
}

/** One provider's aggregate, with the report's public field names. */
export function laneJson(lane: LaneWire): string {
  return wireText(laneWire(lane));
}

/** One paired comparison, with the report's public field names. */
export function comparisonJson(comparison: ComparisonWireInput): string {
  return wireText(comparisonWire(comparison));
}

/** A validated scorecard as the retained card file spells it, minus the final newline. */
export function scorecardJson(card: ScorecardWireInput): string {
  return indentedScorecard(card);
}

/** Embeds the rows of the original and final assertion decisions; nil is `null`. */
export function adjudicatedRowsJson(
  rows: readonly ReportAdjudicatedAssertion[] | null,
): string {
  return wireText(
    rows === null
      ? null
      : rows.map((row) =>
          fields([
            ["ID", row.ID],
            ["Text", row.Text],
            ["OriginalPassed", row.OriginalPassed],
            ["FinalPassed", row.FinalPassed],
            ["Reason", row.Reason],
            ["Evidence", row.Evidence],
          ]),
        ),
  );
}

/**
 * Embeds an adjudication receipt with its snake_case wire names. The evidence
 * members are raw JSON, which the marshaller cannot embed, so the object is
 * assembled from already encoded members.
 */
export function adjudicationJson(adjudication: AssertionAdjudication): string {
  const object = (entries: readonly (readonly [string, string])[]): string =>
    `{${entries.map(([key, value]) => `${marshal(key)}:${value}`).join(",")}}`;
  const assertions =
    adjudication.assertions === null
      ? "null"
      : `[${adjudication.assertions
          .map((assertion) =>
            object([
              ["id", marshal(assertion.id)],
              ["passed", marshal(assertion.passed)],
              ["reason", marshal(assertion.reason)],
              ["evidence", compactRaw(assertion.evidence)],
            ]),
          )
          .join(",")}]`;
  const version =
    typeof adjudication.version === "bigint"
      ? int64(adjudication.version)
      : adjudication.version;
  return indentJson(
    object([
      ["version", marshal(version)],
      ["scorecard_sha256", marshal(adjudication.scorecardSha256)],
      ["grader_prompt_sha256", marshal(adjudication.graderPromptSha256)],
      ["grader_stdout_sha256", marshal(adjudication.graderStdoutSha256)],
      ["source_review_sha256", marshal(adjudication.sourceReviewSha256)],
      ["reviewer", marshal(adjudication.reviewer)],
      ["reviewer_kind", marshal(adjudication.reviewerKind)],
      ["independent", marshal(adjudication.independent)],
      ["summary", marshal(adjudication.summary)],
      ["assertions", assertions],
    ]),
  );
}
