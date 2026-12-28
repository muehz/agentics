import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  aggregateChunkScorecards,
  type ChunkScorecardInput,
} from "./chunk-aggregate.ts";
import { AssetKind, MaxNormalizedScorecardBytes } from "./kind.ts";
import { parseStoredScorecard } from "./scorecard-parse.ts";
import {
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

describe("aggregateChunkScorecards", () => {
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
