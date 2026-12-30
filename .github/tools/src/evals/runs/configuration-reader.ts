import { message } from "../platform/error-message.ts";
import { own, put } from "../encoding/record.ts";
import path from "node:path";
import { isNotExist } from "../platform/fs-error.ts";
import { sameRubricContract } from "../results/classification.ts";
import {
  compareConfiguration,
  EffortMismatch,
  GradingMethodMismatch,
  requireSameEffortByProvider,
  requireSameGradingMethod,
  selectedScorecards,
  type ConfigurationComparison,
} from "../results/comparison.ts";
import { cachedReadRoot } from "../packet/batch-write.ts";
import { criteriaForAsset } from "../results/scorecard.ts";
import { openRoot, type Root } from "../storage/root.ts";
import {
  collectAggregateLeaf,
  loadAggregateLeaf,
  type AggregateHooks,
  type AggregateLeaf,
  type AggregateLeafEvidence,
} from "./aggregate.ts";
import {
  recordEfforts,
  recordGraderProviders,
  recordGraderModels,
  recordRoster,
  bindPairedControl,
  readRetainedManifest,
  type ControlBinding,
  type RetainedManifestRead,
} from "./assessment-run.ts";
import {
  configurationRoot,
  validateConfigurationManifest,
  validateConfigurationManifestWithRoot,
  type AssessmentHooks,
} from "./assessment.ts";
import {
  decodeConfigurationManifest,
  type ConfigurationRunManifest,
} from "./manifest.ts";
import {
  MaxEvidenceBytes,
  readInputBounded,
  validateAggregateSelection,
  type Reader,
} from "./reader.ts";
import { decodeCycleRecord, type CycleRecord } from "./schema.ts";

/** Names a paired run manifest. */
export const configurationManifestFile = "configurations.json";

/** Names the cycle identity record, which every `evals cycle` run writes. */
export const cycleRecordFile = "cycle.json";

/** The lanes a cycle record names; a list it leaves null stays unselected. */
export interface CycleSelection {
  record: CycleRecord;
  scenarios: string[] | null;
  providers: string[] | null;
}

/**
 * Reads the expected lanes from a run's `cycle.json`. A current-only cycle
 * writes no `configurations.json`, so this record is the only place its
 * provider and scenario selection survives. Returns null when the run has no
 * cycle record; a record that exists but does not decode is refused.
 */
export async function readCycleSelection(
  root: Root,
): Promise<CycleSelection | null> {
  let data: Buffer;
  try {
    data = await readInputBounded(root, cycleRecordFile, MaxEvidenceBytes);
  } catch (cause) {
    if (isNotExist(cause)) return null;
    throw new Error(`cycle record: ${message(cause)}`, { cause });
  }
  let record: CycleRecord;
  try {
    record = decodeCycleRecord(data);
  } catch (cause) {
    throw new Error(`cycle record: ${message(cause)}`, { cause });
  }
  return {
    record,
    scenarios:
      record.scenarios === null || record.scenarios.length === 0
        ? null
        : [...record.scenarios],
    providers:
      record.providers === null || record.providers.length === 0
        ? null
        : record.providers.map((provider) => provider.name),
  };
}

/** The reader hooks a run load composes: manifest assessment and card loading. */
export type AggregateRunHooks = AssessmentHooks &
  AggregateHooks &
  Pick<Reader, "inspectPacket">;

/** Names the repository asset selected by a validated manifest. */
export function manifestAssetPath(m: ConfigurationRunManifest): string {
  return `skills/${m.asset}/SKILL.md`;
}

/** Holds validated selections and evidence for the current and control configurations. */
export interface AggregateRun {
  /** Null only when the caller passed none and the load stopped before a manifest supplied them. */
  Scenarios: string[] | null;
  Providers: string[] | null;
  Manifest: ConfigurationRunManifest | null;
  Current: AggregateLeaf;
  Controls: Record<string, AggregateLeaf>;
  /** Per control configuration, then provider, in manifest order; null until the comparison step. */
  Comparisons: ConfigurationComparison[] | null;
  /** Distinguishes partial evidence from rejected run inputs. */
  CardLoadingStarted: boolean;
}

/**
 * Pairs the partial run with its errors. A load that stops early reports one
 * error. Otherwise `errors` keeps read errors in order, the manifest tolerance
 * first and then one per configuration. `error` joins them with a newline or
 * is null when there are none. A grading-method
 * mismatch follows any read errors and is returned directly as `error`.
 */
