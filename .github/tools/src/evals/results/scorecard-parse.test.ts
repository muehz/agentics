import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { AssetKind } from "./kind.ts";
import {
  citationEvidenceShape,
  decodeRubricCheck,
  emptyEvidence,
  evidenceText,
  parseStoredScorecard,
  parseStoredScorecardForAsset,
} from "./scorecard-parse.ts";
import { Criteria, marshalNormalizedScorecard } from "./scorecard.ts";
import { testScorecard } from "./testing.ts";

// The tests pin diagnostics and retained field spellings for fixed input bytes.

type Part = string | Buffer;

const defaultGrading = JSON.stringify({
  method: "separate-provider-v1",
  subject: { provider: "codex", requested_model: "m" },
  grader: { provider: "codex", requested_model: "m" },
});

/** Builds a stored card; an undefined override omits the property. */
function card(overrides: Record<string, Part | undefined> = {}): Buffer {
  const fields: Record<string, Part | undefined> = {
    provider: '"codex"',
    requested_model: '"m"',
    reported_model: '"r"',
    asset: '"a"',
    scenario: '"s"',
    grading: defaultGrading,
    scores: scores(),
    evidence: '"e"',
    highest_risk: '"h"',
    top_fix: '"f"',
    recommendation: '"stop"',
    ...overrides,
  };
  const parts: Buffer[] = [];
  for (const [key, value] of Object.entries(fields))
    if (value !== undefined)
      parts.push(
        Buffer.from(`${parts.length ? "," : ""}"${key}":`),
        Buffer.from(value),
      );
  return Buffer.concat([Buffer.from("{"), ...parts, Buffer.from("}")]);
}

function scores(first: Part = "5", rest = "5"): Buffer {
  return Buffer.concat([
    Buffer.from('{"routing_accuracy":'),
    Buffer.from(first),
    Buffer.from(
      Criteria.slice(1)
        .map((name) => `,"${name}":${rest}`)
        .join("") + "}",
    ),
  ]);
}

interface Expect {
  scenario?: string;
  asset?: string;
}

function parse(data: Part, expect: Expect = {}) {
  return parseStoredScorecardForAsset(
    Buffer.from(data),
    "codex",
    expect.scenario ?? "s",
    expect.asset ?? "a",
    () => AssetKind.Skill,
  );
}

function failure(data: Part, expect: Expect = {}): string {
  try {
    parse(data, expect);
  } catch (error) {
    return (error as Error).message;
  }
  return "";
}

function refuses(cases: readonly (readonly [Part, string, Expect?])[]): void {
  for (const [data, expected, expect] of cases)
    assert.equal(failure(data, expect), expected, Buffer.from(data).toString());
}

const assertionType =
  'struct { ID string "json:\\"id\\""; Text string "json:\\"text\\""; Passed *bool "json:\\"passed\\""; Evidence jsontext.Value "json:\\"evidence\\"" }';
const claimType =
  'struct { Text string "json:\\"text\\""; Verified *bool "json:\\"verified\\""; Evidence jsontext.Value "json:\\"evidence\\"" }';
const feedbackType =
  'struct { CouldPassWrongOutput jsontext.Value "json:\\"could_pass_wrong_output\\""; UncoveredOutcomes jsontext.Value "json:\\"uncovered_outcomes\\""; UnverifiableAssertions jsontext.Value "json:\\"unverifiable_assertions\\"" }';
const storedType =
  'struct { results.RawScorecard; RequestedModel string "json:\\"requested_model\\""; ReportedModel string "json:\\"reported_model\\"" }';
const digest = (c: string) => c.repeat(64);
const binding = `{"rubric_sha256":"${digest("1")}","inputs_sha256":"${digest("2")}","case_sha256":"${digest("3")}","transcript_sha256":"${digest("4")}","bank_sha256":"${digest("5")}"}`;
const golden = (name: string) =>
  readFileSync(new URL(`../compare/fixtures/golden/${name}`, import.meta.url));

test("a card written by the normalized writer parses back to the same model", () => {
  const written = testScorecard();
  const parsed = parseStoredScorecard(
    marshalNormalizedScorecard(written),
    written.provider,
    written.scenario,
    written.asset,
    AssetKind.Skill,
  );
  assert.deepEqual(parsed, { ...written, configuration: "with_skill" });
  assert.equal(parsed.grading?.method, "separate-provider-v1");
});

test("retained rubric checks reject incompatible versions and malformed dispositions", () => {
  const gaps = Criteria.map((criterion) => ({
    criterion,
    code: "missing_criterion",
  }));
  const valid = {
    version: 1,
    unit: "scenario",
    reads: "observed",
    records: {},
    gaps,
  };
  const stored = (check: unknown) =>
    card({ rubric_check: JSON.stringify(check) });
  assert.deepEqual(parse(stored(valid)).rubricCheck, valid);
  const unresolved = {
    ...valid,
    gaps: [
      { criterion: null, code: "unknown_criterion" },
      { criterion: "routing_accuracy", code: "unresolved" },
      ...gaps,
    ],
  };
  assert.deepEqual(parse(stored(unresolved)).rubricCheck, unresolved);
  for (const version of [0, 2, "1", null, undefined])
    assert.equal(
      failure(stored({ ...valid, version })),
      "unsupported rubric_check version",
    );
  for (const check of [
    null,
    { ...valid, unit: "" },
    { ...valid, unit: "chunk-00" },
    { ...valid, reads: true },
    { ...valid, gaps: null },
    { ...valid, chunk_count: 2 },
    {
      ...valid,
      gaps: [
        ...gaps.slice(1),
        { criterion: "unknown_key", code: "unresolved" },
      ],
    },
    { ...valid, gaps: [...gaps, { criterion: null, code: "unresolved" }] },
    { ...valid, gaps: gaps.slice(1) },
    { ...valid, gaps: [...gaps, gaps[0]] },
    {
      ...valid,
      gaps: [
        { criterion: "routing_accuracy", code: "private text" },
        ...gaps.slice(1),
      ],
    },
    { ...valid, records: { routing_accuracy: {} } },
    { ...valid, extra: "private text" },
  ])
    assert.equal(failure(stored(check)), "invalid rubric_check");
});

test("a syntax error inside a retained rubric check never repeats its text", () => {
  const repeated = '"unlisted source":1,"unlisted source":2';
  for (const check of [
    `{${repeated}}`,
    `{"version":1,"records":{"a":[{${repeated}}]}}`,
    '{"version":Z}',
  ]) {
    assert.equal(
      failure(card({ rubric_check: check })),
      "invalid JSON: invalid rubric_check",
    );
    assert.throws(() => decodeRubricCheck(Buffer.from(check)), {
      message: "invalid rubric_check",
    });
  }
  // Members after the check, scalar or object, keep the exact diagnostic.
  for (const check of ["null", "{}"])
    assert.equal(
      failure(card({ rubric_check: `${check},"later":1,"later":2` })),
      'invalid JSON: duplicate JSON property "later"',
    );
});

