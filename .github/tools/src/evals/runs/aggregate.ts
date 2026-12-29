import { closeQuietly } from "../storage/close-quietly.ts";
import { message } from "../platform/error-message.ts";
import { put } from "../encoding/record.ts";
import path from "node:path";
import { FilesystemError, isNotExist } from "../platform/fs-error.ts";
import { quoteDiagnostic } from "../encoding/text.ts";
import { cachedReadRoot } from "../packet/batch-write.ts";
import { join as slashJoin } from "../packet/slash-path.ts";
import type { AssertionAdjudication } from "../results/adjudication.ts";
import {
  aggregateLane,
  MixedConfigurations,
  requireSingleConfiguration,
  type AssertionStat,
  type Lane,
} from "../results/aggregate.ts";
import {
  EffortMismatch,
  findEffortMismatches,
  formatEffortMismatches,
  GradingMethodMismatch,
  normalizeEffort,
  requireSameEffortByProvider,
  requireSameGradingMethod,
  selectedScorecards,
  type LaneEffort,
} from "../results/comparison.ts";
import { AssetKind, MaxNormalizedScorecardBytes } from "../results/kind.ts";
import type { Scorecard } from "../results/scorecard.ts";
import type { CardValidity } from "../results/validity.ts";
import { requiresDelivery } from "./assessment.ts";
import { parseStoredScorecardForAsset } from "../results/scorecard-parse.ts";
import { openRoot, type Root } from "../storage/root.ts";
import { validateStoredCycleArtifactsRoot } from "./artifacts.ts";
import {
  captureStoredObservation,
  checkObservationCard,
  type ObservationCapture,
} from "./observation.ts";
import { readInputBounded, type Reader } from "./reader.ts";
import { assessCardReview, type CardReviewOutcome } from "./receipts.ts";

/** Retains a rejected card and the reason it was excluded from scoring. */
export interface ExcludedScorecard {
  Card: Scorecard;
  Diagnostic: string;
  Adjudication: AssertionAdjudication | null;
  AdjudicationDiagnostic: string;
}

/** Holds accepted cards, excluded evidence, and lane summaries for one configuration. */
export interface AggregateLeaf {
  /** Inferred identity for a standalone selection without a manifest. */
  Configuration?: string;
  Lanes: Lane[];
  /** Provider, then scenario. */
  Cards: Record<string, Record<string, Scorecard>>;
  /** Private assessment alongside each retained grade, by provider and scenario. */
  Validity?: Record<string, Record<string, CardValidity>>;
  ExcludedCards: Record<string, Record<string, ExcludedScorecard>>;
}

/** The reader hooks card loading consumes. */
export type AggregateHooks = Pick<
  Reader,
  "kindForAsset" | "validAsset" | "extractOutput"
> & {
  /** A verified standalone smoke packet uses workspace checks instead of declared subject inputs. */
  workspaceSmokeScenario?: string;
};

/**
 * Pairs the partial leaf with the read errors. `errors` keeps each read error
 * in cell order so a caller can prefix them. `error` joins them with a newline
 * and is null when there are none.
 */
export interface AggregateLeafResult {
  leaf: AggregateLeaf;
  errors: Error[];
  error: Error | null;
}

/** A leaf whose accepted evidence is available before scoring its lanes. */
export interface AggregateLeafEvidence extends AggregateLeafResult {
  summarize(): void;
}

// Excluded cards still appear in the report section alongside accepted cards.
function* retainedCards(leaf: AggregateLeaf) {
  yield* selectedScorecards(leaf.Cards);
  for (const lane of Object.values(leaf.ExcludedCards))
    for (const excluded of Object.values(lane)) yield excluded.Card;
}

