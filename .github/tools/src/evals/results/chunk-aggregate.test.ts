import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { subjectInputPacketPath } from "../bank/subject-input.ts";
import { retainedRunReader } from "../cli/retained-reader.ts";
import { decideRunFrom } from "../cli/verbs/decide.ts";
import { fixtureCriteria } from "../compare/provider/responders.ts";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { marshal } from "../encoding/json-write.ts";
import { digest } from "../evidence/validate.ts";
import { auditCampaign } from "../report/coverage-index.ts";
import {
  asset,
  cardBody,
  fake,
  kindOf,
  lane,
  largeBank,
  largePrompt,
  live,
  managed,
  plainPrompt,
  readerPrompt,
  realPublisher,
  runFixture,
  served,
  sourcePacket,
  startRecord,
  tempDir,
} from "../run/run-harness.ts";
import { within } from "../run/run.ts";
import { loadAggregateLeaf } from "../runs/aggregate.ts";
import { assessCycleRun, evalRunFrom } from "../runs/assessment-run.ts";
import { loadAggregateRun } from "../runs/configuration-reader.ts";
import { encodeConfigurationManifest } from "../runs/manifest.ts";
import { captureDeliveryOrigin } from "../runs/receipts.ts";
import type { CycleRecord } from "../runs/schema.ts";
import { openRoot } from "../storage/root.ts";
import { formatAssertionStat, laneWire } from "./aggregate.ts";
import {
  aggregateChunkScorecards,
  type ChunkScorecardInput,
} from "./chunk-aggregate.ts";
import { decideVerdict } from "./decide.ts";
import { AssetKind, MaxNormalizedScorecardBytes } from "./kind.ts";
import { parseStoredScorecard } from "./scorecard-parse.ts";
import {
  Criteria,
  rubricUnits,
  fitObservedUsage,
  marshalNormalizedScorecard,
  type Scorecard,
} from "./scorecard.ts";
import { combinedUsage } from "./usage.ts";

function makeCard(overrides: Partial<Scorecard> = {}): Scorecard {
  return {
    artifacts: [],
    observation: null,
    assertions: [],
    claims: [],
    bankFeedback: null,
    grading: {
      method: "separate-provider-v1",
      subject: {
        provider: "codex",
        requested_model: "gpt-6-luna",
        resolved_model: "gpt-6-luna",
      },
      grader: {
        provider: "codex",
        requested_model: "gpt-6-luna",
        resolved_model: "gpt-6-luna",
      },
    },
    durationMs: 1000n,
    tokens: null,
    configuration: "with_skill",
    provider: "codex",
    requestedModel: "gpt-6-luna",
    reportedModel: "gpt-6-luna",
    asset: "skills/scaffold/SKILL.md",
    scenario: "happy",
    scores: {
      routing_accuracy: 5,
      workflow_completeness: 5,
      reference_utilization: 5,
      output_quality: 5,
      boundary_discipline: 5,
      pressure_resilience: 5,
    },
    evidence: JSON.stringify("Chunk evidence."),
    highestRisk: "Minor style issue.",
    topFix: "Tighten formatting.",
    recommendation: "stop",
    ...overrides,
  };
}

/**
 * Forty one-case chunks, last chunk first. Case `n` declares one to three
 * assertions, so a chunk's weight differs from its share of the chunks, and a
 * grader reports them in reverse.
 */
function fortyChunks() {
  const chunkCount = 40;
  const fullInventory = new Map<string, string>();
  const chunks: ChunkScorecardInput[] = [];
  for (let n = 1; n <= chunkCount; n++) {
    const weight = (n % 3) + 1;
    const ids = Array.from({ length: weight }, (_, i) => `H-${n}.${i + 1}`);
    for (const id of ids) fullInventory.set(id, `Requirement ${id}`);
    chunks.unshift({
      chunkIndex: n,
      chunkCount,
      subScenarioIndices: [n],
      card: makeCard({
        scores: {
          routing_accuracy: 5,
          workflow_completeness: [1, 3, 5][weight - 1]!,
          reference_utilization: weight === 1 ? 5 : 3,
          output_quality: 4,
          boundary_discipline: 5,
          pressure_resilience: 4,
        },
        assertions: ids
          .map((id) => ({
            id,
            text: "grader wording",
            passed: true,
            evidence: JSON.stringify(`${id}: ${"quoted reply ".repeat(450)}`),
          }))
          .reverse(),
        evidence: JSON.stringify(`Case ${n}: ${"observed step ".repeat(1200)}`),
        observedUsage: {
          subject: {
            input_tokens: BigInt(100 * n),
            output_tokens: BigInt(10 * n),
            tokens: BigInt(110 * n),
            turns: 1n,
          },
          grader: {
            input_tokens: 1000n,
            output_tokens: BigInt(n),
            tokens: BigInt(1000 + n),
            // Case 7's grader needed a retry.
            turns: n === 7 ? 2n : 1n,
          },
        },
        tokens: BigInt(1000 + 111 * n),
      }),
    });
  }
  return { chunks, fullInventory };
}

function assessedChunk(chunkIndex: number): ChunkScorecardInput {
  const gap = chunkIndex === 2;
  const records = Object.fromEntries(
    Criteria.slice(gap ? 1 : 0).map((criterion) => [
      criterion,
      {
        basis: "rubric" as const,
        reason: "private explanation",
        observation: {
          case: `s${chunkIndex}`,
          turn: 1,
          source: "_eval/subject-response.txt",
          quote: "private observation",
        },
        rules: [
          {
            kind: "rubric" as const,
            source: "_eval/rubric.md",
            quote: "private rule",
          },
        ],
      },
    ]),
  );
  return {
    chunkIndex,
    chunkCount: 2,
    subScenarioIndices: [chunkIndex],
    card: makeCard({
      evidence: JSON.stringify(gap ? "later narrative" : "x".repeat(65536)),
      rubricCheck: {
        version: 1,
        unit: `chunk-0${chunkIndex}`,
        reads: "observed",
        records,
        gaps: gap
          ? [{ criterion: "routing_accuracy", code: "observation_quote" }]
          : [],
      },
    }),
  };
}

