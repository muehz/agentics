import { isProviderLane } from "../provider/types.ts";
import { closeQuietly } from "../storage/close-quietly.ts";
import { message } from "../platform/error-message.ts";
import path from "node:path";
import { isNotExist } from "../platform/fs-error.ts";
import { quoteDiagnostic, trimSpace } from "../encoding/text.ts";
import { validConfiguration } from "../packet/target.ts";
import type { Lane } from "../results/aggregate.ts";
import type { CycleClassification } from "../results/classification.ts";
import type {
  ConfigurationComparison,
  GradingMethod,
  LaneEffort,
} from "../results/comparison.ts";
import { parseRfc3339, type Rfc3339Instant } from "../results/rfc3339.ts";
import { openRoot, type Root } from "../storage/root.ts";
import { loadAggregateLeaf } from "./aggregate.ts";
import { assessCycleRun, evalRunFrom } from "./assessment-run.ts";
import {
  loadAggregateRun,
  type AggregateRunHooks,
} from "./configuration-reader.ts";
import {
  readInputBounded,
  validateAggregateSelection,
  type Reader,
} from "./reader.ts";
import {
  decodeCycleRecord,
  ErrNoCycleRecord,
  MaxCycleRecordBytes,
  type CycleRecord,
} from "./schema.ts";

/** Names the retained cycle identity. */
export const cycleRecordFile = "cycle.json";

/** Lists supported cycle roster names. */
export const defaultProviders: readonly string[] = [
  "claude",
  "codex",
  "copilot",
  "agy",
];

/** The reader hook a cycle record's asset identity is judged by. */
export type CycleRecordHooks = Pick<Reader, "assetIdentity">;

/** The reader hooks a run load composes. */
export type EvalRunHooks = CycleRecordHooks & AggregateRunHooks;

/**
 * The host operations a run load performs. A caller substitutes them to serve
 * a run from somewhere other than the file system, which keeps tests off the
 * slow host root.
 */
export interface EvalRunEnvironment {
  /** Opens the run directory to read cycle.json. */
  openRoot(dir: string): Promise<Root>;
  /** Loads the cards of a run that publishes no manifest. */
  loadLeaf: typeof loadAggregateLeaf;
  /** Loads a paired run through the aggregate loader. */
  loadRun: typeof loadAggregateRun;
}

const hostEnvironment: EvalRunEnvironment = {
  openRoot,
  loadLeaf: loadAggregateLeaf,
  loadRun: loadAggregateRun,
};

/** One retained cycle run read back for stamp, decide, and queue resume. */
export interface EvalRun {
  Dir: string;
  Record: CycleRecord;
  /** Provenance of the current accepted model scores, when present. */
  GradingMethod?: GradingMethod;
  /** Subject and grader effort observed on accepted model scores per provider, when present. */
  LaneEfforts?: Readonly<Record<string, LaneEffort>>;
  /** The with_skill lanes in Record.providers order. */
  Current: Lane[];
  /** Assessed lanes for the bound control, when it has delivery records. */
  Control?: Lane[];
  /** `classifyLanes(Current, Record.scenarios.length)`. */
  Classification: CycleClassification;
  /** One per provider for a paired run; empty otherwise. */
  Comparisons: ConfigurationComparison[];
  /** Current-only: true. Paired: complete pairs, with no invalid or unproven grades on either side. */
  ComparisonComplete: boolean;
}

const noCycleRecord = (dir: string) =>
  new Error(`${ErrNoCycleRecord.message} in ${dir}`, {
    cause: ErrNoCycleRecord,
  });

/**
 * Loads and validates the retained identity record before callers use it to
 * locate evidence. A missing directory or file throws an error whose cause is
 * `ErrNoCycleRecord`; a bad record names the file it came from.
 */