test("retained rubric parents require complete distinct summaries without private records", () => {
  const first = {
    unit: "chunk-01",
    reads: "observed",
    supported: Criteria,
    gaps: [],
  };
  const second = { ...first, unit: "chunk-02" };
  const parent = { version: 1, chunk_count: 2, chunks: [first, second] };
  const stored = (check: unknown) =>
    card({ rubric_check: JSON.stringify(check) });
  assert.deepEqual(parse(stored(parent)).rubricCheck, parent);
  for (const check of [
    { ...parent, chunks: [first] },
    { ...parent, chunks: [first, first] },
    { ...parent, chunks: [], chunk_count: 0 },
    { ...parent, records: {} },
    { ...parent, chunks: [first, { ...second, records: {} }] },
    {
      ...parent,
      chunks: [first, { ...second, supported: [...Criteria, Criteria[0]] }],
    },
    { ...parent, chunks: [first, { ...second, supported: Criteria.slice(1) }] },
    {
      ...parent,
      chunks: [
        first,
        {
          ...second,
          gaps: [{ criterion: "routing_accuracy", code: "reader_partial" }],
        },
      ],
    },
  ])
    assert.equal(failure(stored(check)), "invalid rubric_check");
});

test("observed usage requires nonempty retained groups with unique, known keys and exact counts", () => {
  for (const observed_usage of [
    "{}",
    "null",
    "[]",
    '"bad"',
    '{"subject":{}}',
    '{"grader":null}',
    '{"subject":[]}',
    '{"subject":{"tokens":0},"unexpected":{"turns":1}}',
    '{"grader":{"turns":1,"Tokens":2}}',
    '{"subject":{"turns":1},"subject":{"turns":2}}',
    '{"grader":{"tokens":1,"tokens":2}}',
    '{"subject":{"turns":0}},"observed_usage":{"grader":{"turns":2}}',
    ...[
      "null",
      "true",
      '"1"',
      "{}",
      "[]",
      "-1",
      "1.0",
      "1e0",
      "9223372036854775808",
    ].map((value) => `{"subject":{"input_tokens":${value}}}`),
  ]) {
    assert.throws(
      () => parse(card({ observed_usage })),
      /observed_usage|duplicate JSON property/,
      observed_usage,
    );
  }
  assert.throws(
    () =>
      parse(card({ observed_usage: '{"subject":{"turns":1,"__proto__":0}}' })),
    { message: 'observed_usage.subject has unknown field "__proto__"' },
  );
  assert.throws(
    () =>
      parse(
        card({
          observed_usage: '{"subject":{"turns":1},"__proto__":{"turns":2}}',
        }),
      ),
    { message: 'observed_usage has unknown field "__proto__"' },
  );
  assert.throws(
    () => parse(card({ observed_usage: '{"__proto__":{"turns":2}}' })),
    { message: 'observed_usage has unknown field "__proto__"' },
  );
});

test("observed usage checks role totals and requires exactly the representable combined total", () => {
  const both = '{"subject":{"tokens":9007199254740993},"grader":{"tokens":2}}';
  const overflow =
    '{"subject":{"tokens":9223372036854775807},"grader":{"tokens":1}}';
  const split =
    '{"subject":{"input_tokens":1,"output_tokens":2},"grader":{"tokens":2}}';
  for (const [observed_usage, tokens] of [
    ['{"subject":{"input_tokens":10,"tokens":5}}', undefined],
    ['{"grader":{"output_tokens":10,"tokens":5}}', undefined],
    ['{"subject":{"input_tokens":3,"output_tokens":2,"tokens":6}}', undefined],
    ['{"grader":{"tokens":1}}', "1"],
    [both, undefined],
    [both, "9007199254740994"],
    [overflow, "0"],
    [split, "5"],
  ] as const) {
    assert.throws(
      () => parse(card({ observed_usage, tokens })),
      /observed_usage/,
      observed_usage,
    );
  }
  for (const [observed_usage, tokens, expected] of [
    [
      both,
      "9007199254740995",
      { subject: { tokens: 9007199254740993n }, grader: { tokens: 2n } },
    ],
    [
      overflow,
      undefined,
      { subject: { tokens: 9223372036854775807n }, grader: { tokens: 1n } },
    ],
    [
      split,
      undefined,
      {
        subject: { input_tokens: 1n, output_tokens: 2n },
        grader: { tokens: 2n },
      },
    ],
    ['{"grader":{"turns":0}}', undefined, { grader: { turns: 0n } }],
    [
      '{"subject":{"tokens":0},"grader":{"tokens":0}}',
      "0",
      { subject: { tokens: 0n }, grader: { tokens: 0n } },
    ],
  ] as const) {
    const retained = parse(card({ observed_usage, tokens }));
    assert.deepEqual(retained.observedUsage, expected);
    assert.equal(retained.tokens, tokens === undefined ? null : BigInt(tokens));
    assert.deepEqual(parse(marshalNormalizedScorecard(retained)), retained);
  }
});

test("retained grading records both stage identities with optional runtime models", () => {
  const grading = {
    method: "separate-provider-v1",
    subject: { provider: "codex", requested_model: "m", resolved_model: "s" },
    grader: { provider: "codex", requested_model: "m" },
  };
  const parsed = parse(card({ grading: JSON.stringify(grading) }));
  assert.deepEqual(parsed.grading, grading);
  assert.equal(parsed.requestedModel, "m");
  assert.equal(parsed.reportedModel, "r");
});

test("the retained reader refuses malformed explicit grading provenance", () => {
  const stage = { provider: "codex", requested_model: "m" };
  const valid = {
    method: "separate-provider-v1",
    subject: stage,
    grader: stage,
  };
  for (const grading of [
    null,
    [],
    {},
    { ...valid, method: 1 },
    { ...valid, method: "self-graded-v1" },
    { ...valid, method: "other-v1" },
    { ...valid, subject: undefined },
    { ...valid, grader: null },
    { ...valid, subject: { provider: "codex" } },
    { ...valid, grader: { requested_model: "m" } },
    { ...valid, grader: { ...stage, provider: " " } },
    { ...valid, subject: { ...stage, resolved_model: null } },
    { ...valid, grader: { ...stage, resolved_model: 10 } },
    { ...valid, extra: true },
  ]) {
    const encoded = JSON.stringify(grading);
    assert.throws(() => parse(card({ grading: encoded })), /grading/, encoded);
  }
});

test("negative: retained model-scored non-observation cards require separate-provider-v1 grading, while observation cards exempt omitted grading", () => {
  assert.throws(
    () => parse(card({ grading: undefined })),
    (error: unknown) =>
      error instanceof Error &&
      /grading/.test(error.message) &&
      /separate-provider-v1/.test(error.message),
  );
  const observed = parse(card({ observation: binding, grading: undefined }));
  assert.equal(observed.grading, undefined);
  assert.throws(
    () =>
      parse(
        card({
          observation: binding,
          grading: JSON.stringify({
            method: "self-graded-v1",
            subject: { provider: "codex", requested_model: "m" },
            grader: { provider: "codex", requested_model: "m" },
          }),
        }),
      ),
    /grading/,
  );
});

