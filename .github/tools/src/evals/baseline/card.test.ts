import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { isNotExist } from "../platform/fs-error.ts";
import { skillTarget } from "../packet/target.ts";
import { openRoot } from "../storage/root.ts";
import {
  BASELINE_PROVIDER,
  parseScores,
  readGradedScores,
  readHistoricalFile,
  readScores,
  validateCard,
  validateCardGrading,
} from "./card.ts";

// The rows are what Go's validateBaselineCard and baselineScores answered for
// each input; no decoder text in this file is typed by hand unless a test pins
// a row's generated text to a literal.
interface Row {
  name: string;
  input: string;
  input_base64: string;
  validate_error: string;
  scores_error: string;
  scores?: { name: string; text: string; value: number }[];
}
const rows: Row[] = JSON.parse(
  readFileSync(new URL("./fixtures/card-errors.json", import.meta.url), "utf8"),
);

// The generator validates every row against these.
const config = { model: "gpt-5.4" };
const target = skillTarget("intent");
const scenario = "happy";

function row(name: string): Row {
  const found = rows.find((candidate) => candidate.name === name);
  assert.ok(found, `card-errors.json has no case named ${name}`);
  return found;
}

const bytes = (name: string) => Buffer.from(row(name).input_base64, "base64");

// encoding/json writes each invalid UTF-8 byte of a Go string as U+FFFD, and
// the TypeScript text carries such a byte as a reserved DC80..DCFF surrogate.
const marshalled = (text: string) => text.replace(/[\udc80-\udcff]/g, "\ufffd");

function validateError(data: Uint8Array): string {
  try {
    validateCard(data, config, target, scenario);
    return "";
  } catch (error) {
    assert.ok(error instanceof Error);
    return marshalled(error.message);
  }
}