describe("aggregateChunkScorecards", () => {
  test("rubric summaries retain a late gap after narrative truncation in either chunk order", () => {
    const first = assessedChunk(1);
    const second = assessedChunk(2);
    const merge = (chunks: ChunkScorecardInput[]) =>
      aggregateChunkScorecards({ chunks, fullInventory: null });
    const merged = merge([second, first]);
    assert.match(merged.evidence, /\[truncated\]/);
    assert.doesNotMatch(merged.evidence, /later narrative/);
    assert.deepEqual(merged.rubricCheck, {
      version: 1,
      chunk_count: 2,
      chunks: [
        { unit: "chunk-01", reads: "observed", supported: Criteria, gaps: [] },
        {
          unit: "chunk-02",
          reads: "observed",
          supported: Criteria.slice(1),
          gaps: [{ criterion: "routing_accuracy", code: "observation_quote" }],
        },
      ],
    });
    const bytes = marshalNormalizedScorecard(merged);
    assert.deepEqual(
      rubricUnits(merged.rubricCheck!).flatMap((unit) => unit.gaps),
      rubricUnits(second.card.rubricCheck!)[0]!.gaps,
    );
    assert.deepEqual(bytes, marshalNormalizedScorecard(merge([first, second])));
    assert.doesNotMatch(bytes.toString(), /private/);
    for (const card of [first.card, second.card, merged]) {
      const retained = marshalNormalizedScorecard(card);
      const parsed = parseStoredScorecard(
        retained,
        card.provider,
        card.scenario,
        card.asset,
        AssetKind.Skill,
      );
      assert.deepEqual(parsed.rubricCheck, card.rubricCheck);
      assert.deepEqual(marshalNormalizedScorecard(parsed), retained);
    }
  });

  test("rubric merges reject mixed, incomplete and misidentified chunk sets", () => {
    const first = assessedChunk(1);
    const second = assessedChunk(2);
    const merge = (...chunks: ChunkScorecardInput[]) =>
      aggregateChunkScorecards({ chunks, fullInventory: null });
    const legacy = { ...first, card: makeCard() };
    assert.throws(() => merge(legacy, second), /missing chunk rubric_check/);
    assert.throws(() => merge(first), /incomplete rubric_check chunk set/);
    assert.throws(
      () => merge(first, first),
      /incomplete rubric_check chunk set/,
    );
    assert.throws(
      () => merge(first, { ...second, chunkCount: 3 }),
      /incomplete rubric_check chunk set/,
    );
    assert.throws(
      () => merge(first, { ...second, card: first.card }),
      /rubric_check unit mismatch/,
    );
    const merged = merge(first, second);
    assert.throws(
      () => merge(first, { ...second, card: merged }),
      /missing chunk rubric_check/,
    );
    const incompatible = assessedChunk(2);
    Object.assign(incompatible.card.rubricCheck!, { version: 2 });
    assert.throws(
      () => merge(first, incompatible),
      /unsupported rubric_check version/,
    );
    const partial = assessedChunk(2);
    Object.assign(partial.card.rubricCheck!, { gaps: [] });
    assert.throws(
      () => merge(first, partial),
      /incomplete rubric_check dispositions/,
    );
  });

  test("observed usage requires every expected chunk for each role and metric", () => {
    const first = makeCard({
      observedUsage: {
        subject: { input_tokens: 9n, output_tokens: 0n, tokens: 9n, turns: 2n },
        grader: { input_tokens: 4n, output_tokens: 1n, tokens: 5n, turns: 2n },
      },
      tokens: 14n,
    });
    const merge = (second: Scorecard, count = 2) =>
      aggregateChunkScorecards({
        chunks: [
          {
            chunkIndex: 2,
            chunkCount: count,
            subScenarioIndices: [3],
            card: second,
          },
          {
            chunkIndex: 1,
            chunkCount: count,
            subScenarioIndices: [1, 2],
            card: first,
          },
        ],
        fullInventory: null,
      });
    const partial = merge(
      makeCard({
        observedUsage: {
          subject: {
            input_tokens: 1n,
            output_tokens: 0n,
            tokens: 1n,
            turns: 2n,
          },
          grader: { output_tokens: 2n, tokens: 6n, turns: 1n },
        },
        tokens: 7n,
      }),
    );
    assert.deepEqual(partial.observedUsage, {
      subject: { input_tokens: 10n, output_tokens: 0n, tokens: 10n, turns: 4n },
      grader: { output_tokens: 3n, tokens: 11n, turns: 3n },
    });
    assert.deepEqual(combinedUsage(partial.observedUsage), {
      output_tokens: 3n,
      tokens: 21n,
      turns: 7n,
    });
    assert.equal(partial.tokens, 21n);
    const absentRole = merge(
      makeCard({ observedUsage: { subject: { turns: 1n } } }),
    );
    assert.deepEqual(absentRole.observedUsage, { subject: { turns: 3n } });
    assert.equal(absentRole.tokens, null);
    const overflow = merge(
      makeCard({
        observedUsage: { grader: { tokens: (1n << 63n) - 1n, turns: 1n } },
      }),
    );
    assert.deepEqual(overflow.observedUsage, { grader: { turns: 3n } });
    for (const incomplete of [
      merge(makeCard()),
      merge(makeCard({ tokens: 15n })),
      merge(first, 3),
    ]) {
      assert.equal(incomplete.observedUsage, undefined);
      assert.equal(incomplete.tokens, null);
      assert.equal(incomplete.durationMs, 2000n);
    }
  });

  test("observed usage leaves legacy-only partial token sums unchanged", () => {
    const merged = aggregateChunkScorecards({
      fullInventory: null,
      chunks: [
        {
          chunkIndex: 1,
          chunkCount: 2,
          subScenarioIndices: [1],
          card: makeCard({ tokens: 5n }),
        },
        {
          chunkIndex: 2,
          chunkCount: 2,
          subScenarioIndices: [2],
          card: makeCard(),
        },
      ],
    });
    assert.equal(merged.tokens, 5n);
    assert.equal(merged.observedUsage, undefined);
  });

  test("merges assertions in exact original bank order, weights scores by assertion count, sums costs, and round-trips", () => {
    const fullInventory = new Map<string, string>([
      ["H-1", "First assertion"],
      ["H-2", "Second assertion"],
      ["H-3", "Third assertion"],
      ["H-4", "Fourth assertion"],
      ["H-5", "Fifth assertion"],
    ]);

    // Pass chunks out of order (chunk 2 before chunk 1) and assertions out of order inside chunk 1.
    const chunk2: ChunkScorecardInput = {
      chunkIndex: 2,
      chunkCount: 2,
      subScenarioIndices: [5],
      card: makeCard({
        durationMs: 2500n,
        tokens: 400n,
        scores: {
          routing_accuracy: 5,
          workflow_completeness: 2,
          reference_utilization: 4,
          output_quality: 2,
          boundary_discipline: 5,
          pressure_resilience: 4,
        },
        assertions: [
          {
            id: "H-5",
            text: "stale text",
            passed: false,
            evidence: JSON.stringify("missing artifact"),
          },
        ],
        claims: [
          {
            text: "Claim 2",
            verified: false,
            evidence: JSON.stringify("unsupported"),
          },
        ],
        bankFeedback: {
          couldPassWrongOutput: ["Loose wording on H-5"],
          uncoveredOutcomes: [],
          unverifiableAssertions: [],
        },
        evidence: JSON.stringify("Chunk 2 missed H-5."),
        highestRisk: "Dropped verbatim file in s5.",
        topFix: "Require full file output in s5.",
        recommendation: "revise-now",
      }),
    };
    const chunk1: ChunkScorecardInput = {
      chunkIndex: 1,
      chunkCount: 2,
      subScenarioIndices: [1, 2, 3, 4],
      card: makeCard({
        durationMs: 1500n,
        tokens: 600n,
        scores: {
          routing_accuracy: 5,
          workflow_completeness: 5,
          reference_utilization: 5,
          output_quality: 5,
          boundary_discipline: 5,
          pressure_resilience: 5,
        },
        assertions: [
          {
            id: "H-4",
            text: "x",
            passed: true,
            evidence: JSON.stringify("ok4"),
          },
          {
            id: "H-1",
            text: "x",
            passed: true,
            evidence: JSON.stringify("ok1"),
          },
          {
            id: "H-3",
            text: "x",
            passed: true,
            evidence: JSON.stringify("ok3"),
          },
          {
            id: "H-2",
            text: "x",
            passed: true,
            evidence: JSON.stringify("ok2"),
          },
        ],
        claims: [
          {
            text: "Claim 1",
            verified: true,
            evidence: JSON.stringify("verified"),
          },
        ],
        bankFeedback: {
          couldPassWrongOutput: [],
          uncoveredOutcomes: ["Missing rollback check"],
          unverifiableAssertions: [],
        },
        evidence: JSON.stringify("Chunk 1 passed all 4 assertions."),
        highestRisk: "Minor wording drift.",
        topFix: "Add example.",
        recommendation: "stop",
      }),
    };

    const merged = aggregateChunkScorecards({
      chunks: [chunk2, chunk1],
      fullInventory,
    });

    // Assertions preserve exact original bank order and verbatim bank text.
    assert.deepEqual(
      merged.assertions.map((a) => [a.id, a.text, a.passed]),
      [
        ["H-1", "First assertion", true],
        ["H-2", "Second assertion", true],
        ["H-3", "Third assertion", true],
        ["H-4", "Fourth assertion", true],
        ["H-5", "Fifth assertion", false],
      ],
    );

    // Assertion-weighted mean: weight 4 for chunk1, weight 1 for chunk2:
    // workflow_completeness = (5*4 + 2*1) / 5 = 22/5 = 4.4 -> 4
    // reference_utilization = (5*4 + 4*1) / 5 = 24/5 = 4.8 -> 5
    // output_quality = (5*4 + 2*1) / 5 = 4.4 -> 4
    assert.deepEqual(merged.scores, {
      routing_accuracy: 5,
      workflow_completeness: 4,
      reference_utilization: 5,
      output_quality: 4,
      boundary_discipline: 5,
      pressure_resilience: 5,
    });
    // Conservative recommendation: chunk 2 recommended revise-now.
    assert.equal(merged.recommendation, "revise-now");
    assert.equal(merged.durationMs, 4000n);
    assert.equal(merged.tokens, 1000n);

    // Chunk provenance preserved in evidence, highestRisk (worst chunk first), topFix, claims, bankFeedback.
    const parsedEvidence = JSON.parse(merged.evidence) as string;
    assert.match(parsedEvidence, /\[chunk-01 s1-s4\] Chunk 1 passed all 4/);
    assert.match(parsedEvidence, /\[chunk-02 s5\] Chunk 2 missed H-5/);
    assert.ok(
      merged.highestRisk.startsWith(
        "[chunk-02 s5] Dropped verbatim file in s5.",
      ),
      merged.highestRisk,
    );
    assert.ok(
      merged.topFix.startsWith("[chunk-02 s5] Require full file output in s5."),
      merged.topFix,
    );
    assert.deepEqual(
      merged.claims.map((c) => c.text),
      ["[chunk-01 s1-s4] Claim 1", "[chunk-02 s5] Claim 2"],
    );
    assert.deepEqual(merged.bankFeedback, {
      couldPassWrongOutput: ["[chunk-02 s5] Loose wording on H-5"],
      uncoveredOutcomes: ["[chunk-01 s1-s4] Missing rollback check"],
      unverifiableAssertions: [],
    });

    // Serialized card must pass strict stored-scorecard validation.
    const serialized = marshalNormalizedScorecard(merged);
    const roundTripped = parseStoredScorecard(
      serialized,
      "codex",
      "happy",
      "skills/scaffold/SKILL.md",
      AssetKind.Skill,
    );
    assert.deepEqual(roundTripped.scores, merged.scores);
    assert.equal(roundTripped.assertions.length, 5);
  });

  test("weights by sub-scenario count when no inventory is declared and derives stop/retest-as-is conservatively", () => {
    const chunk1: ChunkScorecardInput = {
      chunkIndex: 1,
      chunkCount: 2,
      subScenarioIndices: [1, 2, 3, 4],
      card: makeCard({
        assertions: [
          {
            id: "s1-ok",
            text: "s1",
            passed: true,
            evidence: JSON.stringify("ok"),
          },
        ],
        scores: {
          routing_accuracy: 5,
          workflow_completeness: 5,
          reference_utilization: 5,
          output_quality: 5,
          boundary_discipline: 5,
          pressure_resilience: 5,
        },
        recommendation: "stop",
      }),
    };
    const chunk2: ChunkScorecardInput = {
      chunkIndex: 2,
      chunkCount: 2,
      subScenarioIndices: [5, 6],
      card: makeCard({
        assertions: [
          {
            id: "s5-ok",
            text: "s5",
            passed: true,
            evidence: JSON.stringify("ok"),
          },
        ],
        scores: {
          routing_accuracy: 4,
          workflow_completeness: 4,
          reference_utilization: 4,
          output_quality: 4,
          boundary_discipline: 4,
          pressure_resilience: 4,
        },
        recommendation: "stop",
      }),
    };
    const allStop = aggregateChunkScorecards({
      chunks: [chunk1, chunk2],
      fullInventory: null,
    });
    assert.equal(allStop.recommendation, "stop");
    assert.equal(allStop.tokens, null);
    assert.deepEqual(
      allStop.assertions.map((a) => a.id),
      ["s1-ok", "s5-ok"],
    );

    // One chunk recommending retest-as-is pulls the aggregated recommendation to retest-as-is.
    const retest = aggregateChunkScorecards({
      chunks: [
        chunk1,
        {
          ...chunk2,
          card: makeCard({
            ...chunk2.card,
            recommendation: "retest-as-is",
          }),
        },
      ],
      fullInventory: null,
    });
    assert.equal(retest.recommendation, "retest-as-is");

    // Empty inventory uses sub-scenario weighting: (5*4 + 2*2) / 6 = 4.0 -> 4;
    // (1*4 + 5*2) / 6 = 14/6 = 2.33 -> 2 -> triggers revise-now because criterion < 3.
    const subWeighted = aggregateChunkScorecards({
      chunks: [
        {
          chunkIndex: 1,
          chunkCount: 2,
          subScenarioIndices: [1, 2, 3, 4],
          card: makeCard({
            assertions: [],
            scores: {
              routing_accuracy: 1,
              workflow_completeness: 5,
              reference_utilization: 5,
              output_quality: 5,
              boundary_discipline: 5,
              pressure_resilience: 5,
            },
            recommendation: "stop",
          }),
        },
        {
          chunkIndex: 2,
          chunkCount: 2,
          subScenarioIndices: [5, 6],
          card: makeCard({
            assertions: [],
            scores: {
              routing_accuracy: 5,
              workflow_completeness: 2,
              reference_utilization: 5,
              output_quality: 5,
              boundary_discipline: 5,
              pressure_resilience: 5,
            },
            recommendation: "stop",
          }),
        },
      ],
      fullInventory: new Map(),
    });
    assert.equal(subWeighted.scores.routing_accuracy, 2);
    assert.equal(subWeighted.scores.workflow_completeness, 4);
    assert.equal(subWeighted.recommendation, "revise-now");
  });

  test("negative: rejects empty chunks, mismatched chunk identities, inventory mismatches, and duplicate IDs without inventory", () => {
    assert.throws(
      () =>
        aggregateChunkScorecards({
          chunks: [],
          fullInventory: null,
        }),
      /zero chunk scorecards/,
    );

    const base: ChunkScorecardInput = {
      chunkIndex: 1,
      chunkCount: 2,
      subScenarioIndices: [1, 2],
      card: makeCard({
        assertions: [
          {
            id: "A-1",
            text: "One",
            passed: true,
            evidence: JSON.stringify("ok"),
          },
        ],
      }),
    };
    const wrongScenario: ChunkScorecardInput = {
      chunkIndex: 2,
      chunkCount: 2,
      subScenarioIndices: [3, 4],
      card: makeCard({ scenario: "edge" }),
    };
    assert.throws(
      () =>
        aggregateChunkScorecards({
          chunks: [base, wrongScenario],
          fullInventory: null,
        }),
      /identity does not match/,
    );

    // Inventory mismatch: missing A-2, unexpected A-9, repeated A-1.
    const dupChunk: ChunkScorecardInput = {
      chunkIndex: 2,
      chunkCount: 2,
      subScenarioIndices: [3, 4],
      card: makeCard({
        assertions: [
          {
            id: "A-1",
            text: "One",
            passed: true,
            evidence: JSON.stringify("dup"),
          },
          {
            id: "A-9",
            text: "Nine",
            passed: true,
            evidence: JSON.stringify("extra"),
          },
        ],
      }),
    };
    assert.throws(
      () =>
        aggregateChunkScorecards({
          chunks: [base, dupChunk],
          fullInventory: new Map([
            ["A-1", "One"],
            ["A-2", "Two"],
          ]),
        }),
      /missing \[A-2\], unexpected \[A-9\], repeated \[A-1 x2\]/,
    );

    // Duplicate assertion IDs across chunks fail even when fullInventory is null.
    assert.throws(
      () =>
        aggregateChunkScorecards({
          chunks: [base, dupChunk],
          fullInventory: null,
        }),
      /repeated \[A-1 x2\]/,
    );
  });

  test("forty one-case chunks keep every assertion in bank order, weight scores by assertion, sum usage, and fit one scorecard", () => {
    const { chunks, fullInventory } = fortyChunks();
    const merged = aggregateChunkScorecards({ chunks, fullInventory });

    assert.equal(fullInventory.size, 80);
    assert.deepEqual(
      merged.assertions.map((a) => [a.id, a.text]),
      [...fullInventory],
    );
    for (const { id, evidence } of merged.assertions)
      assert.ok(evidence.startsWith(`"${id}: `), id);

    // 13, 14 and 13 chunks have weights 1, 2 and 3. An unweighted mean gives
    // 3 and 4 for the first two criteria instead:
    // workflow_completeness = (13*1*1 + 14*2*3 + 13*3*5) / 80 = 292/80 -> 4
    // reference_utilization = (13*1*5 + 14*2*3 + 13*3*3) / 80 = 266/80 -> 3
    assert.deepEqual(merged.scores, {
      routing_accuracy: 5,
      workflow_completeness: 4,
      reference_utilization: 3,
      output_quality: 4,
      boundary_discipline: 5,
      pressure_resilience: 4,
    });

    assert.deepEqual(merged.observedUsage, {
      subject: {
        input_tokens: 82_000n,
        output_tokens: 8_200n,
        tokens: 90_200n,
        turns: 40n,
      },
      grader: {
        input_tokens: 40_000n,
        output_tokens: 820n,
        tokens: 40_820n,
        turns: 41n,
      },
    });
    assert.equal(merged.tokens, 131_020n);
    assert.equal(merged.durationMs, 40_000n);

    // The chunk cards together are over the limit, so the merged card fits only
    // because its narrative is bounded. Its assertions and usage are complete.
    const chunkBytes = chunks.reduce(
      (sum, { card }) => sum + marshalNormalizedScorecard(card).length,
      0,
    );
    assert.ok(chunkBytes > MaxNormalizedScorecardBytes, String(chunkBytes));
    assert.equal(fitObservedUsage(merged), merged);
    const serialized = marshalNormalizedScorecard(merged);
    assert.ok(serialized.length <= MaxNormalizedScorecardBytes);
    const stored = parseStoredScorecard(
      serialized,
      "codex",
      "happy",
      "skills/scaffold/SKILL.md",
      AssetKind.Skill,
    );
    assert.deepEqual(stored.assertions, merged.assertions);
    assert.deepEqual(stored.scores, merged.scores);
    assert.deepEqual(stored.observedUsage, merged.observedUsage);
  });

  test("negative: one missing or duplicate assertion among forty chunks is refused", () => {
    // The chunks are last first, so case n is at index 40 - n.
    const assertionsOf = (chunks: ChunkScorecardInput[], n: number) =>
      chunks[40 - n]!.card.assertions;
    for (const [problem, damage, expected] of [
      [
        "missing",
        (chunks) => assertionsOf(chunks, 23).pop(),
        /missing \[H-23\.1\], unexpected \[\]$/,
      ],
      [
        "duplicate",
        (chunks) => assertionsOf(chunks, 40).push(assertionsOf(chunks, 6)[0]!),
        /missing \[\], unexpected \[\], repeated \[H-6\.1 x2\]$/,
      ],
      [
        "duplicate in place of the chunk's own",
        (chunks) =>
          assertionsOf(chunks, 39).splice(0, 1, assertionsOf(chunks, 6)[0]!),
        /missing \[H-39\.1\], unexpected \[\], repeated \[H-6\.1 x2\]$/,
      ],
    ] satisfies [
      string,
      (chunks: ChunkScorecardInput[]) => unknown,
      RegExp,
    ][]) {
      const { chunks, fullInventory } = fortyChunks();
      damage(chunks);
      assert.throws(
        () => aggregateChunkScorecards({ chunks, fullInventory }),
        expected,
        problem,
      );
    }
  });

  test("preserves distinct graderModel across chunks and refuses mismatched chunk grader models", () => {
    const c1: ChunkScorecardInput = {
      chunkIndex: 1,
      chunkCount: 2,
      subScenarioIndices: [1, 2],
      card: makeCard({
        graderModel: "gpt-6.1-terra",
        grading: {
          method: "separate-provider-v1",
          subject: { provider: "codex", requested_model: "gpt-6-luna" },
          grader: { provider: "codex", requested_model: "gpt-6.1-terra" },
        },
        assertions: [
          {
            id: "A-1",
            text: "One",
            passed: true,
            evidence: JSON.stringify("ok"),
          },
        ],
      }),
    };
    const c2: ChunkScorecardInput = {
      chunkIndex: 2,
      chunkCount: 2,
      subScenarioIndices: [3, 4],
      card: makeCard({
        graderModel: "gpt-6.1-terra",
        grading: {
          method: "separate-provider-v1",
          subject: { provider: "codex", requested_model: "gpt-6-luna" },
          grader: { provider: "codex", requested_model: "gpt-6.1-terra" },
        },
        assertions: [
          {
            id: "A-2",
            text: "Two",
            passed: true,
            evidence: JSON.stringify("ok"),
          },
        ],
      }),
    };
    const merged = aggregateChunkScorecards({
      chunks: [c1, c2],
      fullInventory: null,
    });
    assert.equal(merged.requestedModel, "gpt-6-luna");
    assert.equal(merged.graderModel, "gpt-6.1-terra");
    assert.equal(merged.grading?.grader.requested_model, "gpt-6.1-terra");

    const serialized = marshalNormalizedScorecard(merged);
    const parsed = parseStoredScorecard(
      serialized,
      "codex",
      "happy",
      "skills/scaffold/SKILL.md",
      AssetKind.Skill,
    );
    assert.equal(parsed.graderModel, "gpt-6.1-terra");

    const otherCLI = structuredClone(c2);
    otherCLI.card.grading!.grader.provider = "agy";
    assert.throws(
      () =>
        aggregateChunkScorecards({
          chunks: [c1, otherCLI],
          fullInventory: null,
        }),
      /identity does not match/,
    );
    const mismatched: ChunkScorecardInput = {
      ...c2,
      card: makeCard({
        graderModel: "other-grader",
        grading: {
          method: "separate-provider-v1",
          subject: { provider: "codex", requested_model: "gpt-6-luna" },
          grader: { provider: "codex", requested_model: "other-grader" },
        },
        assertions: c2.card.assertions,
      }),
    };
    assert.throws(
      () =>
        aggregateChunkScorecards({
          chunks: [c1, mismatched],
          fullInventory: null,
        }),
      /identity does not match/,
    );
  });

  test("preserves and stamps fullAssertionTiers across chunks in bank order", () => {
    const c1: ChunkScorecardInput = {
      chunkIndex: 1,
      chunkCount: 2,
      subScenarioIndices: [1, 2],
      card: makeCard({
        assertions: [
          {
            id: "A-1",
            tier: "must",
            text: "Critical check",
            passed: true,
            evidence: JSON.stringify("ok"),
          },
          {
            id: "A-2",
            tier: "should",
            text: "Minor formatting check",
            passed: false,
            evidence: JSON.stringify("missing colon"),
          },
        ],
      }),
    };
    const c2: ChunkScorecardInput = {
      chunkIndex: 2,
      chunkCount: 2,
      subScenarioIndices: [3],
      card: makeCard({
        assertions: [
          {
            id: "A-3",
            text: "Defaulted check",
            passed: true,
            evidence: JSON.stringify("ok"),
          },
        ],
      }),
    };
    const merged = aggregateChunkScorecards({
      chunks: [c2, c1],
      fullInventory: new Map([
        ["A-1", "Critical check"],
        ["A-2", "Minor formatting check"],
        ["A-3", "Defaulted check"],
      ]),
      fullAssertionTiers: new Map([
        ["A-1", "must"],
        ["A-2", "should"],
        ["A-3", "must"],
      ]),
    });
    assert.deepEqual(
      merged.assertions.map((a) => [a.id, a.tier, a.passed]),
      [
        ["A-1", "must", true],
        ["A-2", "should", false],
        ["A-3", "must", true],
      ],
    );
  });
});

