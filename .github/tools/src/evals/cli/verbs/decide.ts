import { graderLabel } from "../../results/scorecard.ts";
import { message } from "../../platform/error-message.ts";
import { stat } from "node:fs/promises";
import { FlagSet } from "../../flags/flagset.ts";
import { parseVerbFlags } from "../../flags/usage.ts";
import { formatFixed } from "../../encoding/format.ts";
import { encodeByteString } from "../../encoding/byte-string.ts";
import {
  quoteDiagnostic,
  sortBytes,
  terminalLiteral,
} from "../../encoding/text.ts";
import { clean, resolveRepoPaths } from "../../repo/paths.ts";
import {
  formatAssertionsByTier,
  formatAssertionStat,
  formatTierFailureNote,
} from "../../results/aggregate.ts";
import {
  EffortMismatch,
  findEffortMismatches,
  formatEffortMismatches,
  GradingMethodMismatch,
  normalizeEffort,
  type EffortMismatchDetail,
  type LaneEffort,
} from "../../results/comparison.ts";
import {
  DecideDefaultFloor,
  DecideFloorSource,
  decideRows,
  decideVerdict,
  type DecideRow,
  type DecideRun,
} from "../../results/decide.ts";
import type { EvalRun, EvalRunEnvironment } from "../../runs/evalrun.ts";
import { ErrNoCycleRecord, type CycleRecord } from "../../runs/schema.ts";
import type { Io } from "../io.ts";

/**
 * The two retained-run reads decide performs, bound to one reader. The run is
 * built from the record the agreement check read, so one record decides the
 * preconditions and the rows.
 */
export interface DecideReader {
  readCycleRecord(dir: string): Promise<CycleRecord>;
  loadEvalRun(dir: string, record: CycleRecord): Promise<EvalRun>;
}

export interface DecideDependencies {
  /** Supplies the reader on first use, so a refused invocation never loads it. */
  reader?: () => Promise<DecideReader>;
  /** The host operations the wired reader uses; ignored when `reader` is given. */
  environment?: EvalRunEnvironment;
}

/**
 * Binds the retained-run reader on first use. The reader pulls in the packet,
 * provider, and storage modules, which an argument error never needs.
 */
async function wiredReader(
  environment?: EvalRunEnvironment,
): Promise<DecideReader> {
  const [{ retainedRunReader }, evalrun, assessment] = await Promise.all([
    import("../retained-reader.ts"),
    import("../../runs/evalrun.ts"),
    import("../../runs/assessment-run.ts"),
  ]);
  return {
    readCycleRecord: (dir) =>
      evalrun.readCycleRecord(retainedRunReader, dir, environment),
    loadEvalRun: async (dir, record) =>
      assessment.evalRunFrom(
        await assessment.assessCycleRun(
          retainedRunReader,
          dir,
          record,
          environment,
        ),
      ),
  };
}

export async function run(argv: string[], io: Io): Promise<number> {
  return runDecide(argv, io);
}

