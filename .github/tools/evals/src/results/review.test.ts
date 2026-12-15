import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  InventoryError,
  ErrQuoteAbsent,
  type Artifact,
  type Case,
  type Transcript,
} from "../evidence/bindings.ts";
import { digest } from "../evidence/validate.ts";
import { validateAssertionAdjudication } from "./adjudication.ts";
import { artifactClaimError } from "./artifacts.ts";
import { validateObservationCard } from "./observation.ts";
import { marshalNormalizedScorecard, type Scorecard } from "./scorecard.ts";
import {
  decodeSemanticReview,
  validateSemanticReview,
  validateSemanticReviewContents,
  validateSemanticReviewSource,
} from "./semantic-review.ts";
import { testScorecard } from "./testing.ts";

const prompt = Buffer.from("grader prompt bytes");
const stdout = Buffer.from("grader stdout bytes");

function card(passed: [boolean, boolean] = [true, false]): Scorecard {
  return testScorecard({
    assertions: [
      { id: "a", text: "A", passed: passed[0], evidence: '"e"' },
      { id: "b", text: "B", passed: passed[1], evidence: '"e"' },
    ],
  });
}
const cardBytes = marshalNormalizedScorecard(card());

function json(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value));
}

function reviewBytes(overrides: Record<string, unknown> = {}): Buffer {
  return json({
    version: 1,
    scorecard_sha256: digest(cardBytes),
    grader_prompt_sha256: digest(prompt),
    grader_stdout_sha256: digest(stdout),
    reviewer: "rev",
    reviewer_kind: "human",
    independent: true,
    decision: "accepted",
    summary: "looks right",
    assertions: [
      { id: "a", passed: true, reason: "r" },
      { id: "b", passed: false, reason: "r" },
    ],
    ...overrides,
  });
}

function validate(overrides: Record<string, unknown>, c = card()) {
  return validateSemanticReview(
    reviewBytes(overrides),
    cardBytes,
    prompt,
    stdout,
    c,
  );
}

