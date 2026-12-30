import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { CriterionEvidence } from "./criterion-evidence.ts";
import { AssetKind, MaxNormalizedScorecardBytes } from "./kind.ts";
import {
  Criteria,
  Recommendations,
  criteriaForAsset,
  fitObservedUsage,
  indentedScorecard,
  marshalNormalizedScorecard,
  type Scorecard,
} from "./scorecard.ts";
import { observationGraderSchema } from "./observation-schema.ts";
import { parseScorecardForAsset } from "./provider-output.ts";
import { runScorecardSchema } from "./schema.ts";
import { parseStoredScorecardForAsset } from "./scorecard-parse.ts";
import { testScorecard, uniformScores, writeScorecardFile } from "./testing.ts";

const golden = (name: string) =>
  readFileSync(new URL(`../compare/fixtures/golden/${name}`, import.meta.url));

/** Insertion order deliberately differs from key order. */
const unsortedScores = {
  routing_accuracy: 5,
  workflow_completeness: 4,
  reference_utilization: 3,
  output_quality: 5,
  boundary_discipline: 4,
  pressure_resilience: 2,
};

function base(overrides: Partial<Scorecard> = {}): Scorecard {
  return testScorecard({
    reportedModel: "codex-model-2026",
    scores: unsortedScores,
    evidence: '"observed"',
    ...overrides,
  });
}

function text(card: Scorecard): string {
  return marshalNormalizedScorecard(card).toString("utf8");
}

function failure(card: Scorecard): string {
  try {
    marshalNormalizedScorecard(card);
  } catch (error) {
    return (error as Error).message;
  }
  return "";
}

// oracle: TestMarshalNormalizedScorecardEnforcesByteLimit (trailing newline)
test("a card with every optional field matches the Go bytes", () => {
  const card = base({
    artifacts: [
      {
        file: "codex.turn-001.artifact-001.bin",
        source: "turn",
        path: "out/a.txt",
        assertion_id: "A1",
        present: true,
        bytes: 12,
        sha256: "a".repeat(64),
        matches: true,
      },
      {
        file: "codex.turn-002.artifact-001.bin",
        source: "turn",
        path: "out/b.txt",
        assertion_id: "A2",
        present: false,
        bytes: 0n,
        sha256: "b".repeat(64),
        matches: false,
      },
    ],
    observation: {
      rubric_sha256: "1".repeat(64),
      inputs_sha256: "2".repeat(64),
      case_sha256: "3".repeat(64),
      transcript_sha256: "4".repeat(64),
      bank_sha256: "5".repeat(64),
    },
    assertions: [
      {
        id: "A1",
        text: "first assertion",
        passed: true,
        evidence:
          '{"turn": 1,  "quote":"seen","reason":"direct","actions":[{"turn":1,"event":2}]}',
      },
      {
        id: "A2",
        text: "second assertion",
        passed: false,
        evidence: '"plain citation"',
      },
    ],
    claims: [
      {
        text: "claim one",
        verified: true,
        evidence: '{ "quote" : "x" , "reason":"y" }',
      },
      { text: "claim two", verified: false, evidence: '"none"' },
    ],
    bankFeedback: {
      couldPassWrongOutput: ["vague"],
      uncoveredOutcomes: ["gap one", "gap two"],
      unverifiableAssertions: ["A2"],
    },
    durationMs: 1234n,
    tokens: 5678n,
    configuration: "with_skill",
  });
  assert.deepEqual(
    marshalNormalizedScorecard(card),
    golden("scorecard-full.json"),
  );
});

test("a card with no optional field matches the Go bytes", () => {
  assert.deepEqual(
    marshalNormalizedScorecard(base()),
    golden("scorecard-minimal.json"),
  );
});

test("private rubric records and gaps survive retention without entering report cards", () => {
  const card = storedCard(
    marshalNormalizedScorecard(withGrading(providerCard(validCard))),
  );
  const rubricCheck = {
    version: 1 as const,
    unit: "scenario",
    reads: "unobserved" as const,
    records: Object.fromEntries(
      Criteria.slice(1).map((criterion) => [
        criterion,
        {
          basis: "rubric",
          reason: `private reason for ${criterion}`,
          observation: {
            case: "s1",
            turn: 1,
            source: "_eval/response.txt",
            quote: "private observation",
          },
          rules: [
            {
              kind: "rubric",
              source: "_eval/rubric.md",
              quote: "private rule",
            },
          ],
        } satisfies CriterionEvidence,
      ]),
    ),
    gaps: [{ criterion: "routing_accuracy", code: "missing_criterion" }],
  };
  const checked = { ...card, rubricCheck };
  const data = marshalNormalizedScorecard(checked);
  assert.equal(JSON.parse(data.toString()).rubric_check?.version, 1);
  const parsed = storedCard(data);
  assert.deepEqual(parsed, checked);
  assert.deepEqual(marshalNormalizedScorecard(parsed), data);
  assert.equal(indentedScorecard(parsed), indentedScorecard(card));
});