/** Reads one retained paired run, or two of matching content, and prints the decision. */
export async function runDecide(
  argv: string[],
  io: Io,
  deps: DecideDependencies = {},
): Promise<number> {
  const flags = new FlagSet("evals decide");
  const resultDir = flags.string(
    "results",
    "",
    "paired evals cycle run with an old_skill control",
  );
  const confirm = flags.string(
    "confirm",
    "",
    "second paired run of the same content",
  );
  const floorValue = flags.string(
    "floor",
    "",
    "noise floor a drop must exceed: a decimal from 0 up to, but not including, 5 (default 0.50)",
  );
  const parsed = parseVerbFlags(flags, argv, io);
  if (parsed.status !== "ok") return parsed.status === "help" ? 0 : 2;
  const out = (text: string) => void io.stdout.write(encodeByteString(text));
  const fail = (code: number, text: string) => {
    io.stderr.write(encodeByteString(`evals decide: ${text}\n`));
    return code;
  };
  if (flags.args().length !== 0 || resultDir.value === "")
    return fail(2, "--results is required");
  let floor = DecideDefaultFloor;
  let source = DecideFloorSource;
  if (flags.isSet("floor")) {
    try {
      floor = parseDecideFloor(floorValue.value);
    } catch (cause) {
      return fail(2, message(cause));
    }
    source = "--floor";
  }
  try {
    resolveRepoPaths(
      "",
      [
        { name: "results", value: resultDir },
        { name: "confirm", value: confirm },
      ],
      io.cwd,
    );
  } catch (cause) {
    return fail(2, message(cause));
  }
  const dirs = [clean(resultDir.value)];
  const labels = ["run"];
  if (confirm.value !== "") {
    dirs.push(clean(confirm.value));
    labels.push("confirm");
  }
  if (dirs.length === 2 && (await sameDirectory(dirs[0]!, dirs[1]!)))
    return fail(1, `--results and --confirm name the same run: ${dirs[0]}`);
  const reader = await (deps.reader ?? (() => wiredReader(deps.environment)))();
  const records: CycleRecord[] = [];
  for (const dir of dirs) {
    try {
      records.push(await readDecideRecord(reader, dir));
    } catch (cause) {
      return fail(1, message(cause));
    }
  }
  try {
    decideAgreement(dirs, records);
  } catch (cause) {
    return fail(1, message(cause));
  }
  const loadedRuns: EvalRun[] = [];
  for (const [i, dir] of dirs.entries()) {
    try {
      loadedRuns.push(await reader.loadEvalRun(dir, records[i]!));
    } catch (cause) {
      const text = message(cause);
      return fail(1, text.includes(dir) ? text : `${dir}: ${text}`);
    }
  }
  const [primary, confirmation] = loadedRuns;
  const firstMethod = primary?.GradingMethod;
  const secondMethod = confirmation?.GradingMethod;
  if (
    firstMethod !== undefined &&
    secondMethod !== undefined &&
    firstMethod !== secondMethod
  )
    return fail(
      1,
      new GradingMethodMismatch(firstMethod, secondMethod).message,
    );
  if (
    primary?.LaneEfforts !== undefined &&
    confirmation?.LaneEfforts !== undefined
  ) {
    const mismatches: EffortMismatchDetail[] = [];
    for (const provider of sortBytes(Object.keys(primary.LaneEfforts))) {
      if (!Object.hasOwn(confirmation.LaneEfforts, provider)) continue;
      mismatches.push(
        ...findEffortMismatches(
          provider,
          primary.LaneEfforts[provider]!,
          confirmation.LaneEfforts[provider]!,
        ),
      );
    }
    if (mismatches.length > 0)
      return fail(1, new EffortMismatch(mismatches).message);
  }
  const decisions = loadedRuns.map((loaded, i) =>
    decideRunFrom(labels[i]!, dirs[i]!, loaded, floor),
  );
  out(`floor: ${formatFixed(floor, 2)} (${source})\n`);
  for (const [i, decision] of decisions.entries()) {
    for (const p of loadedRuns[i]!.Record.providers ?? [])
      if (p.graderProvider)
        out(
          decision.Label +
            " " +
            terminalLiteral(p.name) +
            " grader: " +
            terminalLiteral(
              graderLabel(p.graderProvider, p.graderModel ?? p.requestedModel),
            ) +
            "\n",
        );
    for (const row of decision.Rows)
      out(`${formatDecideRow(decision.Label, row)}\n`);
    if (decision.Incomplete === "") {
      for (const line of formatDecideAssertionTiers(
        decision.Label,
        loadedRuns[i]!,
      ))
        out(`${line}\n`);
    }
  }
  const result = decideVerdict(decisions);
  for (const reason of result.Reasons) out(`reason: ${reason}\n`);
  if (result.StampFrom !== "") out(`stamp from: ${result.StampFrom}\n`);
  out(`verdict: ${result.Verdict}\n`);
  return 0;
}

const floorPattern = /^-?[0-9]+(\.[0-9]+)?$/;

/**
 * Accepts a decimal from 0 up to but not including 5 with at most two decimal
 * places, because the floor line prints two and a finer floor would misstate
 * the threshold applied.
 */
export function parseDecideFloor(value: string): number {
  const floor = floorPattern.test(value) ? Number(value) : Number.NaN;
  if (!(floor >= 0 && floor < 5))
    throw new Error(
      `--floor takes a decimal from 0 up to, but not including, 5; got ${quoteDiagnostic(value)}`,
    );
  if (Number(formatFixed(floor, 2)) !== floor)
    throw new Error(
      `--floor takes at most two decimal places; got ${quoteDiagnostic(value)}`,
    );
  // Adding zero turns a negative zero into a positive one.
  return floor + 0;
}

/**
 * Reports whether two spellings name one directory, by device and inode. Case
 * on a case-insensitive file system and a symbolic link are two spellings the
 * text comparison cannot see.
 */
