import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseStrict } from "../encoding/json-read.ts";
import {
  decodeConfigurationManifest,
  encodeConfigurationManifest,
  type ConfigurationRunManifest,
  type PacketValidator,
} from "./manifest.ts";

const decode = (text: string | Uint8Array, validate?: PacketValidator) =>
  decodeConfigurationManifest(
    typeof text === "string" ? Buffer.from(text) : text,
    validate,
  );
const encode = (m: ConfigurationRunManifest) =>
  Buffer.from(encodeConfigurationManifest(m)).toString();
const rejects = (
  text: string | Uint8Array,
  message: string,
  validate?: PacketValidator,
) => assert.throws(() => decode(text, validate), { message });
const zero = (): ConfigurationRunManifest => ({
  version: 0n,
  kind: "",
  asset: "",
  providers: null,
  scenarios: null,
  configurations: null,
});
const text = (raw: Uint8Array | null | undefined) =>
  raw ? Buffer.from(raw).toString() : raw;

const wire =
  '{"version":1,"kind":"configuration","asset":"skills/a","providers":[{"name":"codex","requested_model":"gpt"}],' +
  '"scenarios":["s1","s2"],"configurations":[{"name":"treatment","root":"lanes/t","snapshot":"abc",' +
  '"packets":{"z":{ "x" : "<&>" },"a":[1, 2]}},{"name":"control","root":"lanes/c","packets":{}}]}';

// oracle: TestManifestWirePackets
test("a valid manifest round trips to the Go wire shape", () => {
  const m = decode(wire);
  assert.equal(m.version, 1n);
  assert.deepEqual(m.providers, [{ name: "codex", requestedModel: "gpt" }]);
  assert.deepEqual(
    m.configurations?.map((r) => r.name),
    ["treatment", "control"],
  );
  assert.equal(
    text(m.configurations![0]!.packets!.get("z")),
    '{ "x" : "<&>" }',
  );
  assert.equal(
    encode(m),
    '{"version":1,"kind":"configuration","asset":"skills/a","providers":[{"name":"codex","requested_model":"gpt"}],' +
      '"scenarios":["s1","s2"],"configurations":[{"name":"treatment","root":"lanes/t","snapshot":"abc",' +
      '"packets":{"a":[1,2],"z":{"x":"\\u003c\\u0026\\u003e"}}},{"name":"control","root":"lanes/c","packets":{}}]}',
  );
});

test("null input and absent fields decode to the zero manifest", () => {
  assert.deepEqual(decode("null"), zero());
  assert.deepEqual(decode("{}  \n\t\r "), zero());
  assert.deepEqual(
    decode('{"providers":[null],"configurations":[{"packets":null}]}'),
    {
      ...zero(),
      providers: [{ name: "", requestedModel: "" }],
      configurations: [{ name: "", root: "", snapshot: "", packets: null }],
    },
  );
});

// oracle: TestDecodeManifestStrict (duplicate keys)
test("negative: a duplicate key in a nested packet is rejected", () => {
  rejects(
    '{"configurations":[{"packets":{"a":{"x":1,"x":2}}}]}',
    "duplicate manifest key x",
  );
  rejects('{"version":1,"version":2}', "duplicate manifest key version");
});

test("keys differing only in case are not duplicates, and the last spelling wins", () => {
  assert.equal(decode('{"version":1,"Version":2}').version, 2n);
  assert.equal(decode('{"kind":"a","KIND":null}').kind, "a");
});

// oracle: TestDecodeManifestStrict (unknown field)
test("negative: an unknown field is rejected at any depth", () => {
  rejects('{"x":1}', 'json: unknown field "x"');
  rejects('{"providers":[{"x":1}]}', 'json: unknown field "x"');
  rejects(
    '{"providers":[{"requested-model":"m"}]}',
    'json: unknown field "requested-model"',
  );
});

test("field names match with Go's simple case folding", () => {
  // U+017F LATIN SMALL LETTER LONG S folds to "s", which lowercasing would miss.
  assert.deepEqual(decode('{"\\u017fcenarios":["a"]}').scenarios, ["a"]);
  assert.equal(
    decode('{"providers":[{"Requested_Model":"m"}]}').providers![0]!
      .requestedModel,
    "m",
  );
});

