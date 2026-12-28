import { message } from "../platform/error-message.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { put } from "../encoding/record.ts";
import { terminalLiteral } from "../encoding/text.ts";
import { classifyLanes } from "../results/classification.ts";
import {
  EffortMismatch,
  GradingMethodMismatch,
  normalizeEffort,
  requireSameEffortByProvider,
  requireSameGradingMethod,
  selectedScorecards,
  type LaneEffort,
} from "../results/comparison.ts";
import type { Root } from "../storage/root.ts";
import { loadAggregateLeaf, type AggregateLeaf } from "./aggregate.ts";
import {
  configurationManifestFile,
  loadAggregateRun,
  manifestAssetPath,
  type AggregateRun,
} from "./configuration-reader.ts";
import type { EvalRun, EvalRunEnvironment, EvalRunHooks } from "./evalrun.ts";
import type { ConfigurationProvider } from "./manifest.ts";
import { MaxEvidenceBytes, readInputBounded } from "./reader.ts";
import type { CycleRecord } from "./schema.ts";

/**
 * What one read of a run's `configurations.json` found. The bytes are not
 * decoded and no scenario or provider list is resolved from them.
 */
export type RetainedManifestRead =
  | { kind: "manifest"; bytes: Buffer }
  /** The file does not exist. */
  | {
      kind: "legacy";
      cycle?: import("./configuration-reader.ts").CycleSelection;
    }
  /** Any other read failure, as the bounded reader raised it. */
  | { kind: "error"; error: unknown };

/**
 * Reads the retained manifest once, at the evidence bound, and opens no other
 * path. A caller that decides "legacy or manifest" and a loader that decodes
 * the bytes share this one result, so the two cannot disagree.
 *
 * `configuration-reader.ts` imports this module and this module imports its
 * file name, so the name is read only inside this function, never while the
 * module is evaluated.
 */
export async function readRetainedManifest(
  root: Root,
): Promise<RetainedManifestRead> {
  try {
    return {
      kind: "manifest",
      bytes: await readInputBounded(
        root,
        configurationManifestFile,
        MaxEvidenceBytes,
      ),
    };
  } catch (error) {
    if (isNotExist(error)) return { kind: "legacy" };
    return { kind: "error", error };
  }
}

/** One expected card of a retained run and what the load found for it. */
export interface RetainedCell {
  configuration: string;
  provider: string;
  scenario: string;
  /** `excluded` is evidence that was read and not accepted. */
  disposition: "accepted" | "excluded" | "missing";
}

/** The control leaf a paired record binds to, or the reason it cannot. */
export type ControlBinding =
  { ok: true; control: AggregateLeaf } | { ok: false; refusal: Error };

/** What the one load of a cycle run produced. */
type AssessedSource =
  /** The record names a control. */
  | { kind: "paired"; run: AggregateRun }
  /** The record names no control. */
  | { kind: "current-only"; leaf: AggregateLeaf }
  /** The load failed; `prefix` is the one the loading path throws. */
  | {
      kind: "unread";
      prefix: "load cards" | "load paired run";
      error: Error;
      /** Accepted evidence retained when its scoring methods are incompatible. */
      evidence?: AggregateLeaf | AggregateRun;
    };

/** One load of a cycle run, from which its facts are read. */
export interface CycleRunAssessment {
  dir: string;
  record: CycleRecord;
  source: AssessedSource;
  /** Null unless the source is `paired`. */
  binding: ControlBinding | null;
  /** Current cells first, then the control's; empty for an `unread` source. */
  cells: RetainedCell[];
}

/** Supplies the identities that retained cards must match. */
export function recordRoster(record: Pick<CycleRecord, "providers">): {
  providers: string[];
  models: Record<string, string>;
} {
  const providers: string[] = [];
  const models: Record<string, string> = {};
  for (const p of record.providers ?? []) {
    providers.push(p.name);
    put(models, p.name, p.requestedModel);
  }
  return { providers, models };
}

