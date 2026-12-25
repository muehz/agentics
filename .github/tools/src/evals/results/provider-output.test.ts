import assert from "node:assert/strict";
import { test } from "node:test";
import { checkCardInventory, withInventoryText } from "./inventory.ts";
import { AssetKind } from "./kind.ts";
import { OutputError, parseOutput } from "./output.ts";
import {
  editDistance,
  extractObject,
  matchRecommendation,
  parseScorecardForAsset,
  stripFormatChars,
} from "./provider-output.ts";
import type { Scorecard } from "./scorecard.ts";

// Expected messages and repairs are those of Go's results.ExtractObject,
// ParseScorecardForAsset, MatchRecommendation, ParseOutput and
// CheckCardInventory on the same input bytes.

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

const skill = () => AssetKind.Skill;
const bytes = (text: string) => Buffer.from(text, "utf8");
const text = (data: Uint8Array) => Buffer.from(data).toString("utf8");

function extracted(input: string): string {
  return text(extractObject(bytes(input)));
}

function parse(body: string, provider = "copilot"): Scorecard {
  return parseScorecardForAsset(provider, "gpt-5.6-luna", skill, bytes(body));
}

function withRecommendation(value: string): string {
  return validCard.replace('"retest-as-is"', JSON.stringify(value));
}

function withAssertions(assertions: unknown[]): string {
  const card = JSON.parse(validCard) as Record<string, unknown>;
  card.assertions = assertions;
  return JSON.stringify(card);
}

const assertion = (id: string, text: string) => ({
  id,
  text,
  passed: true,
  evidence: "quote",
});

function cardWith(ids: readonly string[], texts: ReadonlyMap<string, string>) {
  return {
    assertions: ids.map((id) => ({
      id,
      text: texts.get(id) ?? "",
      passed: true,
      evidence: '"q"',
    })),
  } as unknown as Scorecard;
}

const escaped = `{"text":"escaped \\" quote and { braces }"}`;

// oracle: TestExtractObjectBraceProseCompatibility (brace-prose-card, escaped-quotes-braces)
test("extractObject finds a fenced card amid prose", () => {
  const output = "Here is the card:\n```json\n" + validCard + "\n```\nDone.";
  assert.equal(extracted(output), validCard);
  assert.equal(
    extracted("{ context ".repeat(100) + validCard + " trailing { prose"),
    validCard,
  );
  assert.equal(extracted("before {prose} " + escaped + " after"), escaped);
});

// oracle: TestExtractObjectBraceProseCompatibility (braces-only)
test("negative: extractObject skips a prose brace before the object", () => {
  assert.equal(extracted('{ not json } {"a":1}'), '{"a":1}');
  assert.equal(extracted('{ prose {"a":1}'), '{"a":1}');
  assert.throws(() => extractObject(bytes("{".repeat(1024))), {
    message: "no JSON object in output",
  });
});

// oracle: TestExtractObjectBraceProseCompatibility (two-objects)
test("negative: extractObject refuses a second valid object", () => {
  assert.throws(() => extractObject(bytes(escaped + "\n" + validCard)), {
    message: "more than one JSON object in output",
  });
  // The duplicate guard runs later, so such an object still counts here.
  assert.throws(() => extractObject(bytes('{"a":1,"a":2} {"b":1}')), {
    message: "more than one JSON object in output",
  });
});

