import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  CycleRecordVersion,
  decodeCycleRecord,
  ErrNoCycleRecord,
  MaxCycleRecordBytes,
  type CycleRecord,
} from "./schema.ts";
import { FailureKind } from "./failure.ts";

const decode = (text: string | Uint8Array) =>
  decodeCycleRecord(typeof text === "string" ? Buffer.from(text) : text);
const rejects = (text: string | Uint8Array, message: string) =>
  assert.throws(() => decode(text), { message });
const zero = (): CycleRecord => ({
  version: 1n,
  kind: "",
  name: "",
  asset: "",
  digest: null,
  source: null,
  control: null,
  providers: null,
  scenarios: null,
  startedAt: "",
});
const field = (path: string, value: string, type: string) =>
  `json: cannot unmarshal ${value} into Go struct field CycleRecord.${path} of type ${type}`;
const element = (path: string, value: string, type: string) =>
  `json: cannot unmarshal ${value} into CycleRecord.${path} of type ${type}`;

test("the exported bounds and markers carry the Go values", () => {
  assert.equal(MaxCycleRecordBytes, 1048576);
  assert.equal(CycleRecordVersion, 1n);
  assert.equal(ErrNoCycleRecord.message, "no cycle.json");
  assert.deepEqual(Object.values(FailureKind), [
    "process",
    "timeout",
    "transport",
    "grader",
    "scorecard",
    "io",
    "cancelled",
    // No Go counterpart; the Go engine is retired.
    "truncated",
    // No Go counterpart; the Go engine is retired.
    "incomplete_read",
  ]);
});

test("the Go-written golden cycle records decode", () => {
  const golden = (name: string) =>
    decode(
      readFileSync(
        new URL(`../compare/fixtures/golden/${name}`, import.meta.url),
      ),
    );
  const current = golden("cycle-current-only.json");
  assert.equal(current.control, null);
  assert.equal(current.asset, "skills/x/SKILL.md");
  assert.deepEqual(current.source, {
    commit: null,
    dirty: null,
    kind: "worktree",
  });
  assert.deepEqual(current.providers, [
    { name: "claude", requestedModel: "claude-model" },
    { name: "codex", requestedModel: "codex-model" },
  ]);
  assert.deepEqual(current.scenarios, [
    "happy",
    "edge",
    "routing_boundary",
    "adversarial",
  ]);
  assert.equal(current.startedAt, "2026-01-02T03:04:05Z");
  assert.deepEqual(golden("cycle-old-skill.json").control, {
    configuration: "old_skill",
    digest: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  });
  assert.deepEqual(golden("cycle-without-skill-null-digest.json").control, {
    configuration: "without_skill",
    digest: null,
  });
});

test("absent and null fields decode to their zero values", () => {
  assert.deepEqual(decode('{"version":1}'), zero());
  assert.deepEqual(
    decode(
      '{"version":1,"kind":null,"digest":null,"source":null,"control":null,"providers":null,"scenarios":null,"started_at":null}',
    ),
    zero(),
  );
  assert.deepEqual(
    decode('{"version":1,"providers":[null],"scenarios":[null,"b"]}'),
    {
      ...zero(),
      providers: [{ name: "", requestedModel: "" }],
      scenarios: ["", "b"],
    },
  );
  assert.deepEqual(decode('{"version":1,"providers":[],"scenarios":[]}'), {
    ...zero(),
    providers: [],
    scenarios: [],
  });
  assert.deepEqual(decode('{"version":1,"control":{}}').control, {
    configuration: "",
    digest: null,
  });
});