describe("semantic review", () => {
  test("accepts a complete receipt and returns the decoded fields", () => {
    const review = validate({});
    assert.equal(review.version, 1);
    assert.equal(review.reviewer, "rev");
    assert.equal(review.independent, true);
    assert.deepEqual(review.assertions, [
      { id: "a", passed: true, reason: "r" },
      { id: "b", passed: false, reason: "r" },
    ]);
  });

  test("negative: a version other than 1 is refused", () => {
    for (const version of [0, 2, -1])
      assert.throws(
        () => validate({ version }),
        /^Error: semantic review version must be 1$/,
      );
    assert.throws(
      () => decodeSemanticReview(Buffer.from("{}"), cardBytes),
      /semantic review version must be 1/,
    );
    assert.throws(
      () => decodeSemanticReview(Buffer.from("null"), cardBytes),
      /semantic review version must be 1/,
    );
  });

  test("negative: a receipt bound to another card digest is refused", () => {
    assert.throws(
      () => validate({ scorecard_sha256: digest(Buffer.from("other")) }),
      /^Error: semantic review scorecard digest mismatch$/,
    );
  });

  test("negative: the card digest is checked before the retained inputs", () => {
    assert.throws(
      () =>
        validate({
          scorecard_sha256: "0".repeat(64),
          grader_prompt_sha256: "1".repeat(64),
        }),
      /scorecard digest mismatch/,
    );
  });

  test("negative: malformed receipts report the Go decoder diagnostics", () => {
    const cases: [string, RegExp][] = [
      ["", /^Error: semantic review JSON: EOF$/],
      [
        "[]",
        /^Error: semantic review JSON: json: cannot unmarshal array into Go value of type results\.SemanticReview$/,
      ],
      [
        '{"version":"1"}',
        /^Error: semantic review JSON: json: cannot unmarshal string into Go struct field SemanticReview\.version of type int$/,
      ],
      [
        '{"version":1.5}',
        /^Error: semantic review JSON: json: cannot unmarshal number 1\.5 into Go struct field SemanticReview\.version of type int$/,
      ],
      [
        '{"version":9223372036854775808}',
        /cannot unmarshal number 9223372036854775808 into Go struct field SemanticReview\.version of type int$/,
      ],
      [
        '{"version":1,"independent":"yes"}',
        /cannot unmarshal string into Go struct field SemanticReview\.independent of type bool$/,
      ],
      [
        '{"version":1,"assertions":{}}',
        /cannot unmarshal object into Go struct field SemanticReview\.assertions of type \[\]results\.SemanticReviewAssertion$/,
      ],
      [
        '{"version":1,"assertions":[1]}',
        /cannot unmarshal number into SemanticReview\.assertions\.0 of type results\.SemanticReviewAssertion$/,
      ],
      [
        '{"version":1,"assertions":[{"id":1}]}',
        /cannot unmarshal number into Go struct field SemanticReview\.assertions\.0\.id of type string$/,
      ],
      [
        '{"VERSION":"x"}',
        /into Go struct field SemanticReview\.VERSION of type int$/,
      ],
      [
        '{"bogus":1}',
        /^Error: semantic review JSON: json: unknown field "bogus"$/,
      ],
      [
        '{"version":1,"assertions":[{"Bogus":1}]}',
        /json: unknown field "Bogus"$/,
      ],
      [
        '{"bogus":1,"version":"x"}',
        /^Error: semantic review JSON: json: unknown field "bogus"$/,
      ],
      [
        '{"version":"x","bogus":1}',
        /Go struct field SemanticReview\.version of type int$/,
      ],
      [
        '{"version":1,"Version":1}',
        /^Error: semantic review JSON: duplicate JSON property "Version"$/,
      ],
      [
        '{"version":1} {}',
        /^Error: semantic review JSON: expected exactly one JSON value$/,
      ],
      [
        '{"version":1}x',
        /^Error: semantic review JSON: invalid character 'x' looking for beginning of value$/,
      ],
    ];
    for (const [text, message] of cases)
      assert.throws(
        () => decodeSemanticReview(Buffer.from(text), cardBytes),
        message,
        text,
      );
  });

  test("a JSON null leaves scalars at zero and tolerates folded names", () => {
    const review = decodeSemanticReview(
      json({
        VERSION: 1,
        Reviewer: null,
        independent: null,
        assertions: [null],
        scorecard_sha256: digest(cardBytes),
      }),
      cardBytes,
    );
    assert.equal(review.reviewer, "");
    assert.equal(review.independent, null);
    assert.deepEqual(review.assertions, [{ id: "", passed: null, reason: "" }]);
  });

  test("negative: reviewer attribution must name a human or model", () => {
    for (const overrides of [
      { reviewer_kind: "bot" },
      { reviewer_kind: "" },
      { reviewer: "" },
      { reviewer: " \t\n" },
    ])
      assert.throws(
        () => validate(overrides),
        /^Error: semantic review reviewer attribution invalid$/,
        JSON.stringify(overrides),
      );
    assert.equal(validate({ reviewer_kind: "model" }).reviewerKind, "model");
  });

  test("negative: independent attestation must be true", () => {
    for (const independent of [false, null])
      assert.throws(
        () => validate({ independent }),
        /^Error: semantic review independent attestation required$/,
      );
    assert.throws(
      () => validate({ independent: undefined }),
      /independent attestation required/,
    );
  });

  test("negative: a blank summary is refused", () => {
    for (const summary of ["", "  \n"])
      assert.throws(
        () => validate({ summary }),
        /^Error: semantic review summary required$/,
      );
  });

  test("negative: only accepted, rejected and unresolved decisions are valid", () => {
    assert.throws(
      () => validate({ decision: "maybe" }),
      /^Error: semantic review decision invalid$/,
    );
    assert.throws(
      () => validate({ decision: "" }),
      /semantic review decision invalid/,
    );
    for (const decision of ["accepted", "rejected", "unresolved"])
      assert.equal(validate({ decision }).decision, decision);
  });

  test("negative: the assertion count must match the card", () => {
    assert.throws(
      () => validate({ assertions: [{ id: "a", passed: true, reason: "r" }] }),
      /^Error: semantic review assertion inventory mismatch$/,
    );
    assert.throws(
      () => validate({ assertions: null }),
      /semantic review assertion inventory mismatch/,
    );
  });

  test("negative: assertion ids must be known and unique", () => {
    assert.throws(
      () =>
        validate({
          assertions: [
            { id: "a", passed: true, reason: "r" },
            { id: "a", passed: true, reason: "r" },
          ],
        }),
      /^Error: semantic review assertion ID invalid or duplicate: "a"$/,
    );
    assert.throws(
      () =>
        validate({
          assertions: [
            { id: "a", passed: true, reason: "r" },
            { id: "zz", passed: true, reason: "r" },
          ],
        }),
      /^Error: semantic review assertion ID invalid or duplicate: "zz"$/,
    );
  });

  test("negative: every assertion needs a passed grade and a reason", () => {
    assert.throws(
      () =>
        validate({
          assertions: [
            { id: "a", reason: "r" },
            { id: "b", passed: false, reason: "r" },
          ],
        }),
      /^Error: semantic review assertion "a" requires passed and reason$/,
    );
    assert.throws(
      () =>
        validate({
          assertions: [
            { id: "a", passed: true, reason: "r" },
            { id: "b", passed: false, reason: " " },
          ],
        }),
      /^Error: semantic review assertion "b" requires passed and reason$/,
    );
  });

  test("negative: an accepted review must agree with every card assertion", () => {
    assert.throws(
      () =>
        validate({
          assertions: [
            { id: "a", passed: true, reason: "r" },
            { id: "b", passed: true, reason: "r" },
          ],
        }),
      /^Error: semantic review assertion "b" disagrees with scorecard$/,
    );
  });

  test("negative: an accepted review with the card's passed total but swapped grades is refused", () => {
    assert.throws(
      () =>
        validate({
          assertions: [
            { id: "a", passed: false, reason: "r" },
            { id: "b", passed: true, reason: "r" },
          ],
        }),
      /^Error: semantic review assertion "a" disagrees with scorecard$/,
    );
  });

  test("a rejected or unresolved review may disagree with the card", () => {
    for (const decision of ["rejected", "unresolved"]) {
      const review = validate({
        decision,
        assertions: [
          { id: "a", passed: false, reason: "r" },
          { id: "b", passed: true, reason: "r" },
        ],
      });
      assert.equal(review.decision, decision);
    }
  });

  // oracle: TestSemanticReviewSourceBindingsAndAdjudication (source binding)
  test("negative: retained prompt and stdout digests are checked by label", () => {
    const review = decodeSemanticReview(reviewBytes(), cardBytes);
    assert.doesNotThrow(() =>
      validateSemanticReviewSource(review, "grader prompt", prompt),
    );
    assert.doesNotThrow(() =>
      validateSemanticReviewSource(review, "grader stdout", stdout),
    );
    assert.throws(
      () => validateSemanticReviewSource(review, "grader prompt", stdout),
      /^Error: semantic review grader prompt digest mismatch$/,
    );
    assert.throws(
      () => validateSemanticReviewSource(review, "grader stdout", prompt),
      /^Error: semantic review grader stdout digest mismatch$/,
    );
    assert.throws(
      () =>
        validateSemanticReview(
          reviewBytes(),
          cardBytes,
          Buffer.from("changed"),
          stdout,
          card(),
        ),
      /grader prompt digest mismatch/,
    );
    assert.throws(
      () =>
        validateSemanticReview(
          reviewBytes(),
          cardBytes,
          prompt,
          Buffer.from("changed"),
          card(),
        ),
      /grader stdout digest mismatch/,
    );
  });

  test("negative: retained inputs are checked before the contents", () => {
    assert.throws(
      () =>
        validateSemanticReview(
          reviewBytes({ independent: false }),
          cardBytes,
          Buffer.from("changed"),
          stdout,
          card(),
        ),
      /grader prompt digest mismatch/,
    );
    const review = decodeSemanticReview(
      reviewBytes({ independent: false }),
      cardBytes,
    );
    assert.throws(
      () => validateSemanticReviewContents(review, card()),
      /independent attestation required/,
    );
  });

  test("negative: attribution is checked before independence and the decision", () => {
    assert.throws(
      () =>
        validate({ reviewer_kind: "bot", independent: false, decision: "x" }),
      /reviewer attribution invalid/,
    );
    assert.throws(
      () => validate({ independent: false, summary: "", decision: "x" }),
      /independent attestation required/,
    );
    assert.throws(
      () => validate({ summary: "", decision: "x" }),
      /summary required/,
    );
  });
});