/** Checks configuration identity, grading methods and effort levels before scoring. */
export async function loadAggregateLeaf(
  reader: AggregateHooks,
  results: string,
  scenarios: readonly string[],
  providers: readonly string[],
  expectedAsset: string,
  configuration: string,
  models: Readonly<Record<string, string>> | null,
  root: Root | null,
  rel: string,
  stopOnReadError = false,
  graderModels: Readonly<Record<string, string>> | null = null,
  efforts: Readonly<Record<string, LaneEffort>> | null = null,
  graderProviders: Readonly<Record<string, string>> | null = null,
): Promise<AggregateLeafResult> {
  const { leaf, errors, error, summarize } = await collectAggregateLeaf(
    reader,
    results,
    scenarios,
    providers,
    expectedAsset,
    configuration,
    models,
    root,
    rel,
    graderModels,
    efforts,
    graderProviders,
  );
  if (stopOnReadError && error !== null) return { leaf, errors, error };
  try {
    // Workspace smoke validates each provider against its own pinned packet.
    if (!configuration && !reader.workspaceSmokeScenario) {
      const selected = requireSingleConfiguration(retainedCards(leaf));
      if (selected !== undefined) leaf.Configuration = selected;
    }
    requireSameGradingMethod(selectedScorecards(leaf.Cards));
    requireSameEffortByProvider(selectedScorecards(leaf.Cards));
  } catch (cause) {
    if (!(
      cause instanceof MixedConfigurations ||
      cause instanceof GradingMethodMismatch ||
      cause instanceof EffortMismatch
    ))
      throw cause;
    return { leaf, errors: [...errors, cause], error: cause };
  }
  summarize();
  return { leaf, errors, error };
}

/** Caps simultaneously open scenario sub-roots in manifest/rooted mode. */
const maxOpenScenarioSubRoots = 16;

/**
 * Reads each expected cell and retains safe partial evidence alongside joined
 * read errors. Without a run root, each scenario directory is opened as its
 * own root; otherwise the card is read at `rel/<scenario>/<provider>` inside
 * `root`. Diagnostics name the native path under `results` in both modes. A
 * missing card adds no diagnostic; only read failures join the error.
 */