/** A missing grader provider on a retained lane means same-provider grading. */
export function recordGraderProviders(
  record: Pick<CycleRecord, "providers">,
): Record<string, string> {
  return Object.fromEntries(
    (record.providers ?? []).map((p) => [p.name, p.graderProvider ?? p.name]),
  );
}

/** Supplies pinned grader models recorded per provider (defaulting to requestedModel for same-model lanes). */
export function recordGraderModels(
  record: Pick<CycleRecord, "providers">,
): Record<string, string> {
  const graderModels: Record<string, string> = {};
  for (const p of record.providers ?? []) {
    const grader =
      p.graderModel !== undefined && p.graderModel !== ""
        ? p.graderModel
        : p.requestedModel;
    if (grader !== "") put(graderModels, p.name, grader);
  }
  return graderModels;
}

/** Supplies pinned subject and grader effort levels recorded per provider. */
export function recordEfforts(
  record: Pick<CycleRecord, "providers">,
): Record<string, LaneEffort> {
  const efforts: Record<string, LaneEffort> = {};
  for (const p of record.providers ?? []) {
    put(efforts, p.name, {
      subject: normalizeEffort(p.effort),
      grader: normalizeEffort(p.graderEffort ?? p.effort),
    });
  }
  return efforts;
}

/** Renders providers as name/model pairs for a refusal message. */
function providerRoster(providers: readonly ConfigurationProvider[]): string {
  return providers
    .map((p) => {
      const base = `${terminalLiteral(p.name)}/${terminalLiteral(p.requestedModel)}`;
      const notes: string[] = [];
      if (p.graderProvider)
        notes.push("grader provider: " + terminalLiteral(p.graderProvider));
      if (
        p.graderModel !== undefined &&
        p.graderModel !== "" &&
        p.graderModel !== p.requestedModel
      )
        notes.push(`grader: ${terminalLiteral(p.graderModel)}`);
      if (p.effort !== undefined && p.effort !== "")
        notes.push(`effort: ${terminalLiteral(p.effort)}`);
      if (
        p.graderEffort !== undefined &&
        p.graderEffort !== "" &&
        p.graderEffort !== p.effort
      )
        notes.push(`grader effort: ${terminalLiteral(p.graderEffort)}`);
      return notes.length > 0 ? `${base} (${notes.join(", ")})` : base;
    })
    .join(", ");
}

/** Binds the manifest's card identities to the recorded run. */
export function pairedControl(
  dir: string,
  record: CycleRecord,
  paired: AggregateRun,
): AggregateLeaf {
  const control = record.control!;
  if (paired.Manifest === null)
    throw new Error(
      `cycle.json names an ${control.configuration} control, but ${dir} has no ${configurationManifestFile}`,
    );
  const asset = manifestAssetPath(paired.Manifest);
  if (asset !== record.asset)
    throw new Error(
      `${configurationManifestFile} evaluated ${asset}, but cycle.json names ${record.asset}`,
    );
  // Cards are validated against the manifest roster, so it must agree with the
  // record in both model identity and order.
  const manifestProviders = paired.Manifest.providers ?? [];
  const recorded = record.providers ?? [];
  if (
    manifestProviders.length !== recorded.length ||
    manifestProviders.some(
      (p, i) =>
        p.name !== recorded[i]!.name ||
        p.requestedModel !== recorded[i]!.requestedModel ||
        (p.graderProvider ?? p.name) !==
          (recorded[i]!.graderProvider ?? recorded[i]!.name) ||
        (p.graderModel ?? "") !== (recorded[i]!.graderModel ?? "") ||
        (p.effort ?? "") !== (recorded[i]!.effort ?? "") ||
        (p.graderEffort ?? "") !== (recorded[i]!.graderEffort ?? ""),
    )
  )
    throw new Error(
      `${configurationManifestFile} selected ${providerRoster(manifestProviders)}, but cycle.json names ${providerRoster(recorded)}`,
    );
  if (!Object.hasOwn(paired.Controls, control.configuration))
    throw new Error(
      `cycle.json control ${control.configuration} is not in ${configurationManifestFile}`,
    );
  return paired.Controls[control.configuration]!;
}