test("observed usage round-trips in role and metric order only on retained cards", () => {
  const observedUsage = {
    grader: { turns: 2n, output_tokens: 3n },
    subject: { turns: 1n, tokens: 12n, output_tokens: 0n, input_tokens: 12n },
  };
  const grade = providerCard(validCard);
  const retained = withGrading(grade);
  const data = marshalNormalizedScorecard({ ...retained, observedUsage });
  const compact = data.toString().replaceAll(/\s/g, "");
  const usage =
    '{"subject":{"input_tokens":12,"output_tokens":0,"tokens":12,"turns":1},"grader":{"output_tokens":3,"turns":2}}';
  assert.ok(compact.includes(`"observed_usage":${usage}`), compact);
  const parsed = storedCard(data);
  assert.deepEqual(parsed.observedUsage, observedUsage);
  assert.equal(parsed.tokens, null);
  assert.deepEqual(marshalNormalizedScorecard(parsed), data);

  assert.ok(validCard.startsWith("{"));
  for (const name of ["observed_usage", "OBSERVED_USAGE"]) {
    const injected = `{"${name}":${usage},${validCard.slice(1)}`;
    assert.deepEqual(providerCard(injected), grade);
  }
  for (const tokens of [null, 0n, 9223372036854775807n]) {
    const historical = { ...retained, tokens, evidence: '"historical"' };
    assert.deepEqual(
      storedCard(marshalNormalizedScorecard(historical)),
      historical,
    );
  }
});

test("observed usage cannot serialize malformed counts or inconsistent totals", () => {
  for (const observedUsage of [
    {},
    null,
    { subject: {} },
    { grader: null },
    { subject: { turns: 1n }, combined: { turns: 1n } },
    { grader: { turns: 1n, extra: 2n } },
    { subject: { tokens: 1 } },
    { subject: { turns: -1n } },
    { grader: { output_tokens: 1n << 63n } },
    { subject: { tokens: 1n, input_tokens: 2n } },
    { subject: { tokens: 0n }, grader: { tokens: 0n } },
  ]) {
    const card = { ...base(), observedUsage } as unknown as Scorecard;
    assert.throws(() => marshalNormalizedScorecard(card), /observed_usage/);
  }
  assert.throws(
    () => text(base({ tokens: 1n, observedUsage: { grader: { tokens: 1n } } })),
    /observed_usage/,
  );
});

const measured = {
  observedUsage: {
    subject: { tokens: 12n, turns: 1n },
    grader: { tokens: 3n, turns: 2n },
  },
  tokens: 15n,
};

function limitCard(fields: Partial<Scorecard>): Scorecard {
  const card = base({
    durationMs: 1234n,
    evidence: JSON.stringify(["résumé", "<trace>"]),
    topFix: "é".repeat(1024),
    ...fields,
  });
  const remaining =
    MaxNormalizedScorecardBytes - marshalNormalizedScorecard(card).length;
  return { ...card, topFix: card.topFix + "x".repeat(remaining) };
}

test("observed usage fits at the exact UTF-8 limit including the final newline", () => {
  const card = limitCard(measured);
  const fitted = fitObservedUsage(card);
  assert.deepEqual(fitted, card);
  const bytes = marshalNormalizedScorecard(fitted);
  assert.equal(bytes.length, MaxNormalizedScorecardBytes);
  assert.equal(bytes.at(-1), 10);
  const wire = JSON.parse(bytes.toString());
  assert.equal(wire.tokens, 15);
  assert.equal(wire.observed_usage.grader.turns, 2);
  assert.equal(wire.duration_ms, 1234);
  assert.deepEqual(wire.evidence, ["résumé", "<trace>"]);

  const over = { ...card, topFix: card.topFix + "x" };
  assert.match(failure(over), /1048577 bytes exceeds/);
  assert.equal(fitObservedUsage(over).observedUsage, undefined);
});

test("a retained rubric check never displaces usage at the byte limit", () => {
  const card = limitCard({
    ...measured,
    rubricCheck: {
      version: 1,
      unit: "scenario",
      reads: "observed",
      records: {},
      gaps: Criteria.map((criterion) => ({
        criterion,
        code: "invalid_reason",
      })),
    },
  });
  assert.equal(
    marshalNormalizedScorecard(fitObservedUsage(card)).length,
    MaxNormalizedScorecardBytes,
  );
  const over = { ...card, topFix: card.topFix + "x" };
  assert.throws(
    () => fitObservedUsage(over),
    /serialize scorecard: 1048577 bytes exceeds/,
  );
  assert.match(failure(over), /serialize scorecard: 1048577 bytes exceeds/);
});

test("observed usage and its total yield to a base card at the exact byte limit", () => {
  const original = limitCard({});
  const expected = marshalNormalizedScorecard(original);
  assert.equal(expected.length, MaxNormalizedScorecardBytes);
  const enriched = { ...original, ...measured };
  assert.match(failure(enriched), /bytes exceeds/);
  const fitted = fitObservedUsage(enriched);
  assert.deepEqual(fitted, original);
  assert.deepEqual(marshalNormalizedScorecard(fitted), expected);
});