test("negative: a wrong type names the struct and the field path as spelled", () => {
  const field = (path: string, value: string, type: string) =>
    `json: cannot unmarshal ${value} into Go struct field ConfigurationRunManifest.${path} of type ${type}`;
  rejects(
    '{"providers":[{"name":1}]}',
    field("providers.0.name", "number", "string"),
  );
  rejects(
    '{"Providers":[{"NAME":1}]}',
    field("Providers.0.NAME", "number", "string"),
  );
  rejects(
    '{"providers":1}',
    field("providers", "number", "[]runs.ConfigurationProvider"),
  );
  rejects(
    '{"configurations":[{"packets":[]}]}',
    field("configurations.0.packets", "array", "map[string]jsontext.Value"),
  );
  rejects('{"scenarios":["a",{}]}', field("scenarios", "object", "string"));
  rejects('{"kind":true}', field("kind", "bool", "string"));
  rejects(
    '{"configurations":[{"name":"a"},5]}',
    "json: cannot unmarshal number into ConfigurationRunManifest.configurations.1 of type runs.ConfigurationRecord",
  );
  rejects(
    "1",
    "json: cannot unmarshal number into Go value of type runs.ConfigurationRunManifest",
  );
});

test("negative: version must be an integer within int64", () => {
  const version = (value: string) =>
    `json: cannot unmarshal ${value} into Go struct field ConfigurationRunManifest.version of type int`;
  rejects('{"version":1.5}', version("number 1.5"));
  rejects('{"version":1e0}', version("number 1e0"));
  rejects(
    '{"version":99999999999999999999}',
    version("number 99999999999999999999"),
  );
  rejects(
    '{"version":9223372036854775808}',
    version("number 9223372036854775808"),
  );
  rejects(
    '{"version":-9223372036854775809}',
    version("number -9223372036854775809"),
  );
  rejects('{"version":"1"}', version("string"));
  assert.equal(
    decode('{"version":9223372036854775807}').version,
    9223372036854775807n,
  );
  assert.equal(
    decode('{"version":-9223372036854775808}').version,
    -9223372036854775808n,
  );
  assert.equal(decode('{"version":-1}').version, -1n);
});

test("negative: a number beyond float64 fails while the keys are walked", () => {
  rejects(
    '{"asset":1e400}',
    "json: cannot unmarshal number 1e400 into Go value of type float64",
  );
});

test("negative: the earliest field in encoded order reports first", () => {
  const reject: PacketValidator = () => new Error("bad packet");
  rejects(
    '{"version":"x","configurations":[{"packets":{"a":1}}]}',
    "json: cannot unmarshal string into Go struct field ConfigurationRunManifest.version of type int",
    reject,
  );
  rejects(
    '{"configurations":[{"packets":{"a":1}}],"version":"x"}',
    "bad packet",
    reject,
  );
  rejects('{"x":1,"version":"1"}', 'json: unknown field "x"');
  rejects(
    '{"version":"1","x":1}',
    "json: cannot unmarshal string into Go struct field ConfigurationRunManifest.version of type int",
  );
});

// oracle: TestDecodeManifestStrict (trailing data)
test("negative: data after the manifest is rejected after every field check", () => {
  rejects("{} x", "trailing manifest data");
  rejects("{} {}", "trailing manifest data");
  rejects('{"version":1} ]', "trailing manifest data");
  rejects("null x", "trailing manifest data");
  rejects('{"x":1} [', 'json: unknown field "x"');
});

// oracle: TestManifestPacketErrorsPrecedeLaterData
test("negative: a packet error precedes trailing data and later fields, and an earlier field precedes it", () => {
  const packet: PacketValidator = (raw) =>
    Buffer.from(raw).toString().includes('"unknown"')
      ? new Error('json: unknown field "unknown"')
      : undefined;
  for (const data of [
    '{"configurations":[{"packets":{"happy":{"unknown":true}}}]} {}',
    '{"configurations":[{"packets":{"happy":{"unknown":true}}}]} !',
    '{"configurations":[{"packets":{"happy":{"unknown":true}}}],"later":true}',
    '{"configurations":[{"packets":{"happy":{"unknown":true}},"later":true}]}',
  ])
    rejects(data, 'json: unknown field "unknown"', packet);
  rejects(
    '{"earlier":true,"configurations":[{"packets":{"happy":{"unknown":true}}}]}',
    'json: unknown field "earlier"',
    packet,
  );
});

test("negative: malformed input reports Go's stream decoder diagnostics", () => {
  rejects("", "EOF");
  rejects('{"version":}', "missing value after object key");
  rejects(
    '{"version":1,}',
    "invalid character ',' looking for beginning of value",
  );
  rejects('{"version":1', "unexpected end of JSON input");
  rejects('{"version"', "EOF");
  rejects('{"asset":"\\x"}', "invalid escape sequence `\\x` in string");
  rejects("[".repeat(10001), "exceeded max depth");
});

test("negative: an offending character split across Go's first read is quoted as its first byte", () => {
  // The decoder's first read holds 64 bytes, and this separator starts at byte 63.
  rejects(
    `{"scenarios":["${"a".repeat(47)}"\u2028]}`,
    "invalid character '\\xe2' after array element",
  );
  rejects(
    `{"scenarios":["${"a".repeat(10)}"\u2028]}`,
    "invalid character '\\u2028' after array element",
  );
});