test("Go-written cards round-trip through parse and write byte for byte", () => {
  // An omitted configuration parses as with_skill, so only the full card,
  // which states it, round-trips without clearing it again.
  for (const name of [
    "scorecard-full.json",
    "scorecard-minimal.json",
    "scorecard-escapes.json",
    "scorecard-duration-zero.json",
  ]) {
    const data = golden(name);
    const parsed = parseStoredScorecard(
      data,
      "codex",
      "happy",
      "skills/x/SKILL.md",
      AssetKind.Skill,
    );
    assert.equal(parsed.configuration, "with_skill");
    const stated = data.includes('"configuration"');
    assert.deepEqual(
      marshalNormalizedScorecard({
        ...parsed,
        configuration: stated ? parsed.configuration : "",
      }),
      data,
      name,
    );
  }
});

test("every optional field decodes into the scorecard model", () => {
  const parsed = parse(
    card({
      artifacts:
        '[{"file":"f","source":"s","path":"p","assertion_id":"A1","present":true,"bytes":9007199254740993,"sha256":"x","matches":false}]',
      observation: binding,
      assertions:
        '[{"id":"A1","text":"t","passed":true,"evidence":"q"},{"ID":"A2","TEXT":"u","Passed":false,"Evidence":{"turn":1},"extra":1}]',
      claims: '[{"text":"c","verified":true,"evidence":"z","x":1}]',
      bank_feedback:
        '{"could_pass_wrong_output":["x"],"UNCOVERED_OUTCOMES":["y"],"zz":1}',
      duration_ms: "-0",
      tokens: "9223372036854775807",
      configuration: ' "old_skill" ',
    }),
  );
  assert.deepEqual(parsed.artifacts, [
    {
      file: "f",
      source: "s",
      path: "p",
      assertion_id: "A1",
      present: true,
      bytes: 9007199254740993n,
      sha256: "x",
      matches: false,
    },
  ]);
  assert.equal(parsed.observation?.rubric_sha256, digest("1"));
  assert.equal(parsed.observation?.bank_sha256, digest("5"));
  assert.deepEqual(parsed.assertions, [
    { id: "A1", text: "t", passed: true, evidence: '"q"' },
    { id: "A2", text: "u", passed: false, evidence: '{"turn":1}' },
  ]);
  assert.deepEqual(parsed.claims, [
    { text: "c", verified: true, evidence: '"z"' },
  ]);
  assert.deepEqual(parsed.bankFeedback, {
    couldPassWrongOutput: ["x"],
    uncoveredOutcomes: ["y"],
    unverifiableAssertions: [],
  });
  assert.equal(parsed.durationMs, 0n);
  assert.equal(parsed.tokens, 9223372036854775807n);
  assert.equal(parsed.configuration, "old_skill");
  assert.equal(parsed.requestedModel, "m");
  assert.equal(parsed.reportedModel, "r");
  assert.deepEqual(
    parse(card({ tokens: "0", bank_feedback: "{}" })).bankFeedback,
    {
      couldPassWrongOutput: [],
      uncoveredOutcomes: [],
      unverifiableAssertions: [],
    },
  );
});

test("struct names fold case, unknown names are ignored and the stored model wins", () => {
  const upper = parse(
    card({ provider: undefined, PROVIDER: '"codex"', extra: "{}" }),
  );
  assert.equal(upper.provider, "codex");
  // Go's simple folding maps U+212A KELVIN SIGN to k and U+017F LONG S to s.
  assert.equal(
    failure(card({ tokens: undefined, "to\u212aens": "-1" })),
    "tokens must be a nonnegative int64",
  );
  assert.equal(
    parse(card({ scenario: undefined, "\u017fcenario": '"s"' })).scenario,
    "s",
  );
  assert.equal(
    parse(card({ Configuration: '"without_skill"' })).configuration,
    "without_skill",
  );
  assert.equal(parse(card({ model: '"x"' })).reportedModel, "r");
  assert.equal(parse(card({ model: "null" })).reportedModel, "r");
  assert.equal(parse(card(), { asset: "" }).asset, "a");
  assert.deepEqual(parse(card({ scores: scores("-0", "-0") })).scores, {
    routing_accuracy: 0,
    workflow_completeness: 0,
    reference_utilization: 0,
    output_quality: 0,
    boundary_discipline: 0,
    pressure_resilience: 0,
  });
  assert.equal(
    parse(
      card({
        scores: Buffer.from(
          `{"\\u0072outing_accuracy":4${Criteria.slice(1)
            .map((name) => `,"${name}":5`)
            .join("")}}`,
        ),
      }),
    ).scores.routing_accuracy,
    4,
  );
  assert.equal(parse(Buffer.from(` \n${card()}\n `)).scenario, "s");
});

test("negative: scores accept only integer spellings from 0 through 5", () => {
  refuses([
    [
      card({ scores: scores("4.0") }),
      "scores.routing_accuracy = 4.0, want an integer",
    ],
    [
      card({ scores: scores("4e0") }),
      "scores.routing_accuracy = 4e0, want an integer",
    ],
    [
      card({ scores: scores("1E0") }),
      "scores.routing_accuracy = 1E0, want an integer",
    ],
    [
      card({ scores: scores("-0.0") }),
      "scores.routing_accuracy = -0.0, want an integer",
    ],
    [
      card({ scores: scores('"4"') }),
      'scores.routing_accuracy = "4", want an integer',
    ],
    [
      card({ scores: scores("null") }),
      "scores.routing_accuracy = null, want an integer",
    ],
    [
      card({ scores: scores("true") }),
      "scores.routing_accuracy = true, want an integer",
    ],
    [
      card({ scores: scores("1e400") }),
      "scores.routing_accuracy = 1e400, want an integer",
    ],
    [
      card({ scores: scores("99999999999999999999") }),
      "scores.routing_accuracy = 99999999999999999999, want an integer",
    ],
    [
      card({ scores: scores("-99999999999999999999") }),
      "scores.routing_accuracy = -99999999999999999999, want an integer",
    ],
    [
      card({ scores: scores("-1") }),
      "scores.routing_accuracy = -1, want 0 through 5",
    ],
    [
      card({ scores: scores("6") }),
      "scores.routing_accuracy = 6, want 0 through 5",
    ],
    [
      card({ scores: scores("5", "9") }),
      "scores.workflow_completeness = 9, want 0 through 5",
    ],
  ]);
});