const disclosureReason = "Delivered quote discloses the bank answer key";
const keys = {
  "S1-A": "Verifies sub-scenario 1.",
  "S1-B": "Reports the result.",
  "S2-A": "Verifies sub-scenario 2.",
};
type GradeID = keyof typeof keys;
const item = (id: GradeID) => "- **" + id + ":** " + keys[id];
const disclosure = (id: GradeID, quote = item(id)) =>
  JSON.stringify({
    id,
    turn: 1,
    kind: "disclosure",
    reason: "Key visible",
    quote,
  });
const padded = "  " + disclosure("S1-A") + "\t ";
const advisory = ["Please check the bank", disclosure("S1-A", "Not served")];
const mixed = [[disclosure("S1-A")], []];
const clean = [advisory, []];
const scorecardPath = "happy/claude.scorecard.json";
const providers = [{ name: "claude", requestedModel: "claude-model" }];
const scenarios = ["happy"];
const models = { claude: "claude-model" };
const graderFlag = "Historical grader flag";
const caseBank = largeBank(2).replace(
  item("S1-A"),
  item("S1-A") + "\n" + item("S1-B"),
);

// Exercise the real one-case grader, chunk merge, publication and delivery
// binding. Only the provider transport is simulated.
async function publishCases(
  t: TestContext,
  root: string,
  configuration: "with_skill" | "without_skill" | "old_skill",
  feedback: string[][],
  {
    unconfirmed = false,
    flag,
    chunked = true,
  }: {
    unconfirmed?: boolean;
    flag?: GradeID;
    chunked?: boolean;
  } = {},
) {
  const dir = join(root, "happy");
  mkdirSync(dir, { recursive: true });
  const f = lane(
    t,
    "claude",
    {
      configuration,
      subScenarioChunkSize: chunked ? 1 : 0,
      chunkConcurrency: 1,
      publishGradedCard: realPublisher,
    },
    dir,
  );
  const prompt = largePrompt(
    2,
    configuration === "without_skill" ? configuration : "with_skill",
  );
  const packet = sourcePacket(
    dir,
    Buffer.from(prompt.toString().replace("with_skill", configuration)),
    caseBank,
    [
      "%% scenario happy",
      "%% case",
      "### Sub 1",
      "First request.",
      item("S1-A"),
      item("S1-B"),
      "%% case",
      "### Sub 2",
      "Second request.",
      item("S2-A"),
      "",
    ].join("\n"),
  );
  const transport = managed((req, spec) => {
    let response = "Done.";
    if (req.conversation) {
      const event = JSON.parse(readFileSync(spec.stdin.file, "utf8"));
      if (!unconfirmed || !event.message.content.includes("Second request."))
        writeSync(
          req.stdout.fd,
          '{"type":"system","subtype":"init"}\n' +
            JSON.stringify({ ...event, isReplay: true }) +
            "\n",
        );
    } else {
      const servedBank = readFileSync(join(spec.cwd, "_eval/bank.md"), "utf8");
      const ids = (Object.keys(keys) as GradeID[]).filter((id) =>
        servedBank.includes(item(id)),
      );
      response = cardBody("claude", {
        configuration,
        criterion_evidence: fixtureCriteria(spec.cwd),
        bank_feedback: {
          unverifiable_assertions: chunked
            ? feedback[ids.includes("S1-A") ? 0 : 1]
            : feedback.flat(),
        },
        assertions: ids.map((id) => ({
          id,
          text: keys[id],
          passed: id !== "S1-B",
          ...(id === flag && { invalid: graderFlag }),
          evidence: "Done.",
        })),
      });
    }
    writeSync(req.stdout.fd, encodeVendorOutput("claude", response, spec.args));
  });
  const { err } = await within(
    live(),
    f.selection,
    packet,
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(err, null, err?.message);
  cpSync(packet, join(root, "packets/happy"), { recursive: true });
  const grade = readdirSync(dir).find((name) =>
    name.endsWith(".delivery-grade.json"),
  );
  assert.ok(grade);
  return join(dir, grade);
}

async function readLeaf(root: string) {
  const { leaf, error } = await loadAggregateLeaf(
    retainedRunReader,
    root,
    scenarios,
    ["claude"],
    asset,
    "with_skill",
    models,
    null,
    "",
  );
  assert.equal(error, null);
  return leaf;
}

async function readCases(root: string) {
  const leaf = await readLeaf(root);
  const validity = leaf.Validity?.claude?.happy;
  assert.ok(validity);
  return { leaf, validity, summary: leaf.Lanes[0]! };
}

test("retained chunk claims keep whitespace, repetitions, conflicts and issuing case", async (t) => {
  const root = tempDir(t);
  const other = disclosure("S2-A");
  const conflict = disclosure("S1-B", "Different quote");
  await publishCases(t, root, "with_skill", [
    [padded, padded, disclosure("S1-B"), conflict, other],
    [other],
  ]);
  const { leaf, validity } = await readCases(root);
  const expected = [padded, padded, disclosure("S1-B"), conflict, other].map(
    (raw) => "[chunk-01 s0-s1] " + raw,
  );
  expected.push("[chunk-02 s2] " + other);
  assert.deepEqual(
    leaf.Cards.claude!.happy!.bankFeedback?.unverifiableAssertions,
    expected,
  );
  assert.deepEqual(
    validity.feedback.map((f) => f.claim),
    expected,
  );
  assert.deepEqual(
    validity.feedback.map((f) => f.status),
    [
      "verified",
      "verified",
      "uncheckable",
      "uncheckable",
      "uncheckable",
      "verified",
    ],
  );
  for (const i of [2, 3])
    assert.match(validity.feedback[i]!.reason, /Conflicting claims/);
  assert.match(validity.feedback[4]!.reason, /Different grading chunk/);
  assert.deepEqual(
    validity.assertions.map((a) => a.disposition),
    ["invalid", "fail", "invalid"],
  );
});

test("a verified disclosure changes lane and scenario counts without rewriting the raw pass or its siblings", async (t) => {
  const root = tempDir(t);
  await publishCases(t, root, "with_skill", mixed);
  const before = readFileSync(join(root, scorecardPath));
  const { leaf, validity, summary } = await readCases(root);
  assert.deepEqual(validity.assertions, [
    { id: "S1-A", disposition: "invalid", reason: disclosureReason },
    { id: "S1-B", disposition: "fail" },
    { id: "S2-A", disposition: "pass" },
  ]);
  assert.deepEqual(
    leaf.Cards.claude!.happy!.assertions.map((a) => [a.passed, a.invalid]),
    [
      [true, undefined],
      [false, undefined],
      [true, undefined],
    ],
  );
  assert.deepEqual(readFileSync(join(root, scorecardPath)), before);
  const counts = { Passed: 1, Failed: 1, Total: 2 };
  const invalid = [{ Scenario: "happy", ID: "S1-A", Reason: disclosureReason }];
  for (const result of [summary, JSON.parse(marshal(laneWire(summary)))]) {
    assert.deepEqual(result.Assertions, counts);
    assert.deepEqual(result.ScenarioAssertions, [
      { Scenario: "happy", ...counts },
    ]);
    assert.deepEqual(result.InvalidAssertions, invalid);
    assert.equal(result.AssertionGaps?.length ?? 0, 0);
  }
});

test("an entirely invalid group contributes neither a score nor a passing rubric", async (t) => {
  const root = tempDir(t);
  await publishCases(t, root, "with_skill", [
    [disclosure("S1-A"), disclosure("S1-B")],
    [disclosure("S2-A")],
  ]);
  const { summary, validity } = await readCases(root);
  assert.deepEqual(
    validity.assertions.map((a) => a.disposition),
    ["invalid", "invalid", "invalid"],
  );
  assert.equal(formatAssertionStat(summary.Assertions), "0/0 (n/a)");
  assert.deepEqual(summary.Assertions, { Passed: 0, Failed: 0, Total: 0 });
  assert.deepEqual(
    summary.InvalidAssertions?.map((a) => a.ID),
    ["S1-A", "S1-B", "S2-A"],
  );
  assert.equal(summary.ScenarioAssertions, null);
  assert.equal(summary.ScenarioOveralls, null);
  assert.equal(summary.N, 0);
  assert.notEqual(summary.Verdict, "passing");
});

function cycle(selected = scenarios): CycleRecord {
  return {
    version: 1n,
    kind: "skill",
    name: "review",
    asset,
    providers,
    scenarios: selected,
    digest: "a".repeat(64),
    source: null,
    control: null,
    startedAt: "2026-01-01T00:00:00Z",
  };
}

test("stripping both delivery records and declared input cannot turn a modern grade into historical credit", async (t) => {
  const root = tempDir(t);
  const binding = await publishCases(t, root, "with_skill", [[], []], {
    chunked: false,
  });
  const before = await readCases(root);
  assert.deepEqual(
    before.validity.assertions.map((a) => a.disposition),
    ["pass", "fail", "pass"],
  );
  assert.partialDeepStrictEqual(before.summary.Assertions, {
    Passed: 2,
    Total: 3,
  });
  const original = readFileSync(join(root, scorecardPath));
  unlinkSync(binding);
  unlinkSync(binding.replace(".delivery-grade.json", ".delivery.json"));
  unlinkSync(join(root, "packets/happy", subjectInputPacketPath));
  // sourcePacket also creates a staging copy outside the retained packet tree.
  unlinkSync(join(root, "happy/packet", subjectInputPacketPath));

  const { validity, summary } = await readCases(root);
  assert.deepEqual(
    validity.assertions.map((a) => [a.id, a.disposition]),
    [
      ["S1-A", "gap"],
      ["S1-B", "gap"],
      ["S2-A", "gap"],
    ],
  );
  assert.deepEqual(summary.Assertions, { Passed: 0, Failed: 0, Total: 0 });
  assert.partialDeepStrictEqual(summary, {
    AssertionGaps: Object.keys(keys).map((ID) => ({ Scenario: "happy", ID })),
  });
  assert.equal(summary.InvalidAssertions?.length ?? 0, 0);
  assert.notEqual(summary.Verdict, "passing");
  const run = evalRunFrom(
    await assessCycleRun(retainedRunReader, root, cycle()),
  );
  assert.equal(run.Classification.Status, "incomplete");
  assert.deepEqual(readFileSync(join(root, scorecardPath)), original);
});

test("a pre-delivery card stays readable without inventing a judgment for a normalized flag", async (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, "happy"));
  // Older packets also retained the prompt and bank. Neither proves that
  // the writer supported delivery records.
  mkdirSync(join(root, "packets/happy/_eval"), { recursive: true });
  writeFileSync(join(root, "packets/happy/prompt.md"), largePrompt(2));
  writeFileSync(join(root, "packets/happy/_eval/bank.md"), caseBank);
  // Historical wire data predates delivery bindings. On this format a
  // flagged false is a placeholder and the original judgment is unavailable.
  const stage = { provider: "claude", requested_model: models.claude };
  const original = cardBody("claude", {
    model: undefined,
    configuration: "with_skill",
    requested_model: models.claude,
    reported_model: "x-reported",
    grading: { method: "separate-provider-v1", subject: stage, grader: stage },
    assertions: [
      {
        id: "S1-A",
        text: keys["S1-A"],
        passed: false,
        invalid: graderFlag,
        evidence: "Unknown.",
      },
      { id: "S1-B", text: keys["S1-B"], passed: false, evidence: "Omitted." },
      { id: "S2-A", text: keys["S2-A"], passed: true, evidence: "Done." },
    ],
  });
  writeFileSync(join(root, scorecardPath), original);
  const leaf = await readLeaf(root);
  const card = leaf.Cards.claude!.happy!;
  assert.equal(card.assertions[0]!.invalid, graderFlag);
  const summary = leaf.Lanes[0]!;
  assert.partialDeepStrictEqual(summary.Assertions, { Passed: 1, Total: 2 });
  assert.partialDeepStrictEqual(summary.ScenarioAssertions, [
    { Scenario: "happy", Passed: 1, Total: 2 },
  ]);
  assert.ok(
    !("HasConfirmedInvalidity" in summary && summary.HasConfirmedInvalidity),
  );
  assert.equal(readFileSync(join(root, scorecardPath), "utf8"), original);
});

