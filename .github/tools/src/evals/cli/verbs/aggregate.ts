import { graderLabel } from "../../results/scorecard.ts";
import { own } from "../../encoding/record.ts";
import { FlagSet } from "../../flags/flagset.ts";
import { parseVerbFlags } from "../../flags/usage.ts";
import { formatFixed, padLeft, padRight } from "../../encoding/format.ts";
import {
  decodeByteString,
  encodeByteString,
} from "../../encoding/byte-string.ts";
import { oneLine, terminalLiteral } from "../../encoding/text.ts";
import { defaultScenarios } from "../../cycle/config.ts";
import { resolveRepoPaths } from "../../repo/paths.ts";
import {
  graderLabels,
  formatAssertionsByTier,
  formatTierFailureNote,
  laneCriteriaHinted,
  retainedCardCount,
  usageRows,
  type AssertionStat,
  type CostStat,
  type Lane,
  type TieredAssertionStat,
} from "../../results/aggregate.ts";
import type {
  ComparisonMean,
  ConfigurationComparison,
} from "../../results/comparison.ts";
import { MaxNormalizedScorecardBytes } from "../../results/kind.ts";
import { Criteria, type Scorecard } from "../../results/scorecard.ts";
import {
  formatSubScenarioCoverage,
  retainedSubScenarioCoverage,
  subScenarioCoverageFrom,
} from "../../runs/coverage.ts";
import {
  loadAggregateRun,
  type AggregateRunHooks,
  type RunLoaderEnvironment,
} from "../../runs/configuration-reader.ts";
import { readInputBounded } from "../../runs/reader.ts";
import { openRoot, type Root } from "../../storage/root.ts";
import type { Io, Writer } from "../io.ts";
import { explicitFlags, splitList } from "../report-run.ts";

const defaultProviders = ["claude", "codex", "copilot"];

/** Returns a fresh copy of the aggregate command's scenario order. */
export function aggregateDefaultScenarios(): string[] {
  return [...defaultScenarios];
}

/** Returns a fresh copy of the aggregate command's provider order. */
export function aggregateDefaultProviders(): string[] {
  return [...defaultProviders];
}

/** The reader and the rubric lookup the verb takes from its owner. */
export interface AggregateWiring {
  /** Reads and validates the retained run. */
  reader: AggregateRunHooks;
  /**
   * Resolves a captured packet target to its rubric, or null for an asset the
   * command owner does not recognize. A null function disables the inference.
   */
  rubricForAsset: ((asset: string) => readonly string[] | null) | null;
}

/** What a run of the verb needs from its owner, so a caller can substitute any of it. */
export interface AggregateDeps extends Partial<AggregateWiring> {
  /**
   * Supplies whichever of the reader and the rubric lookup the caller left out,
   * on first use, so an invocation refused before it loads a run never binds it.
   */
  wiring?: () => Promise<AggregateWiring>;
  /** The host operations of a load; the file system when omitted. */
  environment?: RunLoaderEnvironment;
  /**
   * Substitutes the run loader. A run that the real loader cannot produce, such
   * as a lane that scored a criterion outside the rubric, reaches the verb
   * only this way.
   */
  load?: typeof loadAggregateRun;
}

/**
 * Binds the retained-run reader on first use. It pulls in the provider and
 * packet modules, which a help request or an argument error never needs.
 */
async function wiredReader(): Promise<AggregateWiring> {
  const { retainedRunReader, rubricForAsset } =
    await import("../retained-reader.ts");
  return { reader: retainedRunReader, rubricForAsset };
}

export async function run(argv: string[], io: Io): Promise<number> {
  return runAggregate(argv, io, {});
}