function adjudicationBytes(overrides: Record<string, unknown> = {}): Buffer {
  return json({
    version: 1,
    scorecard_sha256: digest(cardBytes),
    grader_prompt_sha256: digest(prompt),
    grader_stdout_sha256: digest(stdout),
    source_review_sha256: digest(rejectedBytes),
    reviewer: "adj",
    reviewer_kind: "model",
    independent: true,
    summary: "corrected",
    assertions: [
      { id: "a", passed: false, reason: "r", evidence: "second look" },
      { id: "b", passed: true, reason: "r", evidence: { turn: 1, quote: "q" } },
    ],
    ...overrides,
  });
}
const rejectedBytes = reviewBytes({ decision: "rejected" });
const sourceReview = decodeSemanticReview(rejectedBytes, cardBytes);

function adjudicate(overrides: Record<string, unknown> = {}, c = card()) {
  return validateAssertionAdjudication(
    adjudicationBytes(overrides),
    cardBytes,
    rejectedBytes,
    c,
    sourceReview,
  );
}

describe("assertion adjudication", () => {
  // oracle: TestSemanticReviewSourceBindingsAndAdjudication (adjudication)
  test("returns the corrected card without mutating the original", () => {
    const original = card();
    const before = structuredClone(original);
    const { adjudication, corrected } = adjudicate({}, original);
    assert.equal(adjudication.reviewer, "adj");
    assert.deepEqual(original, before);
    assert.notEqual(corrected, original);
    assert.notEqual(corrected.assertions, original.assertions);
    assert.deepEqual(corrected.assertions, [
      { id: "a", text: "A", passed: false, evidence: '"second look"' },
      { id: "b", text: "B", passed: true, evidence: '{"turn":1,"quote":"q"}' },
    ]);
    assert.deepEqual(
      { ...corrected, assertions: [] },
      {
        ...original,
        assertions: [],
      },
    );
  });

  test("changes only the named assertion", () => {
    const { corrected } = adjudicate({
      assertions: [
        { id: "a", passed: true, reason: "r", evidence: "kept" },
        { id: "b", passed: false, reason: "r", evidence: "again" },
      ],
    });
    assert.equal(corrected.assertions[0]!.text, "A");
    assert.equal(corrected.assertions[1]!.text, "B");
    assert.equal(corrected.assertions[0]!.passed, true);
    assert.equal(corrected.assertions[1]!.passed, false);
  });

  test("keeps evidence exactly as the receipt spells it", () => {
    const raw = '{ "turn" : 1,\t"quote":"\\u0041" }';
    const text = adjudicationBytes().toString().replace('"second look"', raw);
    const { corrected } = validateAssertionAdjudication(
      Buffer.from(text),
      cardBytes,
      rejectedBytes,
      card(),
      sourceReview,
    );
    assert.equal(corrected.assertions[0]!.evidence, raw);
  });

  test("negative: stale scorecard, prompt, stdout and source review digests are refused", () => {
    const other = digest(Buffer.from("other"));
    const cases: [Record<string, unknown>, string][] = [
      [{ scorecard_sha256: other }, "scorecard"],
      [{ grader_prompt_sha256: other }, "grader prompt"],
      [{ grader_stdout_sha256: other }, "grader stdout"],
      [{ source_review_sha256: other }, "source review"],
    ];
    for (const [overrides, label] of cases)
      assert.throws(
        () => adjudicate(overrides),
        new RegExp(`^Error: assertion adjudication ${label} digest mismatch$`),
      );
  });

  test("negative: a version other than 1 is refused", () => {
    assert.throws(
      () => adjudicate({ version: 2 }),
      /^Error: assertion adjudication version must be 1$/,
    );
  });

  test("negative: malformed receipts report the Go decoder diagnostics", () => {
    const cases: [string, RegExp][] = [
      ["", /^Error: assertion adjudication JSON: EOF$/],
      [
        '{"version":"1"}',
        /^Error: assertion adjudication JSON: json: cannot unmarshal string into Go struct field AssertionAdjudication\.version of type int$/,
      ],
      [
        '{"version":1,"assertions":{"a":1}}',
        /cannot unmarshal object into Go struct field AssertionAdjudication\.assertions of type \[\]results\.AdjudicatedAssertion$/,
      ],
      [
        '{"version":1,"assertions":[{"id":1}]}',
        /Go struct field AssertionAdjudication\.assertions\.0\.id of type string$/,
      ],
      [
        '{"version":1,"assertions":[{"evidence":"x","bogus":1}]}',
        /^Error: assertion adjudication JSON: json: unknown field "bogus"$/,
      ],
      [
        '{"version":1,"source_review_sha256":[]}',
        /cannot unmarshal array into Go struct field AssertionAdjudication\.source_review_sha256 of type string$/,
      ],
      [
        '{"version":1,"Version":1}',
        /assertion adjudication JSON: duplicate JSON property "Version"/,
      ],
    ];
    for (const [text, message] of cases)
      assert.throws(
        () =>
          validateAssertionAdjudication(
            Buffer.from(text),
            cardBytes,
            rejectedBytes,
            card(),
            sourceReview,
          ),
        message,
        text,
      );
  });

  test("negative: the reviewer must be attributed to a human or model", () => {
    for (const overrides of [{ reviewer_kind: "bot" }, { reviewer: " " }])
      assert.throws(
        () => adjudicate(overrides),
        /^Error: assertion adjudication reviewer attribution invalid$/,
      );
  });

  test("negative: independent attestation must be true", () => {
    for (const independent of [false, null])
      assert.throws(
        () => adjudicate({ independent }),
        /^Error: assertion adjudication independent attestation required$/,
      );
  });

  test("negative: a blank summary is refused", () => {
    assert.throws(
      () => adjudicate({ summary: " " }),
      /^Error: assertion adjudication summary required$/,
    );
  });

  test("negative: the assertion count must match the card", () => {
    assert.throws(
      () =>
        adjudicate({
          assertions: [{ id: "a", passed: false, reason: "r", evidence: "e" }],
        }),
      /^Error: assertion adjudication assertion inventory mismatch$/,
    );
  });

  test("negative: assertion ids must be known and unique", () => {
    assert.throws(
      () =>
        adjudicate({
          assertions: [
            { id: "a", passed: false, reason: "r", evidence: "e" },
            { id: "a", passed: false, reason: "r", evidence: "e" },
          ],
        }),
      /^Error: assertion adjudication assertion ID invalid or duplicate: "a"$/,
    );
    assert.throws(
      () =>
        adjudicate({
          assertions: [
            { id: "a", passed: false, reason: "r", evidence: "e" },
            { id: "c", passed: false, reason: "r", evidence: "e" },
          ],
        }),
      /ID invalid or duplicate: "c"$/,
    );
  });

  test("negative: every correction needs passed, a reason and citable evidence", () => {
    const bad: Record<string, unknown>[] = [
      { reason: "r", evidence: "e" },
      { passed: true, reason: " ", evidence: "e" },
      { passed: true, reason: "r" },
      { passed: true, reason: "r", evidence: null },
      { passed: true, reason: "r", evidence: "" },
      { passed: true, reason: "r", evidence: " " },
      { passed: true, reason: "r", evidence: {} },
      { passed: true, reason: "r", evidence: 5 },
      { passed: true, reason: "r", evidence: ["x"] },
    ];
    for (const entry of bad)
      assert.throws(
        () =>
          adjudicate({
            assertions: [
              { id: "a", ...entry },
              { id: "b", passed: true, reason: "r", evidence: "e" },
            ],
          }),
        /^Error: assertion adjudication assertion "a" requires passed, reason and evidence$/,
        JSON.stringify(entry),
      );
  });

  test("negative: digests are checked before attribution", () => {
    assert.throws(
      () =>
        adjudicate({
          source_review_sha256: "0".repeat(64),
          reviewer_kind: "bot",
        }),
      /source review digest mismatch/,
    );
    assert.throws(
      () => adjudicate({ reviewer_kind: "bot", independent: false }),
      /reviewer attribution invalid/,
    );
    assert.throws(
      () => adjudicate({ independent: false, summary: "" }),
      /independent attestation required/,
    );
  });
});