test("negative: score messages print the retained token, escapes and spacing intact", () => {
  refuses([
    [
      card({ scores: scores('"\\u0034"') }),
      'scores.routing_accuracy = "\\u0034", want an integer',
    ],
    [
      card({ scores: scores('"\\u00E9"') }),
      'scores.routing_accuracy = "\\u00E9", want an integer',
    ],
    [
      card({ scores: scores('"a\\/b"') }),
      'scores.routing_accuracy = "a\\/b", want an integer',
    ],
    [
      card({ scores: scores('"é\\/<"') }),
      'scores.routing_accuracy = "é\\/<", want an integer',
    ],
    [
      card({ scores: scores('"\\u0000"') }),
      'scores.routing_accuracy = "\\u0000", want an integer',
    ],
    [
      card({ scores: scores('{ "a" : "A" }') }),
      'scores.routing_accuracy = { "a" : "A" }, want an integer',
    ],
    [
      card({ scores: scores("[ 1 , 2 ]") }),
      "scores.routing_accuracy = [ 1 , 2 ], want an integer",
    ],
    [
      card({ scores: scores('{"a":1,"A":2}') }),
      'scores.routing_accuracy = {"a":1,"A":2}, want an integer',
    ],
  ]);
  const malformed = Buffer.from([0x22, 0x61, 0xff, 0xc3, 0x28, 0x22]);
  assert.equal(
    Buffer.from(
      encodeByteString(failure(card({ scores: scores(malformed) }))),
    ).toString("hex"),
    "73636f7265732e726f7574696e675f6163637572616379203d202261ffc328222c2077616e7420616e20696e7465676572",
  );
});

test("negative: missing and unknown criteria are refused, unknown names sorted by bytes", () => {
  const without = `{${Criteria.slice(1)
    .map((name) => `"${name}":5`)
    .join(",")}}`;
  refuses([
    [card({ scores: without }), "scores.routing_accuracy missing"],
    [card({ scores: undefined }), "scores.routing_accuracy missing"],
    [card({ scores: "null" }), "scores.routing_accuracy missing"],
    [card({ scores: '{"zz":1}' }), "scores.routing_accuracy missing"],
    [
      card({
        scores: scores()
          .toString()
          .replace("routing_accuracy", "ROUTING_ACCURACY"),
      }),
      "scores.routing_accuracy missing",
    ],
    [
      card({ scores: scores().toString().slice(0, -1) + ',"b":1,"a":2}' }),
      "scores has unknown criteria: a, b",
    ],
    [
      card({
        scores: scores().toString().slice(0, -1) + ',"ROUTING_ACCURACY":1}',
      }),
      "scores has unknown criteria: ROUTING_ACCURACY",
    ],
    [
      card({
        scores: scores().toString().slice(0, -1) + ',"é":1,"Z":1,"a":1,"_":1}',
      }),
      "scores has unknown criteria: Z, _, a, é",
    ],
  ]);
});

test("negative: costs accept only an omitted value or a nonnegative int64", () => {
  for (const value of [
    "-1",
    "1.5",
    "1.0",
    "1e3",
    "9223372036854775808",
    "-9223372036854775808",
    "null",
    '"1"',
    "true",
  ])
    assert.equal(
      failure(card({ duration_ms: value })),
      "duration_ms must be a nonnegative int64",
      value,
    );
  assert.equal(
    failure(card({ tokens: "-1" })),
    "tokens must be a nonnegative int64",
  );
  assert.equal(
    failure(card({ tokens: "-1", duration_ms: "-1" })),
    "duration_ms must be a nonnegative int64",
  );
  assert.equal(
    parse(card({ duration_ms: "9223372036854775807" })).durationMs,
    9223372036854775807n,
  );
  assert.equal(parse(card({ duration_ms: "0" })).durationMs, 0n);
  assert.equal(parse(card()).durationMs, null);
});

test("negative: explicit null is refused only where Go distinguishes it", () => {
  refuses([
    [card({ assertions: "null" }), "assertions must not be null"],
    [card({ claims: "null" }), "claims must not be null"],
    [card({ bank_feedback: "null" }), "bank_feedback must not be null"],
    [
      card({ bank_feedback: '{"uncovered_outcomes":null}' }),
      "bank_feedback.uncovered_outcomes must not be null",
    ],
    [card({ artifacts: "null" }), "invalid artifact records"],
    [card({ observation: "null" }), "invalid observation binding"],
    [
      card({ configuration: "null" }),
      'configuration "" is not with_skill, without_skill, or old_skill',
    ],
    [
      card({ provider: "null" }),
      'provider "" does not match expected provider "codex"',
    ],
    [card({ reported_model: "null" }), "model is empty"],
    [
      Buffer.from("null"),
      'provider "" does not match expected provider "codex"',
    ],
  ]);
});

test("negative: duplicate properties fold case where Go decodes structs", () => {
  refuses([
    [
      card({ Provider: '"codex"' }),
      'invalid JSON: duplicate JSON property "Provider"',
    ],
    [
      card({
        scores: scores().toString().slice(0, -1) + ',"routing_accuracy":1}',
      }),
      'invalid JSON: duplicate JSON property "routing_accuracy"',
    ],
    [
      card({ scores: '{"routing_accuracy":5,"\\u0072outing_accuracy":4}' }),
      'invalid JSON: duplicate JSON property "routing_accuracy"',
    ],
    [
      card({
        assertions:
          '[{"id":"A","text":"t","passed":true,"evidence":"e","Evidence":"f"}]',
      }),
      'invalid JSON: duplicate JSON property "Evidence"',
    ],
    [
      card({
        assertions:
          '[{"id":"A","text":"t","passed":true,"evidence":{"a":1,"A":2}}]',
      }),
      'invalid JSON: duplicate JSON property "A"',
    ],
    [
      card({ artifacts: '[{"file":"f","FILE":"g"}]' }),
      'invalid JSON: duplicate JSON property "FILE"',
    ],
    [
      '{"provider":1,"Provider":2}',
      'invalid JSON: duplicate JSON property "Provider"',
    ],
    [
      Buffer.concat([card(), Buffer.from(" {}")]),
      "invalid JSON: expected exactly one JSON value",
    ],
    ["{", "invalid JSON: unexpected end of JSON input"],
    [
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), card()]),
      "invalid JSON: invalid character '\\ufeff' looking for beginning of value",
    ],
    [
      card({ duration_ms: "00" }),
      "invalid JSON: invalid character '0' after object key:value pair",
    ],
  ]);
  // Top-level evidence is not a struct, so differently cased names coexist.
  assert.equal(
    parse(card({ evidence: '{"a":1,"A":2}' })).evidence,
    '{"a":1,"A":2}',
  );
});