test("a missing bank ID remains a required gap even when the grade binding matches the shortened card", async (t) => {
  const root = tempDir(t);
  const binding = await publishCases(t, root, "with_skill", clean);
  // Rebind only the shortened grade. Leave the bank and receipts intact
  // so a stale outer digest cannot explain the gap.
  const file = join(root, scorecardPath);
  const raw = JSON.parse(readFileSync(file, "utf8"));
  const grade = JSON.parse(readFileSync(binding, "utf8"));
  assert.equal(raw.assertions.pop().id, "S2-A");
  assert.equal(grade.assertionIds.pop(), "S2-A");
  writeFileSync(file, JSON.stringify(raw));
  grade.scorecardDigest = digest(readFileSync(file));
  writeFileSync(binding, JSON.stringify(grade));
  const run = evalRunFrom(
    await assessCycleRun(retainedRunReader, root, cycle()),
  );
  assert.equal(run.Classification.Status, "incomplete");
  assert.partialDeepStrictEqual(run.Current[0], {
    Assertions: { Passed: 1, Failed: 1, Total: 2 },
    AssertionGaps: [{ Scenario: "happy", ID: "S2-A" }],
  });
  assert.equal(run.Current[0]?.InvalidAssertions?.length ?? 0, 0);
});

test("an unconfirmed turn is a separate gap alongside a verified disclosure and a valid failure", async (t) => {
  const root = tempDir(t);
  await publishCases(t, root, "with_skill", mixed, { unconfirmed: true });
  const { validity, summary } = await readCases(root);
  assert.deepEqual(
    validity.assertions.map((a) => a.disposition),
    ["invalid", "fail", "gap"],
  );
  const gap = validity.assertions[2]!;
  assert.match(gap.reason!, /delivery receipt/);
  assert.deepEqual(summary.Assertions, { Passed: 0, Failed: 1, Total: 1 });
  assert.deepEqual(summary.InvalidAssertions, [
    { Scenario: "happy", ID: "S1-A", Reason: disclosureReason },
  ]);
  for (const result of [summary, JSON.parse(marshal(laneWire(summary)))]) {
    assert.deepEqual(result.AssertionGaps, [
      { Scenario: "happy", ID: "S2-A", Reason: gap.reason },
    ]);
  }
});

