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
import { criteriaForAsset, type Scorecard } from "../results/scorecard.ts";
import { manifestAssetPath } from "../runs/configuration-reader.ts";
import type { ConfigurationRunManifest } from "../runs/manifest.ts";
import type { Reader } from "../runs/reader.ts";
import {
  interpretRetainedPacket,
  sameComparableIdentity,
} from "../runs/retained-packet.ts";
import type { Criterion, Data } from "./types.ts";

/**
 * Reads the evaluation packet identity a manifest records for one scenario of
 * one configuration. A configuration the manifest does not name has the zero
 * identity, which is not an error; a payload that cannot be decoded is.
 */
function reportPacketIdentity(
  m: ConfigurationRunManifest,
  configuration: string,
  scenario: string,
): { identity: ConfigurationIdentity; error: Error | null } {
  for (const c of m.configurations ?? []) {
    if (c.name !== configuration) continue;
    try {
      return {
        identity: interpretRetainedPacket(c.packets?.get(scenario)).identity,
        error: null,
      };
    } catch (cause) {
      return {
        identity: interpretRetainedPacket(null).identity,
        error: cause instanceof Error ? cause : new Error(message(cause)),
      };
    }
  }
  return { identity: interpretRetainedPacket(null).identity, error: null };
}

/**
 * Resolves the subject and grader effort for one scored observation from its
 * card provenance when present, falling back to manifest provider metadata.
 */
function observationEffort(
  card: Scorecard,
  manifest: ConfigurationRunManifest,
  providerName: string,
): LaneEffort {
  if (card.grading !== undefined) {
    return {
      subject: normalizeEffort(card.grading.subject.effort),
      grader: normalizeEffort(card.grading.grader.effort),
    };
  }
  const provider = (manifest.providers ?? []).find(
    (p) => p.name === providerName,
  );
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
 * differs, or when an observation ends with no previous card. A previous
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
  for (const config of current.Configurations ?? []) {
    for (const o of config.Observations ?? []) {
      o.PreviousStatus = "unavailable: previous observation absent or invalid";
      const currentManifest = current.Run.Manifest;
      const previousManifest = previous.Run.Manifest;
      if (currentManifest === null || previousManifest === null) {
        o.PreviousStatus =
          "incompatible: validated manifest identity unavailable";
      } else if (
        manifestAssetPath(currentManifest) !==
        manifestAssetPath(previousManifest)
      ) {
        o.PreviousStatus = "incompatible: asset differs";
      } else {
        for (const pc of previous.Configurations ?? []) {
          if (pc.Name !== config.Name) continue;
          for (const po of pc.Observations ?? []) {
            if (po.Scenario !== o.Scenario || po.Provider !== o.Provider)
              continue;
            if (o.RequestedModel !== po.RequestedModel) {
              o.PreviousStatus = "incompatible: requested model differs";
              continue;
            }
            const a = reportPacketIdentity(
              currentManifest,
              config.Name,
              o.Scenario,
            );
            const b = reportPacketIdentity(
              previousManifest,
              pc.Name,
              po.Scenario,
            );
            const errors = [a.error, b.error].filter(
              (e): e is Error => e !== null,
            );
            if (errors.length > 0) {
              current.Complete = false;
              (current.Diagnostics ??= []).push(
                errors.map((e) => e.message).join("\n"),
              );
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
                observationEffort(po.Card, previousManifest, po.Provider),
                observationEffort(o.Card, currentManifest, o.Provider),
              );
              if (effortMismatches.length > 0) {
                o.PreviousStatus = `incompatible: ${formatEffortMismatches(effortMismatches)}`;
                o.PreviousCriteria = null;
                current.Complete = false;
                continue;
              }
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