test("negative: type mismatches report Go's decoder messages", () => {
  refuses([
    [
      "[]",
      `invalid JSON: json: cannot unmarshal array into Go value of type ${storedType}`,
    ],
    [
      '"x"',
      `invalid JSON: json: cannot unmarshal string into Go value of type ${storedType}`,
    ],
    [
      "1",
      `invalid JSON: json: cannot unmarshal number into Go value of type ${storedType}`,
    ],
    [
      "true",
      `invalid JSON: json: cannot unmarshal bool into Go value of type ${storedType}`,
    ],
    [
      card({ scores: "5" }),
      "invalid JSON: json: cannot unmarshal number into Go struct field .scores of type map[string]jsontext.Value",
    ],
    [
      card({ scores: "[]" }),
      "invalid JSON: json: cannot unmarshal array into Go struct field .scores of type map[string]jsontext.Value",
    ],
    [
      card({ provider: "true" }),
      "invalid JSON: json: cannot unmarshal bool into Go struct field .provider of type string",
    ],
    [
      card({ provider: undefined, PROVIDER: "1" }),
      "invalid JSON: json: cannot unmarshal number into Go struct field .PROVIDER of type string",
    ],
    [
      card({ model: "1" }),
      "invalid JSON: json: cannot unmarshal number into Go struct field .model of type string",
    ],
    [
      card({ requested_model: "{}" }),
      "invalid JSON: json: cannot unmarshal object into Go struct field .requested_model of type string",
    ],
    [
      card({ provider: "1", scores: "5" }),
      "invalid JSON: json: cannot unmarshal number into Go struct field .provider of type string",
    ],
    [
      card({ scores: "5", top_fix: "1" }),
      "invalid JSON: json: cannot unmarshal number into Go struct field .scores of type map[string]jsontext.Value",
    ],
    [
      card({ configuration: "1" }),
      "configuration: json: cannot unmarshal number into Go value of type string",
    ],
    [
      card({ configuration: "[]" }),
      "configuration: json: cannot unmarshal array into Go value of type string",
    ],
    [
      card({ configuration: "false" }),
      "configuration: json: cannot unmarshal bool into Go value of type string",
    ],
    [
      card({ assertions: "{}" }),
      `assertions: json: cannot unmarshal object into Go value of type []${assertionType}`,
    ],
    [
      card({ assertions: "[1]" }),
      `assertions: json: cannot unmarshal number into .0 of type ${assertionType}`,
    ],
    [
      card({ assertions: '["x"]' }),
      `assertions: json: cannot unmarshal string into .0 of type ${assertionType}`,
    ],
    [
      card({ assertions: '[{"id":1}]' }),
      "assertions: json: cannot unmarshal number into Go struct field .0.id of type string",
    ],
    [
      card({ assertions: '[{"ID":1}]' }),
      "assertions: json: cannot unmarshal number into Go struct field .0.ID of type string",
    ],
    [
      card({ assertions: '[{"id":1,"text":2}]' }),
      "assertions: json: cannot unmarshal number into Go struct field .0.id of type string",
    ],
    [
      card({ assertions: '[{"id":"A","passed":"yes"}]' }),
      "assertions: json: cannot unmarshal string into Go struct field .0.passed of type bool",
    ],
    [
      card({
        assertions:
          '[{"id":"A","text":"t","passed":true,"evidence":"e"},{"text":{}}]',
      }),
      "assertions: json: cannot unmarshal object into Go struct field .1.text of type string",
    ],
    [
      card({ claims: "1" }),
      `claims: json: cannot unmarshal number into Go value of type []${claimType}`,
    ],
    [
      card({ claims: "[1]" }),
      `claims: json: cannot unmarshal number into .0 of type ${claimType}`,
    ],
    [
      card({ claims: '[{"text":"c","verified":"y","evidence":"e"}]' }),
      "claims: json: cannot unmarshal string into Go struct field .0.verified of type bool",
    ],
    [
      card({ bank_feedback: "[]" }),
      `bank_feedback: json: cannot unmarshal array into Go value of type ${feedbackType}`,
    ],
    [
      card({ bank_feedback: '"x"' }),
      `bank_feedback: json: cannot unmarshal string into Go value of type ${feedbackType}`,
    ],
    [
      card({ bank_feedback: '{"uncovered_outcomes":5}' }),
      "bank_feedback.uncovered_outcomes: json: cannot unmarshal number into Go value of type []string",
    ],
    [
      card({ bank_feedback: '{"could_pass_wrong_output":["a",{}]}' }),
      "bank_feedback.could_pass_wrong_output: json: cannot unmarshal object into .1 of type string",
    ],
  ]);
});

test("negative: assertions, claims and bank feedback require their fields", () => {
  const requires =
    "assertions[0] requires nonblank id, text, evidence, and explicit passed boolean";
  const element = (fields: string) => card({ assertions: `[{${fields}}]` });
  refuses([
    [element('"id":"A","text":"t","evidence":"e"'), requires],
    [element('"id":"A","text":"t","passed":null,"evidence":"e"'), requires],
    [element('"id":null,"text":"t","passed":true,"evidence":"e"'), requires],
    [element('"id":"A","text":" ","passed":true,"evidence":"e"'), requires],
    [element('"id":"A","text":"t","passed":true'), requires],
    [element('"id":"A","text":"t","passed":true,"evidence":1'), requires],
    [element('"id":"A","text":"t","passed":true,"evidence":" "'), requires],
    [
      element('"id":"A","text":"t","passed":true,"evidence":"\u00a0"'),
      requires,
    ],
    [element('"id":"A","text":"t","passed":true,"evidence":{}'), requires],
    [element('"id":"A","text":"t","passed":true,"evidence":null'), requires],
    [element('"id":"A","text":"t","passed":true,"evidence":["x"]'), requires],
    [card({ assertions: "[null]" }), requires],
    [
      card({ claims: '[{"text":"c","evidence":"e"}]' }),
      "claims[0] requires nonblank text, evidence, and explicit verified boolean",
    ],
    [
      card({ claims: '[{"text":"c","verified":true,"evidence":0}]' }),
      "claims[0] requires nonblank text, evidence, and explicit verified boolean",
    ],
    [
      card({
        claims:
          '[{"text":"c","verified":true,"evidence":"e"},{"text":" ","verified":false,"evidence":"e"}]',
      }),
      "claims[1] requires nonblank text, evidence, and explicit verified boolean",
    ],
    [
      card({ bank_feedback: '{"unverifiable_assertions":["a"," "]}' }),
      "bank_feedback.unverifiable_assertions[1] must be a nonblank string",
    ],
    [
      card({ bank_feedback: '{"UNCOVERED_OUTCOMES":[" "]}' }),
      "bank_feedback.uncovered_outcomes[0] must be a nonblank string",
    ],
    [
      card({ bank_feedback: '{"uncovered_outcomes":[null]}' }),
      "bank_feedback.uncovered_outcomes[0] must be a nonblank string",
    ],
  ]);
  // A citation object's numbers stay raw, so an overflow does not empty it.
  assert.equal(
    parse(element('"id":"A","text":"t","passed":true,"evidence":{"a":1e999}'))
      .assertions[0]!.evidence,
    '{"a":1e999}',
  );
});