// oracle: TestManifestWirePackets (packet callback)
test("negative: packets reach the validator in encoded order and stop at the first rejection", () => {
  const seen: string[] = [];
  rejects(
    '{"configurations":[{"packets":{"a":1}},{"packets":{"b": [ 2 ] }},{"packets":{"c":3}}]}',
    "second packet",
    (raw) => {
      seen.push(Buffer.from(raw).toString());
      if (seen.length === 2) throw new Error("second packet");
    },
  );
  assert.deepEqual(seen, ["1", "[ 2 ]"]);
  const returned: string[] = [];
  rejects(
    '{"configurations":[{"packets":{"a":1,"b":2}}]}',
    "returned",
    (raw) => {
      returned.push(Buffer.from(raw).toString());
      return new Error("returned");
    },
  );
  assert.deepEqual(returned, ["1"]);
});

test("the validator sees null for a null packet value", () => {
  const seen: string[] = [];
  const m = decode('{"configurations":[{"packets":{"a":null}}]}', (raw) => {
    seen.push(Buffer.from(raw).toString());
  });
  assert.deepEqual(seen, ["null"]);
  assert.equal(text(m.configurations![0]!.packets!.get("a")), "null");
});

test("repeated spellings of a field merge with Go's legacy semantics", () => {
  assert.deepEqual(
    decode('{"scenarios":["a","b"],"Scenarios":["c"],"SCENARIOS":[null,null]}')
      .scenarios,
    ["c", "b"],
  );
  assert.deepEqual(
    decode('{"scenarios":["a","b"],"Scenarios":[],"SCENARIOS":[null,null]}')
      .scenarios,
    ["", ""],
  );
  const m = decode(
    '{"configurations":[{"name":"n","packets":{"a":1}}],"Configurations":[{"root":"r","Packets":{"b":2}}]}',
  );
  assert.deepEqual(
    m.configurations?.map((r) => ({
      ...r,
      packets: [...r.packets!].map(([k, v]) => [k, text(v)]),
    })),
    [
      {
        name: "n",
        root: "r",
        snapshot: "",
        packets: [
          ["a", "1"],
          ["b", "2"],
        ],
      },
    ],
  );
});

