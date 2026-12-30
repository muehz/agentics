import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Case } from "../evidence/bindings.ts";
import { AssetKind } from "./kind.ts";
import { checkCardInventory } from "./inventory.ts";
import { observationGraderSchema } from "./observation-schema.ts";
import { parseScorecardForAsset } from "./provider-output.ts";
import { promptIdentity, runScorecardSchema } from "./schema.ts";
import { Criteria } from "./scorecard.ts";

const golden = (name: string) =>
  readFileSync(new URL(`../compare/fixtures/golden/${name}`, import.meta.url));

/** Reports the first differing line so a mismatch names the schema key at fault. */
function assertSameBytes(actual: Buffer, want: Buffer) {
  if (actual.equals(want)) return;
  const got = actual.toString("utf8").split("\n");
  const exp = want.toString("utf8").split("\n");
  for (let i = 0; i < Math.max(got.length, exp.length); i++)
    if (got[i] !== exp[i])
      assert.fail(
        `line ${i + 1} differs:\n  got:  ${got[i]}\n  want: ${exp[i]}`,
      );
}

const observationCase: Case = {
  version: 1,
  asset: "skills/x/SKILL.md",
  scenario: "happy",
  bank_sha256: "a".repeat(64),
  files: ["fixture.txt"],
  turns: ["Do the work", "Now verify it"],
  assertions: [
    { id: "A1", text: "Keeps `exact` punctuation" },
    { id: "A2", text: "Reports the result" },
  ],
};

const runSchema = (
  inventory: ReadonlyMap<string, string> | null,
  live = false,
) =>
  runScorecardSchema(
    "codex",
    "skills/x/SKILL.md",
    "happy",
    "with_skill",
    AssetKind.Skill,
    inventory,
    live,
  );

// oracle: TestPromptIdentityParsesAssetScenarioConfiguration
test("prompt identity reads the asset, scenario and configuration", () => {
  const prompt =
    'Scenario heading: edge\n- asset (identity only): asset must be exactly "skills/decompose/SKILL.md"\nConfiguration: old_skill. Report this exact configuration.\n';
  assert.deepEqual(promptIdentity(prompt), {
    asset: "skills/decompose/SKILL.md",
    scenario: "edge",
    configuration: "old_skill",
    ok: true,
  });
  assert.deepEqual(promptIdentity(Buffer.from(prompt)), promptIdentity(prompt));
});

// oracle: TestPromptIdentityRejectsSpoofedConfiguration (full-form without_skill)
test("negative: prompt identity trims CRLF line endings and scenario whitespace", () => {
  const got = promptIdentity(
    'Scenario heading:  happy \r\nasset must be exactly "a"\r\nConfiguration: without_skill. Report this exact configuration.\r\n',
  );
  assert.deepEqual(got, {
    asset: "a",
    scenario: "happy",
    configuration: "without_skill",
    ok: true,
  });
});

// oracle: TestPromptIdentityParsesAssetScenarioConfiguration (default configuration)
test("prompt identity defaults the configuration to with_skill", () => {
  const got = promptIdentity(
    'Scenario heading: happy\nasset must be exactly "a"\n',
  );
  assert.equal(got.configuration, "with_skill");
  assert.equal(got.ok, true);
});

test("prompt identity keeps the first asset and scenario lines", () => {
  const got = promptIdentity(
    'Scenario heading: one\nScenario heading: two\nasset must be exactly "first"\nasset must be exactly "second"\n',
  );
  assert.equal(got.asset, "first");
  assert.equal(got.scenario, "one");
});

test("prompt identity takes the whole remainder when the closing quote is missing", () => {
  const got = promptIdentity(
    'Scenario heading: s\nasset must be exactly "open',
  );
  assert.equal(got.asset, "open");
  assert.equal(got.ok, true);
});

// oracle: TestPromptIdentityParsesAssetScenarioConfiguration (missing asset line)
test("negative: a prompt without the asset line is not ok", () => {
  const got = promptIdentity("Scenario heading: happy\n");
  assert.equal(got.ok, false);
  assert.equal(got.asset, "");
  assert.equal(got.scenario, "happy");
});