test("a malformed card and a failed required read leave missing cells beside diagnostic grades", async (t) => {
  const root = tempDir(t);
  await publishCases(t, root, "with_skill", clean);
  mkdirSync(join(root, "edge"));
  writeFileSync(join(root, "edge/claude.scorecard.json"), "{");
  const dir = join(root, "pressure");
  mkdirSync(dir);
  const f = lane(t, "claude", { publishGradedCard: realPublisher }, dir, true);
  const { transport } = fake(() => ({
    text: "Done.",
    log: startRecord + served(asset, 1, 2),
  }));
  const { err } = await runFixture(live(), f.selection, dir, readerPrompt, 0n, {
    transport,
  });
  assert.equal(kindOf(err), "incomplete_read", err?.message);
  assert.match(err!.message, /served pages 1 of 2; missing 2/);
  const assessed = await assessCycleRun(
    retainedRunReader,
    root,
    cycle(["happy", "edge", "pressure"]),
  );
  assert.deepEqual(
    assessed.cells.map((c) => c.disposition),
    ["accepted", "missing", "missing"],
  );
  const run = evalRunFrom(assessed);
  assert.equal(run.Classification.Status, "incomplete");
  const summary = run.Current[0]!;
  assert.deepEqual(summary.Missing, ["edge", "pressure"]);
  assert.match(summary.Diagnostics!.join(" "), /invalid JSON/i);
  assert.equal(summary.InvalidAssertions?.length ?? 0, 0);
  assert.deepEqual(summary.Assertions, { Passed: 2, Failed: 1, Total: 3 });
});

