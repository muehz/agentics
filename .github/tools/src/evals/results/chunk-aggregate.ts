import type { AssertionTier } from "../bank/structure.ts";
import { sortBytes, trimSpace } from "../encoding/text.ts";
import { OVERALL_PASSING_FLOOR, criterionPassingFloor } from "./bar.ts";
import {
  checkCardInventory,
  withInventoryText,
  withInventoryTiers,
} from "./inventory.ts";
import { evidenceText } from "./scorecard-parse.ts";
import {
  Criteria,
  rubricChunkName,
  type RubricCheck,
  type Scorecard,
  type ScorecardAssertion,
  type ScorecardBankFeedback,
  type ScorecardClaim,
} from "./scorecard.ts";
import { combinedUsage, observedUsage } from "./usage.ts";

/** One completed chunk scorecard and the sub-scenarios it evaluated. */
export interface ChunkScorecardInput {
  /** 1-based chunk index (`1..chunkCount`). */
  chunkIndex: number;
  /** Total number of chunks for this scenario. */
  chunkCount: number;
  /** Original 1-based `###` sub-scenario indices evaluated by this chunk. */
  subScenarioIndices: readonly number[];
  /** True when this chunk also owned the `s0` lead scenario slot. */
  includesLeadSlot?: boolean;
  /** Validated scorecard produced for this chunk. */
  card: Scorecard;
}

/** Inputs to aggregate chunk scorecards into one canonical scenario scorecard. */
export interface AggregateChunkScorecardsOptions {
  chunks: readonly ChunkScorecardInput[];
  /**
   * Full category assertion inventory from the original bank (in original
   * bank order). Pass `null` when the bank declares no `Assertions:` inventory;
   * pass an empty map when it declares an explicitly empty inventory.
   */
  fullInventory: ReadonlyMap<string, string> | null;
  /**
   * Engine-owned assertion tiers from the original bank when at least one
   * assertion declared an explicit tier tag, or `null` for untagged banks.
   */
  fullAssertionTiers?: ReadonlyMap<string, AssertionTier> | null;
}

const maxMergedEvidenceChars = 64 * 1024;
const maxMergedSummaryChars = 2048;

function formatChunkLabel(chunk: ChunkScorecardInput): string {
  const tag = rubricChunkName(chunk.chunkIndex, chunk.chunkCount);
  const ids: string[] = [];
  if (chunk.includesLeadSlot) ids.push("s0");
  for (const idx of chunk.subScenarioIndices) ids.push(`s${idx}`);
  if (ids.length === 0) return tag;
  if (ids.length === 1) return `${tag} ${ids[0]}`;
  return `${tag} ${ids[0]}-${ids.at(-1)}`;
}

function mergeRubricChecks(
  chunks: readonly ChunkScorecardInput[],
): RubricCheck | undefined {
  if (chunks.every(({ card }) => card.rubricCheck === undefined)) return;
  const summaries = chunks.map(({ card, chunkIndex, chunkCount }, index) => {
    if (chunkIndex !== index + 1 || chunkCount !== chunks.length)
      throw new Error("incomplete rubric_check chunk set");
    const check = card.rubricCheck;
    if (!check || !("records" in check))
      throw new Error("missing chunk rubric_check");
    if (check.version !== 1)
      throw new Error("unsupported rubric_check version");
    const { unit, reads, gaps, records } = check;
    if (unit !== rubricChunkName(chunkIndex, chunkCount))
      throw new Error("rubric_check unit mismatch");
    const supported = Criteria.filter((criterion) =>
      Object.hasOwn(records, criterion),
    );
    const missing = new Set(gaps.map((gap) => gap.criterion));
    if (Criteria.some((name) => supported.includes(name) === missing.has(name)))
      throw new Error("incomplete rubric_check dispositions");
    return { unit, reads, supported, gaps };
  });
  return { version: 1, chunk_count: chunks.length, chunks: summaries };
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const suffix = " ...[truncated]";
  return text.slice(0, Math.max(0, maxChars - suffix.length)) + suffix;
}

function chunkOverallScore(card: Scorecard): number {
  let sum = 0;
  for (const criterion of Criteria) sum += card.scores[criterion] ?? 0;
  return sum / Criteria.length;
}

function checkNoDuplicateAssertions(assertions: readonly ScorecardAssertion[]) {
  const counts = new Map<string, number>();
  for (const { id } of assertions) counts.set(id, (counts.get(id) ?? 0) + 1);
  const repeated = sortBytes(
    [...counts.keys()].filter((id) => counts.get(id)! > 1),
  ).map((id) => `${id} x${counts.get(id)}`);
  if (repeated.length > 0)
    throw new Error(
      `scorecard assertion ids contain duplicates: repeated [${repeated.join(", ")}]`,
    );
}

function mergeSummaryField(
  orderedChunks: readonly ChunkScorecardInput[],
  pick: (card: Scorecard) => string,
): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const chunk of orderedChunks) {
    const raw = trimSpace(pick(chunk.card));
    if (raw === "" || seen.has(raw)) continue;
    seen.add(raw);
    parts.push(`[${formatChunkLabel(chunk)}] ${raw}`);
  }
  if (parts.length === 0) return "No summary reported.";
  return truncateText(parts.join(" | "), maxMergedSummaryChars);
}