/** Runs the retained aggregate reader and formats its result. */
export async function runAggregate(
  argv: string[],
  io: Io,
  deps: AggregateDeps,
): Promise<number> {
  const flags = new FlagSet("evals aggregate");
  const results = flags.string(
    "results",
    "",
    "directory holding <scenario>/<provider>.scorecard.json",
  );
  const scenarios = flags.string(
    "scenarios",
    defaultScenarios.join(","),
    "comma-separated scenario directories, in report order",
  );
  const providers = flags.string(
    "providers",
    defaultProviders.join(","),
    "comma-separated provider names",
  );
  const parsed = parseVerbFlags(flags, argv, io);
  if (parsed.status !== "ok") return parsed.status === "help" ? 0 : 2;
  // Write diagnostics without altering malformed UTF-8 bytes.
  const stdout: Writer = {
    write: (chunk) =>
      io.stdout.write(
        typeof chunk === "string" ? encodeByteString(chunk) : chunk,
      ),
  };
  const stderr: Writer = {
    write: (chunk) =>
      io.stderr.write(
        typeof chunk === "string" ? encodeByteString(chunk) : chunk,
      ),
  };
  if (flags.args().length !== 0 || results.value === "") {
    stderr.write("evals aggregate: --results is required\n");
    return 2;
  }
  try {
    resolveRepoPaths("", [{ name: "results", value: results }], io.cwd);
  } catch (cause) {
    stderr.write(
      `evals aggregate: ${cause instanceof Error ? cause.message : String(cause)}\n`,
    );
    return 2;
  }
  const explicit = explicitFlags(flags);
  const scen = splitList(scenarios.value);
  const prov = splitList(providers.value);
  if (scen.length === 0 || prov.length === 0) {
    stderr.write(
      "evals aggregate: --scenarios and --providers must not be empty\n",
    );
    return 2;
  }
  const resultsRoot = results.value;
  const wired =
    deps.reader === undefined || deps.rubricForAsset === undefined
      ? await (deps.wiring ?? wiredReader)()
      : null;
  const reader = deps.reader ?? wired!.reader;
  const rubricForAsset =
    deps.rubricForAsset === undefined
      ? wired!.rubricForAsset
      : deps.rubricForAsset;
  const loaded = await (deps.load ?? loadAggregateRun)(
    reader,
    resultsRoot,
    scen,
    prov,
    explicit.has("scenarios"),
    explicit.has("providers"),
    deps.environment,
  );
  if (loaded.error !== null) {
    stderr.write(`evals aggregate: ${loaded.error.message}\n`);
    return 1;
  }
  const loadedRun = loaded.run;
  const lanes = loadedRun.Current.Lanes;
  const selectedScenarios = loadedRun.Scenarios!;
  for (const lane of lanes)
    for (const diagnostic of lane.Diagnostics ?? [])
      stderr.write(`${diagnostic}\n`);

  // One root serves the rubric hint and the coverage cells; a root that will
  // not open leaves both without a captured prompt.
  const environmentOpen = deps.environment?.openRoot ?? openRoot;
  const opened: { root: Promise<Root | null> | null } = { root: null };
  const captured = () =>
    (opened.root ??= (async () => environmentOpen(resultsRoot))().catch(
      () => null,
    ));
  const readPrompt = async (scenario: string) => {
    const root = await captured();
    if (root === null) return null;
    return readInputBounded(
      root,
      `packets/${scenario}/prompt.md`,
      MaxNormalizedScorecardBytes,
    );
  };
  try {
    const hint =
      rubricForAsset === null
        ? null
        : await resultsRubricHint(
            readPrompt,
            selectedScenarios,
            rubricForAsset,
          );
    const failure = await printLanes(stdout, lanes, selectedScenarios, hint);
    if (failure !== null) {
      stderr.write(`evals aggregate: ${failure.message}\n`);
      return 1;
    }
    const providerOrder = loadedRun.Providers!;
    const block = formatSubScenarioCoverage(
      await retainedSubScenarioCoverage({
        root: await captured(),
        configurationRoot: ".",
        scenarios: selectedScenarios,
        providers: providerOrder,
        cards: loadedRun.Current.Cards,
      }),
      providerOrder,
    );
    if (block !== "") await stdout.write(block);
  } finally {
    try {
      await (await opened.root)?.close();
    } catch {
      // A close failure on a read-only root does not affect the result.
    }
  }
  let exit = 0;
  for (const comparison of loadedRun.Comparisons ?? []) {
    await printComparison(stdout, comparison);
    if (!comparison.Complete) exit = 1;
  }
  for (const [name, control] of Object.entries(loadedRun.Controls))
    for (const lane of control.Lanes) {
      for (const diagnostic of lane.Diagnostics ?? [])
        stderr.write(`${name}: ${diagnostic}\n`);
      if (lane.AssertionFeedback?.length)
        await stdout.write(formatAssertionFeedback(lane, name));
    }
  for (const lane of lanes)
    if (lane.Verdict !== "passing" || (lane.Missing?.length ?? 0) > 0) exit = 1;
  return exit;
}