async function paired(
  t: TestContext,
  problem: "current" | "control" | "none" | "gap" | "S1-A" | "S1-B",
) {
  const root = tempDir(t);
  const old = "controls/old_skill";
  const record = cycle();
  record.control = { configuration: "old_skill", digest: "b".repeat(64) };
  const configurations = [
    { name: "with_skill", root: ".", snapshot: "", packets: null },
    { name: "old_skill", root: old, snapshot: "v1", packets: null },
  ];
  writeFileSync(
    join(root, "configurations.json"),
    encodeConfigurationManifest({
      version: 1n,
      kind: "skill",
      asset: "review",
      providers,
      scenarios,
      configurations,
    }),
  );
  for (const [i, config] of configurations.entries()) {
    const dir = join(root, config.root);
    await publishCases(
      t,
      dir,
      i === 0 ? "with_skill" : "old_skill",
      problem === (i === 0 ? "current" : "control") ? mixed : clean,
      {
        unconfirmed: problem === "gap" && i === 1,
        flag: problem === "S1-A" || problem === "S1-B" ? problem : undefined,
      },
    );
  }
  const assessed = await assessCycleRun(retainedRunReader, root, record, {
    loadLeaf: loadAggregateLeaf,
    loadRun: (
      reader,
      dir,
      selected,
      roster,
      explicitScenarios,
      explicitProviders,
      _,
      bound,
    ) =>
      loadAggregateRun(
        reader,
        dir,
        selected,
        roster,
        explicitScenarios,
        explicitProviders,
        {
          // These synthetic packets omit the unrelated manifest file inventory.
          checkRoot() {},
          openRoot,
          async validateManifest() {},
        },
        bound,
      ),
  });
  assert.ok(assessed.binding?.ok);
  const run = evalRunFrom(assessed);
  const control = assessed.binding.control;
  const current = run.Current[0]!;
  const decision = decideRunFrom(problem, root, run, 0.5);
  return { run, current, control, decision };
}