test("source keeps its parsed values, with numbers as doubles and keys compared exactly", () => {
  const record = decode(
    '{"version":1,"digest":"d","source":{"a":1,"b":"x","c":[1,{"d":null}],"e":1.5e3,"f":true,' +
      '"n":12345678901234567890,"z":-0,"u":1e-400,"s":"\\ud800","A":2,"__proto__":{"p":1}}}',
  );
  assert.equal(record.digest, "d");
  const source = record.source!;
  assert.deepEqual(Object.keys(source), [
    "a",
    "b",
    "c",
    "e",
    "f",
    "n",
    "z",
    "u",
    "s",
    "A",
    "__proto__",
  ]);
  assert.equal(source.a, 1);
  assert.equal(source.A, 2);
  assert.deepEqual(source.c, [1, { d: null }]);
  assert.equal(source.e, 1500);
  assert.equal(source.f, true);
  assert.equal(source.n, Number("12345678901234567890"));
  assert.ok(Object.is(source.z, -0));
  assert.equal(source.u, 0);
  assert.equal(source.s, "�");
  assert.equal(Object.getPrototypeOf(source), Object.prototype);
  assert.deepEqual(
    Object.getOwnPropertyDescriptor(source, "__proto__")!.value,
    {
      p: 1,
    },
  );
});

test("field names match with Go's simple case folding", () => {
  assert.equal(decode('{"Version":1}').version, 1n);
  // U+017F LATIN SMALL LETTER LONG S folds to "s", which lowercasing would miss.
  assert.deepEqual(decode('{"version":1,"\\u017fcenarios":["a"]}').scenarios, [
    "a",
  ]);
  assert.equal(decode('{"version":1,"STARTED_AT":"t"}').startedAt, "t");
});

test("nested case variants are not duplicates: the last wins and null leaves a string as it was", () => {
  assert.deepEqual(
    decode('{"version":1,"providers":[{"name":"a","NAME":"b"}]}').providers,
    [{ name: "b", requestedModel: "" }],
  );
  assert.deepEqual(
    decode('{"version":1,"providers":[{"name":"a","NAME":null}]}').providers,
    [{ name: "a", requestedModel: "" }],
  );
  assert.deepEqual(
    decode(
      '{"version":1,"control":{"configuration":"a","Configuration":null,"digest":"x","DIGEST":null}}',
    ).control,
    { configuration: "a", digest: null },
  );
  assert.deepEqual(
    decode('{"version":1,"control":{"digest":"x","DIGEST":"y"}}').control,
    { configuration: "", digest: "y" },
  );
  const invalidUTF8 = Buffer.concat([
    Buffer.from('{"name":"'),
    Buffer.from([0xff]),
    Buffer.from('","version":1}'),
  ]);
  assert.equal(decode(invalidUTF8).name, "�");
});

// oracle: TestDecodeCycleRecordStrict (duplicate property, trailing value)
test("negative: duplicate properties are refused before decoding, folded only where Go folds", () => {
  rejects(
    '{"asset":"a","Asset":"b","version":1}',
    'duplicate JSON property "Asset"',
  );
  rejects(
    '{"version":1,"control":{"configuration":"a"},"CONTROL":null}',
    'duplicate JSON property "CONTROL"',
  );
  rejects(
    '{"version":1,"source":{"a":1,"a":2}}',
    'duplicate JSON property "a"',
  );
  rejects(
    '{"version":1,"source":{"x":{"y":1,"y":2}}}',
    'duplicate JSON property "y"',
  );
  // The duplicate pass precedes the unknown-field and type checks.
  rejects(
    '{"x":1,"version":"1","version":2}',
    'duplicate JSON property "version"',
  );
  rejects('{"version":1} {}', "expected exactly one JSON value");
  rejects(
    '{"version":1} x',
    "invalid character 'x' looking for beginning of value",
  );
});

// oracle: TestDecodeCycleRecordStrict (unknown field)
test("negative: an unknown field is refused at any depth", () => {
  rejects('{"x":1}', 'json: unknown field "x"');
  rejects('{"version":1,"control":{"x":1}}', 'json: unknown field "x"');
  rejects(
    '{"version":1,"providers":[{"name":"a","x":1}]}',
    'json: unknown field "x"',
  );
  rejects(
    '{"version":1,"providers":[],"providers2":1}',
    'json: unknown field "providers2"',
  );
  // An unknown field precedes the version check.
  rejects('{"version":2,"x":1}', 'json: unknown field "x"');
});