function mergeBankFeedback(
  chunks: readonly ChunkScorecardInput[],
): ScorecardBankFeedback | null {
  const couldPassWrongOutput: string[] = [];
  const uncoveredOutcomes: string[] = [];
  const unverifiableAssertions: string[] = [];

  const appendUnique = (
    dest: string[],
    seen: Set<string>,
    label: string,
    items: readonly string[],
  ) => {
    for (const item of items) {
      const cleaned = trimSpace(item);
      if (cleaned === "") continue;
      const key = `${label}:${cleaned}`;
      if (seen.has(key)) continue;
      seen.add(key);
      dest.push(`[${label}] ${cleaned}`);
    }
  };

  const seenCould = new Set<string>();
  const seenUncovered = new Set<string>();
  for (const chunk of chunks) {
    const fb = chunk.card.bankFeedback;
    if (fb === null) continue;
    const label = formatChunkLabel(chunk);
    appendUnique(
      couldPassWrongOutput,
      seenCould,
      label,
      fb.couldPassWrongOutput,
    );
    appendUnique(uncoveredOutcomes, seenUncovered, label, fb.uncoveredOutcomes);
    // Claims are individual observations. Preserve their order and exact
    // spelling after the runner-owned prefix, including repeated claims.
    for (const claim of fb.unverifiableAssertions)
      unverifiableAssertions.push(`[${label}] ${claim}`);
  }
  if (
    couldPassWrongOutput.length === 0 &&
    uncoveredOutcomes.length === 0 &&
    unverifiableAssertions.length === 0
  ) {
    return null;
  }
  return {
    couldPassWrongOutput,
    uncoveredOutcomes,
    unverifiableAssertions,
  };
}

/**
 * Aggregates per-chunk scorecards into one canonical `<scenario>/<provider>.scorecard.json`
 * scorecard:
 * - Merges assertions in exact original bank inventory order, enforcing exact
 *   1:1 parity against `fullInventory` (zero missing, zero duplicate, zero
 *   unexpected) when declared, or zero duplicate IDs when no inventory exists.
 * - Aggregates each rubric criterion as an assertion-weighted (or
 *   sub-scenario-weighted when no inventory) mean rounded to integer `0..5`.
 * - Merges `evidence`, `highestRisk`, `topFix`, `claims`, and `bankFeedback`
 *   with chunk provenance (`[chunk-01 s1-s4]`, etc.).
 * - Derives `recommendation` conservatively from aggregated scores, merged
 *   assertion outcomes, and chunk recommendations.
 * - Sums duration and complete usage measurements independently of score weights.
 */