function scoresOutcome(data: Uint8Array) {
  try {
    const scores = parseScores(data);
    return {
      error: "",
      scores: [...scores]
        .map(([name, score]) => ({
          name: marshalled(name),
          text: score.text,
          value: score.value,
        }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    };
  } catch (error) {
    assert.ok(error instanceof Error);
    return { error: marshalled(error.message), scores: undefined };
  }
}

/** Asserts both readers give the named row's Go answer, optionally pinned to literals. */
function check(
  name: string,
  pinned: { validate?: string; scores?: string } = {},
): void {
  const expected = row(name);
  if (pinned.validate !== undefined)
    assert.equal(expected.validate_error, pinned.validate, `${name} generated`);
  if (pinned.scores !== undefined)
    assert.equal(expected.scores_error, pinned.scores, `${name} generated`);
  assert.equal(validateError(bytes(name)), expected.validate_error, name);
  const outcome = scoresOutcome(bytes(name));
  assert.equal(outcome.error, expected.scores_error, name);
  assert.deepEqual(outcome.scores, expected.scores, name);
}

function scoreOf(name: string, key = "a") {
  const score = parseScores(bytes(name)).get(key);
  assert.ok(score, `${name} has no score ${key}`);
  return score;
}

test("the generated file has one uniquely named row per case", () => {
  assert.ok(rows.length > 100);
  assert.equal(new Set(rows.map((r) => r.name)).size, rows.length);
});

test("every generated case gets Go's answer from both readers", () => {
  for (const { name } of rows) check(name);
});

test("the baseline provider is copilot", () => {
  assert.equal(BASELINE_PROVIDER, "copilot");
});

test("card validation normalizes the method without changing historical score text", () => {
  const scores = '"scores":{"numeric":4.0,"quoted":"4.50"}';
  const stage = '{"provider":"copilot","requested_model":"gpt-5.4"}';
  const grade = `"grading":{"method":"separate-provider-v1","subject":${stage},"grader":${stage}}`;
  const separate = Buffer.from(`{${scores},${grade}}`);
  assert.equal(
    validateCard(separate, config, target, scenario),
    "separate-provider-v1",
  );
  assert.throws(
    () => validateCard(Buffer.from(`{${scores}}`), config, target, scenario),
    /grading.*separate-provider-v1/,
  );
  assert.deepEqual(
    [...parseScores(separate)],
    [
      ["numeric", { text: "4.0", value: 4 }],
      ["quoted", { text: "4.50", value: 4.5 }],
    ],
  );
  const duplicate = Buffer.from(`{${scores},${grade},"Grading":null}`);
  assert.equal(
    validateError(duplicate),
    'invalid JSON: duplicate JSON property "Grading"',
  );
});

test("card validation applies retained grading provenance rules after historical score checks", () => {
  for (const [grading, expected] of [
    ["null", "grading must be an object"],
    [
      '{"method":"self-graded-v1"}',
      'grading.method must be "separate-provider-v1"',
    ],
    [
      '{"method":"separate-provider-v1","subject":{}}',
      "grading.subject.provider must be a nonempty string",
    ],
  ] as const) {
    const data = Buffer.from(
      `{"scores":{"criterion":4.0},"grading":${grading}}`,
    );
    assert.equal(validateError(data), expected);
  }
  const invalidScore = Buffer.from(
    '{"scores":{"criterion":5.5},"grading":null}',
  );
  assert.equal(validateError(invalidScore), "score criterion is outside 0..5");
});

test("negative: baseline cards without grading are rejected after score and identity checks", () => {
  const noGrading = Buffer.from('{"scores":{"a":4.0}}');
  for (const fn of [
    () => validateCard(noGrading, config, target, scenario),
    () => validateCardGrading(noGrading, config, target, scenario),
    () => parseScores(noGrading),
  ]) {
    assert.throws(
      fn,
      (error: unknown) =>
        error instanceof Error &&
        /grading/.test(error.message) &&
        /separate-provider-v1/.test(error.message),
    );
  }
  const badProviderNoGrading = Buffer.from(
    '{"provider":"codex","scores":{"a":4.0}}',
  );
  assert.equal(
    validateError(badProviderNoGrading),
    'provider mismatch: got "codex" want "copilot"',
  );
});

test("negative: score text is kept verbatim", () => {
  const texts = ["a", "b", "c"].map((key) => scoreOf("verbatim-text", key));
  for (const [score, text, value] of [
    [texts[0]!, "4.0", 4],
    [texts[1]!, "4", 4],
    [texts[2]!, "4.50", 4.5],
  ] as const) {
    assert.equal(score.text, text, `expected text ${text}, got ${score.text}`);
    assert.equal(score.value, value);
  }
  check("verbatim-text");
});

test("a score written as a number string keeps the decoded string as its text", () => {
  assert.deepEqual(scoreOf("string-integer"), { text: "4", value: 4 });
  assert.deepEqual(scoreOf("string-escaped-digit"), { text: "4", value: 4 });
  check("string-decimal");
});

test("negative: a string score must match the JSON number grammar", () => {
  for (const [name, text] of [
    ["string-leading-space", " 4"],
    ["string-trailing-space", "4 "],
    ["string-empty", ""],
    ["string-minus", "-"],
    ["string-plus", "+4"],
    ["string-leading-zero", "04"],
  ])
    check(name!, {
      scores: `json: cannot unmarshal string "${text}" into Go value of type json.Number: invalid syntax`,
    });
});

test("negative: a rejected string score is quoted as it was written", () => {
  for (const name of [
    "quote-escaped-slash",
    "quote-escaped-e-acute",
    "quote-raw-e-acute",
    "quote-raw-invalid-byte",
    "quote-lone-surrogate",
    "quote-raw-line-separator",
    "quote-mixed",
  ])
    check(name);
  check("quote-escaped-slash", {
    scores:
      'json: cannot unmarshal string "x\\/" into Go value of type json.Number: invalid syntax',
  });
});

test("negative: a null score has empty text that does not parse", () => {
  check("score-null", {
    validate:
      'score a is not a number: strconv.ParseFloat: parsing "": invalid syntax',
    scores:
      'score a is not a number: strconv.ParseFloat: parsing "": invalid syntax',
  });
});

test("negative: a bool, object or array score names its kind", () => {
  for (const [name, kind] of [
    ["score-true", "bool"],
    ["score-object", "object"],
    ["score-array", "array"],
  ])
    check(name!, {
      scores: `json: cannot unmarshal ${kind} into Go value of type json.Number`,
    });
});

test("negative: an overflowing score is out of range and an underflowing one is zero", () => {
  check("overflow", {
    scores:
      'score a is not a number: strconv.ParseFloat: parsing "1e999": value out of range',
  });
  check("string-overflow");
  assert.deepEqual(scoreOf("underflow"), { text: "1e-999", value: 0 });
  assert.ok(Object.is(scoreOf("negative-zero").value, -0));
});

test("a repeated score key keeps the last value, and score keys are case-sensitive", () => {
  assert.deepEqual(scoreOf("score-duplicate-last-wins"), {
    text: "3",
    value: 3,
  });
  assert.equal(parseScores(bytes("score-keys-case-sensitive")).size, 2);
});

test("top-level keys match the struct fields without regard to case", () => {
  for (const name of ["key-upper", "key-long-s", "key-title"])
    assert.deepEqual(scoreOf(name), { text: "4", value: 4 });
  check("provider-key-case", {
    validate: 'provider mismatch: got "codex" want "copilot"',
  });
});

test("negative: a repeated scores object merges into the earlier one", () => {
  for (const name of ["scores-merge-case", "scores-merge-same"]) {
    const scores = parseScores(bytes(name));
    assert.deepEqual([...scores.keys()].sort(), ["a", "b"], name);
    assert.equal(validateError(bytes(name)), "", name);
  }
  assert.deepEqual(scoreOf("scores-merge-overwrite"), { text: "2", value: 2 });
  assert.deepEqual(scoreOf("scores-merge-empty"), { text: "4", value: 4 });
});

test("negative: a null scores value resets the earlier scores", () => {
  check("scores-null-reset", {
    validate: "card has no scores",
    scores: "card has no scores",
  });
  assert.deepEqual(
    [...parseScores(bytes("scores-null-then-object")).keys()],
    ["b"],
  );
});

test("negative: the first decode error in document order sticks", () => {
  check("scores-error-sticks", {
    scores: "json: cannot unmarshal bool into Go value of type json.Number",
  });
  check("scores-first-error-bool");
  check("scores-first-error-string", {
    scores:
      'json: cannot unmarshal string "x" into Go value of type json.Number: invalid syntax',
  });
});

test("negative: a scores value that is not an object names the key as written", () => {
  check("scores-string", {
    scores:
      "json: cannot unmarshal string into Go struct field .scores of type map[string]json.Number",
  });
  check("scores-upper-string", {
    scores:
      "json: cannot unmarshal string into Go struct field .SCORES of type map[string]json.Number",
  });
});

test("negative: a top-level non-object names each reader's struct type", () => {
  check("top-array", {
    validate:
      'json: cannot unmarshal array into Go value of type struct { Provider jsontext.Value "json:\\"provider\\""; Model jsontext.Value "json:\\"requested_model\\""; Asset jsontext.Value "json:\\"asset\\""; Scenario jsontext.Value "json:\\"scenario\\""; Scores map[string]json.Number "json:\\"scores\\"" }',
    scores:
      'json: cannot unmarshal array into Go value of type struct { Scores map[string]json.Number "json:\\"scores\\"" }',
  });
  check("top-null", {
    validate: "card has no scores",
    scores: "card has no scores",
  });
});

test("negative: a card with no scores is refused", () => {
  for (const name of ["scores-empty", "scores-missing", "scores-null"])
    check(name, {
      validate: "card has no scores",
      scores: "card has no scores",
    });
});

test("negative: trailing data is reported before an earlier type error", () => {
  check("trailing-after-type-error", {
    validate: "invalid character 'y' after top-level value",
    scores: "invalid character 'y' after top-level value",
  });
  check("trailing-after-scores-type-error");
  check("trailing-object", {
    scores: "invalid character '{' after top-level value",
  });
  check("trailing-whitespace", { validate: "", scores: "" });
});

test("negative: syntax errors use Go's Unmarshal wording", () => {
  for (const name of ["empty", "whitespace-only", "cut-off", "cut-off-string"])
    check(name, { scores: "unexpected end of JSON input" });
  check("bad-literal", {
    scores: "invalid character '}' in literal true (expecting 'e')",
  });
  check("bad-number", { scores: "invalid character '}' in numeric literal" });
  check("leading-bom");
});

test("negative: a score outside 0..5 is refused and both bounds are accepted", () => {
  for (const name of ["range-above", "range-below", "range-string-above"])
    check(name, { validate: "score a is outside 0..5" });
  for (const name of ["boundary-zero", "boundary-five"])
    check(name, { validate: "" });
});

test("negative: each present field must match", () => {
  for (const [name, text] of [
    ["provider-mismatch", 'provider mismatch: got "codex" want "copilot"'],
    [
      "requested-model-mismatch",
      'requested_model mismatch: got "other" want "gpt-5.4"',
    ],
    [
      "asset-mismatch",
      'asset mismatch: got "skills/gate/SKILL.md" want "skills/intent/SKILL.md"',
    ],
    ["scenario-mismatch", 'scenario mismatch: got "sad" want "happy"'],
  ])
    check(name!, { validate: text! });
  check("absent-fields", { validate: "" });
  check("valid", { validate: "" });
});

test("negative: a field present as null counts as the empty string", () => {
  check("requested-model-null", {
    validate: 'requested_model mismatch: got "" want "gpt-5.4"',
  });
  check("provider-duplicate-null-last", {
    validate: 'provider mismatch: got "" want "copilot"',
  });
});

test("negative: a field that is not a string is refused", () => {
  check("asset-number", {
    validate:
      "asset is not a string: json: cannot unmarshal number into Go value of type string",
  });
  for (const name of [
    "provider-true",
    "provider-object",
    "provider-number",
    "provider-array",
  ])
    check(name);
});

test("negative: a mismatch quotes the value the way Go's %q does", () => {
  check("provider-quoted", {
    validate: 'provider mismatch: got "\u00e9\\x01 " want "copilot"',
  });
  check("raw-invalid-byte-provider");
  check("provider-escaped-lone-surrogate");
});

test("negative: checks run in Go's order", () => {
  check("field-order-provider-before-asset", {
    validate: 'provider mismatch: got "codex" want "copilot"',
  });
  check("field-order-model-before-scenario", {
    validate: 'requested_model mismatch: got "y" want "gpt-5.4"',
  });
  check("field-order-score-before-provider", {
    validate: "score a is outside 0..5",
  });
  check("field-order-number-before-provider");
  check("field-order-no-scores-before-provider", {
    validate: "card has no scores",
  });
});

async function fixture(t: TestContext) {
  const base = await fs.mkdtemp(path.join(tmpdir(), "agentics-baseline-card-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const directory = path.join(base, "root");
  await fs.mkdir(directory);
  return { base, directory };
}

async function link(t: TestContext, target: string, name: string) {
  try {
    await fs.symlink(target, name, "file");
    return true;
  } catch (error) {
    if (
      process.platform === "win32" &&
      (error as NodeJS.ErrnoException).code === "EPERM"
    ) {
      t.skip("creating symlinks needs developer mode or elevation on Windows");
      return false;
    }
    throw error;
  }
}

test("negative: a historical card link that escapes the root is refused, and readScores follows it", async (t) => {
  const { base, directory } = await fixture(t);
  const stage = '{"provider":"copilot","requested_model":"gpt-5.4"}';
  await fs.writeFile(
    path.join(base, "outside.json"),
    `{"scores":{"a":4.0},"grading":{"method":"separate-provider-v1","subject":${stage},"grader":${stage}}}`,
  );
  const name = "card.json";
  if (
    !(await link(
      t,
      path.join(base, "outside.json"),
      path.join(directory, name),
    ))
  )
    return;
  const root = await openRoot(directory);
  t.after(() => root.close());
  await assert.rejects(readHistoricalFile(root, name), {
    message: `${name}: openat ${name}: path escapes from parent`,
  });
  assert.deepEqual(
    [...readScores(path.join(directory, name))],
    [["a", { text: "4.0", value: 4 }]],
  );
});

test("negative: a historical card over 1 MiB is refused and one at the limit is read", async (t) => {
  const { directory } = await fixture(t);
  const stage = '{"provider":"copilot","requested_model":"gpt-5.4"}';
  const card = Buffer.from(
    `{"scores":{"a":4},"grading":{"method":"separate-provider-v1","subject":${stage},"grader":${stage}}}`,
  );
  const exact = Buffer.concat([
    card,
    Buffer.alloc((1 << 20) - card.length, 32),
  ]);
  await fs.writeFile(path.join(directory, "exact.json"), exact);
  await fs.writeFile(
    path.join(directory, "over.json"),
    Buffer.concat([exact, Buffer.from(" ")]),
  );
  const root = await openRoot(directory);
  t.after(() => root.close());
  assert.deepEqual(await readHistoricalFile(root, "exact.json"), exact);
  await assert.rejects(readHistoricalFile(root, "over.json"), {
    message: "read over.json: input exceeds 1048576-byte limit",
  });
  assert.equal(
    readScores(path.join(directory, "over.json")).get("a")?.text,
    "4",
  );
});

test("readScores names the path of a missing card as Go's os.ReadFile does", async (t) => {
  const { directory } = await fixture(t);
  const missing = path.join(directory, "missing.json");
  assert.throws(
    () => readScores(missing),
    (error: unknown) => {
      assert.ok(isNotExist(error));
      assert.ok((error as Error).message.startsWith(`open ${missing}: `));
      return true;
    },
  );
});

test("readScores throws Go's decode text for a bad card", async (t) => {
  const { directory } = await fixture(t);
  const file = path.join(directory, "bad.json");
  await fs.writeFile(file, bytes("score-null"));
  assert.throws(() => readScores(file), {
    message: row("score-null").scores_error,
  });
});

test("validateCardGrading and readGradedScores extract subjectEffort and graderEffort when present", async (t) => {
  const { directory } = await fixture(t);
  const withEffort = Buffer.from(
    JSON.stringify({
      scores: { routing_accuracy: 4 },
      grading: {
        method: "separate-provider-v1",
        subject: {
          provider: "copilot",
          requested_model: "gpt-5.4",
          effort: "medium",
        },
        grader: {
          provider: "copilot",
          requested_model: "gpt-5.4",
          effort: "high",
        },
      },
    }),
  );
  assert.deepEqual(validateCardGrading(withEffort, config, target, scenario), {
    method: "separate-provider-v1",
    graderProvider: "copilot",
    graderModel: "gpt-5.4",
    subjectEffort: "medium",
    graderEffort: "high",
  });
  const file = path.join(directory, "effort.json");
  await fs.writeFile(file, withEffort);
  const parsed = readGradedScores(file);
  assert.equal(parsed.subjectEffort, "medium");
  assert.equal(parsed.graderEffort, "high");

  const withoutEffort = Buffer.from(
    JSON.stringify({
      scores: { routing_accuracy: 4 },
      grading: {
        method: "separate-provider-v1",
        subject: { provider: "copilot", requested_model: "gpt-5.4" },
        grader: { provider: "copilot", requested_model: "gpt-5.4" },
      },
    }),
  );
  const legacy = validateCardGrading(withoutEffort, config, target, scenario);
  assert.equal(legacy.subjectEffort, undefined);
  assert.equal(legacy.graderEffort, undefined);
});
