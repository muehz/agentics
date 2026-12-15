import type { AssertionAdjudication } from "../results/adjudication.ts";
import type { AssertionStat } from "../results/aggregate.ts";
import type { Scorecard } from "../results/scorecard.ts";
import type { AggregateLeaf } from "../runs/aggregate.ts";
import type { AggregateRun } from "../runs/configuration-reader.ts";
import type { WorkspaceSmoke } from "../runs/workspace-smoke.ts";

/*
 * The report models use the field names shared by the bundled view template
 * and its embedded JSON. Three rules apply throughout.
 *
 * - Represent absent collections and optional values as `null`. Empty and
 *   absent collections have distinct JSON representations.
 * - Represent int64 values as `bigint`. Report counts and scores use `number`,
 *   and the scorecard and lane models own the int64 cost fields.
 * - Evidence read from disk is raw bytes (`Buffer`), never decoded text, so
 *   evidence that is not valid UTF-8 reaches the renderers unchanged.
 *
 * `Scorecard`, `AssertionAdjudication`, and the run manifest use the camelCase
 * models from their own modules.
 */

/** Keeps captured execution coverage separate from shared quality verdicts. */
export interface Data {
  Results: string;
  Coverage: string;
  Complete: boolean;
  Run: AggregateRun;
  /** Standalone inspection provenance, never a cycle or paired manifest. */
  WorkspaceSmoke?: WorkspaceSmoke;
  /** An explicit selector outside the smoke record is a usage error. */
  SelectionRefused?: true;
  Diagnostics: string[] | null;
  Configurations: Configuration[] | null;
  Previous: Data | null;
}

/** Groups observations for one retained run configuration. */
export interface Configuration {
  Name: string;
  Leaf: AggregateLeaf;
  Observations: Observation[] | null;
  /**
   * Maps a provider to its `<scenario> <covered>/<listed>` cells, as the
   * aggregate verb prints them. Informational: it never affects `Complete`.
   */
  SubScenarioCoverage: Record<string, string> | null;
}

/** Combines a validated scorecard with captured inputs and review state. */
export interface Observation {
  Adjudication: AssertionAdjudication | null;
  AdjudicationStatus: string;
  AdjudicatedAssertions: AssertionStat;
  AdjudicatedRows: ReportAdjudicatedAssertion[] | null;
  Excluded: boolean;
  SemanticStatus: string;
  Scenario: string;
  Provider: string;
  RequestedModel: string;
  /** Separate grader model used for this observation when distinct from `RequestedModel`. */
  GraderModel?: string;
  FeedbackKey: string;
  PreviousStatus: string;
  PreviousCard: Scorecard | null;
  PreviousCriteria: Criterion[] | null;
  Card: Scorecard | null;
  Materials: Material[] | null;
}

/**
 * Records the original and independently adjudicated result of one assertion.
 * Its fields follow the report format. The results module uses a camelCase
 * adjudicated assertion model.
 */
export interface ReportAdjudicatedAssertion {
  ID: string;
  Text: string;
  OriginalPassed: boolean;
  FinalPassed: boolean;
  Reason: string;
  /** The assertion evidence as text, not the raw JSON value. */
  Evidence: string;
}

/**
 * One captured input included in the prepared report. `Text` is the file's
 * bytes when `Available`, and otherwise the ASCII text `unavailable: <cause>`.
 */
export interface Material {
  Label: string;
  Path: string;
  Text: Buffer;
  Available: boolean;
}

/** Records a current score, the prior score, and their delta. */
export interface Criterion {
  Name: string;
  Current: number;
  Previous: number;
  Delta: number;
  Highlight: boolean;
}

/**
 * The run a report starts from, before any evidence loads: no selections, no
 * manifest, an empty current leaf and no controls. A report that stops early
 * keeps this value. It matches the state
 * the run loader itself starts from, so empty collections are `[]` and `{}`
 * where the loader uses them.
 */
export function emptyAggregateRun(): AggregateRun {
  return {
    Scenarios: null,
    Providers: null,
    Manifest: null,
    Current: { Lanes: [], Cards: {}, ExcludedCards: {} },
    Controls: {},
    Comparisons: null,
    CardLoadingStarted: false,
  };
}