const longDigest = "a".repeat(64);

function observationCase(): Case {
  return {
    version: 1,
    asset: "skills/x/SKILL.md",
    scenario: "happy",
    bank_sha256: "bank",
    files: [],
    turns: ["first question", "second question"],
    assertions: [
      { id: "a", text: "A" },
      { id: "b", text: "B" },
    ],
  };
}

function transcript(): Transcript {
  return {
    inputs_sha256: longDigest,
    version: 1,
    provider: "codex",
    requested_model: "codex-model",
    configuration: "",
    asset: "skills/x/SKILL.md",
    scenario: "happy",
    case_sha256: "case",
    bank_sha256: "bank",
    turns: [
      {
        user: "first question",
        assistant: "first answer",
        raw_output: "first answer",
        duration_ms: 3,
      },
      {
        user: "second question",
        assistant: "second answer",
        raw_output: "second answer",
        duration_ms: 4n,
      },
    ],
  };
}

const quote = (turn: number, text: string) =>
  JSON.stringify({ turn, quote: text, reason: "because" });

function observed(overrides: Partial<Scorecard> = {}): Scorecard {
  return testScorecard({
    assertions: [
      { id: "a", text: "A", passed: true, evidence: quote(1, "first") },
      { id: "b", text: "B", passed: false, evidence: quote(2, "second") },
    ],
    claims: [{ text: "claim", verified: true, evidence: quote(2, "answer") }],
    ...overrides,
  });
}