/** Retains either the bound control or the record's refusal. */
export function bindPairedControl(
  dir: string,
  record: CycleRecord,
  run: AggregateRun,
): ControlBinding {
  try {
    return { ok: true, control: pairedControl(dir, record, run) };
  } catch (cause) {
    return {
      ok: false,
      refusal: cause instanceof Error ? cause : new Error(message(cause)),
    };
  }
}

/**
 * Lists the cells of one configuration, provider-outer and scenario-inner. A
 * card the leaf accepted is `accepted`; one it only excluded is `excluded`;
 * anything else is `missing`. A null leaf is a configuration nothing vouches
 * for, so every cell is missing.
 */
function leafCells(
  leaf: AggregateLeaf | null,
  configuration: string,
  scenarios: readonly string[],
  providers: readonly string[],
): RetainedCell[] {
  const holds = (
    cards: Record<string, Record<string, unknown>>,
    provider: string,
    scenario: string,
  ) =>
    Object.hasOwn(cards, provider) && Object.hasOwn(cards[provider]!, scenario);
  const cells: RetainedCell[] = [];
  for (const provider of providers)
    for (const scenario of scenarios) {
      let disposition: RetainedCell["disposition"] = "missing";
      if (leaf !== null) {
        if (holds(leaf.Cards, provider, scenario)) disposition = "accepted";
        else if (holds(leaf.ExcludedCards, provider, scenario))
          disposition = "excluded";
      }
      cells.push({ configuration, provider, scenario, disposition });
    }
  return cells;
}

/**
 * Loads a cycle run once, with cycle's identity rules (expected asset the
 * record's, scenarios the record's, providers from the record), and keeps what
 * that one load showed: the source, the control binding and the card cells. The
 * record is the caller's; no `cycle.json` is read and no root is opened here.
 * A failed load is an `unread` source, not a rejection; a loader that throws
 * rejects.
 */
export async function assessCycleRun(
  reader: EvalRunHooks,
  dir: string,
  record: CycleRecord,
  environment: Pick<EvalRunEnvironment, "loadLeaf" | "loadRun"> = {
    loadLeaf: loadAggregateLeaf,
    loadRun: loadAggregateRun,
  },
): Promise<CycleRunAssessment> {
  const scenarios = record.scenarios ?? [];
  const { providers, models } = recordRoster(record);
  const graderModels = recordGraderModels(record);
  const pinnedGraders =
    Object.keys(graderModels).length > 0 ? graderModels : null;
  const efforts = recordEfforts(record);
  const pinnedEfforts = Object.keys(efforts).length > 0 ? efforts : null;
  if (record.control === null) {
    const loaded =
      pinnedGraders === null && pinnedEfforts === null
        ? await environment.loadLeaf(
            reader,
            dir,
            scenarios,
            providers,
            record.asset,
            "with_skill",
            models,
            null,
            "",
            true,
          )
        : await environment.loadLeaf(
            reader,
            dir,
            scenarios,
            providers,
            record.asset,
            "with_skill",
            models,
            null,
            "",
            true,
            pinnedGraders,
            pinnedEfforts,
            recordGraderProviders(record),
          );
    if (loaded.error !== null)
      return {
        dir,
        record,
        source: {
          kind: "unread",
          prefix: "load cards",
          error: loaded.error,
          ...((loaded.error instanceof GradingMethodMismatch ||
            loaded.error instanceof EffortMismatch) && {
            evidence: loaded.leaf,
          }),
        },
        binding: null,
        cells: [],
      };
    return {
      dir,
      record,
      source: { kind: "current-only", leaf: loaded.leaf },
      binding: null,
      cells: leafCells(loaded.leaf, "with_skill", scenarios, providers),
    };
  }
  const loaded = await environment.loadRun(
    reader,
    dir,
    record.scenarios,
    providers,
    true,
    true,
    undefined,
    record,
  );
  if (loaded.error !== null)
    return {
      dir,
      record,
      source: {
        kind: "unread",
        prefix: "load paired run",
        error: loaded.error,
        ...((loaded.error instanceof GradingMethodMismatch ||
          loaded.error instanceof EffortMismatch) && {
          evidence: loaded.run,
        }),
      },
      binding: null,
      cells: [],
    };
  const run = loaded.run;
  const binding = loaded.binding ?? bindPairedControl(dir, record, run);
  // A manifest that cannot be bound to the record cannot vouch for any card of
  // the run, current ones included, so every expected card is missing.
  const cells = [
    ...leafCells(
      binding.ok ? run.Current : null,
      "with_skill",
      scenarios,
      providers,
    ),
    ...leafCells(
      binding.ok ? binding.control : null,
      record.control.configuration,
      scenarios,
      providers,
    ),
  ];
  return { dir, record, source: { kind: "paired", run }, binding, cells };
}