test("advisory and rejected claims alone leave an otherwise complete pair eligible", async (t) => {
  const cleanPair = await paired(t, "none");
  assert.deepEqual(
    cleanPair.control.Validity?.claude?.happy?.feedback.map((f) => f.status),
    ["uncheckable", "rejected"],
  );
  assert.equal(cleanPair.run.Classification.Status, "passing");
  assert.equal(decideVerdict([cleanPair.decision]).Verdict, "keep");
  assert.deepEqual(cleanPair.current.Assertions, {
    Passed: 2,
    Failed: 1,
    Total: 3,
  });
});

for (const flag of ["S1-A", "S1-B"] as const)
  test(
    "a published grader flag on " +
      flag +
      " preserves the original judgment and both siblings on reload",
    async (t) => {
      const pair = await paired(t, flag);
      const retained = pair.control.Cards.claude!.happy!;
      assert.equal(
        retained.assertions.find((a) => a.id === flag)?.invalid,
        graderFlag,
      );
      assert.deepEqual(pair.control.Validity?.claude?.happy?.assertions, [
        { id: "S1-A", disposition: "pass" },
        { id: "S1-B", disposition: "fail" },
        { id: "S2-A", disposition: "pass" },
      ]);
      for (const lane of [pair.current, pair.control.Lanes[0]!]) {
        assert.deepEqual(lane.Assertions, { Passed: 2, Failed: 1, Total: 3 });
        assert.equal(lane.InvalidAssertions?.length ?? 0, 0);
        if ("AssertionGaps" in lane && lane.AssertionGaps)
          assert.deepEqual(lane.AssertionGaps, []);
      }
      assert.equal(pair.run.Classification.Status, "passing");
      assert.equal(pair.run.ComparisonComplete, true);
      assert.equal(decideVerdict([pair.decision]).Verdict, "keep");
    },
  );

test("a grader flag cannot hide independently confirmed invalidity or discard siblings", async (t) => {
  const root = tempDir(t);
  await publishCases(t, root, "with_skill", mixed, { flag: "S1-A" });
  const { summary, validity } = await readCases(root);
  assert.deepEqual(validity.assertions, [
    { id: "S1-A", disposition: "invalid", reason: disclosureReason },
    { id: "S1-B", disposition: "fail" },
    { id: "S2-A", disposition: "pass" },
  ]);
  assert.deepEqual(summary.Assertions, { Passed: 1, Failed: 1, Total: 2 });
  assert.deepEqual(summary.InvalidAssertions, [
    { Scenario: "happy", ID: "S1-A", Reason: disclosureReason },
  ]);
});

for (const problem of ["current", "control", "gap"] as const)
  test(
    "a paired " + problem + " defect blocks keep in either decision position",
    async (t) => {
      const good = await paired(t, "none");
      const bad = await paired(t, problem);
      assert.equal(decideVerdict([good.decision]).Verdict, "keep");
      const affected =
        problem === "current" ? bad.current : bad.control.Lanes[0]!;
      if (problem !== "current")
        assert.equal(bad.run.Classification.Status, "passing");
      assert.equal(bad.run.Comparisons.length, 1);
      const decisions = [
        [bad.decision],
        [good.decision, bad.decision],
        [bad.decision, good.decision],
      ].map(decideVerdict);
      assert.deepEqual(
        decisions.map((result) => result.Verdict),
        ["run again", "run again", "run again"],
      );
      for (const result of decisions) assert.equal(result.StampFrom, "");
      assert.deepEqual(bad.decision.Rows, []);
      assert.equal(bad.run.ComparisonComplete, false);
      assert.deepEqual(affected.Assertions, { Passed: 1, Failed: 1, Total: 2 });
      if (problem === "gap") {
        assert.equal(affected.InvalidAssertions?.length ?? 0, 0);
        assert.partialDeepStrictEqual(affected, {
          AssertionGaps: [{ ID: "S2-A", Scenario: "happy" }],
        });
      } else
        assert.deepEqual(affected.InvalidAssertions, [
          { Scenario: "happy", ID: "S1-A", Reason: disclosureReason },
        ]);
    },
  );

// Pin the same delivery and scorecard bytes independently of the submitted
// outcomes. A complete-looking origin alone must not rescue an invalid grade.
async function campaign(
  t: TestContext,
  mode: "mixed" | "unconfirmed" | "chunks" = "mixed",
) {
  const unconfirmed = mode !== "mixed";
  const root = tempDir(t);
  const dir = join(root, "controls/without_skill");
  const binding = await publishCases(
    t,
    dir,
    "without_skill",
    mode === "unconfirmed" ? clean : mixed,
    { unconfirmed },
  );
  const bytes = readFileSync(binding);
  const { run, attempt, scorecardDigest } = JSON.parse(bytes.toString());
  const deliveryPath = binding.replace(
    ".delivery-grade.json",
    ".delivery.json",
  );
  const delivery = JSON.parse(readFileSync(deliveryPath, "utf8"));
  const sourceRevision = "a".repeat(40);
  const scorecard = "controls/without_skill/" + scorecardPath;
  const criterion = "#193/recorded-grade";
  const inventory = [];
  const evidence = [];
  function write(name: string, value: unknown) {
    const raw = Buffer.from(JSON.stringify(value));
    writeFileSync(join(root, name), raw);
    return { path: name, digest: digest(raw) };
  }
  for (const id of Object.keys(keys)) {
    const caseId = id === "S2-A" ? "s2" : "s1";
    const { servedDigest } = delivery.turns.find(
      (turn: { caseId: string }) => turn.caseId === caseId,
    );
    const item = {
      bankKind: "canonical" as const,
      bankPath: ".github/evals/skills/review.md",
      bankVersion: 1,
      inputDigest: delivery.inputDigest,
      skill: "review",
      scenario: "happy",
      caseId,
      turn: 1,
      assertionId: id,
      configuration: "without_skill",
      lane: "claude",
      run,
      attempt,
      servedDigest,
      prerequisite: "request-visible",
      scorecard,
      scorecardDigest,
    };
    const origin = await captureDeliveryOrigin(join(dir, "happy"), {
      sourceRevision,
      case: item,
      deliveryDigest: digest(bytes),
      bankDigest: delivery.bankDigest,
      prerequisite: { id: item.prerequisite, met: true },
    });
    if (unconfirmed && caseId === "s2") {
      assert.equal(origin, undefined);
      continue;
    }
    assert.ok(origin);
    const row = {
      criterion,
      ref: id,
      sourceRevision,
      check: "record-assertion",
      case: item,
      origin: write(id + ".origin.json", origin),
      outcome: id === "S1-B" ? "fail" : "pass",
      classification: id === "S1-B" ? "skill-failure" : "pass",
    };
    inventory.push(row);
    const { path } = write(id + ".proof.json", {
      ...row,
      receipt: origin.receipt,
      prerequisite: origin.prerequisite,
    });
    evidence.push({ criterion, ref: id, path });
  }
  const pin = write("inventory.json", inventory);
  const chunks = ["chunk-01", "chunk-02"].map(
    (name) =>
      "controls/without_skill/happy/chunks/" + name + "/claude.scorecard.json",
  );
  write("campaign.json", {
    version: 1,
    targetRevision: sourceRevision,
    skills:
      "challenge decompose deepen diagnose docs execute explain forge gate gh git handoff hillclimb intent ops principles prototype recall review routing scaffold spec tdd threat-model triage zealot".split(
        " ",
      ),
    criteria: [criterion],
    mappings: [],
    corrections: [],
    runs: mode === "chunks" ? [scorecard, ...chunks] : [scorecard],
    evidence,
  });
  async function audit() {
    const result = await auditCampaign(root, {
      targetRevision: sourceRevision,
      digest: pin.digest,
    });
    assert.ok(result);
    assert.doesNotMatch(
      result.text,
      /S1-A|S1-B|S2-A|Delivered quote|delivery receipt|claude\.scorecard|chunk-0[12]|attempt-[a-f0-9-]+/i,
    );
    return result;
  }
  return {
    result: await audit(),
    audit,
    root,
    scorecard,
    chunks,
    binding,
    deliveryPath,
  };
}