const echo = (_provider: string, raw: Uint8Array) => ({ final: raw });

function observe(
  edit: {
    card?: Partial<Scorecard>;
    case?: (c: Case) => void;
    transcript?: (t: Transcript) => void;
  } = {},
  extract = echo,
): void {
  const c = observationCase();
  const t = transcript();
  edit.case?.(c);
  edit.transcript?.(t);
  validateObservationCard(observed(edit.card), c, t, extract);
}

describe("observation card", () => {
  test("accepts a card that matches the retained case and transcript", () => {
    assert.doesNotThrow(() => observe());
  });

  test("negative: a missing card is refused", () => {
    assert.throws(
      () =>
        validateObservationCard(null, observationCase(), transcript(), echo),
      /^Error: observation card missing$/,
    );
  });

  test("negative: the transcript version must match the case and be 1 or 2", () => {
    const message =
      /^Error: observation transcript version must match case version$/;
    assert.throws(
      () => observe({ transcript: (t) => (t.version = 2) }),
      message,
    );
    assert.throws(
      () =>
        observe({
          case: (c) => (c.version = 3),
          transcript: (t) => (t.version = 3),
        }),
      message,
    );
    assert.doesNotThrow(() =>
      observe({
        case: (c) => (c.version = 2),
        transcript: (t) => (t.version = 2n),
      }),
    );
  });

  test("negative: the transcript inputs digest must be 32 hexadecimal bytes", () => {
    for (const bad of [
      "",
      "abc",
      "g".repeat(64),
      "a".repeat(62),
      "a".repeat(66),
    ])
      assert.throws(
        () => observe({ transcript: (t) => (t.inputs_sha256 = bad) }),
        /^Error: observation transcript inputs digest invalid$/,
        bad,
      );
    assert.doesNotThrow(() =>
      observe({ transcript: (t) => (t.inputs_sha256 = "AbCdEf01".repeat(8)) }),
    );
  });

  test("negative: transcript identity must match the card and case", () => {
    const message = /^Error: observation transcript identity mismatch$/;
    const edits: Parameters<typeof observe>[0][] = [
      { transcript: (t) => (t.provider = "claude") },
      { transcript: (t) => (t.requested_model = "other") },
      { transcript: (t) => (t.configuration = "cfg") },
      { transcript: (t) => (t.asset = "skills/y/SKILL.md") },
      { transcript: (t) => (t.scenario = "sad") },
      { case: (c) => (c.asset = "skills/y/SKILL.md") },
      { case: (c) => (c.scenario = "sad") },
      { card: { provider: "claude" } },
      { card: { requestedModel: "other" } },
      { card: { configuration: "cfg" } },
      { card: { asset: "skills/y/SKILL.md" } },
      { card: { scenario: "sad" } },
    ];
    for (const edit of edits) assert.throws(() => observe(edit), message);
  });

  test("negative: the bank digest must match", () => {
    assert.throws(
      () => observe({ transcript: (t) => (t.bank_sha256 = "other") }),
      /^Error: observation transcript bank digest mismatch$/,
    );
  });

  test("negative: the turn count must match the case", () => {
    assert.throws(
      () => observe({ transcript: (t) => t.turns!.pop() }),
      /^Error: observation transcript turn count mismatch$/,
    );
    assert.throws(
      () => observe({ transcript: (t) => (t.turns = null) }),
      /turn count mismatch/,
    );
  });

  test("negative: each turn must repeat the case user message", () => {
    assert.throws(
      () => observe({ transcript: (t) => (t.turns![1]!.user = "changed") }),
      /^Error: observation transcript user mismatch at turn 2$/,
    );
  });

  test("negative: each turn needs a nonblank answer and raw output", () => {
    assert.throws(
      () => observe({ transcript: (t) => (t.turns![0]!.assistant = " ") }),
      /^Error: observation transcript empty output at turn 1$/,
    );
    assert.throws(
      () => observe({ transcript: (t) => (t.turns![1]!.raw_output = "\n") }),
      /^Error: observation transcript empty output at turn 2$/,
    );
  });

  test("negative: a negative turn duration is refused", () => {
    assert.throws(
      () => observe({ transcript: (t) => (t.turns![0]!.duration_ms = -1) }),
      /^Error: observation transcript negative duration at turn 1$/,
    );
    assert.throws(
      () => observe({ transcript: (t) => (t.turns![1]!.duration_ms = -1n) }),
      /negative duration at turn 2/,
    );
    assert.doesNotThrow(() =>
      observe({ transcript: (t) => (t.turns![0]!.duration_ms = 0) }),
    );
  });

  test("negative: raw output must extract to the recorded assistant answer", () => {
    assert.throws(
      () =>
        observe({ transcript: (t) => (t.turns![1]!.raw_output = "different") }),
      /^Error: observation transcript raw output mismatch at turn 2$/,
    );
    const failing = () => {
      throw new Error("not a completed answer");
    };
    assert.throws(
      () => observe({}, failing),
      /^Error: observation transcript raw output mismatch at turn 1$/,
    );
  });

  test("the extractor receives the transcript provider and raw bytes", () => {
    const calls: [string, string][] = [];
    observe({}, (provider, raw) => {
      calls.push([provider, Buffer.from(raw).toString()]);
      return { final: raw };
    });
    assert.deepEqual(calls, [
      ["codex", "first answer"],
      ["codex", "second answer"],
    ]);
  });

  test("negative: the assertion count must match the case and carry the inventory flag", () => {
    assert.throws(
      () =>
        observe({ card: { assertions: observed().assertions.slice(0, 1) } }),
      (error: unknown) =>
        error instanceof InventoryError &&
        error.message === "observation card assertion inventory mismatch",
    );
  });

  test("negative: a duplicate assertion carries the inventory flag", () => {
    const [a] = observed().assertions;
    assert.throws(
      () => observe({ card: { assertions: [a!, { ...a! }] } }),
      (error: unknown) =>
        error instanceof InventoryError &&
        error.message === 'observation card duplicate assertion "a"',
    );
  });

  test("negative: assertion text must match the case and carry the inventory flag", () => {
    const assertions = observed().assertions;
    assertions[1]!.text = "changed";
    assert.throws(
      () => observe({ card: { assertions } }),
      (error: unknown) =>
        error instanceof InventoryError &&
        error.message === 'observation card assertion text mismatch for "b"',
    );
    const unknown = observed().assertions;
    unknown[1]!.id = "zz";
    assert.throws(
      () => observe({ card: { assertions: unknown } }),
      (error: unknown) =>
        error instanceof InventoryError &&
        error.message === 'observation card assertion text mismatch for "zz"',
    );
  });

  test("negative: a passed assertion cannot rest on a missing or differing artifact", () => {
    const artifact = (patch: Partial<Artifact>): Artifact => ({
      file: "f",
      source: "s",
      path: "p",
      assertion_id: "a",
      present: true,
      bytes: 1,
      sha256: "x",
      matches: true,
      ...patch,
    });
    const message =
      /^Error: observation artifact assertion "a" cannot pass without exact preserved bytes$/;
    for (const patch of [
      { present: false },
      { present: null },
      { matches: false },
      { matches: null },
    ])
      assert.throws(
        () =>
          observe({
            transcript: (t) => (t.turns![1]!.artifacts = [artifact(patch)]),
          }),
        message,
        JSON.stringify(patch),
      );
    assert.doesNotThrow(() =>
      observe({
        transcript: (t) => (t.turns![1]!.artifacts = [artifact({})]),
      }),
    );
    // A failed grade, or an artifact tied to another assertion, is unaffected.
    assert.doesNotThrow(() =>
      observe({
        transcript: (t) =>
          (t.turns![0]!.artifacts = [
            artifact({ assertion_id: "b", present: false }),
            artifact({ assertion_id: "other", matches: false }),
          ]),
      }),
    );
  });

  test("negative: an assertion citation must quote the assistant answer", () => {
    const assertions = observed().assertions;
    assertions[0]!.evidence = quote(1, "absent words");
    let caught: unknown;
    try {
      observe({ card: { assertions } });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof Error);
    assert.equal(
      caught.message,
      'observation assertion "a": observation citation quote absent from assistant output',
    );
    assert.equal(caught.cause, ErrQuoteAbsent);
  });

  test("negative: assertion citations are validated against the transcript", () => {
    const assertions = observed().assertions;
    assertions[1]!.evidence = quote(3, "x");
    assert.throws(
      () => observe({ card: { assertions } }),
      /^Error: observation assertion "b": observation citation turn out of range$/,
    );
    assertions[1]!.evidence = "not json";
    assert.throws(
      () => observe({ card: { assertions } }),
      /^Error: observation assertion "b": observation citation JSON: /,
    );
  });

  // oracle: TestObservationCardRejectsDuplicateCitationProperty
  test("negative: a citation that repeats a property is refused, not read with its last value", () => {
    const repeated = '{"turn":99,"turn":1,"quote":"first","reason":"because"}';
    for (const evidence of [repeated, JSON.stringify(repeated)]) {
      const assertions = observed().assertions;
      assertions[0]!.evidence = evidence;
      assert.throws(
        () => observe({ card: { assertions } }),
        {
          message:
            'observation assertion "a": observation citation JSON: duplicate JSON property "turn"',
        },
        evidence,
      );
    }
  });

  test("negative: a citation with an extra member or a blank reason is refused", () => {
    const cited = (extra: Record<string, unknown>) =>
      JSON.stringify({
        turn: 1,
        quote: "first",
        reason: "because",
        ...extra,
      });
    for (const [extra, message] of [
      [
        { support: "x" },
        'observation assertion "a": observation citation JSON: json: unknown field "support"',
      ],
      [
        { reason: " " },
        'observation assertion "a": observation citation empty reason',
      ],
    ] as const) {
      const assertions = observed().assertions;
      assertions[0]!.evidence = cited(extra);
      assert.throws(() => observe({ card: { assertions } }), { message });
    }
  });

  test("negative: claim citations are validated and numbered from one", () => {
    const claims = [
      { text: "one", verified: true, evidence: quote(1, "first") },
      { text: "two", verified: false, evidence: quote(2, "absent words") },
    ];
    assert.throws(
      () => observe({ card: { claims } }),
      /^Error: observation claim 2: observation citation quote absent from assistant output$/,
    );
    try {
      observe({ card: { claims } });
    } catch (error) {
      assert.equal((error as Error).cause, ErrQuoteAbsent);
    }
    claims[1]!.evidence = quote(2, "second");
    assert.doesNotThrow(() => observe({ card: { claims } }));
  });

  test("negative: assertions are checked before claims", () => {
    const assertions = observed().assertions;
    assertions[0]!.evidence = quote(1, "absent words");
    assert.throws(
      () =>
        observe({
          card: {
            assertions,
            claims: [{ text: "c", verified: true, evidence: "not json" }],
          },
        }),
      /observation assertion "a"/,
    );
  });
});