// oracle: TestExtractObjectBraceProseCompatibility (unmatched-quote, malformed-candidate)
test("negative: extractObject reports json.Unmarshal syntax text", () => {
  for (const [input, cause] of [
    ['{"a":', "unexpected end of JSON input"],
    ['{"text":"unterminated}', "unexpected end of JSON input"],
    [
      '{"broken": {"nested":true},}',
      "invalid character '}' looking for beginning of object key string",
    ],
    ['{"a":[1,]}', "invalid character ']' looking for beginning of value"],
    ['{"a":[1 2]}', "invalid character '2' after array element"],
    ['{"a":tru}', "invalid character '}' in literal true (expecting 'e')"],
    ['{"a":nul}', "invalid character '}' in literal null (expecting 'l')"],
    [
      '{"a":"t","b":tr}',
      "invalid character '}' in literal true (expecting 'u')",
    ],
    ['{"a":1.}', "invalid character '}' in numeric literal"],
    ['{"a":1e}', "invalid character '}' in numeric literal"],
    ['{"a":1e+}', "invalid character '}' in numeric literal"],
    ['{"a":'.repeat(10001) + "1" + "}".repeat(10001), "exceeded max depth"],
  ] as const)
    assert.throws(() => extractObject(bytes(input)), {
      message: `invalid JSON: ${cause}`,
    });
});

test("extractObject keeps the first decode error and prefers a found object", () => {
  assert.throws(() => extractObject(bytes('{"a":} {"b":]}')), {
    message:
      "invalid JSON: invalid character '}' looking for beginning of value",
  });
  assert.equal(extracted('{"a":} {"b":1}'), '{"b":1}');
  // Scanning resumes after an invalid candidate's closing brace, so its inner
  // object is not a second find.
  assert.equal(extracted('{"x": {"y":1} oops} {"a":1}'), '{"a":1}');
  assert.equal(extracted('{"a":1,"a":2}'), '{"a":1,"a":2}');
  assert.throws(() => extractObject(bytes("no braces")), {
    message: "no JSON object in output",
  });
});

test("matchRecommendation repairs the observed fumbles", () => {
  for (const emitted of [
    "ret\u{200b}\u{200b}est-as-is",
    "retest-as-it",
    "retet-as-is",
    "retetest-as-is",
    "RETEST-AS-IS",
    "retest as is",
    "re-test-as-is",
    "retest_as_is",
  ])
    assert.deepEqual(matchRecommendation(emitted), ["retest-as-is", true]);
  assert.deepEqual(matchRecommendation("stop."), ["stop", true]);
  assert.deepEqual(matchRecommendation("stop---"), ["stop", true]);
  for (const want of ["revise-now", "retest-as-is", "stop"])
    assert.deepEqual(matchRecommendation(want), [want, true]);
});

test("matchRecommendation lowercases as Go does", () => {
  // Go lowercases U+0130 to one code point; JavaScript yields two.
  assert.deepEqual(matchRecommendation("STOP\u{130}\u{130}"), ["stop", true]);
});

test("negative: matchRecommendation refuses values beyond the tolerance", () => {
  for (const emitted of [
    "revise",
    "stop123",
    "revise-later",
    "approve",
    "retry",
    "stop-now",
    "needs-work",
    "",
    "s1t2o3p4",
    "stop\u{1f4a5}\u{1f4a5}\u{1f4a5}",
    "stop$$$",
    "stop+++",
  ])
    assert.deepEqual(matchRecommendation(emitted), ["", false], emitted);
});

test("negative: matchRecommendation refuses an equidistant tie", () => {
  assert.deepEqual(matchRecommendation("aa", ["ab", "ac"]), ["", false]);
  assert.deepEqual(matchRecommendation("aa", ["ab", "acc"]), ["ab", true]);
});

test("negative: matchRecommendation refuses input that normalizes to nothing", () => {
  assert.deepEqual(matchRecommendation("-", ["a"]), ["", false]);
  assert.deepEqual(matchRecommendation("\u{200b} ", ["a"]), ["", false]);
});

test("editDistance counts code points", () => {
  assert.equal(editDistance("\u{1f4a5}", "x"), 1);
  assert.equal(editDistance("stop", "stop\u{1f4a5}\u{1f4a5}"), 2);
  assert.equal(editDistance("", "abc"), 3);
  assert.equal(editDistance("kitten", "sitting"), 3);
});