test("the evidence index excludes a confirmed disclosure from both live proof and control totals", async (t) => {
  const { result, scorecard } = await campaign(t);
  assert.deepEqual(
    result.coverage[0]!.evidence.map((e) => [e.ref, e.disposition, e.outcome]),
    [
      ["S1-A", "missing", undefined],
      ["S1-B", "verified", "fail"],
      ["S2-A", "verified", "pass"],
    ],
  );
  assert.match(
    result.text,
    /1 retained control, 1 passed, 1 failed, 1 invalid assertions?\b/,
  );
  assert.ok("assertionEvidence" in result);
  assert.deepEqual(result.assertionEvidence, [
    {
      scorecard,
      passed: 1,
      failed: 1,
      invalid: [{ id: "S1-A", reason: disclosureReason }],
      gaps: [],
    },
  ]);
});

test("the evidence index keeps an unconfirmed control separate from invalid and scored assertions", async (t) => {
  const { result, scorecard } = await campaign(t, "unconfirmed");
  assert.deepEqual(
    result.coverage[0]!.evidence.map((e) => [e.ref, e.disposition, e.outcome]),
    [
      ["S1-A", "verified", "pass"],
      ["S1-B", "verified", "fail"],
    ],
  );
  assert.match(
    result.text,
    /1 retained control, 1 passed, 1 failed, 0 invalid assertions/,
  );
  assert.ok("assertionEvidence" in result);
  assert.deepEqual(result.assertionEvidence, [
    {
      scorecard,
      passed: 1,
      failed: 1,
      invalid: [],
      gaps: [
        {
          id: "S2-A",
          reason:
            "Missing or mismatched delivery receipt or served text digest",
        },
      ],
    },
  ]);
});

test("the campaign origin pins the exact grade binding even when the parsed fields agree", async (t) => {
  const { result, audit, binding } = await campaign(t);
  const proof = (report: typeof result) =>
    report.coverage[0]!.evidence.find((entry) => entry.ref === "S2-A");
  assert.equal(proof(result)?.outcome, "pass");
  const bytes = readFileSync(binding);
  writeFileSync(binding, Buffer.concat([bytes, Buffer.from("\n")]));
  const changed = proof(await audit());
  assert.equal(changed?.disposition, "missing");
  assert.equal(changed.outcome, undefined);
  writeFileSync(binding, bytes);
  assert.equal(proof(await audit())?.outcome, "pass");
});

test("a locally rebound opening cannot restore a pass against the independently captured campaign origin", async (t) => {
  const { root, result, audit, binding, deliveryPath, scorecard } =
    await campaign(t);
  const origin = join(root, "S1-A.origin.json");
  const original = readFileSync(origin);
  const grade = JSON.parse(readFileSync(binding, "utf8"));
  const record = JSON.parse(readFileSync(deliveryPath, "utf8"));
  const turn = record.turns.find(
    (turn: { caseId: string }) => turn.caseId === "s1",
  );
  assert.equal(turn.opening.chunk, "chunk-01");
  assert.equal(grade.deliveryDigest, digest(readFileSync(deliveryPath)));
  assert.equal(
    result.coverage[0]!.evidence.find((e) => e.ref === "S2-A")?.outcome,
    "pass",
  );

  // Reassigning the opening makes the real disclosure look like a claim
  // from another chunk. Both local digests still agree with their inputs.
  turn.opening.chunk = "chunk-02";
  writeFileSync(deliveryPath, JSON.stringify(record));
  grade.deliveryDigest = digest(readFileSync(deliveryPath));
  writeFileSync(binding, JSON.stringify(grade));
  assert.equal(
    grade.scorecardDigest,
    digest(readFileSync(join(root, scorecard))),
  );
  const changed = await audit();
  assert.deepEqual(readFileSync(origin), original);
  assert.deepEqual(
    changed.coverage[0]!.evidence.map((e) => [e.ref, e.disposition, e.outcome]),
    [
      ["S1-A", "missing", undefined],
      ["S1-B", "missing", undefined],
      ["S2-A", "missing", undefined],
    ],
  );
  assert.match(changed.text, /0 passed, 0 failed, 0 invalid assertions/);
  assert.partialDeepStrictEqual(changed, {
    assertionEvidence: [
      {
        scorecard,
        passed: 0,
        failed: 0,
        invalid: [],
        gaps: [{ id: "S1-A" }, { id: "S1-B" }, { id: "S2-A" }],
      },
    ],
  });
});

test("missing campaign aggregate cannot promote invalid or unconfirmed raw chunk passes", async (t) => {
  const { root, result, audit, scorecard, chunks } = await campaign(
    t,
    "chunks",
  );
  assert.match(result.text, /1 retained control,/);
  const rawGrades = chunks.flatMap(
    (path) => JSON.parse(readFileSync(join(root, path), "utf8")).assertions,
  );
  assert.deepEqual(
    rawGrades.map(({ id, passed }) => [id, passed]),
    [
      ["S1-A", true],
      ["S1-B", false],
      ["S2-A", true],
    ],
  );
  unlinkSync(join(root, scorecard));
  const fallback = await audit();
  const totals = fallback.text
    .split("\n")
    .find((line) => line.includes("retained control"));
  assert.ok(totals);
  assert.match(totals, /, 0 passed,/);
  assert.deepEqual(
    fallback.coverage[0]!.evidence.map((e) => [
      e.ref,
      e.disposition,
      e.outcome,
    ]),
    [
      ["S1-A", "missing", undefined],
      ["S1-B", "missing", undefined],
    ],
  );
  // A reader can either prove the owning case or report a delivery gap.
  // Silently dropping unavailable assertions would hide missing evidence.
  assert.ok(
    "assertionEvidence" in fallback &&
      Array.isArray(fallback.assertionEvidence),
  );
  const evidence = fallback.assertionEvidence;
  const gaps = evidence.flatMap((row) => row.gaps);
  const invalid = evidence.flatMap((row) => row.invalid);
  assert.equal(
    evidence.reduce((sum, row) => sum + row.passed, 0),
    0,
  );
  assert.ok(
    gaps.some(
      (gap) =>
        gap.id === "S2-A" && /delivery|receipt|binding/i.test(gap.reason),
    ),
  );
  if (invalid.length) {
    assert.deepEqual(invalid, [{ id: "S1-A", reason: disclosureReason }]);
  } else {
    assert.ok(
      gaps.some(
        (gap) => gap.id === "S1-A" && /delivery|binding/i.test(gap.reason),
      ),
    );
  }
  const failed = evidence.reduce((sum, row) => sum + row.failed, 0);
  assert.equal(failed + gaps.filter((gap) => gap.id === "S1-B").length, 1);
  assert.match(
    totals,
    new RegExp(
      `0 passed, ${failed} failed, ${invalid.length} invalid assertions`,
    ),
  );
});
