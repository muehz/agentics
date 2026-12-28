import { readFileSync, statSync, type Stats } from "node:fs";
import path from "node:path";
import { computeRootDigest } from "../digest/digest.ts";
import { message } from "../platform/error-message.ts";
import { fromNodeError, isNotExist } from "../platform/fs-error.ts";
import { quoteDiagnostic } from "../encoding/text.ts";
import {
  parseRecord,
  recordPath,
  type EvalRecord,
} from "../record/evalrecord.ts";
import {
  rewrite as rewriteRecord,
  singleEntryDifference,
  type Values,
} from "../record/rewrite.ts";
import { utcDateOnly } from "../results/rfc3339.ts";
import { started, type EvalRun } from "../runs/evalrun.ts";
import { ErrNoCycleRecord } from "../runs/schema.ts";
import { publishFile, PublishedCloseError } from "../storage/publication.ts";

/** Identifies the retained evidence and the asset to stamp. */
export interface StampRequest {
  root: string;
  results: string;
  kind: string;
  name: string;
}

/** Supplies retained evidence and the caller's asset path semantics. */
export interface StampDeps {
  reader: { loadEvalRun(dir: string): Promise<EvalRun> };
  assetPath(kind: string, name: string): string;
  digest?(root: string, kind: string, name: string): string | Promise<string>;
  rewrite?(data: Uint8Array, name: string, values: Values): Uint8Array;
  publish?(path: string, data: Uint8Array, perm: number): Promise<void>;
}

/** Retains publication warnings even when the operation refuses a run. */
interface StampOutcome {
  asset: string;
  values: Values;
  run: EvalRun | null;
  warnings: Error[];
}

/** A stamp's outcome and its refusal, or null when it recorded the run. */
export interface StampResult {
  outcome: StampOutcome;
  error: Error | null;
}

/** Computes the asset's metadata-independent digest. */
export function stampDigest(root: string, kind: string, name: string): string {
  // A silent default would digest the wrong files.
  if (kind !== "skill")
    throw new Error(`unknown asset kind ${quoteDiagnostic(kind)}`);
  return computeRootDigest(root, name);
}

/** Atomically publishes asset bytes through the storage owner. */
function publishAsset(
  file: string,
  data: Uint8Array,
  perm: number,
): Promise<void> {
  return publishFile(path.dirname(file), path.basename(file), data, perm);
}

/**
 * Bounds how often a stamp rewrites after another stamp published to the
 * shared record between its read and its publish.
 */
export const stampAttempts = 3;

/** Walks the complete chain of causes and joined errors. */
function findInChain(
  error: unknown,
  match: (value: Error) => boolean,
): boolean {
  const seen = new Set<unknown>();
  const visit = (value: unknown): boolean => {
    if (!(value instanceof Error) || seen.has(value)) return false;
    seen.add(value);
    if (match(value)) return true;
    if (value instanceof AggregateError && value.errors.some(visit))
      return true;
    return visit(value.cause);
  };
  return visit(error);
}

const asError = (cause: unknown): Error =>
  cause instanceof Error ? cause : new Error(String(cause));

function readRecordFile(file: string): Buffer {
  try {
    return readFileSync(file);
  } catch (cause) {
    throw fromNodeError("open", file, cause as NodeJS.ErrnoException);
  }
}

/**
 * Validates current-lane evidence and sets the skill's entry in
 * evals/skills.yaml. The record is outside every digest input, so the write
 * cannot move the digest; the written file is read back instead, and when it
 * does not parse or changed more than that entry the original bytes are
 * restored. A stamp that finds the record changed between its read and its
 * publish rewrites from the newer bytes, so concurrent stamps keep each
 * other's entries.
 *
 * Refusals are returned rather than thrown so the warnings gathered before
 * them reach the caller, which prints each before the refusal.
 */