test("stripFormatChars removes the format characters evaluators produced", () => {
  // Go and Node ship their own Unicode tables; these are the characters seen
  // in evaluator output, so a table change that drops one fails here.
  for (const char of ["\u{200b}", "\u{200d}", "\u{feff}"])
    assert.equal(
      stripFormatChars(`a${char}b`),
      "ab",
      char.codePointAt(0)!.toString(16),
    );
  assert.equal(stripFormatChars("plain"), "plain");
});

test("negative: stripFormatChars keeps control characters", () => {
  assert.equal(stripFormatChars("a\tb\u0000c\u{200b}"), "a\tb\u0000c");
});

test("parseScorecardForAsset parses a fenced provider card", () => {
  const seen: string[] = [];
  const card = parseScorecardForAsset(
    "copilot",
    "gpt-5.6-luna",
    (asset) => (seen.push(asset), AssetKind.Skill),
    bytes("Card:\n```json\n" + validCard + "\n```"),
  );
  assert.deepEqual(seen, ["skills/review/SKILL.md"]);
  assert.equal(card.provider, "copilot");
  assert.equal(card.requestedModel, "gpt-5.6-luna");
  assert.equal(card.reportedModel, "GPT-5.6 Luna");
  assert.equal(card.recommendation, "retest-as-is");
  assert.equal(card.configuration, "with_skill");
  assert.equal(card.scores.workflow_completeness, 4);
});

// oracle: TestParseScorecardStripsFormatCharactersFromIdentifiers
test("negative: parseScorecardForAsset strips format characters from identifiers", () => {
  const zwsp = "\u{200b}";
  const repairs: [string, string][] = [
    ['"retest-as-is"', `"ret${zwsp}${zwsp}est-as-is"`],
    ['"retest-as-is"', '"\u{feff}retest-as-is"'],
    ['"happy"', `"hap${zwsp}py"`],
    ['"copilot"', `"co${zwsp}pilot"`],
    ['"GPT-5.6 Luna"', `"GPT-5.6${zwsp} Luna"`],
    ['"skills/review/SKILL.md"', `"skills/review${zwsp}/SKILL.md"`],
  ];
  for (const [from, to] of repairs) {
    const seen: string[] = [];
    const card = parseScorecardForAsset(
      "copilot",
      "gpt-5.6-luna",
      (asset) => (seen.push(asset), AssetKind.Skill),
      bytes(validCard.replace(from, to)),
    );
    assert.deepEqual(
      [card.provider, card.reportedModel, card.asset, card.scenario],
      ["copilot", "GPT-5.6 Luna", "skills/review/SKILL.md", "happy"],
      to,
    );
    assert.equal(card.recommendation, "retest-as-is");
    assert.deepEqual(seen, ["skills/review/SKILL.md"]);
  }
  const risk = parse(validCard.replace("Step 0 is", `Step${zwsp} 0 is`));
  assert.equal(
    risk.highestRisk,
    `Step${zwsp} 0 is silent when the diff is not attached.`,
  );
});

// oracle: TestParseScorecardStillRejectsWrongIdentifiers
test("parseScorecardForAsset refuses unrepaired values", () => {
  assert.throws(() => parse(withRecommendation("approve")), {
    message:
      'recommendation "approve" is not one of revise-now, retest-as-is, stop',
  });
  assert.throws(() => parse(validCard.replace('"copilot"', '"claude"')), {
    message: 'provider "claude" does not match expected provider "copilot"',
  });
  assert.throws(() => parse(validCard.replace('"happy"', '""')), {
    message: "scenario is empty",
  });
  assert.throws(() => parse("no card"), {
    message: "no JSON object in output",
  });
});

test("negative: parseScorecardForAsset refuses duplicate properties", () => {
  assert.throws(
    () =>
      parse(
        validCard.replace(
          '"provider": "copilot"',
          '"provider": "copilot", "provider": "copilot"',
        ),
      ),
    { message: 'invalid JSON: duplicate JSON property "provider"' },
  );
});