export async function collectAggregateLeaf(
  reader: AggregateHooks,
  results: string,
  scenarios: readonly string[],
  providers: readonly string[],
  expectedAsset: string,
  configuration: string,
  models: Readonly<Record<string, string>> | null,
  root: Root | null,
  rel: string,
  graderModels: Readonly<Record<string, string>> | null = null,
  efforts: Readonly<Record<string, LaneEffort>> | null = null,
  graderProviders: Readonly<Record<string, string>> | null = null,
): Promise<AggregateLeafEvidence> {
  const leaf: AggregateLeaf = { Lanes: [], Cards: {}, ExcludedCards: {} };
  const readErrors: Error[] = [];
  const laneInputs: {
    provider: string;
    cards: Scorecard[];
    adjudicated: AssertionStat;
    missing: string[] | null;
    diagnostics: string[] | null;
  }[] = [];
  const cachedRoot = root === null ? null : cachedReadRoot(root);
  // Pre-read scorecard bytes concurrently when backed by a shared run root,
  // preserving exact (provider, scenario) evaluation and error ordering below.
  type CardRead = { ok: true; data: Buffer } | { ok: false; cause: unknown };
  const preReadCards = new Map<string, CardRead>();
  if (cachedRoot !== null && providers.length > 0 && scenarios.length > 0) {
    const tasks: { key: string; cardRel: string }[] = [];
    for (const p of providers)
      for (const s of scenarios)
        tasks.push({
          key: `${p}\0${s}`,
          cardRel: slashJoin(rel, s, `${p}.scorecard.json`),
        });
    const limit = Math.min(16, tasks.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: limit }, async () => {
        while (next < tasks.length) {
          const task = tasks[next++]!;
          try {
            const data = await readInputBounded(
              cachedRoot,
              task.cardRel,
              MaxNormalizedScorecardBytes,
            );
            preReadCards.set(task.key, { ok: true, data });
          } catch (cause) {
            preReadCards.set(task.key, { ok: false, cause });
          }
        }
      }),
    );
  }
  // Cache scenario sub-roots across providers up to a bounded handle budget so
  // large retained runs cannot exhaust file descriptors. Card processing below
  // is sequential, so evicted idle roots can be closed before opening new ones.
  // Legacy `root === null` opens per card as before.
  const scenarioSubRoots = new Map<string, { raw: Root; cached: Root }>();
  const getScenarioSubRoot = async (scenario: string): Promise<Root> => {
    const existing = scenarioSubRoots.get(scenario);
    if (existing !== undefined) {
      scenarioSubRoots.delete(scenario);
      scenarioSubRoots.set(scenario, existing);
      return existing.cached;
    }
    while (scenarioSubRoots.size >= maxOpenScenarioSubRoots) {
      const oldestKey = scenarioSubRoots.keys().next().value!;
      const oldest = scenarioSubRoots.get(oldestKey)!;
      scenarioSubRoots.delete(oldestKey);
      await closeQuietly(oldest.raw);
    }
    const raw = await openSubRoot(cachedRoot!, slashJoin(rel, scenario));
    const cached = cachedReadRoot(raw);
    scenarioSubRoots.set(scenario, { raw, cached });
    return cached;
  };
  try {
    for (const p of providers) {
      const accepted: Record<string, Scorecard> = {};
      const excludedCards: Record<string, ExcludedScorecard> = {};
      put(leaf.Cards, p, accepted);
      put(leaf.ExcludedCards, p, excludedCards);
      const cards: Scorecard[] = [];
      let missing: string[] | null = null;
      let diagnostics: string[] | null = null;
      const miss = (s: string, diagnostic?: string) => {
        (missing ??= []).push(s);
        if (diagnostic !== undefined) (diagnostics ??= []).push(diagnostic);
      };
      let requestedModel = "";
      let laneGraderProvider =
        graderProviders !== null && Object.hasOwn(graderProviders, p)
          ? graderProviders[p]
          : undefined;
      let laneGraderModel = "";
      let laneEffort: LaneEffort | null = null;
      const adjudicated: AssertionStat = { Passed: 0, Total: 0 };
      const expectedModel =
        models !== null && Object.hasOwn(models, p) ? models[p]! : "";
      const expectedGraderModel =
        graderModels !== null && Object.hasOwn(graderModels, p)
          ? graderModels[p]!
          : "";
      const expectedEffort =
        efforts !== null && Object.hasOwn(efforts, p) ? efforts[p]! : null;
      for (const s of scenarios) {
        const file = path.join(results, s, `${p}.scorecard.json`);
        let data: Buffer;
        try {
          if (cachedRoot === null) {
            const opened = await openRoot(path.dirname(file));
            try {
              data = await readInputBounded(
                opened,
                path.basename(file),
                MaxNormalizedScorecardBytes,
              );
            } finally {
              await closeQuietly(opened);
            }
          } else {
            const read = preReadCards.get(`${p}\0${s}`)!;
            if (!read.ok) throw read.cause;
            data = read.data;
          }
        } catch (cause) {
          if (isNotExist(cause)) {
            miss(s);
            continue;
          }
          const readErr = new Error(`${file}: ${message(cause)}`, { cause });
          readErrors.push(readErr);
          miss(s, readErr.message);
          continue;
        }
        let card: Scorecard;
        let ownedCardRoot: Root | null = null;
        let cardRoot: Root | null = null;
        let observation: ObservationCapture;
        let artifactSources: ReadonlyMap<string, string>;
        try {
          card = parseStoredScorecardForAsset(data, p, s, expectedAsset, (a) =>
            reader.kindForAsset(a),
          );
          if (cachedRoot === null) {
            ownedCardRoot = await openRoot(path.dirname(file));
            cardRoot = ownedCardRoot;
          } else {
            cardRoot = await getScenarioSubRoot(s);
          }
          artifactSources = await validateStoredCycleArtifactsRoot(
            cardRoot,
            card,
          );
          // The observation set is read once; the review and any adjudication
          // are judged against this same capture.
          observation = await captureStoredObservation(reader, cardRoot, card);
          checkObservationCard(reader, observation, card);
          if (
            (configuration !== "" && card.configuration !== configuration) ||
            ((configuration !== "" || expectedModel !== "") &&
              card.requestedModel !== expectedModel)
          )
            throw new Error(
              `configuration/requested_model mismatch: got ${quoteDiagnostic(card.configuration)}/${quoteDiagnostic(card.requestedModel)}, want ${quoteDiagnostic(configuration)}/${quoteDiagnostic(expectedModel)}`,
            );
          if (requestedModel !== "" && card.requestedModel !== requestedModel)
            throw new Error(
              `requested_model ${quoteDiagnostic(card.requestedModel)} does not match lane requested_model ${quoteDiagnostic(requestedModel)}`,
            );
          const judge = card.grading?.grader.provider ?? p;
          if (laneGraderProvider !== undefined && judge !== laneGraderProvider)
            throw new Error(
              "grader_provider mismatch: got " +
                quoteDiagnostic(judge) +
                ", want " +
                quoteDiagnostic(laneGraderProvider),
            );
          const cardGraderModel =
            card.graderModel ?? card.grading?.grader.requested_model ?? "";
          const enforceExpectedGrader =
            expectedGraderModel !== "" &&
            ((card.grading !== undefined && card.grading !== null) ||
              (expectedModel !== "" && expectedGraderModel !== expectedModel));
          if (enforceExpectedGrader && cardGraderModel !== expectedGraderModel)
            throw new Error(
              `grader_model mismatch: got ${quoteDiagnostic(cardGraderModel)}, want ${quoteDiagnostic(expectedGraderModel)}`,
            );
          if (
            laneGraderModel !== "" &&
            cardGraderModel !== "" &&
            cardGraderModel !== laneGraderModel
          )
            throw new Error(
              `grader_model ${quoteDiagnostic(cardGraderModel)} does not match lane grader_model ${quoteDiagnostic(laneGraderModel)}`,
            );
          const cardEffort: LaneEffort = {
            subject: normalizeEffort(card.grading?.subject.effort),
            grader: normalizeEffort(card.grading?.grader.effort),
          };
          const enforceExpectedEffort =
            expectedEffort !== null &&
            (card.grading !== undefined ||
              expectedEffort.subject !== undefined ||
              expectedEffort.grader !== undefined);
          if (enforceExpectedEffort) {
            const effortMismatches = findEffortMismatches(
              p,
              expectedEffort,
              cardEffort,
            );
            if (effortMismatches.length > 0)
              throw new Error(
                `effort mismatch: ${formatEffortMismatches(effortMismatches)}`,
              );
          }
          if (laneEffort !== null && card.grading !== undefined) {
            const effortMismatches = findEffortMismatches(
              p,
              laneEffort,
              cardEffort,
            );
            if (effortMismatches.length > 0)
              throw new Error(
                `effort mismatch: ${formatEffortMismatches(effortMismatches)}`,
              );
          }
        } catch (cause) {
          if (ownedCardRoot !== null) await closeQuietly(ownedCardRoot);
          miss(s, `${file}: ${message(cause)}`);
          continue;
        }
        // A card that passes every check above pins the asset and lane model even
        // when its review then excludes it.
        if (expectedAsset === "") expectedAsset = card.asset;
        requestedModel = card.requestedModel;
        laneGraderProvider ??= card.grading?.grader.provider;
        const acceptedGraderModel =
          card.graderModel ?? card.grading?.grader.requested_model ?? "";
        if (acceptedGraderModel !== "") laneGraderModel = acceptedGraderModel;
        if (laneEffort === null && card.grading !== undefined)
          laneEffort = {
            subject: normalizeEffort(card.grading.subject.effort),
            grader: normalizeEffort(card.grading.grader.effort),
          };
        // One review read judges the card and, when it excluded the card, its
        // adjudication, so both agree on the review and the observation set.
        let outcome: CardReviewOutcome;
        try {
          const source = {
            root: cachedRoot ?? results,
            prefix: cachedRoot ? rel : ".",
            artifactSources,
          };
          outcome = await assessCardReview(
            reader,
            cardRoot,
            data,
            card,
            observation,
            card.deliveryVersion ||
              (card.grading &&
                reader.workspaceSmokeScenario !== s &&
                (await requiresDelivery(cardRoot, p, source, s)))
              ? source
              : undefined,
          );
        } finally {
          if (ownedCardRoot !== null) await closeQuietly(ownedCardRoot);
        }
        if (!outcome.accepted) {
          miss(s, `${file}: ${outcome.diagnostic}`);
          if (outcome.adjudicationDiagnostic !== "")
            (diagnostics ??= []).push(
              `${file}: adjudication: ${outcome.adjudicationDiagnostic}`,
            );
          if (outcome.adjudication !== null)
            for (const assertion of outcome.adjudication.assertions ?? []) {
              adjudicated.Total++;
              if (assertion.passed) adjudicated.Passed++;
            }
          put(excludedCards, s, {
            Card: card,
            Diagnostic: outcome.diagnostic,
            Adjudication: outcome.adjudication,
            AdjudicationDiagnostic: outcome.adjudicationDiagnostic,
          });
          continue;
        }
        if (outcome.validity) {
          const byProvider = (leaf.Validity ??= {});
          if (!Object.hasOwn(byProvider, p)) put(byProvider, p, {});
          put(byProvider[p]!, s, outcome.validity);
        }
        cards.push(card);
        put(accepted, s, card);
      }
      laneInputs.push({
        provider: p,
        cards,
        adjudicated,
        missing,
        diagnostics,
      });
    }
  } finally {
    for (const { raw } of scenarioSubRoots.values()) await closeQuietly(raw);
    scenarioSubRoots.clear();
  }
  const error =
    readErrors.length === 0
      ? null
      : new AggregateError(
          readErrors,
          readErrors.map((e) => e.message).join("\n"),
        );
  return {
    leaf,
    errors: readErrors,
    error,
    summarize() {
      leaf.Lanes = laneInputs.map(
        ({ provider, cards, adjudicated, missing, diagnostics }) => {
          const kind =
            cards.length > 0
              ? reader.kindForAsset(cards[0]!.asset)
              : AssetKind.Skill;
          const lane = aggregateLane(
            provider,
            cards,
            kind,
            leaf.Validity?.[provider],
          );
          lane.AdjudicatedAssertions = adjudicated;
          lane.Missing = missing;
          if (diagnostics)
            lane.Diagnostics = diagnostics.concat(lane.Diagnostics ?? []);
          return lane;
        },
      );
    },
  };
}