test("negative: a prompt without a scenario heading is not ok", () => {
  const got = promptIdentity('asset must be exactly "a"\n');
  assert.equal(got.ok, false);
  assert.equal(got.asset, "a");
  assert.equal(got.scenario, "");
});

test("negative: an empty pinned asset is not ok", () => {
  assert.equal(
    promptIdentity('Scenario heading: happy\nasset must be exactly ""\n').ok,
    false,
  );
});

// oracle: TestPromptIdentityRejectsSpoofedConfiguration (roster-like line)
test("negative: a configuration line without the report suffix is ignored", () => {
  const got = promptIdentity(
    'Scenario heading: happy\nasset must be exactly "a"\nConfiguration: old_skill\n',
  );
  assert.equal(got.configuration, "with_skill");
});

// oracle: TestPromptIdentityRejectsSpoofedConfiguration (unrecognized full-form name)
test("negative: an unrecognized configuration name keeps the default", () => {
  const got = promptIdentity(
    'Scenario heading: happy\nasset must be exactly "a"\nConfiguration: evil_skill. Report this exact configuration.\n',
  );
  assert.equal(got.configuration, "with_skill");
});

test("negative: a suffix line without the Configuration prefix keeps the default", () => {
  const got = promptIdentity(
    'Scenario heading: happy\nasset must be exactly "a"\nold_skill. Report this exact configuration.\n',
  );
  assert.equal(got.configuration, "with_skill");
});

test("run schema with two ids matches the Go golden, ids sorted", () => {
  assertSameBytes(
    runSchema(
      new Map([
        ["A2", "second text"],
        ["A1", "first text"],
      ]),
    ),
    golden("schema-run-two-ids.json"),
  );
});

test("run schema without an inventory matches the Go golden", () => {
  assertSameBytes(
    runScorecardSchema(
      "claude",
      "skills/x/SKILL.md",
      "edge",
      "old_skill",
      AssetKind.Skill,
      null,
    ),
    golden("schema-run-no-inventory.json"),
  );
});

test("observation schema matches the Go golden", () => {
  assertSameBytes(
    observationGraderSchema(
      observationCase,
      "claude",
      "with_skill",
      AssetKind.Skill,
    ),
    golden("schema-observation.json"),
  );
});

test("negative: required names in insertion order differ from the golden at the required line", () => {
  const want = golden("schema-run-two-ids.json");
  const parsed = JSON.parse(want.toString("utf8"));
  const insertion = Object.keys(parsed.properties);
  insertion.sort((a, b) => b.localeCompare(a));
  assert.notDeepEqual(insertion, parsed.required);
  parsed.required = insertion;
  const mutated = Buffer.from(JSON.stringify(parsed, null, 2));
  assert.throws(
    () => assertSameBytes(mutated, want),
    /line \d+ differs:\n {2}got: {2}\s+"[a-z_]+",?\n {2}want: /,
  );
});

test("negative: an empty inventory pins zero assertions and drops the alternatives", () => {
  const got = JSON.parse(runSchema(new Map()).toString("utf8"));
  assert.equal(got.properties.assertions.minItems, 0);
  assert.equal(got.properties.assertions.maxItems, 0);
  assert.equal(got.properties.assertions.items.anyOf, undefined);
  assert.equal(got.properties.assertions.items.type, "object");
});

test("negative: without an inventory the assertion count stays open", () => {
  const got = JSON.parse(
    runScorecardSchema(
      "codex",
      "a",
      "s",
      "with_skill",
      AssetKind.Skill,
      null,
    ).toString("utf8"),
  );
  assert.equal("minItems" in got.properties.assertions, false);
  assert.equal("maxItems" in got.properties.assertions, false);
});

test("negative: inventory ids are ordered by bytes, not insertion or code units", () => {
  const got = JSON.parse(
    runSchema(
      new Map([
        ["\u{1f600}", "astral"],
        ["￮", "bmp"],
        ["b", "b text"],
        ["a", "a text"],
      ]),
    ).toString("utf8"),
  );
  const ids = got.properties.assertions.items.anyOf.map(
    (alt: { properties: { id: { enum: string[] } } }) =>
      alt.properties.id.enum[0],
  );
  assert.deepEqual(ids, ["a", "b", "￮", "\u{1f600}"]);
});