/**
 * Builds the run from an assessment. Missing cards are not errors: they make
 * the classification or the comparison incomplete. An `unread` source throws
 * with its prefix and the load error as cause, and a refused binding throws its
 * refusal unprefixed.
 */
export function evalRunFrom(assessment: CycleRunAssessment): EvalRun {
  const { dir, record, source, binding } = assessment;
  const cardsPerLane = (record.scenarios ?? []).length;
  const run: EvalRun = {
    Dir: dir,
    Record: record,
    Current: [],
    Classification: { Status: "", Reason: "", RetestRecommended: false },
    Comparisons: [],
    ComparisonComplete: false,
  };
  if (source.kind === "unread") {
    if (
      source.error instanceof GradingMethodMismatch ||
      source.error instanceof EffortMismatch
    )
      throw source.error;
    throw new Error(`${source.prefix}: ${source.error.message}`, {
      cause: source.error,
    });
  }
  let control: AggregateLeaf | null = null;
  let comparisons = null;
  if (source.kind === "paired") {
    if (binding === null)
      throw new Error("a paired source carries no control binding");
    if (!binding.ok) throw binding.refusal;
    control = binding.control;
    comparisons = source.run.Comparisons;
  }
  const current =
    source.kind === "current-only" ? source.leaf : source.run.Current;
  const method = requireSameGradingMethod(selectedScorecards(current.Cards));
  if (method !== null) run.GradingMethod = method;
  const observedEfforts = requireSameEffortByProvider(
    selectedScorecards(
      current.Cards,
      ...(control !== null ? [control.Cards] : []),
    ),
  );
  if (Object.keys(observedEfforts).length > 0)
    run.LaneEfforts = observedEfforts;
  run.Current = current.Lanes;
  run.Classification = classifyLanes(run.Current, cardsPerLane);
  if (control === null) {
    run.ComparisonComplete = true;
    return run;
  }
  if (control.Validity) run.Control = control.Lanes;
  run.ComparisonComplete =
    classifyLanes(control.Lanes, cardsPerLane).Status !== "incomplete" &&
    ![...run.Current, ...control.Lanes].some(
      (lane) => lane.HasConfirmedInvalidity || lane.AssertionGaps?.length,
    );
  for (const c of comparisons ?? []) {
    if (c.Configuration !== record.control!.configuration) continue;
    run.Comparisons.push(c);
    run.ComparisonComplete = run.ComparisonComplete && c.Complete;
  }
  // The aggregate run emits one comparison per provider today, so this cannot
  // fire; it keeps a provider without a comparison from reading as complete if
  // that ever changes.
  if (run.Comparisons.length !== recordRoster(record).providers.length)
    run.ComparisonComplete = false;
  return run;
}