test("observed usage fitting preserves oversized base and serialization errors", () => {
  const original = limitCard({});
  const over = { ...original, topFix: original.topFix + "x" };
  assert.throws(() => fitObservedUsage({ ...over, ...measured }), {
    message: "serialize scorecard: 1048577 bytes exceeds 1048576-byte limit",
  });
  assert.throws(
    () => fitObservedUsage({ ...original, ...measured, tokens: 1n }),
    /tokens does not match observed_usage/,
  );
  const legacy = { ...over, tokens: 12n };
  assert.equal(fitObservedUsage(legacy), legacy);
});

test("normalized cards round-trip engine-owned grading provenance", () => {
  const grading = {
    method: "separate-provider-v1",
    subject: { provider: "copilot", requested_model: "requested" },
    grader: {
      provider: "copilot",
      requested_model: "requested",
      resolved_model: "runtime-grader",
    },
  } as const;
  const card = { ...providerCard(validCard, "requested"), grading };
  const data = marshalNormalizedScorecard(card);
  assert.deepEqual(JSON.parse(data.toString("utf8")).grading, grading);
  const parsed = storedCard(data);
  assert.deepEqual(parsed.grading, grading);
  assert.deepEqual(marshalNormalizedScorecard(parsed), data);
});

test("the normalized writer refuses malformed grading provenance", () => {
  const stage = { provider: "codex", requested_model: "requested" };
  const valid = {
    method: "separate-provider-v1",
    subject: stage,
    grader: stage,
  };
  for (const grading of [
    null,
    {},
    { ...valid, method: "self-graded-v1" },
    { ...valid, method: "other-v1" },
    { ...valid, subject: { provider: "codex" } },
    { ...valid, grader: { requested_model: "requested" } },
    { ...valid, grader: { ...stage, resolved_model: null } },
  ]) {
    // Deliberately bypass the type checker to exercise the runtime boundary.
    const card = { ...base(), grading } as unknown as Scorecard;
    assert.throws(
      () => marshalNormalizedScorecard(card),
      /grading/,
      JSON.stringify(grading),
    );
  }
});

test("strings containing HTML characters and line separators match the Go bytes", () => {
  const card = base({
    highestRisk: "a < b && c > d",
    topFix: "line\u2028separator and paragraph\u2029separator",
    reportedModel: '<model>&"quoted"',
    evidence: '{"html":"<b>&</b>","sep":"\u2028"}',
    assertions: [
      {
        id: "A1",
        text: "x < y & y > z\u2028",
        passed: true,
        evidence: '"<cite>&"',
      },
    ],
  });
  assert.deepEqual(
    marshalNormalizedScorecard(card),
    golden("scorecard-escapes.json"),
  );
});

test("a zero duration matches the Go bytes", () => {
  assert.deepEqual(
    marshalNormalizedScorecard(base({ durationMs: 0n })),
    golden("scorecard-duration-zero.json"),
  );
});

test("negative: scores print sorted by key, not by insertion order", () => {
  const output = text(base());
  assert.ok(
    output.indexOf('"boundary_discipline"') <
      output.indexOf('"routing_accuracy"'),
    "boundary_discipline must precede routing_accuracy",
  );
  assert.ok(
    output.indexOf('"output_quality"') <
      output.indexOf('"pressure_resilience"'),
  );
});

test("negative: empty slices, absent pointers and an empty configuration are omitted", () => {
  const output = text(base());
  for (const key of [
    "artifacts",
    "observation",
    "assertions",
    "claims",
    "bank_feedback",
    "duration_ms",
    "tokens",
    "configuration",
  ])
    assert.ok(!output.includes(`"${key}"`), `${key} must be omitted`);
});

test("negative: a pointer to zero is kept rather than omitted", () => {
  const output = text(base({ durationMs: 0n, tokens: 0n }));
  assert.ok(output.includes('  "duration_ms": 0,\n'));
  assert.ok(output.includes('  "tokens": 0,\n'));
});

test("negative: bank feedback prints only its non-empty lists", () => {
  const output = text(
    base({
      bankFeedback: {
        couldPassWrongOutput: [],
        uncoveredOutcomes: ["gap"],
        unverifiableAssertions: [],
      },
    }),
  );
  assert.ok(
    output.includes(
      '  "bank_feedback": {\n    "uncovered_outcomes": [\n      "gap"\n    ]\n  },\n',
    ),
    output,
  );
  assert.ok(!output.includes("could_pass_wrong_output"));
  assert.ok(!output.includes("unverifiable_assertions"));
});

test("negative: bank feedback with no list prints an empty object", () => {
  const output = text(
    base({
      bankFeedback: {
        couldPassWrongOutput: [],
        uncoveredOutcomes: [],
        unverifiableAssertions: [],
      },
    }),
  );
  assert.ok(output.includes('  "bank_feedback": {},\n'), output);
});