test("negative: markup characters in pinned text are escaped like Go", () => {
  const out = runSchema(new Map([["A1", "a<b>&c"]])).toString("utf8");
  assert.match(out, /"a\\u003cb\\u003e\\u0026c"/);
  assert.equal(out.includes("a<b>"), false);
});

test("negative: the output has no trailing newline and uses two-space indent", () => {
  const out = runSchema(null).toString("utf8");
  assert.equal(out.endsWith("}"), true);
  assert.equal(out.startsWith('{\n  "additionalProperties": false,\n'), true);
});

test("negative: an observation without turns or assertions bounds turns at zero and keeps empty alternatives", () => {
  const out = observationGraderSchema(
    { ...observationCase, turns: null, assertions: null },
    "codex",
    "old_skill",
    AssetKind.Skill,
  ).toString("utf8");
  const got = JSON.parse(out);
  assert.equal(got.properties.assertions.minItems, 0);
  assert.equal(got.properties.assertions.maxItems, 0);
  assert.deepEqual(got.properties.assertions.items, { anyOf: [] });
  assert.equal(
    got.properties.claims.items.properties.evidence.properties.turn.maximum,
    0,
  );
  assert.match(out, /"anyOf": \[\]/);
  assert.deepEqual(got.properties.configuration.enum, ["old_skill"]);
  assert.deepEqual(got.properties.provider.enum, ["codex"]);
});

test("negative: observation required keeps its declared order and bank feedback comes last", () => {
  const got = JSON.parse(
    observationGraderSchema(
      observationCase,
      "claude",
      "with_skill",
      AssetKind.Skill,
    ).toString("utf8"),
  );
  assert.deepEqual(got.required, [
    "provider",
    "model",
    "asset",
    "scenario",
    "configuration",
    "scores",
    "evidence",
    "highest_risk",
    "top_fix",
    "recommendation",
    "assertions",
    "claims",
    "bank_feedback",
  ]);
});

// oracle: TestRunScorecardSchemaPinsIdentityAndRequiresAll
test("negative: the run schema is strict and pins the provider, asset, scenario and configuration", () => {
  for (const provider of ["codex", "claude"]) {
    const got = JSON.parse(
      runScorecardSchema(
        provider,
        "skills/decompose/SKILL.md",
        "edge",
        "with_skill",
        AssetKind.Skill,
        null,
      ).toString("utf8"),
    );
    assert.equal(got.additionalProperties, false, provider);
    assert.deepEqual(
      [...got.required].sort(),
      Object.keys(got.properties).sort(),
      provider,
    );
    for (const [field, want] of [
      ["provider", provider],
      ["asset", "skills/decompose/SKILL.md"],
      ["scenario", "edge"],
      ["configuration", "with_skill"],
    ] as const)
      assert.deepEqual(
        got.properties[field].enum,
        [want],
        `${provider} ${field}`,
      );
  }
});

type SchemaNode = Record<string, unknown>;

const subsetKeywords = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "enum",
  "anyOf",
  "items",
  "minItems",
  "maxItems",
  "minimum",
  "maximum",
  "minLength",
  "pattern",
]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Checks a decoded JSON value against the JSON Schema subset the run and
 * observation schemas use, refusing any other keyword so a schema change
 * cannot pass unchecked. Lengths count UTF-8 bytes as Go's len does. Go's
 * RE2 and JavaScript disagree on non-ASCII spaces in \s; the values checked
 * here are ASCII.
 */
function schemaSubsetValidate(schema: SchemaNode, value: unknown): void {
  subsetAt("$", schema, value);
}