// The path may hold spaces, so it runs to the fixed suffix that ends the line.
// The first character must fall outside ASCII whitespace.
const targetLine =
  /^Target: ([^\t\n\f\r ].*?) - read it in full first, plus any referenced files it tells you to load$/;

/**
 * Infers the rubric from a captured packet target when cards provide none.
 * The first scenario whose prompt names a recognized target decides; only the
 * first target line of a prompt is considered.
 */
export async function resultsRubricHint(
  readPrompt: (scenario: string) => Promise<Uint8Array | string | null>,
  scenarios: readonly string[],
  rubricForAsset: (asset: string) => readonly string[] | null,
): Promise<readonly string[] | null> {
  for (const scenario of scenarios) {
    let data: Uint8Array | string | null;
    try {
      data = await readPrompt(scenario);
    } catch {
      continue;
    }
    if (data === null) continue;
    const text = typeof data === "string" ? data : decodeByteString(data);
    for (const line of text.split("\n")) {
      const match = targetLine.exec(line.replace(/\r+$/, ""));
      if (match === null) continue;
      const rubric = rubricForAsset(match[1]!);
      if (rubric !== null) return rubric;
      break;
    }
  }
  return null;
}

/**
 * Writes informational packet coverage cells. `readPrompt` returns the captured
 * prompt of a scenario, or null when none is retained; a rejection counts as
 * no prompt, as does an unreadable packet. `readPacketFile`
 * reads a file relative to a scenario's packet folder, for the bank the prompt
 * pins; without it coverage counts id prefixes only. Nothing is written when
 * no provider has a cell.
 */
export async function printSubScenarioCoverage(
  w: Writer,
  scenarios: readonly string[],
  providers: readonly string[],
  cards: Record<string, Record<string, Scorecard | null>>,
  readPrompt: (scenario: string) => Promise<Uint8Array | string | null>,
  readPacketFile?: (
    scenario: string,
    rel: string,
  ) => Promise<Uint8Array | string | null>,
): Promise<void> {
  const cells = await subScenarioCoverageFrom(
    scenarios,
    providers,
    cards,
    readPrompt,
    readPacketFile,
  );
  const block = formatSubScenarioCoverage(cells, providers);
  if (block !== "") await w.write(block);
}

/**
 * Formats aggregate lanes and their captured statistics. It returns an error,
 * before writing anything, when a lane scored a criterion outside the rubric.
 * `criteriaHint` is used only when no lane carries scores.
 */