test("parseScorecardForAsset names RawScorecard in type errors", () => {
  assert.throws(
    () => parse(validCard.replace('"provider": "copilot"', '"PROVIDER": 1')),
    {
      message:
        "invalid JSON: json: cannot unmarshal number into Go struct field RawScorecard.PROVIDER of type string",
    },
  );
  assert.throws(
    () => parse(validCard.replace(/"scores": \{[^}]*\}/, '"scores": []')),
    {
      message:
        "invalid JSON: json: cannot unmarshal array into Go struct field RawScorecard.scores of type map[string]jsontext.Value",
    },
  );
  // The provider shape has model but no requested_model or reported_model.
  const card = parse(
    validCard.replace(
      '"provider"',
      '"reported_model": 1, "requested_model": 2, "provider"',
    ),
  );
  assert.equal(card.reportedModel, "GPT-5.6 Luna");
  assert.equal(card.requestedModel, "gpt-5.6-luna");
});

// oracle: TestParseOutputRetainsGradesAndClearsTransportClaims
test("parseOutput clears transport claims and applies the configuration", () => {
  const digest = "a".repeat(64);
  const response = JSON.parse(validCard) as Record<string, unknown>;
  response.duration_ms = 10;
  response.tokens = 20;
  response.observation = {
    rubric_sha256: digest,
    inputs_sha256: digest,
    case_sha256: digest,
    transcript_sha256: digest,
    bank_sha256: digest,
  };
  response.artifacts = [
    {
      file: "output",
      path: "output.txt",
      source: "input.txt",
      assertion_id: "A1",
      present: true,
      matches: true,
    },
  ];
  const card = parseOutput(
    "copilot",
    "requested",
    "old_skill",
    skill,
    bytes(JSON.stringify(response)),
    null,
  );
  assert.equal(card.configuration, "old_skill");
  assert.equal(card.requestedModel, "requested");
  assert.equal(card.scores.routing_accuracy, 5);
  assert.equal(card.durationMs, null);
  assert.equal(card.tokens, null);
  assert.equal(card.observation, null);
  assert.deepEqual(card.artifacts, []);

  const defaulted = parseOutput(
    "copilot",
    "requested",
    "",
    skill,
    bytes(validCard),
    null,
  );
  assert.equal(defaulted.configuration, "with_skill");
});

test("parseOutput validates the card's own configuration first", () => {
  const body = validCard.replace(
    '"provider"',
    '"configuration": "bogus", "provider"',
  );
  assert.throws(
    () => parseOutput("copilot", "m", "old_skill", skill, bytes(body), null),
    (error: unknown) =>
      error instanceof OutputError &&
      !error.inventory &&
      error.message ===
        'invalid scorecard: configuration "bogus" is not with_skill, without_skill, or old_skill',
  );
});

test("parseOutput flags scorecard failures as not inventory", () => {
  assert.throws(
    () => parseOutput("copilot", "m", "", skill, bytes("nothing"), new Map()),
    (error: unknown) =>
      error instanceof OutputError &&
      error instanceof Error &&
      !error.inventory &&
      error.message === "invalid scorecard: no JSON object in output" &&
      (error.cause as Error).message ===
        "invalid scorecard: no JSON object in output",
  );
});

function inventoryFailure(message: string) {
  return (error: unknown) =>
    error instanceof OutputError &&
    error.inventory &&
    error.message === message &&
    (error.cause as Error).message === message;
}