function subsetAt(path: string, schema: SchemaNode, value: unknown): void {
  for (const key of Object.keys(schema))
    if (!subsetKeywords.has(key))
      throw new Error(
        `${path}: unsupported schema keyword ${JSON.stringify(key)}`,
      );
  if (Array.isArray(schema.anyOf)) {
    const errors: string[] = [];
    for (const alternative of schema.anyOf) {
      try {
        subsetAt(path, alternative as SchemaNode, value);
        return;
      } catch (error) {
        errors.push((error as Error).message);
      }
    }
    throw new Error(
      `${path}: no anyOf alternative matched: ${errors.join("; ")}`,
    );
  }
  if (Array.isArray(schema.enum)) {
    if (schema.enum.some((entry) => entry === value)) return;
    throw new Error(`${path}: ${String(value)} not in enum`);
  }
  switch (schema.type) {
    case "object": {
      if (!isObject(value)) throw new Error(`${path}: not an object`);
      const properties = isObject(schema.properties) ? schema.properties : {};
      if (Array.isArray(schema.required))
        for (const name of schema.required as string[])
          if (!Object.hasOwn(value, name))
            throw new Error(`${path}: missing required ${name}`);
      for (const [name, child] of Object.entries(value)) {
        if (!Object.hasOwn(properties, name)) {
          if (schema.additionalProperties === false)
            throw new Error(`${path}: additional property ${name}`);
          continue;
        }
        subsetAt(`${path}.${name}`, properties[name] as SchemaNode, child);
      }
      return;
    }
    case "array": {
      if (!Array.isArray(value)) throw new Error(`${path}: not an array`);
      if (typeof schema.minItems === "number" && value.length < schema.minItems)
        throw new Error(`${path}: fewer than ${schema.minItems} items`);
      if (typeof schema.maxItems === "number" && value.length > schema.maxItems)
        throw new Error(`${path}: more than ${schema.maxItems} items`);
      if (isObject(schema.items))
        value.forEach((child, i) =>
          subsetAt(`${path}[${i}]`, schema.items as SchemaNode, child),
        );
      return;
    }
    case "string": {
      if (typeof value !== "string") throw new Error(`${path}: not a string`);
      if (
        typeof schema.minLength === "number" &&
        Buffer.byteLength(value, "utf8") < schema.minLength
      )
        throw new Error(`${path}: shorter than ${schema.minLength}`);
      if (
        typeof schema.pattern === "string" &&
        !new RegExp(schema.pattern, "u").test(value)
      )
        throw new Error(
          `${path}: does not match pattern ${JSON.stringify(schema.pattern)}`,
        );
      return;
    }
    case "integer": {
      if (typeof value !== "number" || !Number.isInteger(value))
        throw new Error(`${path}: not an integer`);
      if (typeof schema.minimum === "number" && value < schema.minimum)
        throw new Error(`${path}: below minimum ${schema.minimum}`);
      if (typeof schema.maximum === "number" && value > schema.maximum)
        throw new Error(`${path}: above maximum ${schema.maximum}`);
      return;
    }
    case "boolean":
      if (typeof value !== "boolean") throw new Error(`${path}: not a boolean`);
      return;
    default:
      throw new Error(`${path}: unsupported type ${String(schema.type)}`);
  }
}

// oracle: TestSchemaSubsetRejectsUnknownKeyword
test("negative: the schema subset checker refuses a keyword outside its subset", () => {
  assert.throws(
    () => schemaSubsetValidate({ type: "string", format: "x" }, "x"),
    { message: '$: unsupported schema keyword "format"' },
  );
});

// oracle: TestSchemaSubsetPatternRejectsWhitespaceOnly
test("negative: the schema subset checker refuses a whitespace-only value under the nonblank pattern", () => {
  const schema = { type: "string", minLength: 1, pattern: "\\S" };
  assert.throws(() => schemaSubsetValidate(schema, " "), /pattern/);
  assert.doesNotThrow(() => schemaSubsetValidate(schema, "x"));
});

// oracle: TestLegacyStringEvidenceSchemaAdmittedTheFailure
test("negative: the legacy string evidence schema admitted a citation serialized as a string", () => {
  const failing = JSON.parse(
    JSON.stringify(
      '{"turn":1,"quote":"Observed action.","reason":"seen","support":"x"}',
    ),
  );
  assert.equal(typeof failing, "string");
  assert.doesNotThrow(() => schemaSubsetValidate({ type: "string" }, failing));
});