export async function printLanes(
  w: Writer,
  lanes: readonly Lane[],
  scenarios: readonly string[],
  criteriaHint: readonly string[] | null = null,
): Promise<Error | null> {
  let rubric: readonly string[];
  try {
    rubric = laneCriteriaHinted(lanes, criteriaHint);
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  const out: string[] = [];
  const line = (text = "") => out.push(`${text}\n`);
  let total = 0;
  let present = 0;
  let scored = 0;
  for (const lane of lanes) {
    const cards = retainedCardCount(lane);
    total += cards + (lane.Missing?.length ?? 0);
    present += cards;
    scored += lane.N;
  }
  const scoreCount = present === scored ? "" : `, ${scored}/${total} scored`;
  line(`cards: ${present}/${total} present${scoreCount}`);
  for (const lane of lanes) {
    for (const scenario of lane.Missing ?? [])
      line(`  missing ${scenario}/${lane.Provider}.scorecard.json`);
    for (const scenario of lane.Unscored ?? [])
      line(
        `  unscored ${terminalLiteral(scenario)}/${lane.Provider}.scorecard.json`,
      );
  }
  line();
  line(
    `${padRight("lane", 26)} ${padLeft("n", 2)} ${padLeft("overall", 8)} ${padLeft("minScn", 8)} ${padRight("verdict", 15)} reported model`,
  );
  for (const lane of lanes) {
    let name = lane.Provider;
    if (lane.RequestedModel !== "")
      name += `/${terminalLiteral(lane.RequestedModel)}`;
    if (lane.Verdict === "error" && lane.N === 0) {
      line(
        `${padRight(name, 26)} ${padLeft(String(lane.N), 2)} ${padLeft("-", 8)} ${padLeft("-", 8)} ${padRight("error", 15)} ${lane.Unscored?.length ? "no scored cards" : "no cards"}`,
      );
      continue;
    }
    const reportedModels = (lane.ReportedModels ?? []).map(terminalLiteral);
    const graderSuffix =
      lane.GraderModels && lane.GraderModels.length > 0
        ? ` (grader: ${graderLabels(lane).map(terminalLiteral).join(",")})`
        : "";
    line(
      `${padRight(name, 26)} ${padLeft(String(lane.N), 2)} ${padLeft(formatFixed(lane.Overall, 2), 8)} ${padLeft(formatFixed(lane.MinScenario, 2), 8)} ${padRight(lane.Verdict, 15)} ${reportedModels.join(",")}${graderSuffix}`,
    );
  }
  line();
  let header = padRight("criterion mean (spread)", 26);
  for (const lane of lanes) header += ` ${padRight(lane.Provider, 24)}`;
  line(header);
  for (const criterion of rubric) {
    let row = padRight(criterion, 26);
    for (const lane of lanes) {
      const stat = own(lane.ByCriterion, criterion);
      row += ` ${padRight(stat === undefined ? "-" : `${formatFixed(stat.Mean, 2)} (${stat.Spread}) [${stat.Values.join(" ")}]`, 24)}`;
    }
    line(row);
  }
  line();
  line(`per-scenario overall (${scenarios.join(", ")})`);
  for (const lane of lanes) {
    if (retainedCardCount(lane) === 0 && lane.Verdict === "error") continue;
    line(
      `${padRight(lane.Provider, 26)} ${scenarioRow(lane, scenarios).join(", ")}`,
    );
  }
  line();
  line("recommendations");
  for (const lane of lanes)
    line(
      `${padRight(lane.Provider, 26)} ${(lane.Recommendations ?? []).join("  ")}`,
    );
  line();
  line("top fixes");
  for (const lane of lanes) {
    line(`-- ${lane.Provider}`);
    for (const fix of lane.TopFixes ?? []) line(`   ${terminalLiteral(fix)}`);
  }
  for (const lane of lanes) {
    if (lane.AdjudicatedAssertions.Total > 0)
      out.push(
        `\n${lane.Provider} adjudicated assertions: ${formatAssertions(lane.AdjudicatedAssertions)} (separate from grader scores and comparisons)\n`,
      );
    if (lane.InvalidAssertions !== undefined) {
      out.push(
        `\n${lane.Provider} bank review: assertions marked invalid and left out of the counts\n`,
      );
      for (const item of lane.InvalidAssertions)
        line(
          `  ${item.Scenario}/${terminalLiteral(item.ID)}: ${terminalLiteral(oneLine(item.Reason))}`,
        );
    }
    out.push(formatAssertionFeedback(lane));
    if (lane.Assertions.Total === 0) continue;
    out.push(
      `\n${lane.Provider} assertions: ${formatAssertionsWithTier(lane.Assertions, lane.AssertionsByTier, true)}\n`,
    );
    for (const stat of lane.ScenarioAssertions ?? [])
      line(
        `  ${stat.Scenario}: ${formatAssertionsWithTier(stat, stat.ByTier, false)}`,
      );
  }
  line();
  for (const lane of lanes) {
    const cards = retainedCardCount(lane);
    line(`${lane.Provider} duration_ms: ${formatCost(lane.DurationMS, cards)}`);
    line(`${lane.Provider} tokens: ${formatCost(lane.Tokens, cards)}`);
    for (const { label, stat } of usageRows(lane.Usage))
      line(`${lane.Provider} ${label}: ${formatCost(stat, cards)}`);
  }
  await w.write(out.join(""));
  return null;
}

function formatAssertionFeedback(
  lane: Lane,
  configuration = lane.Configuration ?? "with_skill",
): string {
  if (!lane.AssertionFeedback?.length) return "";
  const lines = [`\n${configuration} ${lane.Provider} assertion feedback\n`];
  for (const item of lane.AssertionFeedback)
    lines.push(
      `  ${terminalLiteral(oneLine(item.Scenario))} claim ${item.ClaimNumber}  ${item.Status}  ${terminalLiteral(oneLine(item.Reason))}\n`,
    );
  return lines.join("");
}

/**
 * Returns one display cell for each scenario in header order. Overall values
 * are consumed only by scenarios that contributed rubric scores.
 */
export function scenarioRow(
  lane: Lane,
  scenarios: readonly string[],
): string[] {
  const skipped = new Set([...(lane.Missing ?? []), ...(lane.Unscored ?? [])]);
  const overalls = lane.ScenarioOveralls ?? [];
  const parts: string[] = [];
  let next = 0;
  for (const scenario of scenarios) {
    if (skipped.has(scenario) || next >= overalls.length) {
      parts.push("-");
      continue;
    }
    parts.push(formatFixed(overalls[next]!, 2));
    next++;
  }
  return parts;
}

function formatCost(stat: CostStat, cards: number): string {
  if (stat.N === 0) return `mean n/a, spread n/a (0/${cards} present)`;
  return `mean ${formatFixed(stat.Mean, 2)}, spread ${stat.Spread} (${stat.N}/${cards} present)`;
}

function formatAssertions(stat: AssertionStat): string {
  return `${stat.Passed}/${stat.Total} (${formatFixed((100 * stat.Passed) / stat.Total, 2)}%)`;
}

function formatAssertionsWithTier(
  stat: AssertionStat,
  byTier: TieredAssertionStat | undefined,
  includeFailureNote: boolean,
): string {
  const base = formatAssertions(stat);
  if (byTier === undefined) return base;
  const note = includeFailureNote ? formatTierFailureNote(byTier) : "";
  const suffix = note !== "" ? ` (${note})` : "";
  return `${base} [${formatAssertionsByTier(byTier)}]${suffix}`;
}

/** Formats paired comparison output. */
export async function printComparison(
  w: Writer,
  comparison: ConfigurationComparison,
): Promise<void> {
  const out: string[] = [];
  const status = comparison.Complete ? "complete" : "incomplete";
  const graderNote =
    comparison.GraderModel !== undefined && comparison.GraderModel !== ""
      ? `, grader ${terminalLiteral(graderLabel(comparison.GraderProvider, comparison.GraderModel))}`
      : "";
  out.push(
    `\ncomparison with_skill vs ${comparison.Configuration} (${comparison.Provider}${graderNote}): ${status} (${comparison.Pairs}/${comparison.Expected} paired)\n`,
  );
  for (const scenario of comparison.Missing ?? [])
    out.push(`  missing pair ${scenario}\n`);
  out.push("metric: with_skill | control | current-minus-control\n");
  const none: ComparisonMean = { N: 0, Current: 0, Control: 0, Delta: 0 };
  for (const criterion of comparison.Rubric ?? [])
    out.push(
      comparisonMean(
        criterion,
        own(comparison.Criteria, criterion) ?? none,
        comparison.Expected,
      ),
    );
  out.push(
    comparisonMean("duration_ms", comparison.DurationMS, comparison.Expected),
  );
  out.push(comparisonMean("tokens", comparison.Tokens, comparison.Expected));
  for (const { label, stat } of usageRows(comparison.Usage))
    out.push(comparisonMean(label, stat, comparison.Expected));
  for (const flag of comparison.Flags ?? []) out.push(`  ${flag}\n`);
  await w.write(out.join(""));
}

/** Formats one comparison metric row. */
export async function printComparisonMean(
  w: Writer,
  label: string,
  stat: ComparisonMean,
  expected: number,
): Promise<void> {
  await w.write(comparisonMean(label, stat, expected));
}

/**
 * Tie and control-win marks apply to rubric criteria only: for the cost
 * metrics a zero or negative delta is not a verdict.
 */
function comparisonMean(
  label: string,
  stat: ComparisonMean,
  expected: number,
): string {
  if (stat.N === 0) return `${label}: n/a | n/a | n/a (0/${expected} paired)\n`;
  let flag = "";
  if (Criteria.includes(label)) {
    if (stat.Delta === 0) flag = " tie";
    else if (stat.Delta < 0) flag = " control-win";
  }
  return `${label}: ${formatFixed(stat.Current, 2)} | ${formatFixed(stat.Control, 2)} | ${formatFixed(stat.Delta, 2, true)} (${stat.N}/${expected} paired)${flag}\n`;
}
