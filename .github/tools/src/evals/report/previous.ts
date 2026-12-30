import { message } from "../platform/error-message.ts";
import { own } from "../encoding/record.ts";
import type { ConfigurationIdentity } from "../packet/identity.ts";
import {
  findEffortMismatches,
  formatEffortMismatches,
  GradingMethodMismatch,
  normalizeEffort,
  requireSameGradingMethod,
  type LaneEffort,
} from "../results/comparison.ts";
import {
  criteriaForAsset,
  rubricUnits,
  type Scorecard,
} from "../results/scorecard.ts";
import { manifestAssetPath } from "../runs/configuration-reader.ts";
import type {
  ConfigurationProvider,
  ConfigurationRecord,
  ConfigurationRunManifest,
} from "../runs/manifest.ts";
import type { Reader } from "../runs/reader.ts";
import {
  interpretRetainedPacket,
  sameComparableIdentity,
} from "../runs/retained-packet.ts";
import type { Criterion, Data, Observation } from "./types.ts";

interface IdentityLookup {
  readonly identity: ConfigurationIdentity;
  readonly error: Error | null;
}

const zeroIdentity: ConfigurationIdentity = Object.freeze({
  skill: "",
  shared: "",
  harness: "",
  bank: "",
  rubric: "",
  scenario: "",
  fixture: "",
});
const emptyIdentityLookup: IdentityLookup = Object.freeze({
  identity: zeroIdentity,
  error: null,
});

function indexManifestConfigs(
  m: ConfigurationRunManifest,
): Map<string, ConfigurationRecord> {
  const byName = new Map<string, ConfigurationRecord>();
  for (const c of m.configurations ?? []) {
    if (!byName.has(c.name)) byName.set(c.name, c);
  }
  return byName;
}

function indexManifestProviders(
  m: ConfigurationRunManifest,
): Map<string, ConfigurationProvider> {
  const byName = new Map<string, ConfigurationProvider>();
  for (const p of m.providers ?? []) {
    if (!byName.has(p.name)) byName.set(p.name, p);
  }
  return byName;
}

/**
 * Reads the evaluation packet identity a manifest records for one scenario of
 * one configuration, memoized per `(configuration, scenario)` for one run.
 */
function lookupPacketIdentity(
  configs: ReadonlyMap<string, ConfigurationRecord>,
  cache: Map<string, Map<string, IdentityLookup>>,
  configuration: string,
  scenario: string,
): IdentityLookup {
  let byScenario = cache.get(configuration);
  if (byScenario !== undefined) {
    const cached = byScenario.get(scenario);
    if (cached !== undefined) return cached;
  } else {
    byScenario = new Map();
    cache.set(configuration, byScenario);
  }
  const c = configs.get(configuration);
  let result: IdentityLookup;
  if (c === undefined) {
    result = emptyIdentityLookup;
  } else {
    try {
      result = {
        identity: interpretRetainedPacket(c.packets?.get(scenario)).identity,
        error: null,
      };
    } catch (cause) {
      result = {
        identity: zeroIdentity,
        error: cause instanceof Error ? cause : new Error(message(cause)),
      };
    }
  }
  byScenario.set(scenario, result);
  return result;
}

/**
 * Resolves the subject and grader effort for one scored observation from its
 * card provenance when present, falling back to manifest provider metadata.
 */
function observationEffort(
  card: Scorecard,
  providers: ReadonlyMap<string, ConfigurationProvider>,
  providerName: string,
): LaneEffort {
  if (card.grading !== undefined) {
    return {
      subject: normalizeEffort(card.grading.subject.effort),
      grader: normalizeEffort(card.grading.grader.effort),
    };
  }
  const provider = providers.get(providerName);
  return {
    subject: normalizeEffort(provider?.effort),
    grader: normalizeEffort(provider?.graderEffort ?? provider?.effort),
  };
}

/**
 * Compares the observations of a previous run with the current ones and
 * records, on each current observation, whether the pair is comparable and how
 * its criteria moved. `current` is changed in place and keeps `previous`.
 *
 * The current report is incomplete when the previous one is, when a method
 * differs, when rubric evidence is incomplete or incompatible, or when
 * an observation ends with no previous card. A previous
 * observation with another requested model does not end the search: a later
 * previous observation for the same scenario and provider can still make the
 * pair compatible.
 */