export async function stamp(
  request: StampRequest,
  deps: StampDeps,
): Promise<StampResult> {
  const digest = deps.digest ?? stampDigest;
  const rewrite = deps.rewrite ?? rewriteRecord;
  const publishData = deps.publish ?? publishAsset;
  const outcome: StampOutcome = {
    asset: "",
    values: { lastEvaluated: "", status: "", digest: "" },
    run: null,
    warnings: [],
  };
  const refuse = (text: string): StampResult => ({
    outcome,
    error: new Error(text),
  });
  let run: EvalRun;
  try {
    run = await deps.reader.loadEvalRun(request.results);
  } catch (cause) {
    if (findInChain(cause, (value) => value === ErrNoCycleRecord))
      return refuse(`${message(cause)}: stamp needs a run from evals cycle`);
    return refuse(message(cause));
  }
  const recorded = recordedDigest(run);
  if (run.Record.kind !== request.kind || run.Record.name !== request.name)
    return refuse(
      `results evaluated ${run.Record.kind} ${run.Record.name}, not ${request.kind} ${request.name}`,
    );
  if (run.Record.digest === null)
    return refuse("results record no digest; rerun the cycle");
  // Only the current lanes count; a paired run's control does not change the stamp.
  if (run.Classification.Status === "incomplete")
    return refuse(
      `results are incomplete: ${run.Classification.Reason}; stamp needs a complete run`,
    );
  if (run.Record.controlsSkipped === true)
    return refuse(
      "results skipped controls (--skip-controls); stamp needs a full cycle",
    );
  if (run.Record.scenarioSubset === true)
    return refuse(
      `results evaluated an incomplete scenario subset (${(run.Record.scenarios ?? []).join(", ")}); stamp needs a full 4/4 cycle`,
    );
  let asset: string;
  try {
    asset = deps.assetPath(request.kind, request.name);
  } catch (cause) {
    return refuse(message(cause));
  }
  outcome.asset = asset;
  outcome.run = run;
  let current: string;
  try {
    current = await digest(request.root, request.kind, request.name);
  } catch (cause) {
    return refuse(`digest ${asset}: ${message(cause)}`);
  }
  if (current !== recorded)
    return refuse(
      `content changed after the run: results evaluated ${recorded}, current ${current}; rerun the cycle`,
    );
  const status = stampStatus(run.Classification.Status);
  if (status === "")
    return refuse(
      `classification ${quoteDiagnostic(run.Classification.Status)} has no stamp status`,
    );
  const gradingMethod = run.GradingMethod;
  if (gradingMethod !== "separate-provider-v1")
    return refuse("results have no verified grading method; rerun the cycle");
  // Scored siblings can preserve a passing rubric despite an unsupported grade.
  if (status === "passing") {
    if (run.Current.some((lane) => lane.HasConfirmedInvalidity))
      return refuse(
        "results contain confirmed invalid assertions; cannot stamp passing",
      );
    if (run.Current.some((lane) => lane.AssertionGaps?.length))
      return refuse(
        "results lack required assertion evidence; cannot stamp passing",
      );
    if (run.Current.some((lane) => lane.UnconfirmedDelivery))
      return refuse(
        "results lack confirmed delivery receipts; cannot stamp passing",
      );
  }
  let date: string;
  try {
    date = utcDateOnly(started(run.Record));
  } catch (cause) {
    return refuse(message(cause));
  }
  const values: Values = {
    lastEvaluated: date,
    status,
    digest: recorded,
    gradingMethod,
  };
  outcome.values = values;
  const file = path.join(request.root, ...recordPath.split("/"));
  let info: Stats;
  try {
    info = statSync(file);
  } catch (cause) {
    const error = fromNodeError("stat", file, cause as NodeJS.ErrnoException);
    if (isNotExist(error)) return refuse(`no ${recordPath} in ${request.root}`);
    return refuse(error.message);
  }
  let original: Uint8Array;
  let updated: Uint8Array;
  let before: EvalRecord;
  for (let attempt = 1; ; attempt++) {
    try {
      original = readRecordFile(file);
      before = parseRecord(original);
      updated = rewrite(original, request.name, values);
    } catch (cause) {
      return refuse(message(cause));
    }
    if (Buffer.compare(updated, original) === 0)
      return { outcome, error: null };
    // The record is shared by every skill, so another stamp may have
    // published since the read. Publishing now would drop its entry; rewrite
    // from the newer bytes instead.
    let latest: Buffer;
    try {
      latest = readRecordFile(file);
    } catch (cause) {
      return refuse(message(cause));
    }
    if (latest.equals(original)) break;
    if (attempt === stampAttempts)
      return refuse(
        `${recordPath} kept changing while stamping; rerun the stamp`,
      );
  }
  const perm = info.mode & 0o777;
  // A replacement that landed but whose cleanup failed is published; the
  // caller reports it as a warning rather than refusing the stamp.
  const publish = async (data: Uint8Array): Promise<Error | null> => {
    try {
      await publishData(file, data, perm);
      return null;
    } catch (cause) {
      if (findInChain(cause, (value) => value instanceof PublishedCloseError)) {
        outcome.warnings.push(asError(cause));
        return null;
      }
      return asError(cause);
    }
  };
  const published = await publish(updated);
  if (published !== null)
    return refuse(`write ${recordPath}: ${message(published)}`);
  const problem = readBack(file, updated, before, request.name, values);
  if (problem !== "") {
    const restoreError = await publish(original);
    if (restoreError !== null)
      return refuse(
        `${problem}, and restoring the original failed: ${message(restoreError)}`,
      );
    return refuse(problem);
  }
  return { outcome, error: null };
}

/**
 * Reports how the record at file differs from updated, the bytes published,
 * or from before with only name's entry set to v, or "" when it matches.
 * Parsed values alone would accept a changed comment, blank line, key order,
 * or line ending, so the bytes are compared first.
 */
function readBack(
  file: string,
  updated: Uint8Array,
  before: EvalRecord,
  name: string,
  v: Values,
): string {
  let data: Buffer;
  try {
    data = readRecordFile(file);
  } catch (cause) {
    return `read ${recordPath} after stamping: ${message(cause)}`;
  }
  const strayed = `stamp did not record only skills.${name} in ${recordPath}`;
  if (!data.equals(updated)) return strayed;
  let after: EvalRecord;
  try {
    after = parseRecord(data);
  } catch (cause) {
    return `stamped record does not parse: ${message(cause)}`;
  }
  return singleEntryDifference(before, after, name, v) === undefined
    ? ""
    : strayed;
}

/**
 * Maps a complete classification to the status stamp writes. A
 * provider-divergent run needs revision. Any other classification has none.
 */
export function stampStatus(classification: string): string {
  switch (classification) {
    case "passing":
      return "passing";
    case "needs-revision":
    case "provider-divergent":
      return "needs-revision";
  }
  return "";
}

function recordedDigest(run: EvalRun): string {
  return run.Record.digest ?? "";
}