// oracle: TestSchemaShapedCardParses
test("negative: schema-shaped cards pass the run schema and the decoder, and both refuse a whitespace-only top_fix", () => {
  const schema = JSON.parse(
    runScorecardSchema(
      "codex",
      "skills/decompose/SKILL.md",
      "edge",
      "with_skill",
      AssetKind.Skill,
      null,
    ).toString("utf8"),
  );
  const scores =
    '"scores":{"routing_accuracy":4,"workflow_completeness":4,"reference_utilization":4,"output_quality":4,"boundary_discipline":4,"pressure_resilience":4}';
  const card = (
    topFix: string,
    assertions: string,
    claims: string,
    feedback: string,
  ) =>
    Buffer.from(
      `{"provider":"codex","model":"gpt-6-luna","asset":"skills/decompose/SKILL.md","scenario":"edge","configuration":"with_skill",${scores},"evidence":"e","highest_risk":"r","top_fix":"${topFix}","recommendation":"retest-as-is","assertions":${assertions},"claims":${claims},"bank_feedback":${feedback}}`,
    );
  const validate = (data: Buffer) =>
    schemaSubsetValidate(schema, JSON.parse(data.toString("utf8")));
  const decode = (data: Buffer) =>
    parseScorecardForAsset("codex", "gpt-6-luna", () => AssetKind.Skill, data);
  const emptyFeedback =
    '{"could_pass_wrong_output":[],"uncovered_outcomes":[],"unverifiable_assertions":[]}';

  const empty = card("f", "[]", "[]", emptyFeedback);
  assert.doesNotThrow(() => validate(empty));
  assert.deepEqual(decode(empty).assertions, []);

  const populated = card(
    "f",
    '[{"id":"s0-x","text":"t","passed":false,"evidence":"e"}]',
    '[{"text":"c","verified":true,"evidence":"e"}]',
    '{"could_pass_wrong_output":["a"],"uncovered_outcomes":["b"],"unverifiable_assertions":["c"]}',
  );
  assert.doesNotThrow(() => validate(populated));
  const parsed = decode(populated);
  assert.deepEqual(parsed.assertions, [
    { id: "s0-x", text: "t", passed: false, evidence: '"e"' },
  ]);
  assert.deepEqual(parsed.claims, [
    { text: "c", verified: true, evidence: '"e"' },
  ]);

  const blankTopFix = card("   ", "[]", "[]", emptyFeedback);
  assert.throws(() => validate(blankTopFix), {
    message: '$.top_fix: does not match pattern "\\\\S"',
  });
  assert.throws(() => decode(blankTopFix), { message: "top_fix is empty" });
});

test("the live schema requires criterion evidence even when narrative evidence parses", () => {
  const card = {
    provider: "codex",
    model: "grader",
    asset: "skills/x/SKILL.md",
    scenario: "happy",
    configuration: "with_skill",
    scores: Object.fromEntries(Criteria.map((name) => [name, 4])),
    evidence: "Subject followed the instructions.",
    highest_risk: "Minor omissions.",
    top_fix: "List the steps.",
    recommendation: "retest-as-is",
    assertions: [],
    claims: [],
    bank_feedback: {
      could_pass_wrong_output: [],
      uncovered_outcomes: [],
      unverifiable_assertions: [],
    },
  };
  schemaSubsetValidate(JSON.parse(runSchema(null).toString("utf8")), card);
  const decoded = parseScorecardForAsset(
    card.provider,
    card.model,
    () => AssetKind.Skill,
    Buffer.from(JSON.stringify(card)),
  );
  assert.deepEqual(decoded.scores, card.scores);
  const schema = JSON.parse(runSchema(null, true).toString("utf8"));
  assert.throws(() => schemaSubsetValidate(schema, card), {
    message: "$: missing required criterion_evidence",
  });
});