test("negative: artifact and observation records decode strictly", () => {
  const artifact =
    '"file":"f","source":"s","path":"p","assertion_id":"A","present":true,"matches":true';
  const requires =
    "artifacts[0] requires file, source, path, assertion_id, and explicit present and matches booleans";
  refuses([
    [card({ artifacts: '[{"file":"f","zz":1}]' }), "invalid artifact records"],
    [card({ artifacts: '[{"bytes":"x"}]' }), "invalid artifact records"],
    [
      card({ artifacts: `[{${artifact},"bytes":1.5}]` }),
      "invalid artifact records",
    ],
    [card({ artifacts: "{}" }), "invalid artifact records"],
    [
      card({ artifacts: `[{${artifact.replace('"present":true,', "")}}]` }),
      requires,
    ],
    [card({ artifacts: `[{${artifact.replace("true", "null")}}]` }), requires],
    [card({ artifacts: `[{${artifact.replace('"f"', '" "')}}]` }), requires],
    [card({ artifacts: "[null]" }), requires],
    [card({ observation: '{"zz":1}' }), "invalid observation binding"],
    [
      card({ observation: '{"rubric_sha256":1}' }),
      "invalid observation binding",
    ],
    [card({ observation: "[]" }), "invalid observation binding"],
    [card({ observation: "{}" }), "invalid observation digest"],
    [
      card({ observation: '{"rubric_sha256":null}' }),
      "invalid observation digest",
    ],
    [
      card({ observation: binding.replace(digest("1"), digest("A")) }),
      "invalid observation digest",
    ],
    [
      card({ observation: binding.replace(digest("5"), digest("5").slice(1)) }),
      "invalid observation digest",
    ],
    [
      card({
        observation: binding.replace(digest("5"), digest("5").slice(1) + "g"),
      }),
      "invalid observation digest",
    ],
  ]);
  assert.deepEqual(parse(card({ artifacts: "[]" })).artifacts, []);
  assert.equal(
    parse(card({ artifacts: `[{${artifact.replace('"file"', '"FILE"')}}]` }))
      .artifacts[0]!.file,
    "f",
  );
  assert.equal(
    parse(
      card({ observation: binding.replace("rubric_sha256", "RUBRIC_SHA256") }),
    ).observation!.rubric_sha256,
    digest("1"),
  );
});

test("negative: configuration, provider, recommendation and identity fields", () => {
  refuses([
    [
      card({ configuration: '"new_skill"' }),
      'configuration "new_skill" is not with_skill, without_skill, or old_skill',
    ],
    [
      card({ provider: '"other"' }),
      'provider "other" does not match expected provider "codex"',
    ],
    [
      card({ provider: '"Codex"' }),
      'provider "Codex" does not match expected provider "codex"',
    ],
    [
      card({ recommendation: '"x"' }),
      'recommendation "x" is not one of revise-now, retest-as-is, stop',
    ],
    [
      card({ recommendation: '"stopp"' }),
      'recommendation "stopp" is not one of revise-now, retest-as-is, stop',
    ],
    [
      card({ recommendation: '"stop\u00a0"' }),
      'recommendation "stop\\u00a0" is not one of revise-now, retest-as-is, stop',
    ],
    [card({ requested_model: '"\\t"' }), "requested_model is empty"],
    [card({ requested_model: undefined }), "requested_model is empty"],
    [card({ reported_model: '" "' }), "model is empty"],
    [card({ reported_model: undefined, model: '"x"' }), "model is empty"],
    [card({ asset: '" "' }), "asset is empty", { asset: "" }],
    [card({ scenario: '" "' }), "scenario is empty", { scenario: " " }],
    [card({ highest_risk: '" "' }), "highest_risk is empty"],
    [card({ highest_risk: '"\u00a0"' }), "highest_risk is empty"],
    [
      card({ highest_risk: undefined, highestrisk: '"h"' }),
      "highest_risk is empty",
    ],
    [
      card({ highest_risk: undefined, "highest-risk": '"h"' }),
      "highest_risk is empty",
    ],
    [card({ top_fix: '""' }), "top_fix is empty"],
    [
      card({ scenario: '"x"' }),
      'scenario "x" does not match expected scenario "y"',
      { scenario: "y" },
    ],
    [
      card({ asset: '"a"' }),
      'asset "a" does not match expected asset "b"',
      { asset: "b" },
    ],
  ]);
  assert.throws(
    () =>
      parseStoredScorecard(
        card({ provider: '" "' }),
        " ",
        "s",
        "a",
        AssetKind.Skill,
      ),
    { message: "provider is empty" },
  );
});

test("negative: evidence must decode to a nonempty value", () => {
  for (const value of [
    '""',
    '"  "',
    '"\u00a0"',
    '"\u0085"',
    "null",
    "[]",
    "{}",
    "1e999",
    "[1e999]",
    '{"a":1e999}',
  ])
    assert.equal(
      failure(card({ evidence: value })),
      "evidence is empty",
      value,
    );
  assert.equal(failure(card({ evidence: undefined })), "evidence is empty");
  for (const value of [
    "0",
    "-0",
    "false",
    '"x"',
    "1e-400",
    "123456789012345678901234567890",
  ])
    assert.equal(parse(card({ evidence: value })).evidence, value);
});

test("negative: retained evidence keeps the source spelling", () => {
  for (const value of [
    '{"a" : "A"}',
    '"\\u00e9\\/<"',
    '"é\\/<"',
    '"\\u00E9\\uD83D\\uDE00"',
    '"\\ud800"',
    "[ 1 ,\n 2 ]",
    '{\t"a"\t:\r\n1}',
    '"a\u2028<>&"',
  ])
    assert.equal(parse(card({ evidence: value })).evidence, value);
  assert.equal(
    parse(card({ evidence: " [ 1 ,\n 2 ] " })).evidence,
    "[ 1 ,\n 2 ]",
  );
  assert.equal(
    parse(
      card({
        assertions:
          '[{"id":"A","text":"t","passed":true,"evidence":{ "q" : "\\u0041\\/" }}]',
      }),
    ).assertions[0]!.evidence,
    '{ "q" : "\\u0041\\/" }',
  );
  assert.equal(
    parse(
      card({
        assertions: '[{"id":"A","text":"t","passed":true,"evidence": "x" }]',
      }),
    ).assertions[0]!.evidence,
    '"x"',
  );
  const malformed = Buffer.from([0x22, 0x61, 0xff, 0xc3, 0x28, 0x22]);
  const parsed = parse(card({ evidence: malformed, highest_risk: malformed }));
  assert.equal(
    Buffer.from(encodeByteString(parsed.evidence)).toString("hex"),
    "2261ffc32822",
  );
  assert.equal(
    Buffer.from(parsed.highestRisk).toString("hex"),
    "61efbfbdefbfbd28",
  );
});

test("negative: rules apply in Go's order", () => {
  refuses([
    [
      card({
        artifacts: "null",
        observation: "null",
        assertions: "null",
        duration_ms: "-1",
        configuration: '"z"',
        provider: '"z"',
        recommendation: '"z"',
      }),
      "invalid artifact records",
    ],
    [
      card({ artifacts: "{}", observation: "null" }),
      "invalid artifact records",
    ],
    [
      card({ observation: "null", assertions: "null" }),
      "invalid observation binding",
    ],
    [
      card({ assertions: "null", claims: "null" }),
      "assertions must not be null",
    ],
    [
      card({ claims: "null", bank_feedback: "null" }),
      "claims must not be null",
    ],
    [
      card({ bank_feedback: "null", duration_ms: "-1" }),
      "bank_feedback must not be null",
    ],
    [
      card({ tokens: "-1", configuration: '"z"' }),
      "tokens must be a nonnegative int64",
    ],
    [
      card({ configuration: '"z"', provider: '"z"' }),
      'configuration "z" is not with_skill, without_skill, or old_skill',
    ],
    [
      card({ provider: '"z"', scores: "null" }),
      'provider "z" does not match expected provider "codex"',
    ],
    [
      card({ scores: scores("9"), recommendation: '"z"' }),
      "scores.routing_accuracy = 9, want 0 through 5",
    ],
    [
      card({
        scores: scores().toString().slice(0, -1) + ',"b":1}',
        recommendation: '"z"',
      }),
      "scores has unknown criteria: b",
    ],
    [
      card({ recommendation: '"z"', highest_risk: '""' }),
      'recommendation "z" is not one of revise-now, retest-as-is, stop',
    ],
    [
      card({ requested_model: '""', reported_model: '""' }),
      "requested_model is empty",
    ],
    [card({ top_fix: '""', evidence: '""' }), "top_fix is empty"],
    [card({ evidence: '""' }), "evidence is empty", { scenario: "y" }],
    [
      card(),
      'scenario "s" does not match expected scenario "y"',
      { scenario: "y", asset: "b" },
    ],
  ]);
});