test("invalid UTF-8 decodes as U+FFFD and stays raw inside a packet", () => {
  const input = Buffer.from(
    '{"asset":"a\xffb","configurations":[{"packets":{"k":"x\xffy"}}]}',
    "latin1",
  );
  const m = decode(input);
  assert.equal(m.asset, "a\ufffdb");
  const tail = Buffer.from('"packets":{"k":"x\xffy"}}]}', "latin1");
  assert.deepEqual([...encodeConfigurationManifest(m)].slice(-tail.length), [
    ...tail,
  ]);
  assert.match(encode(m), /^\{"version":0,"asset":"a\ufffdb",/);
});

test("encoding omits an empty kind and snapshot and keeps null apart from empty", () => {
  assert.equal(
    encode(zero()),
    '{"version":0,"asset":"","providers":null,"scenarios":null,"configurations":null}',
  );
  assert.equal(
    encode({
      ...zero(),
      version: -1n,
      providers: [],
      scenarios: [],
      configurations: [
        { name: "b", root: "r", snapshot: "", packets: null },
        { name: "a", root: "r", snapshot: "s", packets: new Map() },
      ],
    }),
    '{"version":-1,"asset":"","providers":[],"scenarios":[],"configurations":[' +
      '{"name":"b","root":"r","packets":null},{"name":"a","root":"r","snapshot":"s","packets":{}}]}',
  );
});

test("encoding sorts packets and compacts each raw value as Go does", () => {
  const packets = new Map<string, Uint8Array | null>([
    ["b", Buffer.from(' { "x" : "<&>\u2028", "y" : [ 1 , "\\u0041\\/" ] } ')],
    ["a", null],
  ]);
  assert.equal(
    encode({
      ...zero(),
      configurations: [{ name: "", root: "", snapshot: "", packets }],
    }),
    '{"version":0,"asset":"","providers":null,"scenarios":null,"configurations":[{"name":"","root":"",' +
      '"packets":{"a":null,"b":{"x":"\\u003c\\u0026\\u003e\\u2028","y":[1,"\\u0041\\/"]}}}]}',
  );
});

test("negative: an invalid raw packet fails encoding with Go's marshaler error", () => {
  const encodeRaw = (raw: string) =>
    encodeConfigurationManifest({
      ...zero(),
      configurations: [
        {
          name: "",
          root: "",
          snapshot: "",
          packets: new Map([["k", Buffer.from(raw)]]),
        },
      ],
    });
  const prefix = "json: error calling MarshalJSON for type *jsontext.Value: ";
  assert.throws(() => encodeRaw(""), {
    message: `${prefix}unexpected end of JSON input`,
  });
  assert.throws(() => encodeRaw("1 2"), {
    message: `${prefix}invalid character '2' after top-level value`,
  });
  assert.throws(() => encodeRaw("[1}"), {
    message: `${prefix}invalid character '}' after array value`,
  });
  assert.throws(() => encodeRaw("{1:2}"), {
    message: `${prefix}invalid character '1' looking for beginning of object key string`,
  });
  // The manifest, its configurations, a record and its packets map already hold four levels.
  assert.doesNotThrow(() => encodeRaw("[".repeat(9996) + "]".repeat(9996)));
  assert.throws(() => encodeRaw("[".repeat(9997) + "]".repeat(9997)), {
    message: `${prefix}exceeded max depth`,
  });
});

function* scalarVectors() {
  const vectors = JSON.parse(
    readFileSync(
      new URL("../encoding/vectors/json-read.json", import.meta.url),
      "utf8",
    ),
  ) as {
    name: string;
    base64?: string;
    expected: string | null;
    value?: string;
  }[];
  for (const { name, base64, expected, value } of vectors) {
    // This case closes a string before reaching a second, unterminated token.
    if (name === "string-byte-22") continue;
    // Generated nesting vectors start with a container rather than a scalar.
    if (base64 === undefined) continue;
    const token = Buffer.from(base64, "base64");
    const first = /^[\t\n\r ]*(["0-9tfn-])/.exec(token.toString("latin1"))?.[1];
    if (
      !first ||
      (expected !== null &&
        !/(?: in string|^unexpected EOF| in numeric literal| in literal (?:true|false|null) \(expecting '[a-z]'\))$/.test(
          expected,
        ))
    )
      continue;
    yield { name, token, expected, value, string: first === '"' };
  }
}

test("replays the Go scalar vectors through the manifest decoder", () => {
  let replayed = 0;
  for (const { name, token, expected, value, string } of scalarVectors()) {
    if (!string && expected === null) continue;
    const input = Buffer.concat([
      Buffer.from(string ? '{"asset":' : '{"version":'),
      token,
      Buffer.from(expected === null ? "}" : ""),
    ]);
    if (expected === null) assert.equal(decode(input).asset, value, name);
    else assert.throws(() => decode(input), { message: expected }, name);
    replayed++;
  }
  assert.ok(replayed >= 500, `replayed ${replayed} vectors`);
});

test("replays the Go scalar vectors through the raw packet encoder", () => {
  let replayed = 0;
  const prefix = "json: error calling MarshalJSON for type *jsontext.Value: ";
  for (const { name, token, expected } of scalarVectors()) {
    const encodePacket = () =>
      encodeConfigurationManifest({
        ...zero(),
        configurations: [
          {
            name: "",
            root: "",
            snapshot: "",
            packets: new Map([["k", token]]),
          },
        ],
      });
    if (expected === null) assert.doesNotThrow(encodePacket, name);
    else {
      const message =
        expected === "unexpected EOF"
          ? "unexpected end of JSON input"
          : expected;
      assert.throws(encodePacket, { message: prefix + message }, name);
    }
    replayed++;
  }
  assert.ok(replayed >= 500, `replayed ${replayed} vectors`);
});

test("negative: an invalid escape near the end of Go's first read quotes only the bytes read so far", () => {
  for (const [padding, quoted] of [
    [48, '\\u0x"}'],
    [49, '\\u0x"'],
    [50, "\\u0x"],
  ] as const) {
    const input = '{"asset":"' + "a".repeat(padding) + '\\u0x"}zzzz';
    rejects(input, "invalid escape sequence `" + quoted + "` in string");
    // The strict reader sees the whole input, so it always quotes six bytes.
    assert.throws(() => parseStrict(input), {
      message: 'invalid escape sequence `\\u0x"}` in string',
    });
  }
});

test("a rune split across Go's first read is read whole and an incomplete one is replaced per byte", () => {
  const suffix = Buffer.from(
    '","providers":[],"scenarios":[],"configurations":[]}',
  );
  for (const padding of [52, 53]) {
    const letters = "a".repeat(padding);
    const prefix = Buffer.from('{"asset":"' + letters);
    assert.equal(
      decode(Buffer.concat([prefix, Buffer.from("€"), suffix])).asset,
      letters + "€",
    );
    assert.equal(
      decode(Buffer.concat([prefix, Buffer.from([0xe2, 0x82]), suffix])).asset,
      letters + "\ufffd\ufffd",
    );
  }
});