// oracle: TestParseOutputRetainsGradesAndClearsTransportClaims (inventory error)
// oracle: TestParseOutputChecksInventory
test("parseOutput flags inventory failures", () => {
  const body = bytes(withAssertions([assertion("z", "Z")]));
  assert.throws(
    () => parseOutput("copilot", "m", "", skill, body, new Map([["a", "A"]])),
    inventoryFailure(
      "scorecard assertion ids do not match the bank: missing [a], unexpected [z]",
    ),
  );
  assert.throws(
    () =>
      parseOutput(
        "copilot",
        "m",
        "",
        skill,
        bytes(validCard),
        new Map([["required", "Required"]]),
      ),
    inventoryFailure(
      "scorecard assertion ids do not match the bank: missing [required], unexpected []",
    ),
  );
  assert.throws(
    () => parseOutput("copilot", "m", "", skill, body, new Map()),
    inventoryFailure(
      "scorecard assertion ids do not match the bank: missing [], unexpected [z]",
    ),
  );
  assert.ok(parseOutput("copilot", "m", "", skill, body, null));
  assert.ok(
    parseOutput(
      "copilot",
      "m",
      "",
      skill,
      bytes(withAssertions([])),
      new Map(),
    ),
  );
});

// oracle: TestParseOutputPinsAssertionText
test("parseOutput replaces returned assertion text with the bank text", () => {
  const inventory = new Map([["A1", "Required"]]);
  for (const provider of ["copilot", "claude", "codex"]) {
    const body = (assertionText: string) => {
      const card = JSON.parse(withAssertions([assertion("A1", assertionText)]));
      card.provider = provider;
      return bytes(JSON.stringify(card));
    };
    assert.ok(
      parseOutput(
        provider,
        "requested",
        "",
        skill,
        body("Required"),
        inventory,
      ),
    );
    assert.ok(
      parseOutput(provider, "requested", "", skill, body("Optional"), null),
    );
    for (const other of ["Optional", "Required "]) {
      const parsed = parseOutput(
        provider,
        "requested",
        "",
        skill,
        body(other),
        inventory,
      );
      assert.equal(parsed.assertions[0]?.text, "Required");
    }
    const quotes = new Map([["A1", 'keeps "surface" byte-exact']]);
    for (const returned of [
      "keeps `surface` byte-exact",
      "keeps 'surface' byte-exact",
    ]) {
      const parsed = parseOutput(
        provider,
        "requested",
        "",
        skill,
        body(returned),
        quotes,
      );
      assert.equal(parsed.assertions[0]?.text, 'keeps "surface" byte-exact');
    }
  }
});

// oracle: TestCheckCardInventory
test("checkCardInventory follows the Go table", () => {
  const cases: [string[], [string, string][], string, string][] = [
    [
      ["b", "a"],
      [
        ["a", "A"],
        ["b", "B"],
      ],
      "",
      "",
    ],
    [
      ["a"],
      [
        ["a", "A"],
        ["b", "B"],
      ],
      "b",
      "",
    ],
    [["a", "x"], [["a", "A"]], "", "x"],
    [
      ["z", "x", "z"],
      [
        ["c", "C"],
        ["b", "B"],
      ],
      "b, c",
      "x, z",
    ],
    [[], [], "", ""],
    [["x"], [], "", "x"],
    [["constructor"], [["__proto__", "P"]], "__proto__", "constructor"],
    [["\u{ffff}", "\u{1f600}", "B", "a"], [], "", "B, a, \u{ffff}, \u{1f600}"],
  ];
  for (const [ids, entries, missing, unexpected] of cases) {
    const inventory = new Map(entries);
    const run = () => checkCardInventory(cardWith(ids, inventory), inventory);
    if (missing === "" && unexpected === "") assert.doesNotThrow(run);
    else
      assert.throws(run, {
        message: `scorecard assertion ids do not match the bank: missing [${missing}], unexpected [${unexpected}]`,
      });
  }
});

test("negative: checkCardInventory refuses an unexpected id", () => {
  const inventory = new Map([["a", "A"]]);
  assert.throws(
    () => checkCardInventory(cardWith(["a", "z"], inventory), inventory),
    {
      message:
        "scorecard assertion ids do not match the bank: missing [], unexpected [z]",
    },
  );
});

