import { encodeLine, fields, int64 } from "../encoding/json-write.ts";
import {
  attemptsPerQuery,
  type FleetAttempt,
  type FleetRun,
} from "./execute.ts";
import type { FleetPlan, FleetSplit } from "./preflight.ts";

export interface FleetRow {
  skill: string;
  /** Positive selections in roster order, with NONE last. */
  selections: number[];
  positiveFailures: number;
  falsePositives: number;
  correctNegatives: number;
  negativeFailures: number;
}

export interface FleetCollision {
  expected: string;
  selected: string;
  count: number;
}

export interface FleetLane {
  provider: string;
  requestedModel: string;
  expectedAttempts: number;
  attempts: number;
  failures: number;
  rows: FleetRow[];
  collisions: FleetCollision[];
}

export interface FleetResults {
  version: 1;
  split: FleetSplit;
  roster: string[];
  banks: { skill: string; querySetVersion: bigint }[];
  missingBanks: string[];
  expectedAttempts: number;
  complete: boolean;
  cancelled: boolean;
  attempts: FleetAttempt[];
  lanes: FleetLane[];
}

function rankCollisions(rows: FleetRow[], roster: string[]): FleetCollision[] {
  const pairs: FleetCollision[] = [];
  for (const row of rows) {
    for (const [i, selected] of roster.entries()) {
      const count = row.selections[i]!;
      if (count > 0 && selected !== row.skill)
        pairs.push({ expected: row.skill, selected, count });
    }
  }
  // Both axes already follow roster order. Stable sort preserves that order for ties.
  return pairs.sort((a, b) => b.count - a.count);
}

/** Count the queue's canonical records once, preserving unobserved rows and lanes. */
export function aggregateFleet(plan: FleetPlan, run: FleetRun): FleetResults {
  const roster = plan.roster.map(({ name }) => name);
  const perLane = plan.banks.reduce(
    (n, bank) => n + bank.queries.length * attemptsPerQuery,
    0,
  );
  const lanes: FleetLane[] = plan.providers.map(({ name, model }) => ({
    provider: name,
    requestedModel: model,
    expectedAttempts: perLane,
    attempts: 0,
    failures: 0,
    rows: plan.banks.map(({ skill }) => ({
      skill,
      selections: new Array<number>(roster.length + 1).fill(0),
      positiveFailures: 0,
      falsePositives: 0,
      correctNegatives: 0,
      negativeFailures: 0,
    })),
    collisions: [],
  }));
  const byProvider = new Map(lanes.map((lane) => [lane.provider, lane]));
  const bankIndex = new Map(plan.banks.map(({ skill }, i) => [skill, i]));
  const columnIndex = new Map([...roster, "NONE"].map((name, i) => [name, i]));
  for (const attempt of run.attempts) {
    const lane = byProvider.get(attempt.provider)!;
    const row = lane.rows[bankIndex.get(attempt.skill)!]!;
    lane.attempts++;
    if (attempt.outcome === "failed") {
      lane.failures++;
      if (attempt.shouldTrigger) row.positiveFailures++;
      else row.negativeFailures++;
    } else if (attempt.shouldTrigger) {
      const column = columnIndex.get(attempt.observedSelection)!;
      row.selections[column]!++;
    } else if (attempt.outcome === "false_positive") row.falsePositives++;
    else row.correctNegatives++;
  }
  for (const lane of lanes) lane.collisions = rankCollisions(lane.rows, roster);
  const expectedAttempts = perLane * lanes.length;
  return {
    version: 1,
    split: plan.split,
    roster,
    banks: plan.banks.map(({ skill, version }) => ({
      skill,
      querySetVersion: version,
    })),
    missingBanks: plan.missingBanks,
    expectedAttempts,
    complete: run.attempts.length === expectedAttempts,
    cancelled: run.cancelled,
    attempts: run.attempts,
    lanes,
  };
}

function attemptFields(a: FleetAttempt) {
  return fields([
    ["skill", a.skill],
    ["should_trigger", a.shouldTrigger],
    ["query_id", a.queryId],
    ["split", a.split],
    ["provider", a.provider],
    ["requested_model", a.requestedModel],
    ["attempt", a.attempt],
    ["observed_selection", a.observedSelection],
    ["outcome", a.outcome],
    ...(a.error === "" ? [] : [["error", a.error] as const]),
    ["stdout_path", a.stdoutPath],
    ["stderr_path", a.stderrPath],
  ]);
}

function rowFields(row: FleetRow) {
  return fields([
    ["skill", row.skill],
    ["selections", row.selections],
    ["positive_failures", row.positiveFailures],
    ["false_positives", row.falsePositives],
    ["correct_negatives", row.correctNegatives],
    ["negative_failures", row.negativeFailures],
  ]);
}

function laneFields(lane: FleetLane) {
  return fields([
    ["provider", lane.provider],
    ["requested_model", lane.requestedModel],
    ["expected_attempts", lane.expectedAttempts],
    ["attempts", lane.attempts],
    ["failures", lane.failures],
    ["rows", lane.rows.map(rowFields)],
    [
      "collisions",
      lane.collisions.map(({ expected, selected, count }) =>
        fields([
          ["expected", expected],
          ["selected", selected],
          ["count", count],
        ]),
      ),
    ],
  ]);
}

export function encodeFleetResults(report: FleetResults): string {
  return encodeLine(
    fields([
      ["version", report.version],
      ["split", report.split],
      ["roster", report.roster],
      [
        "banks",
        report.banks.map(({ skill, querySetVersion }) =>
          fields([
            ["skill", skill],
            ["query_set_version", int64(querySetVersion)],
          ]),
        ),
      ],
      ["missing_banks", report.missingBanks],
      ["expected_attempts", report.expectedAttempts],
      ["complete", report.complete],
      ["cancelled", report.cancelled],
      ["attempts", report.attempts.map(attemptFields)],
      ["lanes", report.lanes.map(laneFields)],
    ]),
  );
}