export async function readCycleRecord(
  reader: CycleRecordHooks,
  dir: string,
  environment: Pick<EvalRunEnvironment, "openRoot"> = hostEnvironment,
): Promise<CycleRecord> {
  const file = path.join(dir, cycleRecordFile);
  let root: Root;
  try {
    root = await environment.openRoot(dir);
  } catch (cause) {
    if (isNotExist(cause)) throw noCycleRecord(dir);
    throw cause;
  }
  let data: Buffer;
  try {
    data = await readInputBounded(root, cycleRecordFile, MaxCycleRecordBytes);
  } catch (cause) {
    if (isNotExist(cause)) throw noCycleRecord(dir);
    throw cause;
  } finally {
    await closeQuietly(root);
  }
  let record: CycleRecord;
  try {
    record = decodeCycleRecord(data);
    validateCycleRecord(reader, record);
  } catch (cause) {
    throw new Error(`${file}: ${message(cause)}`, { cause });
  }
  return record;
}

/** Checks the fields readers build paths and dates from. */
export function validateCycleRecord(
  reader: CycleRecordHooks,
  record: CycleRecord,
): void {
  const { kind, name } = reader.assetIdentity(record.asset);
  if (kind !== record.kind || name !== record.name)
    throw new Error(
      `asset ${record.asset} does not name ${record.kind} ${record.name}`,
    );
  try {
    validateAggregateSelection(
      (record.providers ?? []).map((p) => p.name),
      defaultProviders,
    );
  } catch (cause) {
    throw new Error(`providers: ${message(cause)}`, { cause });
  }
  for (const p of record.providers ?? []) {
    if (p.graderProvider !== undefined && !isProviderLane(p.graderProvider))
      throw new Error("providers: invalid grader_provider for " + p.name);
    if (p.graderModel !== undefined && trimSpace(p.graderModel) === "")
      throw new Error(`providers: blank grader_model for ${p.name}`);
    if (p.effort !== undefined && trimSpace(p.effort) === "")
      throw new Error(`providers: blank effort for ${p.name}`);
    if (p.graderEffort !== undefined && trimSpace(p.graderEffort) === "")
      throw new Error(`providers: blank grader_effort for ${p.name}`);
  }
  try {
    validateAggregateSelection(record.scenarios, null);
  } catch (cause) {
    throw new Error(`scenarios: ${message(cause)}`, { cause });
  }
  // with_skill is the current lane, never a control; letting it through would
  // surface later as a misleading "not in configurations.json".
  if (
    record.control !== null &&
    (!validConfiguration(record.control.configuration) ||
      record.control.configuration === "with_skill")
  )
    throw new Error(
      `control configuration ${quoteDiagnostic(record.control.configuration)} is not old_skill or without_skill`,
    );
  started(record);
}

/** The run's start time; its UTC date is `utcDateOnly(started(record))`. */
export function started(record: CycleRecord): Rfc3339Instant {
  const instant = parseRfc3339(record.startedAt);
  if (instant === null)
    throw new Error(
      `started_at ${quoteDiagnostic(record.startedAt)} is not an RFC 3339 time`,
    );
  return instant;
}

export { pairedControl, recordRoster } from "./assessment-run.ts";

/**
 * Reads cycle.json, then the cards with cycle's identity rules (expected asset
 * the record's, scenarios the record's, providers from the record). Cards must
 * also carry the with_skill configuration and the requested model cycle.json
 * names; any other card counts as missing. A paired run loads through the
 * aggregate run with explicit scenarios and providers. Missing cards are not
 * errors: they make the classification or the comparison incomplete.
 */
export async function loadEvalRun(
  reader: EvalRunHooks,
  dir: string,
  environment: EvalRunEnvironment = hostEnvironment,
): Promise<EvalRun> {
  const record = await readCycleRecord(reader, dir, environment);
  return evalRunFrom(await assessCycleRun(reader, dir, record, environment));
}

/** Reports a run with a non-incomplete classification and a complete comparison. */
export function complete(run: EvalRun): boolean {
  return (
    run.Classification.Status !== "" &&
    run.Classification.Status !== "incomplete" &&
    run.ComparisonComplete
  );
}