// oracle: TestCheckCardInventory (duplicate); the Go message put a repeat under
// "unexpected", which read as an invented id, so a repeat is named on its own.
test("negative: checkCardInventory names a repeated id with its count", () => {
  const inventory = new Map([["a", "A"]]);
  assert.throws(
    () => checkCardInventory(cardWith(["a", "a"], inventory), inventory),
    {
      message:
        "scorecard assertion ids do not match the bank: missing [], unexpected [], repeated [a x2]",
    },
  );
});

test("negative: a card that pads with repeats names what is missing and what repeats", () => {
  // The shape of #91: the first block's ids are left out and later ids repeat.
  const inventory = new Map([
    ["f6-1", "x"],
    ["f6-2", "x"],
    ["f14-1", "x"],
    ["f14-2", "x"],
  ]);
  assert.throws(
    () =>
      checkCardInventory(
        cardWith(["f14-1", "f14-2", "f14-2", "f14-2"], inventory),
        inventory,
      ),
    {
      message:
        "scorecard assertion ids do not match the bank: missing [f6-1, f6-2], unexpected [], repeated [f14-2 x3]",
    },
  );
});

test("negative: an unknown id that repeats is listed once, under unexpected", () => {
  const inventory = new Map([["a", "A"]]);
  assert.throws(
    () => checkCardInventory(cardWith(["a", "z", "z"], inventory), inventory),
    {
      message:
        "scorecard assertion ids do not match the bank: missing [], unexpected [z]",
    },
  );
});

test("negative: checkCardInventory refuses a missing id", () => {
  const inventory = new Map([
    ["a", "A"],
    ["b", "B"],
  ]);
  assert.throws(
    () => checkCardInventory(cardWith(["a"], inventory), inventory),
    {
      message:
        "scorecard assertion ids do not match the bank: missing [b], unexpected []",
    },
  );
});

test("checkCardInventory ignores text and still refuses an unknown id", () => {
  const inventory = new Map([
    ["a", "A"],
    ["b", "B"],
  ]);
  const card = cardWith(
    ["b", "a"],
    new Map([
      ["a", "wrong"],
      ["b", "also wrong"],
    ]),
  );
  assert.doesNotThrow(() => checkCardInventory(card, inventory));
  const quoted = new Map([['say "hi"', "x"]]);
  assert.doesNotThrow(() =>
    checkCardInventory(cardWith(['say "hi"'], new Map()), quoted),
  );
  assert.throws(() => checkCardInventory(cardWith(["z"], new Map()), quoted), {
    message:
      'scorecard assertion ids do not match the bank: missing [say "hi"], unexpected [z]',
  });
});

test("withInventoryText returns the input unchanged unless ids match exactly", () => {
  const inventory = new Map([
    ["a", "A"],
    ["b", "B"],
  ]);
  const make = (ids: string[]) =>
    ids.map((id) => ({ id, text: `returned ${id}`, passed: true }));
  for (const ids of [["a", "z"], ["a", "a"], ["a"], ["a", "b", "c"]]) {
    const input = make(ids);
    const out = withInventoryText(input, inventory);
    assert.deepEqual(out, input);
    out.forEach((item, i) => assert.strictEqual(item, input[i]));
  }
  const input = make(["b", "a"]);
  const out = withInventoryText(input, inventory);
  assert.deepEqual(out, [
    { id: "b", text: "B", passed: true },
    { id: "a", text: "A", passed: true },
  ]);
  out.forEach((item, i) => assert.notStrictEqual(item, input[i]));
  assert.deepEqual(input, make(["b", "a"]));
});

test("negative: parseScorecardForAsset reports syntax errors ahead of earlier duplicate keys", () => {
  assert.throws(
    () => parse('{"provider":"copilot","provider":"copilot",broken}'),
    {
      message:
        "invalid JSON: invalid character 'b' looking for beginning of object key string",
    },
  );
  assert.throws(() => parse('{"provider":"copilot","provider":"copilot"'), {
    message: "invalid JSON: unexpected end of JSON input",
  });
});