export function aggregateChunkScorecards(
  options: AggregateChunkScorecardsOptions,
): Scorecard {
  const { fullInventory, fullAssertionTiers } = options;
  if (options.chunks.length === 0)
    throw new Error("cannot aggregate zero chunk scorecards");

  const chunks = [...options.chunks].sort(
    (a, b) => a.chunkIndex - b.chunkIndex,
  );
  const first = chunks[0]!.card;
  const rubricCheck = mergeRubricChecks(chunks);
  for (const chunk of chunks.slice(1)) {
    const c = chunk.card;
    if (
      c.provider !== first.provider ||
      c.deliveryVersion !== first.deliveryVersion ||
      c.requestedModel !== first.requestedModel ||
      c.grading?.grader.provider !== first.grading?.grader.provider ||
      c.grading?.grader.requested_model !==
        first.grading?.grader.requested_model ||
      c.grading?.grader.effort !== first.grading?.grader.effort ||
      c.grading?.subject.effort !== first.grading?.subject.effort ||
      (c.graderModel ?? "") !== (first.graderModel ?? "") ||
      c.asset !== first.asset ||
      c.scenario !== first.scenario ||
      c.configuration !== first.configuration
    ) {
      throw new Error(
        `chunk ${chunk.chunkIndex} scorecard identity does not match chunk ${chunks[0]!.chunkIndex}`,
      );
    }
  }

  // Merge and validate assertions.
  const rawAssertions: ScorecardAssertion[] = [];
  for (const chunk of chunks) {
    rawAssertions.push(...chunk.card.assertions);
  }
  let assertions: ScorecardAssertion[];
  if (fullInventory !== null) {
    checkCardInventory({ assertions: rawAssertions }, fullInventory);
    const byId = new Map<string, ScorecardAssertion>();
    for (const item of rawAssertions) byId.set(item.id, item);
    const ordered: ScorecardAssertion[] = [];
    for (const id of fullInventory.keys()) ordered.push(byId.get(id)!);
    assertions = withInventoryText(ordered, fullInventory);
    if (fullAssertionTiers !== undefined)
      assertions = withInventoryTiers(assertions, fullAssertionTiers);
  } else {
    checkNoDuplicateAssertions(rawAssertions);
    assertions =
      fullAssertionTiers !== undefined
        ? withInventoryTiers(rawAssertions, fullAssertionTiers)
        : rawAssertions;
  }

  // Compute chunk weights: assertion-weighted when inventory exists, else sub-scenario-weighted.
  const useAssertionWeights =
    fullInventory !== null
      ? fullInventory.size > 0
      : rawAssertions.length > 0 &&
        chunks.every((c) => c.card.assertions.length > 0);
  const weights = chunks.map((chunk) => {
    if (useAssertionWeights && chunk.card.assertions.length > 0) {
      return chunk.card.assertions.length;
    }
    const subWeight =
      chunk.subScenarioIndices.length + (chunk.includesLeadSlot ? 1 : 0);
    return subWeight > 0 ? subWeight : 1;
  });
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);

  const scores: Record<string, number> = {};
  let criterionSum = 0;
  let criterionBelowFloor = false;
  for (const criterion of Criteria) {
    let weighted = 0;
    for (let i = 0; i < chunks.length; i++) {
      weighted += (chunks[i]!.card.scores[criterion] ?? 0) * weights[i]!;
    }
    const rounded = Math.min(
      5,
      Math.max(0, Math.round(weighted / totalWeight)),
    );
    scores[criterion] = rounded;
    criterionSum += rounded;
    if (rounded < criterionPassingFloor(criterion)) criterionBelowFloor = true;
  }
  const overallMean = criterionSum / Criteria.length;

  // Conservative recommendation: worst of aggregated score bar, assertion failures, and chunk recommendations.
  let recommendation: string;
  if (
    criterionBelowFloor ||
    overallMean < OVERALL_PASSING_FLOOR ||
    chunks.some((c) => c.card.recommendation === "revise-now")
  ) {
    recommendation = "revise-now";
  } else if (
    chunks.some((c) => c.card.recommendation === "retest-as-is") ||
    assertions.some((a) => !a.passed)
  ) {
    recommendation = "retest-as-is";
  } else {
    recommendation = "stop";
  }

  // Merge narrative evidence in chunk order with provenance labels.
  const evidenceParts = chunks.map((chunk) => {
    const label = formatChunkLabel(chunk);
    const body = trimSpace(evidenceText(chunk.card.evidence));
    return `[${label}] ${body}`;
  });
  const evidence = JSON.stringify(
    truncateText(evidenceParts.join("\n\n"), maxMergedEvidenceChars),
  );

  // Order highest_risk and top_fix with lowest-scoring chunks first so key risks surface first.
  const worstFirst = [...chunks].sort((a, b) => {
    const diff = chunkOverallScore(a.card) - chunkOverallScore(b.card);
    return diff !== 0 ? diff : a.chunkIndex - b.chunkIndex;
  });
  const highestRisk = mergeSummaryField(worstFirst, (c) => c.highestRisk);
  const topFix = mergeSummaryField(worstFirst, (c) => c.topFix);

  // Merge claims with chunk provenance.
  const claims: ScorecardClaim[] = [];
  for (const chunk of chunks) {
    const label = formatChunkLabel(chunk);
    for (const claim of chunk.card.claims) {
      claims.push({
        text: `[${label}] ${claim.text}`,
        verified: claim.verified,
        evidence: claim.evidence,
      });
    }
  }

  const bankFeedback = mergeBankFeedback(chunks);

  // Only historical cards may contribute partial token sums.
  const legacyOnly = chunks.every((c) => c.card.observedUsage === undefined);
  const usage =
    !legacyOnly &&
    chunks.every(
      (c, i) => c.chunkIndex === i + 1 && c.chunkCount === chunks.length,
    )
      ? observedUsage(
          chunks.map((c) => c.card.observedUsage?.subject),
          chunks.map((c) => c.card.observedUsage?.grader),
        )
      : undefined;
  let hasDuration = false;
  let durationSum = 0n;
  let tokens = combinedUsage(usage)?.tokens ?? null;
  for (const chunk of chunks) {
    if (chunk.card.durationMs !== null) {
      hasDuration = true;
      durationSum += chunk.card.durationMs;
    }
    if (legacyOnly && chunk.card.tokens !== null)
      tokens = (tokens ?? 0n) + chunk.card.tokens;
  }

  const reportedModel =
    chunks.find((c) => trimSpace(c.card.reportedModel) !== "")?.card
      .reportedModel ?? first.reportedModel;

  return {
    artifacts: [],
    observation: null,
    assertions,
    claims,
    bankFeedback,
    ...(rubricCheck && { rubricCheck }),
    ...(first.deliveryVersion && { deliveryVersion: first.deliveryVersion }),
    ...(first.grading !== undefined && { grading: first.grading }),
    durationMs: hasDuration ? durationSum : null,
    tokens,
    ...(usage && { observedUsage: usage }),
    configuration: first.configuration,
    provider: first.provider,
    requestedModel: first.requestedModel,
    ...(first.graderModel !== undefined &&
      first.graderModel !== "" && { graderModel: first.graderModel }),
    reportedModel,
    asset: first.asset,
    scenario: first.scenario,
    scores,
    evidence,
    highestRisk,
    topFix,
    recommendation,
  };
}