export interface AggregateRunResult {
  run: AggregateRun;
  errors: Error[];
  error: Error | null;
  /** The manifest-to-cycle binding for a paired assessment. */
  binding?: ControlBinding;
}

/**
 * The host operations a load performs on the results path. A caller
 * substitutes them to serve a run from somewhere other than the file system,
 * which keeps tests off the slow host root.
 */
export interface RunLoaderEnvironment {
  /** Refuses a results path whose ancestors are links or non-directories. */
  checkRoot(results: string): void;
  openRoot(results: string): Promise<Root>;
  /** Assesses the decoded manifest against the retained bytes. */
  validateManifest(
    hooks: AssessmentHooks,
    results: string,
    m: ConfigurationRunManifest,
    allowMissingInputs: boolean,
  ): Promise<void>;
}

const hostEnvironment: RunLoaderEnvironment = {
  checkRoot: (results) => configurationRoot(results),
  openRoot,
  validateManifest: (hooks, results, m, allowMissingInputs) =>
    validateConfigurationManifest(hooks, results, m, allowMissingInputs),
};

const asError = (cause: unknown) =>
  cause instanceof Error ? cause : new Error(String(cause));

const emptyLeaf = (): AggregateLeaf => ({
  Lanes: [],
  Cards: {},
  ExcludedCards: {},
});

const stopped = (run: AggregateRun, cause: unknown): AggregateRunResult => {
  const error = asError(cause);
  return { run, errors: [error], error };
};

const joined = (readErrors: Error[]): Error | null =>
  readErrors.length === 0
    ? null
    : new AggregateError(
        readErrors,
        readErrors.map((e) => e.message).join("\n"),
      );

/**
 * Validates the entire retained selection before reading selected cells.
 * A cycle record limits scoring to the current configuration and its bound control.
 */
export function loadAggregateRun(
  reader: AggregateRunHooks,
  results: string,
  scenarios: readonly string[] | null,
  providers: readonly string[] | null,
  explicitScenarios: boolean,
  explicitProviders: boolean,
  environment: RunLoaderEnvironment = hostEnvironment,
  boundCycle?: CycleRecord,
): Promise<AggregateRunResult> {
  return loadAggregateRunWithOptions(
    reader,
    results,
    scenarios,
    providers,
    explicitScenarios,
    explicitProviders,
    false,
    environment,
    undefined,
    boundCycle,
  );
}

/**
 * Loads available retained evidence while tolerating missing captured packet
 * inputs. A caller that already read the manifest passes that result and the
 * loader decodes it in place of reading `configurations.json` again.
 */
export function loadAggregateRunForReport(
  reader: AggregateRunHooks,
  results: string,
  scenarios: readonly string[] | null,
  providers: readonly string[] | null,
  explicitScenarios: boolean,
  explicitProviders: boolean,
  environment: RunLoaderEnvironment = hostEnvironment,
  manifest?: RetainedManifestRead,
): Promise<AggregateRunResult> {
  return loadAggregateRunWithOptions(
    reader,
    results,
    scenarios,
    providers,
    explicitScenarios,
    explicitProviders,
    true,
    environment,
    manifest,
  );
}

/**
 * Loads available retained evidence for a report using a caller-owned already
 * opened & vetted `Root`, sharing its read cache across manifest assessment
 * and card loading without opening or closing a duplicate root.
 */
export function loadAggregateRunForReportWithRoot(
  reader: AggregateRunHooks,
  results: string,
  scenarios: readonly string[] | null,
  providers: readonly string[] | null,
  explicitScenarios: boolean,
  explicitProviders: boolean,
  openRun: Root,
  manifest?: RetainedManifestRead,
): Promise<AggregateRunResult> {
  const r: AggregateRun = {
    Scenarios: scenarios === null ? null : [...scenarios],
    Providers: providers === null ? null : [...providers],
    Manifest: null,
    Current: emptyLeaf(),
    Controls: {},
    Comparisons: null,
    CardLoadingStarted: false,
  };
  return load(
    reader,
    cachedReadRoot(openRun),
    results,
    r,
    explicitScenarios,
    explicitProviders,
    true,
    hostEnvironment,
    manifest,
    undefined,
  );
}

/**
 * Supports historical reports that retain missing captured inputs. Without a
 * manifest the run is a single legacy configuration. With one, the manifest
 * supplies any selection the caller did not give explicitly, and an explicit
 * selection must lie inside it. A tolerated missing input is reported last of
 * the manifest checks, joined ahead of the per-configuration read errors. A
 * `manifest` read result stands in for the loader's own read of the file.
 */
