/**
 * The cycle report a baseline stores beside each skill's cards. The bytes are
 * the historical verdict format, which a later comparison reads back for its
 * lane lines. The baseline format prints an empty message for failures that
 * carry no error.
 */
import {
  defaultScenarios,
  providerNames,
  subject,
  type Outcome,
} from "../cycle/config.ts";
import { cardCount } from "../cycle/inventory.ts";
import { verdictText } from "../cycle/verdict-lines.ts";
import { message } from "../platform/error-message.ts";
import { encodeByteString } from "../encoding/byte-string.ts";
import {
  formatSubScenarioCoverage,
  retainedSubScenarioCoverage,
} from "../runs/coverage.ts";
import type { Scorecard } from "../results/scorecard.ts";
import { assetKind } from "../run/run.ts";
import { openRoot, type Root } from "../storage/root.ts";

/**
 * Serializes the outcome's report in the stored verdict format. An outcome
 * without a report gives no bytes, which is still written as an empty file.
 */
export async function serializeVerdict(outcome: Outcome): Promise<Uint8Array> {
  const report = outcome.report;
  if (report === null) return new Uint8Array(0);
  const config = report.config;
  // After an aggregate error no lane verdict is trusted, so the card count
  // comes from the cards still on disk.
  const retainedCards =
    report.aggregateErr === null
      ? null
      : await cardCount(
          config.outputDir,
          subject(config).asset,
          providerNames(config.providers),
          assetKind,
        );
  const { head, tail } = verdictText(
    {
      config,
      lanes: report.lanes,
      aggregateErr: report.aggregateErr,
      failures: outcome.failures,
      warnings: report.warnings,
      classification: outcome.classification,
      retainedCards,
    },
    (failure) => (failure.err === null ? "" : message(failure.err)),
  );
  const coverage = await subScenarioCoverage(
    config.outputDir,
    providerNames(config.providers),
    report.cards ?? {},
  );
  return encodeByteString(head + coverage + tail);
}

/**
 * The coverage block of the verdict, or the empty string when no provider
 * has a cell. A results root that will not open, or a prompt that cannot be
 * read, leaves its scenarios without sub-scenario ids.
 */
async function subScenarioCoverage(
  resultsRoot: string,
  providers: readonly string[],
  cards: Record<string, Record<string, Scorecard>>,
): Promise<string> {
  let root: Root | null = null;
  try {
    root = await openRoot(resultsRoot);
  } catch {
    root = null;
  }
  try {
    return formatSubScenarioCoverage(
      await retainedSubScenarioCoverage({
        root,
        configurationRoot: ".",
        scenarios: defaultScenarios,
        providers,
        cards,
      }),
      providers,
    );
  } finally {
    try {
      await root?.close();
    } catch {
      // A root that was only read from has nothing worth reporting on close.
    }
  }
}