async function sameDirectory(a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  try {
    const [first, second] = await Promise.all([
      stat(a, { bigint: true }),
      stat(b, { bigint: true }),
    ]);
    return first.dev === second.dev && first.ino === second.ino;
  } catch {
    return false;
  }
}

async function readDecideRecord(
  reader: DecideReader,
  dir: string,
): Promise<CycleRecord> {
  let record: CycleRecord;
  try {
    record = await reader.readCycleRecord(dir);
  } catch (cause) {
    if (cause instanceof Error && cause.cause === ErrNoCycleRecord)
      throw new Error(`${cause.message}: decide needs a run from evals cycle`, {
        cause,
      });
    throw cause;
  }
  if (record.control === null)
    throw new Error(`decide needs a paired run; ${dir} has no control`);
  if (record.control.configuration !== "old_skill")
    throw new Error(
      `decide needs an old_skill control; ${dir} has ${record.control.configuration}`,
    );
  if (record.scenarioSubset === true)
    throw new Error(
      `decide needs a full 4/4 cycle; ${dir} evaluated a scenario subset`,
    );
  if (record.digest === null)
    throw new Error(`${dir} records no digest; rerun the cycle`);
  if (record.control.digest === null)
    throw new Error(`${dir} records no control digest; rerun the cycle`);
  return record;
}

/** Judges one loaded run; a run that cannot be judged carries its reason and no rows. */
export function decideRunFrom(
  label: string,
  dir: string,
  run: EvalRun,
  floor: number,
): DecideRun {
  const out: DecideRun = {
    Label: label,
    Dir: dir,
    StartedAt: run.Record.startedAt,
    Incomplete: decideIncompleteReason(run),
    Rows: [],
  };
  if (out.Incomplete !== "") return out;
  // A Map keeps a provider named like an Object member an ordinary key.
  const models = new Map<string, string>();
  for (const p of run.Record.providers ?? [])
    models.set(p.name, p.requestedModel);
  for (const c of run.Comparisons)
    out.Rows.push(
      ...decideRows(`${c.Provider}/${models.get(c.Provider) ?? ""}`, c, floor),
    );
  return out;
}

function decideIncompleteReason(run: EvalRun): string {
  if (run.Classification.Status === "incomplete")
    return `current lanes: ${run.Classification.Reason}`;
  if (run.Comparisons.length === 0) return "no old_skill comparison";
  // Scored siblings can leave a complete rubric on either side of the snapshot.
  for (const [side, lanes] of [
    ["current", run.Current],
    ["control", run.Control ?? []],
  ] as const) {
    if (lanes.some((lane) => lane.HasConfirmedInvalidity))
      return `${side} lanes: confirmed invalid assertions`;
    if (lanes.some((lane) => lane.AssertionGaps?.length))
      return `${side} lanes: missing assertion evidence`;
    if (lanes.some((lane) => lane.UnconfirmedDelivery))
      return `${side} lanes: unconfirmed delivery receipts`;
  }
  const parts: string[] = [];
  for (const c of run.Comparisons) {
    if (!c.Complete || c.Pairs === 0) {
      parts.push(`${c.Provider} comparison ${c.Pairs}/${c.Expected} paired`);
      continue;
    }
    for (const criterion of c.Rubric ?? [])
      if (!Object.hasOwn(c.Criteria, criterion)) {
        parts.push(`${c.Provider} comparison has no ${criterion} mean`);
        break;
      }
  }
  if (parts.length !== 0) return parts.join("; ");
  if (!run.ComparisonComplete) return "control lanes incomplete";
  return "";
}