test("negative: evidence helpers match Go on raw values", () => {
  const cases: [string, boolean, string, string][] = [
    // raw, EmptyEvidence, CitationEvidenceShape, EvidenceText
    ["", true, "evidence is empty", ""],
    [" ", true, "evidence is empty", " "],
    ["null", true, "evidence must be a string or an object", ""],
    ['""', true, "evidence is empty", ""],
    ['" "', true, "evidence is empty", " "],
    ['"\\t"', true, "evidence is empty", "\t"],
    ['"x"', false, "", "x"],
    ['  "x"  ', false, "", "x"],
    ['"\\u00e9"', false, "", "é"],
    ['"\\ud800"', false, "", "\ufffd"],
    ['"a\\/b"', false, "", "a/b"],
    ['"x" 1', true, "evidence is empty", '"x" 1'],
    ["[]", true, "evidence must be a string or an object", "[]"],
    ["[ ]", true, "evidence must be a string or an object", "[ ]"],
    ["[1]", false, "evidence must be a string or an object", "[1]"],
    ["{}", true, "evidence is empty", "{}"],
    [" {} ", true, "evidence is empty", " {} "],
    ['{"a":1}', false, "", '{"a":1}'],
    ['{"a" : "A"}', false, "", '{"a" : "A"}'],
    ['{"a":1,"a":2}', false, "", '{"a":1,"a":2}'],
    ['{"a":1', true, "evidence is empty", '{"a":1'],
    ["1", false, "evidence must be a string or an object", "1"],
    ["0", false, "evidence must be a string or an object", "0"],
    ["false", false, "evidence must be a string or an object", "false"],
    ["true", false, "evidence must be a string or an object", "true"],
    ["1e999", true, "evidence must be a string or an object", "1e999"],
    ["nul", true, "evidence must be a string or an object", "nul"],
  ];
  for (const [raw, empty, shape, text] of cases) {
    assert.equal(emptyEvidence(raw), empty, `empty ${raw}`);
    assert.equal(
      citationEvidenceShape(raw)?.message ?? "",
      shape,
      `shape ${raw}`,
    );
    assert.equal(evidenceText(raw), text, `text ${raw}`);
  }
  // Malformed bytes decode as U+FFFD and never pair with an escaped surrogate.
  for (const [hex, text] of [
    ["225c75643833648022", "efbfbdefbfbd"],
    ["2261ff22", "61efbfbd"],
    ["7b2261ff223a317d", "7b2261ff223a317d"],
  ] as const) {
    const raw = decodeByteString(Buffer.from(hex, "hex"));
    assert.equal(emptyEvidence(raw), false, hex);
    assert.equal(citationEvidenceShape(raw), null, hex);
    assert.equal(
      Buffer.from(encodeByteString(evidenceText(raw))).toString("hex"),
      text,
      hex,
    );
  }
});

test("negative: evidence wider than the argument limit still decodes", () => {
  // 200,000 members fit well inside a stored card's 1 MiB bound but exceed
  // what one spread call can pass as arguments.
  const wide = Array<string>(200_000).fill("1");
  assert.equal(emptyEvidence(`[${wide.join(",")}]`), false);
  assert.equal(emptyEvidence(`[${wide.join(",")},1e999]`), true);
});

test("grader_model parses, round-trips, and rejects blank, non-string, or mismatched values", () => {
  const withGrader = parse(
    card({
      requested_model: '"claude-haiku-5-5"',
      grader_model: '"claude-sonnet-5-6"',
      grading: JSON.stringify({
        method: "separate-provider-v1",
        subject: { provider: "codex", requested_model: "claude-haiku-5-5" },
        grader: { provider: "codex", requested_model: "claude-sonnet-5-6" },
      }),
    }),
  );
  assert.equal(withGrader.requestedModel, "claude-haiku-5-5");
  assert.equal(withGrader.graderModel, "claude-sonnet-5-6");
  const serialized = marshalNormalizedScorecard(withGrader).toString("utf8");
  assert.match(serialized, /"requested_model": "claude-haiku-5-5"/);
  assert.match(serialized, /"grader_model": "claude-sonnet-5-6"/);

  refuses([
    [card({ grader_model: '"   "' }), "grader_model is empty"],
    [
      card({ grader_model: "123" }),
      "invalid JSON: json: cannot unmarshal number into Go struct field .grader_model of type string",
    ],
    [
      card({
        requested_model: '"gpt-6-luna"',
        grader_model: '"gpt-6.1-terra"',
        grading: JSON.stringify({
          method: "separate-provider-v1",
          subject: { provider: "codex", requested_model: "gpt-6-luna" },
          grader: { provider: "codex", requested_model: "other-grader" },
        }),
      }),
      'grader_model "gpt-6.1-terra" does not match grading.grader.requested_model "other-grader"',
    ],
  ]);
});

test("grading stage effort parses, round-trips, and rejects blank or non-string values", () => {
  const withEffort = parse(
    card({
      requested_model: '"gpt-6-luna"',
      grader_model: '"gpt-6.1-terra"',
      grading: JSON.stringify({
        method: "separate-provider-v1",
        subject: {
          provider: "codex",
          requested_model: "gpt-6-luna",
          effort: "medium",
        },
        grader: {
          provider: "codex",
          requested_model: "gpt-6.1-terra",
          effort: "high",
        },
      }),
    }),
  );
  assert.equal(withEffort.grading?.subject.effort, "medium");
  assert.equal(withEffort.grading?.grader.effort, "high");
  const serialized = marshalNormalizedScorecard(withEffort).toString("utf8");
  assert.match(serialized, /"effort": "medium"/);
  assert.match(serialized, /"effort": "high"/);

  refuses([
    [
      card({
        grading: JSON.stringify({
          method: "separate-provider-v1",
          subject: { provider: "codex", requested_model: "m", effort: "   " },
          grader: { provider: "codex", requested_model: "m" },
        }),
      }),
      "grading.subject.effort must be a nonempty string",
    ],
    [
      card({
        grading: JSON.stringify({
          method: "separate-provider-v1",
          subject: { provider: "codex", requested_model: "m" },
          grader: { provider: "codex", requested_model: "m", effort: 5 },
        }),
      }),
      "grading.grader.effort must be a nonempty string",
    ],
  ]);
});