test("negative: a wrong type names the field path as spelled and Go's type", () => {
  rejects('{"version":"1"}', field("version", "string", "int"));
  rejects('{"version":true}', field("version", "bool", "int"));
  rejects('{"version":1,"kind":1}', field("kind", "number", "string"));
  rejects(
    '{"version":1,"started_at":{}}',
    field("started_at", "object", "string"),
  );
  rejects('{"version":1,"digest":1}', field("digest", "number", "string"));
  rejects(
    '{"version":1,"control":{"digest":1}}',
    field("control.digest", "number", "string"),
  );
  rejects(
    '{"version":1,"CONTROL":{"Digest":1}}',
    field("CONTROL.Digest", "number", "string"),
  );
  rejects(
    '{"version":1,"control":{"configuration":[]}}',
    field("control.configuration", "array", "string"),
  );
  rejects(
    '{"version":1,"control":5}',
    field("control", "number", "runs.CycleControlRecord"),
  );
  rejects(
    '{"version":1,"providers":[{"name":1}]}',
    field("providers.0.name", "number", "string"),
  );
  rejects(
    '{"Providers":[{"NAME":1}]}',
    field("Providers.0.NAME", "number", "string"),
  );
  rejects(
    '{"version":1,"providers":{"x":1}}',
    field("providers", "object", "[]runs.ConfigurationProvider"),
  );
  rejects(
    '{"version":1,"providers":[{"name":"a"},5]}',
    element("providers.1", "number", "runs.ConfigurationProvider"),
  );
  rejects(
    '{"version":1,"scenarios":["a",1]}',
    element("scenarios.1", "number", "string"),
  );
  rejects(
    '{"version":1,"scenarios":{}}',
    field("scenarios", "object", "[]string"),
  );
  rejects(
    '{"version":1,"source":[]}',
    field("source", "array", "map[string]interface {}"),
  );
  rejects(
    '{"version":1,"source":1e400}',
    field("source", "number", "map[string]interface {}"),
  );
  for (const top of ["1", "[]", '"x"', "true"])
    rejects(
      top,
      `json: cannot unmarshal ${top === "1" ? "number" : top === "[]" ? "array" : top === "true" ? "bool" : "string"} into Go value of type runs.CycleRecord`,
    );
});

test("negative: version must be an int and source numbers must fit a double", () => {
  rejects('{"version":1.5}', field("version", "number 1.5", "int"));
  rejects('{"version":1e0}', field("version", "number 1e0", "int"));
  rejects(
    '{"version":9223372036854775808}',
    field("version", "number 9223372036854775808", "int"),
  );
  rejects(
    '{"version":1,"source":{"c":{"d":1e400}}}',
    field("source.c.d", "number 1e400", "float64"),
  );
  rejects(
    '{"version":1,"source":{"c":[{"d":[1e400]}]}}',
    element("source.c.0.d.0", "number 1e400", "float64"),
  );
  rejects(
    '{"version":1,"source":{"5":1e400}}',
    element("source.5", "number 1e400", "float64"),
  );
});

test("negative: the first unknown-field or type error in the document wins", () => {
  rejects('{"x":1,"version":"a"}', 'json: unknown field "x"');
  rejects('{"version":"a","x":1}', field("version", "string", "int"));
  rejects('{"kind":1,"x":2,"version":1}', field("kind", "number", "string"));
  rejects(
    '{"version":1,"providers":[{"x":1},{"name":1}]}',
    'json: unknown field "x"',
  );
  rejects(
    '{"version":1,"providers":[{"name":1},{"x":1}]}',
    field("providers.0.name", "number", "string"),
  );
  rejects(
    '{"version":1,"scenarios":[1,"x"],"kind":2}',
    element("scenarios.0", "number", "string"),
  );
  rejects('{"version":2,"kind":1}', field("kind", "number", "string"));
});

// oracle: TestDecodeCycleRecordStrict (version)
test("negative: the version is judged last and must be 1", () => {
  rejects('{"version":2}', "version 2, want 1");
  rejects('{"version":-1}', "version -1, want 1");
  rejects(
    '{"version":9223372036854775807}',
    "version 9223372036854775807, want 1",
  );
  rejects("{}", "version 0, want 1");
  rejects('{"version":null}', "version 0, want 1");
  rejects("null", "version 0, want 1");
  rejects('{"version":-0}', "version 0, want 1");
});