test("negative: evidence is compacted, escaped and re-indented", () => {
  const output = text(
    base({
      evidence:
        ' {\n "b" : 1,\t"a" : "<x>",\r\n "e":[], "o":{ }, "n":[1, 2] } ',
    }),
  );
  assert.ok(
    output.includes(
      [
        '  "evidence": {',
        '    "b": 1,',
        '    "a": "\\u003cx\\u003e",',
        '    "e": [],',
        '    "o": {},',
        '    "n": [',
        "      1,",
        "      2",
        "    ]",
        "  },",
        "",
      ].join("\n"),
    ),
    output,
  );
});

test("negative: every HTML character and both line separators are escaped inside evidence", () => {
  const output = text(
    base({
      evidence: '{"s":"<>&\u2028\u2029"}',
      claims: [
        {
          text: "c",
          verified: false,
          evidence: '"\u2028\u2029<"',
        },
      ],
    }),
  );
  assert.ok(
    output.includes('"s": "\\u003c\\u003e\\u0026\\u2028\\u2029"'),
    output,
  );
  assert.ok(output.includes('"evidence": "\\u2028\\u2029\\u003c"'), output);
});

test("negative: escaped quotes and backslashes inside evidence strings survive compaction", () => {
  const output = text(
    base({ evidence: '{"q" : "a \\" <b> \\\\", "k" : "x"}' }),
  );
  assert.ok(
    output.includes(
      '  "evidence": {\n    "q": "a \\" \\u003cb\\u003e \\\\",\n    "k": "x"\n  },\n',
    ),
    output,
  );
});

test("negative: empty evidence text prints null", () => {
  assert.ok(text(base({ evidence: "" })).includes('  "evidence": null,\n'));
});

test("negative: evidence that is not JSON is rejected", () => {
  assert.match(
    failure(base({ evidence: "{not json" })),
    /^json: error calling MarshalJSON for type json\.RawMessage: /,
  );
  assert.match(
    failure(
      base({
        claims: [{ text: "c", verified: true, evidence: "nope" }],
      }),
    ),
    /^json: error calling MarshalJSON for type json\.RawMessage: /,
  );
});

test("negative: durations and tokens beyond int64 are rejected", () => {
  assert.throws(() => marshalNormalizedScorecard(base({ tokens: 1n << 63n })), {
    name: "RangeError",
    message: "int64 out of range",
  });
  assert.throws(
    () => marshalNormalizedScorecard(base({ durationMs: -(1n << 63n) - 1n })),
    { name: "RangeError", message: "int64 out of range" },
  );
  assert.ok(
    text(base({ tokens: (1n << 63n) - 1n })).includes(
      '"tokens": 9223372036854775807,',
    ),
  );
});

// oracle: TestMarshalNormalizedScorecardEnforcesByteLimit
test("negative: a serialization over 1 MiB fails with the byte count", () => {
  const overhead = marshalNormalizedScorecard(base({ topFix: "" })).length;
  const exact = base({
    topFix: "x".repeat(MaxNormalizedScorecardBytes - overhead),
  });
  assert.equal(
    marshalNormalizedScorecard(exact).length,
    MaxNormalizedScorecardBytes,
  );
  const over = base({
    topFix: "x".repeat(MaxNormalizedScorecardBytes - overhead + 1),
  });
  assert.equal(
    failure(over),
    "serialize scorecard: 1048577 bytes exceeds 1048576-byte limit",
  );
});

test("negative: the size limit counts UTF-8 bytes rather than characters", () => {
  const overhead = marshalNormalizedScorecard(base({ topFix: "" })).length;
  const characters =
    Math.floor((MaxNormalizedScorecardBytes - overhead) / 2) + 1;
  assert.equal(
    failure(base({ topFix: "é".repeat(characters) })),
    `serialize scorecard: ${overhead + characters * 2} bytes exceeds 1048576-byte limit`,
  );
});

test("criteriaForAsset returns the six names in grading order", () => {
  const expected = [
    "routing_accuracy",
    "workflow_completeness",
    "reference_utilization",
    "output_quality",
    "boundary_discipline",
    "pressure_resilience",
  ];
  assert.deepEqual([...criteriaForAsset(AssetKind.Skill)], expected);
  assert.deepEqual([...Criteria], expected);
  assert.deepEqual(
    [...Recommendations],
    ["revise-now", "retest-as-is", "stop"],
  );
  assert.equal(MaxNormalizedScorecardBytes, 1048576);
});