export async function loadAggregateRunWithOptions(
  reader: AggregateRunHooks,
  results: string,
  scenarios: readonly string[] | null,
  providers: readonly string[] | null,
  explicitScenarios: boolean,
  explicitProviders: boolean,
  tolerateMissingInputs: boolean,
  environment: RunLoaderEnvironment = hostEnvironment,
  manifest?: RetainedManifestRead,
  boundCycle?: CycleRecord,
): Promise<AggregateRunResult> {
  const r: AggregateRun = {
    Scenarios: scenarios === null ? null : [...scenarios],
    Providers: providers === null ? null : [...providers],
    Manifest: null,
    Current: emptyLeaf(),
    Controls: {},
    Comparisons: null,
    CardLoadingStarted: false,
  };
  let rawRoot: Root;
  try {
    environment.checkRoot(results);
    rawRoot = await environment.openRoot(results);
  } catch (cause) {
    return stopped(r, cause);
  }
  const root = cachedReadRoot(rawRoot);
  try {
    return await load(
      reader,
      root,
      results,
      r,
      explicitScenarios,
      explicitProviders,
      tolerateMissingInputs,
      environment,
      manifest,
      boundCycle,
    );
  } finally {
    try {
      await rawRoot.close();
    } catch {
      // A close failure on a read-only root does not affect the result.
    }
  }
}