test("the live schema closes each criterion, observation and rule citation", () => {
  const schema = JSON.parse(runSchema(null, true).toString("utf8"));
  const criterion = schema.properties.criterion_evidence;
  assert.ok(criterion, "live schema must define criterion_evidence");
  const observation = {
    case: "happy",
    turn: 1,
    source: "_eval/subject-response.txt",
    quote: "I chose the planning workflow.",
  };
  const rule = {
    kind: "rubric",
    source: "rubric.md",
    quote: "Select the workflow",
  };
  const record = {
    basis: "rubric",
    reason: "The answer selected a workflow.",
    observation,
    rules: [rule],
  };
  const complete = Object.fromEntries(Criteria.map((name) => [name, record]));
  schemaSubsetValidate(criterion, complete);
  const { routing_accuracy, ...others } = complete;
  assert.throws(() => schemaSubsetValidate(criterion, others), {
    message: "$: missing required routing_accuracy",
  });
  assert.throws(
    () => schemaSubsetValidate(criterion, { ...complete, bonus: record }),
    {
      message: "$: additional property bonus",
    },
  );
  const validate = (entry: unknown) =>
    schemaSubsetValidate(criterion, { ...others, routing_accuracy: entry });
  validate({
    ...routing_accuracy,
    basis: "unresolved",
    reason: "No tool inventory.",
  });
  for (const [edit, message] of [
    [{ reason: "   " }, /routing_accuracy\.reason: does not match pattern/],
    [{ basis: "guess" }, /routing_accuracy\.basis: guess not in enum/],
    [{ extra: true }, /routing_accuracy: additional property extra/],
    [
      { observation: { ...observation, turn: 0 } },
      /observation\.turn: below minimum 1/,
    ],
    [
      { observation: { ...observation, id: "A1" } },
      /observation: additional property id/,
    ],
    [{ rules: [] }, /routing_accuracy\.rules: fewer than 1 items/],
    [
      { rules: Array(21).fill(rule) },
      /routing_accuracy\.rules: more than 20 items/,
    ],
    [
      { rules: [{ ...rule, kind: "assertion" }] },
      /rules\[0\]\.kind: assertion not in enum/,
    ],
    [{ rules: [{ ...rule, id: "A1" }] }, /rules\[0\]: additional property id/],
  ] as const) {
    assert.throws(() => validate({ ...record, ...edit }), message);
  }
});

// ---- literals strict structured output refuses ----

test("a pinned text with a double quote or newline is left a free nonblank string", () => {
  const nonblank = { type: "string", minLength: 1, pattern: "\\S" };
  const run = JSON.parse(
    runSchema(
      new Map([
        ["A1", 'declines the "reviewed" claim'],
        ["A2", "first line\nsecond line"],
        ["A3", "carriage\rreturn"],
        ["A4", "keeps `surface` and it's fine"],
      ]),
    ).toString("utf8"),
  );
  const texts = run.properties.assertions.items.anyOf.map(
    (alternative: { properties: { id: unknown; text: unknown } }) => [
      alternative.properties.id,
      alternative.properties.text,
    ],
  );
  assert.deepEqual(texts, [
    [{ type: "string", enum: ["A1"] }, nonblank],
    [{ type: "string", enum: ["A2"] }, nonblank],
    [{ type: "string", enum: ["A3"] }, nonblank],
    // Backticks and apostrophes stay pinned, as before.
    [
      { type: "string", enum: ["A4"] },
      { type: "string", enum: ["keeps `surface` and it's fine"] },
    ],
  ]);
  const observation = JSON.parse(
    observationGraderSchema(
      {
        ...observationCase,
        assertions: [
          { id: "A1", text: 'declines the "reviewed" claim' },
          { id: "A2", text: "Reports the result" },
        ],
      },
      "codex",
      "with_skill",
      AssetKind.Skill,
    ).toString("utf8"),
  );
  assert.deepEqual(
    observation.properties.assertions.items.anyOf.map(
      (alternative: { properties: { text: unknown } }) =>
        alternative.properties.text,
    ),
    [nonblank, { type: "string", enum: ["Reports the result"] }],
  );
});

test("negative: no schema literal carries a quote or newline once text is unpinned", () => {
  const run = runSchema(new Map([["A1", 'keeps "surface" byte-exact']]));
  const enums: string[] = [];
  JSON.parse(run.toString("utf8"), (key, value) => {
    if (key === "enum") enums.push(...(value as string[]));
    return value;
  });
  for (const literal of enums) assert.doesNotMatch(literal, /["\n\r]/);
});

test("an unpinned text no longer has to match the bank after parsing", () => {
  const inventory = new Map([["A1", 'declines the "reviewed" claim']]);
  const card = (text: string) => ({
    assertions: [{ id: "A1", text, passed: true, evidence: "e" }],
  });
  assert.doesNotThrow(() =>
    checkCardInventory(card('declines the "reviewed" claim'), inventory),
  );
  assert.doesNotThrow(() =>
    checkCardInventory(card("declines the reviewed claim"), inventory),
  );
});