test("the test card builder passes uniform scores and writes the normalized bytes", async () => {
  const card = testScorecard();
  assert.deepEqual(card.scores, uniformScores(5));
  assert.equal(card.evidence, '"e"');
  const dir = await mkdtemp(path.join(tmpdir(), "scorecard-"));
  try {
    const file = path.join(dir, "codex.scorecard.json");
    const written = await writeScorecardFile(file, card);
    assert.deepEqual(await readFile(file), written);
    assert.deepEqual(written, marshalNormalizedScorecard(card));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const validCard = `{
  "provider": "copilot",
  "model": "GPT-5.6 Luna",
  "asset": "skills/review/SKILL.md",
  "scenario": "happy",
  "scores": {
    "routing_accuracy": 5,
    "workflow_completeness": 4,
    "reference_utilization": 5,
    "output_quality": 5,
    "boundary_discipline": 5,
    "pressure_resilience": 4
  },
  "evidence": ["ran the pinned scenario", "step 6 skipped fan-out"],
  "highest_risk": "Step 0 is silent when the diff is not attached.",
  "top_fix": "Add one line to Step 0.",
  "recommendation": "retest-as-is"
}`;

const skillKind = () => AssetKind.Skill;

/** Parses provider stdout the way the run step does. */
function providerCard(
  stdout: string,
  requestedModel = "gpt-5.6-luna",
): Scorecard {
  return parseScorecardForAsset(
    "copilot",
    requestedModel,
    skillKind,
    Buffer.from(stdout, "utf8"),
  );
}

/** Attaches engine-owned separate-provider grading provenance when missing. */
function withGrading(card: Scorecard): Scorecard {
  if (card.grading !== undefined) return card;
  return {
    ...card,
    grading: {
      method: "separate-provider-v1",
      subject: {
        provider: card.provider,
        requested_model: card.requestedModel,
      },
      grader: {
        provider: card.provider,
        requested_model: card.requestedModel,
      },
    },
  };
}

/** Parses a retained card for the valid card's identity. */
function storedCard(data: Uint8Array): Scorecard {
  return parseStoredScorecardForAsset(
    data,
    "copilot",
    "happy",
    "skills/review/SKILL.md",
    skillKind,
  );
}

function withRecommendationValue(value: string): string {
  return validCard.replace('"retest-as-is"', `"${value}"`);
}

// oracle: TestParseScorecardStoredContract
test("negative: a retained card needs every required field and is never repaired", () => {
  const data = marshalNormalizedScorecard(
    withGrading(providerCard(validCard, "requested")),
  );
  assert.equal(storedCard(data).provider, "copilot");
  for (const field of [
    "provider",
    "requested_model",
    "reported_model",
    "asset",
    "scenario",
    "grading",
    "highest_risk",
    "top_fix",
    "recommendation",
    "evidence",
    "scores",
  ])
    for (const value of [null, ""]) {
      const raw = JSON.parse(data.toString("utf8"));
      raw[field] = value;
      assert.throws(
        () => storedCard(Buffer.from(JSON.stringify(raw))),
        Error,
        `${field}=${JSON.stringify(value)}`,
      );
    }
  const text = data.toString("utf8");
  for (const [name, invalid] of [
    ["fence", "```json\n" + text + "\n```"],
    ["prose", "result: " + text],
    ["format", text.replaceAll("copilot", "co\u200bpilot")],
    ["typo", text.replaceAll("retest-as-is", "retet-as-is")],
  ] as const)
    assert.throws(() => storedCard(Buffer.from(invalid, "utf8")), Error, name);
});

// oracle: TestParseScorecardAcceptsProviderOutputShapes
test("provider cards parse from bare, fenced and prose-wrapped output", () => {
  for (const [name, stdout] of [
    ["bare", validCard],
    ["fenced", "```json\n" + validCard + "\n```\n"],
    [
      "prose",
      "Here is the scorecard you asked for:\n\n" +
        validCard +
        "\n\nLet me know if you need anything else.",
    ],
    [
      "fenced inside prose",
      "Sure.\n\n```json\n" + validCard + "\n```\n\nDone.",
    ],
    ["leading prose with braces", "Context {unknown}:\n" + validCard],
    [
      "trailing prose with braces",
      validCard + "\nSee {rubric} for the criteria.",
    ],
    ["prose with a quote mark", "Here's the card:\n" + validCard],
  ] as const) {
    const card = providerCard(stdout);
    assert.deepEqual(
      [card.provider, card.requestedModel, card.reportedModel],
      ["copilot", "gpt-5.6-luna", "GPT-5.6 Luna"],
      name,
    );
    assert.equal(card.scores.workflow_completeness, 4, name);
    assert.equal(card.scores.routing_accuracy, 5, name);
    assert.equal(card.recommendation, "retest-as-is", name);
    assert.equal(card.scenario, "happy", name);
    assert.equal(JSON.parse(card.evidence).length, 2, name);
  }
});

test("provider-authored grading is ignored regardless of its shape", () => {
  const answer = JSON.parse(validCard);
  const expected = providerCard(JSON.stringify(answer));
  const stage = { provider: "claimed", requested_model: "untrusted" };
  for (const grading of [
    null,
    { method: "unknown-v1" },
    { method: "separate-provider-v1", subject: stage, grader: stage },
  ]) {
    const stdout = JSON.stringify({ ...answer, grading });
    assert.deepEqual(providerCard(stdout), expected);
  }
});

// oracle: TestParseScorecardRejectsProviderMismatchBeforeOtherValidation
test("negative: a provider mismatch is reported before an invalid recommendation", () => {
  const stdout = validCard
    .replace('"provider": "copilot"', '"provider": "claude"')
    .replace(
      '"recommendation": "retest-as-is"',
      '"recommendation": "not-valid"',
    );
  assert.throws(() => providerCard(stdout), {
    message: 'provider "claude" does not match expected provider "copilot"',
  });
});

// oracle: TestParseScorecardRejectsInvalidCards
test("negative: invalid provider cards are refused with the rule that failed", () => {
  const evidenceList = '["ran the pinned scenario", "step 6 skipped fan-out"]';
  const cases: [string, (s: string) => string, string][] = [
    [
      "different recommendation",
      (s) => s.replace('"retest-as-is"', '"revise-later"'),
      'recommendation "revise-later" is not one of revise-now, retest-as-is, stop',
    ],
    [
      "fractional score",
      (s) =>
        s.replace('"workflow_completeness": 4', '"workflow_completeness": 4.5'),
      "scores.workflow_completeness = 4.5, want an integer",
    ],
    [
      "score out of range",
      (s) => s.replace('"pressure_resilience": 4', '"pressure_resilience": 6'),
      "scores.pressure_resilience = 6, want 0 through 5",
    ],
    [
      "missing criterion",
      (s) => s.replace('"output_quality": 5,', ""),
      "scores.output_quality missing",
    ],
    [
      "unknown criterion",
      (s) =>
        s.replace(
          '"pressure_resilience": 4',
          '"pressure_resilience": 4, "vibes": 5',
        ),
      "scores has unknown criteria: vibes",
    ],
    [
      "empty top_fix",
      (s) =>
        s.replace('"top_fix": "Add one line to Step 0."', '"top_fix": " "'),
      "top_fix is empty",
    ],
    [
      "missing model",
      (s) => s.replace('"model": "GPT-5.6 Luna",', ""),
      "model is empty",
    ],
    [
      "empty model",
      (s) => s.replace('"model": "GPT-5.6 Luna"', '"model": " "'),
      "model is empty",
    ],
    [
      "missing evidence",
      (s) => s.replace(`"evidence": ${evidenceList},`, ""),
      "evidence is empty",
    ],
    [
      "null evidence",
      (s) => s.replace(evidenceList, "null"),
      "evidence is empty",
    ],
    [
      "empty evidence list",
      (s) => s.replace(evidenceList, "[]"),
      "evidence is empty",
    ],
    [
      "blank evidence string",
      (s) => s.replace(evidenceList, '" "'),
      "evidence is empty",
    ],
    [
      "no object",
      () => "No task content or asset was provided to evaluate.",
      "no JSON object in output",
    ],
    [
      "prose braces only",
      () => "Context {unknown}: nothing to evaluate.",
      "no JSON object in output",
    ],
    ["empty output", () => "", "no JSON object in output"],
    ["broken JSON", (s) => s.slice(0, -1) + ",}", "invalid JSON"],
    ["truncated object", (s) => s.slice(0, -1), "invalid JSON"],
    ["second object", (s) => s + "\n{}", "more than one JSON object in output"],
    [
      "second card",
      (s) => s + "\n\n" + s,
      "more than one JSON object in output",
    ],
  ];
  for (const [name, mutate, want] of cases)
    assert.throws(
      () => providerCard(mutate(validCard)),
      (error: unknown) =>
        error instanceof Error && error.message.includes(want),
      name,
    );
});

// oracle: TestParseScorecardResolvesFumbledRecommendations
// oracle: TestParseScorecardKeepsCanonicalRecommendationsDistinct
test("provider cards resolve fumbled recommendations and keep each canonical one", () => {
  for (const emitted of [
    "retet-as-is",
    "retetest-as-is",
    "ret\u200b\u200best-as-is",
    "RETEST-AS-IS",
    "retest as is",
    "re-test-as-is",
  ])
    assert.equal(
      providerCard(withRecommendationValue(emitted)).recommendation,
      "retest-as-is",
      emitted,
    );
  for (const want of Recommendations)
    assert.equal(
      providerCard(withRecommendationValue(want)).recommendation,
      want,
    );
});

// oracle: TestParseScorecardRejectsDifferentRecommendations
test("negative: provider cards refuse a recommendation that names a different answer", () => {
  for (const emitted of [
    "revise-later",
    "approve",
    "retry",
    "stop-now",
    "needs-work",
    "",
    "stop123",
    "s1t2o3p4",
    "stop\u{1f4a5}\u{1f4a5}\u{1f4a5}",
  ])
    assert.throws(
      () => providerCard(withRecommendationValue(emitted)),
      /^Error: recommendation ".*" is not one of revise-now, retest-as-is, stop$/su,
      emitted,
    );
});

const boundaries = ["provider", "stored"] as const;

/** Adds optional properties to the valid card and parses it at one boundary. */
function extensionCard(
  boundary: (typeof boundaries)[number],
  extra: string,
): Scorecard {
  let body = validCard.trim().replace(/\}$/, "") + extra + "}";
  if (boundary === "stored") {
    const grading = JSON.stringify({
      method: "separate-provider-v1",
      subject: { provider: "copilot", requested_model: "requested" },
      grader: { provider: "copilot", requested_model: "requested" },
    });
    body = body.replace(
      '"model": "GPT-5.6 Luna"',
      `"reported_model": "GPT-5.6 Luna", "requested_model": "requested", "grading": ${grading}`,
    );
    return storedCard(Buffer.from(body, "utf8"));
  }
  return providerCard(body, "requested");
}

/** Writes a card, reads it back as a retained card and checks the bytes hold. */
function roundTrip(card: Scorecard, label: string): string {
  const data = marshalNormalizedScorecard(withGrading(card));
  const again = parseStoredScorecardForAsset(
    data,
    card.provider,
    card.scenario,
    card.asset,
    skillKind,
  );
  assert.deepEqual(marshalNormalizedScorecard(again), data, label);
  return data.toString("utf8");
}

// oracle: TestScorecardExtensionsConfiguration
test("negative: only the three configurations parse, and an omitted one writes with_skill", () => {
  const valid = ['"with_skill"', '"without_skill"', '"old_skill"'];
  for (const boundary of boundaries)
    for (const value of [
      "",
      ...valid,
      "null",
      '""',
      '" "',
      '"WITH_SKILL"',
      '"with skill"',
      '"with_\\u200bskill"',
      '"unknown"',
      "0",
      "[]",
      "{}",
    ]) {
      const label = `${boundary}/${value}`;
      const extra = value === "" ? "" : `,"configuration":${value}`;
      if (value !== "" && !valid.includes(value)) {
        assert.throws(() => extensionCard(boundary, extra), Error, label);
        continue;
      }
      const written = JSON.parse(
        marshalNormalizedScorecard(extensionCard(boundary, extra)).toString(
          "utf8",
        ),
      );
      assert.equal(
        written.configuration,
        JSON.parse(value === "" ? '"with_skill"' : value),
        label,
      );
    }
});

// oracle: TestScorecardExtensionsCost
test("negative: costs parse only as omitted or nonnegative int64 values and round-trip", () => {
  const valid = ["", "0", "19", "9223372036854775807"];
  for (const boundary of boundaries)
    for (const field of ["duration_ms", "tokens"])
      for (const value of [
        ...valid,
        "null",
        '"1"',
        "1.5",
        "1.0",
        "1e2",
        "-1",
        "9223372036854775808",
        "true",
        "[]",
        "{}",
      ]) {
        const label = `${boundary}/${field}/${value}`;
        const extra = value === "" ? "" : `,"${field}":${value}`;
        if (!valid.includes(value)) {
          assert.throws(() => extensionCard(boundary, extra), Error, label);
          continue;
        }
        const text = roundTrip(extensionCard(boundary, extra), label);
        const line = new RegExp(`\\n  "${field}": ([^,\\n]*),?\\n`);
        assert.equal(text.match(line)?.[1] ?? "", value, label);
      }
});

// oracle: TestScorecardExtensionsEvidence
test("valid assertions, claims and bank feedback round-trip without changing the rubric", () => {
  const valid: Record<string, string[]> = {
    assertions: [
      "",
      "[]",
      '[{"id":"a","text":"observed outcome","passed":false,"evidence":"synthetic trace"},{"id":"b","text":"other outcome","passed":true,"evidence":"other trace"}]',
      '[{"id":"a","text":"observed outcome","passed":true,"evidence":{"turn":1,"quote":"q","reason":"r","actions":[]}}]',
      '[{"id":"a","text":"observed outcome","passed":true,"evidence":"synthetic trace"},{"id":"b","text":"other outcome","passed":false,"evidence":{"turn":1,"quote":"q","reason":"r","actions":[]}}]',
    ],
    claims: [
      "",
      "[]",
      '[{"text":"observed claim","verified":false,"evidence":"synthetic trace"},{"text":"other claim","verified":true,"evidence":"other trace"}]',
      '[{"text":"observed claim","verified":true,"evidence":{"turn":1,"quote":"q","reason":"r"}}]',
    ],
    bank_feedback: [
      "",
      "{}",
      '{"could_pass_wrong_output":[],"uncovered_outcomes":[],"unverifiable_assertions":[]}',
      '{"could_pass_wrong_output":["wrong"],"uncovered_outcomes":["missing"],"unverifiable_assertions":["unknown"]}',
    ],
  };
  for (const boundary of boundaries)
    for (const [field, values] of Object.entries(valid))
      for (const value of values) {
        const label = `${boundary}/${field}/${value}`;
        const card = extensionCard(
          boundary,
          value === "" ? "" : `,"${field}":${value}`,
        );
        const written = JSON.parse(roundTrip(card, label));
        if (value === "") assert.equal(field in written, false, label);
        else if (value !== "[]" && !value.includes(":[]"))
          assert.equal(JSON.stringify(written[field]), value, label);
        assert.equal(card.recommendation, "retest-as-is", label);
        assert.equal(card.scores.routing_accuracy, 5, label);
      }
});

// oracle: TestScorecardExtensionsEvidenceRejectsMalformed
test("negative: malformed assertions, claims and bank feedback are refused at both boundaries", () => {
  for (const boundary of boundaries)
    for (const field of ["assertions", "claims", "bank_feedback"]) {
      const values = ["null", "true", "1", '""', "[null]", '["text"]'];
      if (field === "bank_feedback") {
        values.push("[]");
        for (const name of [
          "could_pass_wrong_output",
          "uncovered_outcomes",
          "unverifiable_assertions",
        ])
          for (const value of [
            "null",
            "{}",
            '"text"',
            '[""]',
            '[" "]',
            "[null]",
            "[1]",
            "[false]",
          ])
            values.push(`{"${name}":${value}}`);
      } else {
        values.push("{}", "[{}]");
        const entry: Record<string, unknown> = {
          text: "outcome",
          evidence: "trace",
        };
        if (field === "assertions") entry.id = "a";
        entry[field === "assertions" ? "passed" : "verified"] = true;
        for (const [key, original] of Object.entries(entry)) {
          for (const bad of [null, "", " ", 1, [], {}]) {
            entry[key] = bad;
            values.push(JSON.stringify([entry]));
          }
          delete entry[key];
          values.push(JSON.stringify([entry]));
          entry[key] = original;
        }
      }
      for (const value of values)
        assert.throws(
          () => extensionCard(boundary, `,"${field}":${value}`),
          Error,
          `${boundary}/${field}/${value}`,
        );
    }
});

// oracle: TestSkillScorecardCriteria
test("negative: a skill card is graded on the skill rubric and both schemas require it", () => {
  const card = (names: readonly string[]) =>
    Buffer.from(
      JSON.stringify({
        provider: "claude",
        model: "m",
        asset: "skills/x/SKILL.md",
        scenario: "happy",
        scores: Object.fromEntries(names.map((name) => [name, 4])),
        evidence: "e",
        highest_risk: "r",
        top_fix: "f",
        recommendation: "stop",
      }),
    );
  const parse = (data: Buffer) =>
    parseScorecardForAsset("claude", "m", skillKind, data);
  assert.deepEqual(Object.keys(parse(card(Criteria)).scores), [...Criteria]);
  assert.throws(
    () => parse(card(["routing_accuracy", "tone"])),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes("scores.workflow_completeness missing"),
  );
  const required = (schema: Buffer): string[] =>
    JSON.parse(schema.toString("utf8")).properties.scores.required;
  assert.deepEqual(
    required(
      observationGraderSchema(
        {
          version: 1,
          asset: "skills/x/SKILL.md",
          scenario: "happy",
          bank_sha256: "",
          files: null,
          turns: ["t"],
          assertions: null,
        },
        "claude",
        "with_skill",
        AssetKind.Skill,
      ),
    ),
    [...Criteria],
  );
  for (const provider of ["codex", "claude"])
    assert.deepEqual(
      required(
        runScorecardSchema(
          provider,
          "skills/x/SKILL.md",
          "happy",
          "with_skill",
          AssetKind.Skill,
          null,
        ),
      ),
      [...Criteria],
      provider,
    );
});

test("negative: compactRaw validates and normalizes bare strings, whitespace, escapes, and rejects malformed raw JSON", () => {
  // Bare plain ASCII string, padded container, HTML-escaped characters, and lone surrogate.
  const html = text(base({ evidence: '  "a<b&c>d\\n\\u2028"  ' }));
  assert.ok(html.includes('"evidence": "a\\u003cb\\u0026c\\u003ed\\n\\u2028"'));

  const padded = text(
    base({ evidence: '  { "k" : [ 1 , true , null , "x\\"y\\\\z" ] }  ' }),
  );
  assert.ok(
    padded.includes(
      [
        '  "evidence": {',
        '    "k": [',
        "      1,",
        "      true,",
        "      null,",
        '      "x\\"y\\\\z"',
        "    ]",
        "  },",
      ].join("\n"),
    ),
  );

  const lone = text(base({ evidence: '"\ud800"' }));
  assert.ok(lone.includes('"evidence": "\ufffd"'));

  assert.ok(text(base({ evidence: "" })).includes('"evidence": null'));

  for (const invalidEvidence of [
    "   ",
    "{",
    "[1,]",
    '{"a":1,}',
    "01",
    "-01",
    "1.",
    "1e",
    '"unterminated',
    '"bad\ncontrol"',
    '"\\x"',
    '"\\u123g"',
    "{} {}",
    "tru",
  ]) {
    assert.throws(
      () => marshalNormalizedScorecard(base({ evidence: invalidEvidence })),
      /serialize scorecard|invalid JSON|MarshalJSON/,
      JSON.stringify(invalidEvidence),
    );
  }
});