export function attachPrevious(
  reader: Pick<Reader, "kindForAsset">,
  current: Data,
  previous: Data,
): void {
  current.Previous = previous;
  if (!previous.Complete) current.Complete = false;

  const currentManifest = current.Run.Manifest;
  const previousManifest = previous.Run.Manifest;
  const manifestsPresent =
    currentManifest !== null && previousManifest !== null;
  const sameAsset =
    manifestsPresent &&
    manifestAssetPath(currentManifest) === manifestAssetPath(previousManifest);

  let prevIndex:
    Map<string, Map<string, Map<string, Observation[]>>> | undefined;
  let currentConfigs: Map<string, ConfigurationRecord> | undefined;
  let previousConfigs: Map<string, ConfigurationRecord> | undefined;
  let currentProviders: Map<string, ConfigurationProvider> | undefined;
  let previousProviders: Map<string, ConfigurationProvider> | undefined;
  const currentIdCache = new Map<string, Map<string, IdentityLookup>>();
  const previousIdCache = new Map<string, Map<string, IdentityLookup>>();

  if (sameAsset) {
    currentConfigs = indexManifestConfigs(currentManifest);
    previousConfigs = indexManifestConfigs(previousManifest);
    currentProviders = indexManifestProviders(currentManifest);
    previousProviders = indexManifestProviders(previousManifest);
    prevIndex = new Map();
    for (const pc of previous.Configurations ?? []) {
      let byScenario = prevIndex.get(pc.Name);
      if (byScenario === undefined) {
        byScenario = new Map();
        prevIndex.set(pc.Name, byScenario);
      }
      for (const po of pc.Observations ?? []) {
        let byProvider = byScenario.get(po.Scenario);
        if (byProvider === undefined) {
          byProvider = new Map();
          byScenario.set(po.Scenario, byProvider);
        }
        let list = byProvider.get(po.Provider);
        if (list === undefined) {
          list = [];
          byProvider.set(po.Provider, list);
        }
        list.push(po);
      }
    }
  }

  for (const config of current.Configurations ?? []) {
    const prevByScenario = prevIndex?.get(config.Name);
    for (const o of config.Observations ?? []) {
      o.PreviousStatus = "unavailable: previous observation absent or invalid";
      if (!manifestsPresent) {
        o.PreviousStatus =
          "incompatible: validated manifest identity unavailable";
      } else if (!sameAsset) {
        o.PreviousStatus = "incompatible: asset differs";
      } else {
        const matches = prevByScenario?.get(o.Scenario)?.get(o.Provider);
        if (matches !== undefined) {
          for (let i = 0; i < matches.length; i++) {
            const po = matches[i]!;
            if (o.RequestedModel !== po.RequestedModel) {
              o.PreviousStatus = "incompatible: requested model differs";
              continue;
            }
            const a = lookupPacketIdentity(
              currentConfigs!,
              currentIdCache,
              config.Name,
              o.Scenario,
            );
            const b = lookupPacketIdentity(
              previousConfigs!,
              previousIdCache,
              config.Name,
              po.Scenario,
            );
            if (a.error !== null || b.error !== null) {
              current.Complete = false;
              const diagnostic =
                a.error !== null && b.error !== null
                  ? `${a.error.message}\n${b.error.message}`
                  : (a.error ?? b.error)!.message;
              (current.Diagnostics ??= []).push(diagnostic);
              o.PreviousStatus =
                "incompatible: invalid evaluation packet identity";
              continue;
            }
            if (!sameComparableIdentity(a.identity, b.identity)) {
              o.PreviousStatus =
                "incompatible: evaluation packet identity differs";
              continue;
            }
            if (
              o.Card === null ||
              po.Card === null ||
              o.Excluded ||
              po.Excluded
            )
              continue;
            o.PreviousCard = po.Card;
            try {
              requireSameGradingMethod([o.Card, po.Card]);
            } catch (cause) {
              if (!(cause instanceof GradingMethodMismatch)) throw cause;
              o.PreviousStatus = cause.message;
              o.PreviousCriteria = null;
              current.Complete = false;
              continue;
            }
            if (
              o.Card.grading !== undefined &&
              po.Card.grading !== undefined &&
              (o.Card.grading.grader.provider !==
                po.Card.grading.grader.provider ||
                o.Card.grading.grader.requested_model !==
                  po.Card.grading.grader.requested_model)
            ) {
              o.PreviousStatus =
                o.Card.grading.grader.provider !==
                po.Card.grading.grader.provider
                  ? "incompatible: grader provider differs"
                  : "incompatible: grader model differs";
              o.PreviousCriteria = null;
              current.Complete = false;
              continue;
            }
            if (o.Card.observation === null && po.Card.observation === null) {
              const effortMismatches = findEffortMismatches(
                o.Provider,
                observationEffort(po.Card, previousProviders!, po.Provider),
                observationEffort(o.Card, currentProviders!, o.Provider),
              );
              if (effortMismatches.length > 0) {
                o.PreviousStatus = `incompatible: ${formatEffortMismatches(effortMismatches)}`;
                o.PreviousCriteria = null;
                current.Complete = false;
                continue;
              }
            }
            // Report observations retain unscored cards for inspection.
            // Compare only evidence supported by the same rubric contract.
            const checks = [o.Card.rubricCheck, po.Card.rubricCheck];
            const mixed =
              o.Card.rubricCheck?.version !== po.Card.rubricCheck?.version;
            if (
              mixed ||
              checks.some(
                (check) =>
                  check && rubricUnits(check).some((unit) => unit.gaps.length),
              )
            ) {
              o.PreviousStatus = mixed
                ? "incompatible: rubric evidence contract differs"
                : "incompatible: rubric evidence incomplete";
              o.PreviousCriteria = null;
              current.Complete = false;
              continue;
            }
            o.PreviousStatus = "compatible";
            for (const name of criteriaForAsset(
              reader.kindForAsset(o.Card.asset),
            )) {
              const now = own(o.Card.scores, name) ?? 0;
              const before = own(po.Card.scores, name) ?? 0;
              const delta = now - before;
              const row: Criterion = {
                Name: name,
                Current: now,
                Previous: before,
                Delta: delta,
                Highlight: delta >= 1 || delta <= -1,
              };
              (o.PreviousCriteria ??= []).push(row);
            }
          }
        }
      }
      if (o.PreviousCard === null) current.Complete = false;
    }
  }
}