test("assertion tier parses, round-trips, omits when unset, and rejects invalid values", () => {
  const withTiers = parse(
    card({
      assertions: JSON.stringify([
        {
          id: "A1",
          tier: "must",
          text: "Critical check",
          passed: true,
          evidence: "ok",
        },
        {
          id: "A2",
          tier: "should",
          text: "Minor formatting check",
          passed: false,
          evidence: "missing colon",
        },
        {
          id: "A3",
          text: "Legacy untagged check",
          passed: true,
          evidence: "ok",
        },
      ]),
    }),
  );
  assert.equal(withTiers.assertions[0]!.tier, "must");
  assert.equal(withTiers.assertions[1]!.tier, "should");
  assert.equal(withTiers.assertions[2]!.tier, undefined);

  const serialized = marshalNormalizedScorecard(withTiers).toString("utf8");
  const roundTripped = parse(Buffer.from(serialized, "utf8"));
  assert.deepEqual(roundTripped.assertions, withTiers.assertions);
  const json = JSON.parse(serialized) as {
    assertions: Record<string, unknown>[];
  };
  assert.equal(json.assertions[0]!.tier, "must");
  assert.equal(json.assertions[1]!.tier, "should");
  assert.equal("tier" in json.assertions[2]!, false);

  refuses([
    [
      card({
        assertions: JSON.stringify([
          { id: "A1", tier: "high", text: "t", passed: true, evidence: "e" },
        ]),
      }),
      'assertions[0].tier "high" must be "must" or "should"',
    ],
    [
      card({
        assertions: JSON.stringify([
          { id: "A1", tier: "MUST", text: "t", passed: true, evidence: "e" },
        ]),
      }),
      'assertions[0].tier "MUST" must be "must" or "should"',
    ],
    [
      card({
        assertions: JSON.stringify([
          { id: "A1", tier: "", text: "t", passed: true, evidence: "e" },
        ]),
      }),
      'assertions[0].tier "" must be "must" or "should"',
    ],
    [
      card({
        assertions: JSON.stringify([
          { id: "A1", tier: null, text: "t", passed: true, evidence: "e" },
        ]),
      }),
      'assertions[0].tier must be "must" or "should"',
    ],
    [
      card({
        assertions: JSON.stringify([
          { id: "A1", tier: 1, text: "t", passed: true, evidence: "e" },
        ]),
      }),
      'assertions[0].tier must be "must" or "should"',
    ],
  ]);
});

test("cross-provider retained cards require a matching subject identity", () => {
  for (const subject of [
    { provider: "agy", requested_model: "m" },
    { provider: "codex", requested_model: "other" },
  ])
    assert.throws(
      () =>
        parse(
          card({
            grading: JSON.stringify({
              method: "separate-provider-v1",
              subject,
              grader: { provider: "agy", requested_model: "g" },
            }),
          }),
        ),
      /grading.subject/,
    );
});

test("the retained delivery version preserves original judgments and refuses unsupported formats", () => {
  const assertions = JSON.stringify(
    [true, false].map((passed, i) => ({
      id: "A" + i,
      text: "t",
      passed,
      evidence: "e",
      invalid: "Check this.",
      leaked_text: "Maybe.",
    })),
  );
  const graded = parse(card({ delivery_version: "1", assertions }));
  assert.equal(graded.deliveryVersion, 1);
  assert.deepEqual(
    graded.assertions.map((a) => a.passed),
    [true, false],
  );
  assert.deepEqual(parse(marshalNormalizedScorecard(graded)), graded);
  for (const version of ['"1"', "null", "false", "2"])
    assert.throws(
      () => parse(card({ delivery_version: version, assertions })),
      /unsupported delivery_version/,
    );
});

test("an assertion's invalid reason parses, round-trips, and forces its grade to false", () => {
  const assertions = (entries: readonly object[]) =>
    card({ assertions: JSON.stringify(entries) });
  const graded = parse(
    assertions([
      { id: "A1", text: "t", passed: true, evidence: "e", invalid: "" },
      { id: "A2", text: "t", passed: true, evidence: "e", invalid: "  " },
      { id: "A3", text: "t", passed: false, evidence: "e" },
      {
        id: "A4",
        text: "t",
        passed: true,
        evidence: "e",
        invalid: "The offline variant was never shown.",
      },
    ]),
  );
  assert.deepEqual(
    graded.assertions.map((a) => [a.id, a.passed, a.invalid]),
    [
      ["A1", true, undefined],
      ["A2", true, undefined],
      ["A3", false, undefined],
      ["A4", false, "The offline variant was never shown."],
    ],
  );

  const serialized = marshalNormalizedScorecard(graded).toString("utf8");
  assert.deepEqual(
    parse(Buffer.from(serialized, "utf8")).assertions,
    graded.assertions,
  );
  const json = JSON.parse(serialized) as {
    assertions: Record<string, unknown>[];
  };
  assert.deepEqual(
    json.assertions.map((a) => "invalid" in a),
    [false, false, false, true],
  );

  refuses(
    [null, 1, true, ["reason"]].map((invalid) => [
      assertions([
        { id: "A1", text: "t", passed: false, evidence: "e", invalid },
      ]),
      "assertions[0].invalid must be a string",
    ]),
  );
});

test("an assertion's leak quote and discarded flag parse and round-trip without the held judgment", () => {
  const assertions = (entries: readonly object[]) =>
    card({ assertions: JSON.stringify(entries) });
  const base = { text: "t", evidence: "e" };
  const graded = parse(
    assertions([
      { ...base, id: "A1", passed: true, invalid: "", leaked_text: "" },
      {
        ...base,
        id: "A2",
        passed: true,
        invalid: "LEAKED: turn 1",
        leaked_text: "Expected: report it.",
      },
      {
        ...base,
        id: "A3",
        passed: true,
        leaked_text: "Expected: ask first.",
        rejected_leak: "LEAKED: turn 2",
      },
    ]),
  );
  assert.deepEqual(graded.assertions, [
    { id: "A1", text: "t", passed: true, evidence: '"e"' },
    {
      id: "A2",
      text: "t",
      passed: false,
      invalid: "LEAKED: turn 1",
      leakedText: "Expected: report it.",
      judgedPassed: true,
      evidence: '"e"',
    },
    {
      id: "A3",
      text: "t",
      passed: true,
      leakedText: "Expected: ask first.",
      rejectedLeak: "LEAKED: turn 2",
      evidence: '"e"',
    },
  ]);

  const serialized = marshalNormalizedScorecard(graded).toString("utf8");
  assert.doesNotMatch(serialized, /judged/i);
  assert.deepEqual(
    parse(Buffer.from(serialized, "utf8")).assertions.map(
      ({ leakedText, rejectedLeak }) => [leakedText, rejectedLeak],
    ),
    [
      [undefined, undefined],
      ["Expected: report it.", undefined],
      ["Expected: ask first.", "LEAKED: turn 2"],
    ],
  );

  refuses(
    ["leaked_text", "rejected_leak"].map((field) => [
      assertions([{ ...base, id: "A1", passed: false, [field]: 1 }]),
      `assertions[0].${field} must be a string`,
    ]),
  );
});