const separators = process.platform === "win32" ? /[\\/]/ : /\//;

/**
 * Opens the slash-separated directory `dir` of `parent` as a root. Closing it
 * leaves `parent` open. A parent that opens
 * its own sub-roots confines every name, symbolic links included, to `dir`.
 * Otherwise the view resolves every name through the parent and refuses a
 * name that would leave the directory; that lexical check is exact only for a
 * parent without symbolic links. Errors name the path relative to the view, as
 * they would for a separately opened root.
 */
export async function openSubRoot(parent: Root, dir: string): Promise<Root> {
  const native = process.platform === "win32" ? dir.replaceAll("/", "\\") : dir;
  if (parent.openRoot) return parent.openRoot(native);
  const handle = await parent.open(native);
  try {
    if (!(await handle.stat()).isDirectory())
      throw new FilesystemError("openat", native, "other", "not a directory");
  } finally {
    await handle.close();
  }
  const scoped = async <T>(
    op: string,
    name: string,
    use: (full: string) => Promise<T>,
  ): Promise<T> => {
    let depth = 0;
    let escapes = path.isAbsolute(name) || separators.test(name.charAt(0));
    for (const part of name.split(separators)) {
      if (part === "..") escapes ||= --depth < 0;
      else if (part !== "" && part !== ".") depth++;
    }
    if (escapes)
      throw new FilesystemError(op, name, "other", "path escapes from parent");
    const full = name === "." ? dir : `${dir}/${name}`;
    try {
      return await use(full);
    } catch (cause) {
      if (cause instanceof FilesystemError && cause.path === full)
        throw new FilesystemError(cause.op, name, cause.kind, cause.detail, {
          cause: cause.cause,
        });
      throw cause;
    }
  };
  return {
    open: (name, flags) =>
      scoped("openat", name, (full) => parent.open(full, flags)),
    lstat: (name) => scoped("statat", name, (full) => parent.lstat(full)),
    stat: (name) => scoped("statat", name, (full) => parent.stat(full)),
    readDir: (name, options) =>
      scoped("openat", name, (full) => parent.readDir(full, options)),
    readlink: (name) =>
      scoped("readlinkat", name, (full) => parent.readlink(full)),
    // The parent root belongs to the caller and stays open.
    close: async () => {},
  };
}