/** Requires two runs to evaluate the same content on the same lanes before one confirms the other. */
function decideAgreement(
  dirs: readonly string[],
  records: readonly CycleRecord[],
): void {
  if (records.length < 2) return;
  const [a, b] = [records[0]!, records[1]!];
  const fields = [
    ["kind", a.kind, b.kind],
    ["name", a.name, b.name],
    ["digest", a.digest!, b.digest!],
    ["control digest", a.control!.digest!, b.control!.digest!],
  ] as const;
  for (const [name, x, y] of fields)
    if (x !== y)
      throw new Error(
        `runs evaluated different content: ${name} ${x} in ${dirs[0]}, ${y} in ${dirs[1]}`,
      );
  const scenariosA = sortBytes(a.scenarios ?? []);
  const scenariosB = sortBytes(b.scenarios ?? []);
  if (
    scenariosA.length !== scenariosB.length ||
    scenariosA.some((s, i) => s !== scenariosB[i])
  )
    throw new Error(
      `runs evaluated different content: scenarios ${scenariosA.join(" ")} in ${dirs[0]}, ${scenariosB.join(" ")} in ${dirs[1]}`,
    );
  const lanesA = decideLanes(a);
  const lanesB = decideLanes(b);
  // Never compare rendered labels. Model identifiers can include punctuation.
  const identities = (record: CycleRecord) =>
    JSON.stringify(
      sortBytes(
        (record.providers ?? []).map((p) =>
          JSON.stringify([
            p.name,
            p.requestedModel,
            p.graderProvider ?? p.name,
            p.graderModel ?? p.requestedModel,
            p.effort,
            p.graderEffort ?? p.effort,
          ]),
        ),
      ),
    );
  if (identities(a) !== identities(b)) {
    const effortMismatches = recordEffortMismatches(a, b);
    const detail =
      effortMismatches.length > 0
        ? ` (${formatEffortMismatches(effortMismatches)})`
        : "";
    throw new Error(
      `runs selected different lanes: ${lanesA} in ${dirs[0]}, ${lanesB} in ${dirs[1]}${detail}`,
    );
  }
}

function recordEffortMismatches(
  a: CycleRecord,
  b: CycleRecord,
): EffortMismatchDetail[] {
  const mapA = new Map<string, LaneEffort>();
  for (const p of a.providers ?? [])
    mapA.set(p.name, {
      subject: normalizeEffort(p.effort),
      grader: normalizeEffort(p.graderEffort ?? p.effort),
    });
  const mapB = new Map<string, LaneEffort>();
  for (const p of b.providers ?? [])
    mapB.set(p.name, {
      subject: normalizeEffort(p.effort),
      grader: normalizeEffort(p.graderEffort ?? p.effort),
    });
  const mismatches: EffortMismatchDetail[] = [];
  for (const provider of sortBytes([...mapA.keys()])) {
    const other = mapB.get(provider);
    if (other === undefined) continue;
    mismatches.push(
      ...findEffortMismatches(provider, mapA.get(provider)!, other),
    );
  }
  return mismatches;
}

function decideLanes(record: CycleRecord): string {
  return sortBytes(
    (record.providers ?? []).map((p) => {
      const tags: string[] = [];
      if (p.graderProvider) tags.push("grader-provider:" + p.graderProvider);
      if (
        p.graderModel !== undefined &&
        p.graderModel !== "" &&
        p.graderModel !== p.requestedModel
      )
        tags.push(`grader:${p.graderModel}`);
      if (p.effort !== undefined && p.effort !== "")
        tags.push(`effort:${p.effort}`);
      if (
        p.graderEffort !== undefined &&
        p.graderEffort !== "" &&
        p.graderEffort !== p.effort
      )
        tags.push(`grader-effort:${p.graderEffort}`);
      return tags.length > 0
        ? `${p.name}/${p.requestedModel}[${tags.join(",")}]`
        : `${p.name}/${p.requestedModel}`;
    }),
  ).join(" ");
}

function formatDecideRow(label: string, row: DecideRow): string {
  return `${label} ${terminalLiteral(row.Lane)} ${row.Row}: current=${formatFixed(row.Current, 2)} control=${formatFixed(row.Control, 2)} delta=${formatFixed(row.Delta, 2, true)} ${row.Flag}`;
}

function formatDecideAssertionTiers(label: string, run: EvalRun): string[] {
  const models = new Map<string, string>();
  for (const p of run.Record.providers ?? [])
    models.set(p.name, p.requestedModel);
  const lines: string[] = [];
  for (const lane of run.Current) {
    if (lane.AssertionsByTier === undefined || lane.Assertions.Total === 0)
      continue;
    const laneLabel = `${lane.Provider}/${models.get(lane.Provider) ?? lane.RequestedModel}`;
    const note = formatTierFailureNote(lane.AssertionsByTier);
    const suffix = note !== "" ? ` (${note})` : "";
    lines.push(
      `${label} ${terminalLiteral(laneLabel)} assertions: ${formatAssertionStat(lane.Assertions)} [${formatAssertionsByTier(lane.AssertionsByTier)}]${suffix}`,
    );
  }
  return lines;
}