describe("artifact claims", () => {
  const declarations = [
    { turn: 1, source: "src/a.txt", path: "out/a.txt", assertion_id: "a" },
    { turn: 1, source: "src/b.txt", path: "out/b.txt", assertion_id: "b" },
  ];
  const record = (patch: Partial<Artifact> = {}): Artifact => ({
    file: "f",
    source: "s",
    path: "p",
    assertion_id: "a",
    present: true,
    bytes: 1,
    sha256: "x",
    matches: true,
    ...patch,
  });

  // oracle: TestArtifactClaimRequiresCapturedMatch (captured match)
  test("accepts a passed assertion backed by an exact preserved record", () => {
    assert.equal(artifactClaimError(card(), declarations, [record()]), null);
  });

  test("ignores declarations for assertions that did not pass", () => {
    assert.equal(
      artifactClaimError(card(), declarations, [
        record(),
        record({ present: false, matches: false }),
      ]),
      null,
    );
    assert.equal(
      artifactClaimError(card([false, false]), declarations, []),
      null,
    );
  });

  // oracle: TestArtifactClaimRequiresCapturedMatch
  test("negative: a passed assertion needs a present, matching record", () => {
    const expected =
      "artifact assertion a passed but out/a.txt is missing or differs from src/a.txt";
    for (const records of [
      [],
      [record({ present: false })],
      [record({ present: null })],
      [record({ matches: false })],
      [record({ matches: null })],
    ]) {
      const error = artifactClaimError(card(), declarations, records);
      assert.ok(error instanceof Error);
      assert.equal(error.message, expected);
    }
  });

  test("negative: records pair with declarations by position", () => {
    const error = artifactClaimError(card([true, true]), declarations, [
      record(),
    ]);
    assert.equal(
      error?.message,
      "artifact assertion b passed but out/b.txt is missing or differs from src/b.txt",
    );
  });
});