async function load(
  reader: AggregateRunHooks,
  root: Root,
  results: string,
  r: AggregateRun,
  explicitScenarios: boolean,
  explicitProviders: boolean,
  tolerateMissingInputs: boolean,
  environment: RunLoaderEnvironment,
  manifest: RetainedManifestRead | undefined,
  boundCycle: CycleRecord | undefined,
): Promise<AggregateRunResult> {
  const read = manifest ?? (await readRetainedManifest(root));
  if (read.kind === "error")
    return stopped(
      r,
      new Error(`configuration manifest: ${message(read.error)}`, {
        cause: read.error,
      }),
    );
  if (read.kind === "legacy") {
    let cycle: CycleSelection | null;
    try {
      cycle =
        read.cycle ??
        (boundCycle === undefined ? await readCycleSelection(root) : null);
      if (cycle) {
        if (!explicitScenarios && cycle.scenarios)
          r.Scenarios = cycle.scenarios;
        if (!explicitProviders && cycle.providers)
          r.Providers = cycle.providers;
      }
      validateAggregateSelection(r.Scenarios, null);
      validateAggregateSelection(r.Providers, null);
    } catch (invalid) {
      return stopped(r, invalid);
    }
    r.CardLoadingStarted = true;
    const record = cycle?.record;
    const inputs = [
      reader,
      results,
      r.Scenarios!,
      r.Providers!,
      "",
      "",
      record ? recordRoster(record).models : null,
      root,
      ".",
    ] as const;
    const loaded =
      boundCycle === undefined
        ? await loadAggregateLeaf(
            ...inputs,
            false,
            record ? recordGraderModels(record) : null,
            record ? recordEfforts(record) : null,
            record ? recordGraderProviders(record) : null,
          )
        : await collectAggregateLeaf(...inputs);
    r.Current = loaded.leaf;
    const result = { run: r, errors: loaded.errors, error: loaded.error };
    if (boundCycle === undefined || loaded.error !== null) return result;
    return { ...result, binding: bindPairedControl(results, boundCycle, r) };
  }
  const data = read.bytes;

  let m: ConfigurationRunManifest;
  let validationError: unknown = null;
  try {
    m = decodeConfigurationManifest(data, (raw) => {
      reader.inspectPacket(raw);
    });
  } catch (cause) {
    return stopped(
      r,
      new Error(`configuration manifest: ${message(cause)}`, { cause }),
    );
  }
  try {
    if (environment === hostEnvironment) {
      await validateConfigurationManifestWithRoot(
        reader,
        m,
        tolerateMissingInputs,
        root,
      );
    } else {
      await environment.validateManifest(
        reader,
        results,
        m,
        tolerateMissingInputs,
      );
    }
  } catch (cause) {
    validationError = cause;
  }
  if (
    validationError !== null &&
    !(tolerateMissingInputs && isNotExist(validationError))
  )
    return stopped(
      r,
      new Error(`configuration manifest: ${message(validationError)}`, {
        cause: validationError,
      }),
    );

  r.Manifest = m;
  const { providers: roster, models } = recordRoster(m);
  const pinnedGraders = recordGraderModels(m);
  const pinnedEfforts = recordEfforts(m);
  const graderProviders = recordGraderProviders(m);
  if (!explicitScenarios) r.Scenarios = m.scenarios;
  if (!explicitProviders) r.Providers = roster;
  try {
    validateAggregateSelection(r.Scenarios, m.scenarios);
    validateAggregateSelection(r.Providers, roster);
  } catch (invalid) {
    return stopped(r, invalid);
  }
  r.CardLoadingStarted = true;

  const readErrors: Error[] = [];
  if (validationError !== null)
    readErrors.push(
      new Error(`configuration manifest: ${message(validationError)}`, {
        cause: validationError,
      }),
    );
  const configurations = m.configurations ?? [];
  const asset = manifestAssetPath(m);
  const pending = new Map<string, AggregateLeafEvidence>();
  for (const c of configurations) {
    const loaded = await collectAggregateLeaf(
      reader,
      path.join(results, ...c.root.split("/")),
      r.Scenarios!,
      r.Providers!,
      asset,
      c.name,
      models,
      root,
      c.root,
      pinnedGraders,
      pinnedEfforts,
      graderProviders,
    );
    pending.set(c.name, loaded);
    if (c.name === "with_skill") r.Current = loaded.leaf;
    else put(r.Controls, c.name, loaded.leaf);
    if (loaded.error !== null)
      readErrors.push(
        new Error(`${c.name}: ${loaded.error.message}`, {
          cause: loaded.error,
        }),
      );
  }

  const error = joined(readErrors);
  let binding: ControlBinding | undefined;
  if (boundCycle !== undefined) {
    if (error !== null) return { run: r, errors: readErrors, error };
    binding = bindPairedControl(results, boundCycle, r);
    if (!binding.ok) return { run: r, errors: [], error: null, binding };
  }

  const controlName = boundCycle?.control?.configuration;
  const selected =
    controlName === undefined
      ? [...pending.keys()]
      : ["with_skill", controlName];
  const leaves = selected.map((name) => pending.get(name)!);
  // Every paired score comes from these leaves, including scores from different
  // providers. Accepted cards without a matching pair still contribute to lanes.
  try {
    const cards = [
      ...selectedScorecards(...leaves.map(({ leaf }) => leaf.Cards)),
    ];
    requireSameGradingMethod(cards);
    requireSameEffortByProvider(cards);
  } catch (cause) {
    if (!(
      cause instanceof GradingMethodMismatch || cause instanceof EffortMismatch
    ))
      throw cause;
    return { run: r, errors: [...readErrors, cause], error: cause };
  }

  for (const loaded of leaves) loaded.summarize();

  const comparisons: ConfigurationComparison[] = [];
  const currentCards = comparableCards(r.Current);
  const rubric = criteriaForAsset(reader.kindForAsset(asset));
  for (const name of selected) {
    if (name === "with_skill") continue;
    const controlCards = comparableCards(r.Controls[name]!, r.Current);
    for (const p of r.Providers!)
      comparisons.push(
        compareConfiguration(
          name,
          p,
          rubric,
          r.Scenarios!,
          currentCards,
          controlCards,
        ),
      );
  }
  r.Comparisons = comparisons;
  return { run: r, errors: readErrors, error, ...(binding && { binding }) };
}

// Preserve the raw cards for diagnosis and grading-method checks. Only a
// complete scenario can supply a rubric pair, even if some siblings scored.
function comparableCards(
  leaf: AggregateLeaf,
  current?: AggregateLeaf,
): AggregateLeaf["Cards"] {
  const cards = { ...leaf.Cards };
  for (const lane of leaf.Lanes) {
    const provider = lane.Provider;
    const other = current?.Lanes.find(
      (candidate) => candidate.Provider === provider,
    );
    if (current && (!other || !sameRubricContract(other, lane))) {
      put(cards, provider, {});
      continue;
    }
    // A rubric gap excludes a scenario even without an assertion assessment.
    const assessments = leaf.Validity && own(leaf.Validity, provider);
    if (!lane.Unscored && !assessments) continue;
    const selected = { ...cards[provider] };
    for (const scenario of lane.Unscored ?? []) delete selected[scenario];
    for (const [scenario, assessment] of Object.entries(assessments ?? {}))
      if (
        assessment.gap ||
        assessment.assertions.some(
          (a) => a.disposition === "invalid" || a.disposition === "gap",
        )
      )
        delete selected[scenario];
    put(cards, provider, selected);
  }
  return cards;
}
