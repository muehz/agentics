import { strict as assert } from "node:assert";
import { test } from "node:test";
import { isScalar, LineCounter, parseDocument, Scalar } from "yaml";
import { yamlText } from "./yaml-bytes.ts";
import {
  parseYamlInteger,
  isPlainYamlTimestamp,
  resolvePlainTag,
  resolveScalarTag,
  rosterParseOptions,
  scalarText,
  shortTag,
  validateScalarTag,
} from "./yaml-scalar.ts";

// Explicit tags are validated by validateScalarTag, not by the roster's
// plain-scalar resolution. These tests pin the two places where they differ.

test("an explicit timestamp takes exactly one space before the time", () => {
  // #62: an explicit `!!timestamp` accepts exactly one space before the time;
  // the roster's plain form accepts more.
  const tag = "tag:yaml.org,2002:timestamp";
  validateScalarTag(tag, "2024-01-01 10:00:00");
  assert.throws(() => validateScalarTag(tag, "2024-01-01  10:00:00"), {
    message:
      "yaml: cannot decode !!str `2024-01-01  10:00:00` as a !!timestamp",
  });
});

test("an explicit int accepts a plus-signed value up to the unsigned range", () => {
  // #62: an explicit `!!int` accepts `+9223372036854775808`; the roster's
  // plain form resolves it to a float.
  validateScalarTag("tag:yaml.org,2002:int", "+9223372036854775808");
});

// Tags yaml.v3 gave each token, found with the same probe.
const tagsByToken: Record<string, string[]> = {
  "!!int": [
    "123",
    "-1",
    "+1",
    "1_000",
    "1_",
    "0x1F",
    "0X1F",
    "0o17",
    "0O17",
    "0b101",
    "0B101",
    "-0b1",
    "+0b1",
    "0777",
    "-0777",
    "-0o7",
    "18446744073709551615",
    "9223372036854775808",
    "-9223372036854775808",
    "0x_1",
    "0_7",
    "00",
    "-0",
    "+0",
    "1_000_000",
    "0xdeadBEEF",
    "0b1_0",
    "-0x8000000000000000",
    "0x7fffffffffffffff",
    "0xffffffffffffffff",
    "+0o17",
    "0o_7",
    "0B1_01",
    "1__0",
    "+_1",
    "0x1_F",
    "2024",
  ],
  "!!float": [
    "08",
    ".5",
    "1.",
    "1e3",
    "1E3",
    "1.5e+3",
    ".inf",
    "-.Inf",
    "+.INF",
    ".NaN",
    ".nan",
    "18446744073709551616",
    "-9223372036854775809",
    ".1_5",
    "1_0.5",
    ".0",
    "-.5",
    "+.5",
    "5.",
    "-5.e3",
    "+9223372036854775808",
    "+18446744073709551615",
    "1e-999",
    "0.1",
    "-.inf",
    ".INF",
    "1.e3",
    "00.5",
    "0_0.5",
    "09",
    "07_8",
    "08.5",
    "-08",
    "-0.0",
  ],
  "!!str": [
    "1e",
    ".nAn",
    "tRUE",
    "yes",
    "no",
    "on",
    "off",
    "y",
    "n",
    "nULL",
    "20240-01-01",
    "2024-13-01",
    "2024-02-30",
    "2024-01-01T25:00:00Z",
    "+",
    ".",
    ".foo",
    "1:20",
    "0x",
    "_1",
    "<",
    "0b",
    "0o",
    "0o8",
    "0b2",
    "-0b",
    "1e999",
    ".5e999",
    "1e+",
    "e1",
    "1.2.3",
    "12:30:45",
    "2024-01-01T10:00:00",
    "1 2",
    "0x10000000000000000",
    "2024-01-01T10:00:00+25:00",
    "2024-01-01T10:00:00+05:61",
    "2024-01-32",
    "2024-01-01 24:00:00",
    "2024-01-01 23:60:00",
    "__1",
    "0X",
    "0b1e",
    "1e5.5",
    "١٢٣",
    "-.",
    "-.e3",
    "+.e5",
    ".e5",
    "..5",
    ".5.",
    "0.5e",
    "NaN",
    "Inf",
    ".Infinity",
    "-.NAN",
    "~~",
    "nul",
    "Y",
    "N",
    "TRUE1",
    "2024-01-01T10:00",
    "2024-",
    "2024-01",
    "2024-01-",
    "2024-01-01-",
    "2024-01-01x",
  ],
  "!!bool": ["true", "True", "TRUE", "false", "False", "FALSE"],
  "!!null": ["null", "Null", "NULL", "~"],
  "!!timestamp": [
    "2024-01-01",
    "2024-1-2",
    "2024-01-01T10:00:00Z",
    "2024-01-01t10:00:00Z",
    "2024-01-01 10:00:00",
    "2024-01-01 10:00:00.5",
    "2024-01-01T10:00:00+05:30",
    "2024-01-01T10:00:00.123456789Z",
    "2024-1-1 1:2:3",
    "2024-01-01T10:00:00,5Z",
    "2024-01-01T10:00:00+24:60",
    "2024-1-1T1:2:3Z",
    "0001-01-01",
    "2024-01-01  10:00:00",
  ],
  "!!merge": ["<<"],
};

function scalarNode(source: string) {
  const doc = parseDocument(`v: ${source}\n`, {
    schema: "failsafe",
    resolveKnownTags: false,
    uniqueKeys: false,
  });
  const node = doc.get("v", true);
  assert.ok(isScalar(node), `${source} did not parse as a scalar`);
  return node;
}

test("negative: plain scalars resolve to the tag yaml.v3 gives them", () => {
  for (const [tag, tokens] of Object.entries(tagsByToken))
    for (const token of tokens)
      assert.equal(
        resolveScalarTag(scalarNode(token)),
        tag,
        `plain ${JSON.stringify(token)}`,
      );
});

test("an empty plain scalar is null", () => {
  assert.equal(resolveScalarTag(scalarNode("")), "!!null");
});

test("negative: quoted and block scalars are strings whatever they hold", () => {
  for (const source of ['"123"', "'true'", '"null"', '"2024-01-01"', '""'])
    assert.equal(resolveScalarTag(scalarNode(source)), "!!str", source);
  assert.equal(resolveScalarTag(scalarNode("|\n  123")), "!!str");
  assert.equal(resolveScalarTag(scalarNode(">\n  true")), "!!str");
  assert.equal(resolveScalarTag(scalarNode('"<<"')), "!!str");
});

test("negative: an explicit tag is the tag, in short form", () => {
  assert.equal(resolveScalarTag(scalarNode("!!str 123")), "!!str");
  assert.equal(
    resolveScalarTag(scalarNode("!<tag:yaml.org,2002:str> 123")),
    "!!str",
  );
  assert.equal(resolveScalarTag(scalarNode("!!int 5")), "!!int");
  assert.equal(resolveScalarTag(scalarNode("!!binary YQ==")), "!!binary");
  assert.equal(resolveScalarTag(scalarNode("!custom a")), "!custom");
  assert.equal(resolveScalarTag(scalarNode("! 123")), "!!int");
  assert.equal(resolveScalarTag(scalarNode('! "123"')), "!!str");
});

test("shortTag shortens a long built-in tag and keeps any other", () => {
  assert.equal(shortTag("tag:yaml.org,2002:str"), "!!str");
  assert.equal(shortTag("!custom"), "!custom");
});

test("negative: resolvePlainTag gives each plain token the tag yaml.v3 gives it", () => {
  for (const [tag, tokens] of Object.entries(tagsByToken))
    for (const token of tokens)
      assert.equal(
        resolvePlainTag(token),
        tag,
        `plain ${JSON.stringify(token)}`,
      );
});

test("isPlainYamlTimestamp lets a space before the time be one or more spaces", () => {
  assert.equal(isPlainYamlTimestamp("2024-01-01  10:00:00"), true);
  assert.equal(isPlainYamlTimestamp("2024-01-01T10:00:00"), false);
});

test("negative: parseYamlInteger gives the signed value within the roster's ranges", () => {
  assert.equal(parseYamlInteger("0x10"), 16n);
  assert.equal(parseYamlInteger("-0b1"), -1n);
  assert.equal(parseYamlInteger("0777"), 511n);
  assert.equal(parseYamlInteger("18446744073709551615"), 2n ** 64n - 1n);
  assert.equal(parseYamlInteger("-9223372036854775808"), -(2n ** 63n));
  assert.equal(parseYamlInteger("08"), undefined);
  assert.equal(parseYamlInteger("0x"), undefined);
  assert.equal(parseYamlInteger("+9223372036854775808"), undefined);
  assert.equal(parseYamlInteger("18446744073709551616"), undefined);
});

test("scalarText is the plain source, not the value", () => {
  assert.equal(scalarText(scalarNode("0x1F")), "0x1F");
});

test("the roster parse options are failsafe with the caller's counter", () => {
  const counter = new LineCounter();
  const options = rosterParseOptions(counter);
  assert.deepEqual(options, {
    schema: "failsafe",
    resolveKnownTags: false,
    uniqueKeys: false,
    lineCounter: counter,
    prettyErrors: false,
  });
  assert.equal(options.lineCounter, counter);
});

test("scalarText prefers node.source over node.value and falls back when source is undefined", () => {
  const withDifferentSource = new Scalar("31");
  withDifferentSource.source = "0x1F";
  assert.equal(scalarText(withDifferentSource), "0x1F");

  const withoutSource = new Scalar("fallback");
  withoutSource.source = undefined;
  assert.equal(scalarText(withoutSource), "fallback");

  const emptyValue = new Scalar(null);
  emptyValue.source = undefined;
  assert.equal(scalarText(emptyValue), "");
});

test("isPlainYamlTimestamp, parseYamlInteger, and resolvePlainTag enforce exact boundaries and anchors", () => {
  // Seconds boundary (< 60) and anchored time suffix in both T and space forms.
  assert.equal(isPlainYamlTimestamp("2024-01-01T10:00:59Z"), true);
  assert.equal(isPlainYamlTimestamp("2024-01-01 10:00:59,5"), true);
  for (const bad of [
    "2024-01-01T10:00:60Z",
    "2024-01-01 10:00:60",
    "2024-01-01T10:00:61Z",
    "2024-01-01xT10:00:00Z",
    "2024-01-01x 10:00:00",
    "2024-01-01T10:00:00Zx",
    "2024-01-01 10:00:00x",
  ]) {
    assert.equal(isPlainYamlTimestamp(bad), false, bad);
    assert.equal(resolvePlainTag(bad), "!!str", bad);
  }

  // Integer prefix anchors, digit validation, and binary/octal/hex radix values.
  assert.equal(parseYamlInteger("0b101"), 5n);
  assert.equal(parseYamlInteger("-0b10"), -2n);
  assert.equal(parseYamlInteger("0o17"), 15n);
  assert.equal(parseYamlInteger("0X1a"), 26n);
  for (const bad of [
    "10x1",
    "10b1",
    "10o1",
    "0x1g",
    "0xg1",
    "0b21",
    "0b12",
    "0o81",
  ]) {
    assert.equal(parseYamlInteger(bad), undefined, bad);
  }

  // Leading-dot and signed-dot float regex boundaries.
  for (const ok of [
    ".12",
    ".5e2",
    ".5E+2",
    ".5e-2",
    ".5e1_2",
    ".1_23e+1_23",
    "+.25",
    "-.25",
  ]) {
    assert.equal(resolvePlainTag(ok), "!!float", ok);
  }
  for (const bad of [
    ".5x",
    ".5a2",
    ".5e*2",
    ".5e+a",
    ".5e1a",
    ".5_a",
    ".5e1_a",
    ".5e1__2",
    ".5__2",
    "._5",
    ".5e_2",
  ]) {
    assert.equal(resolvePlainTag(bad), "!!str", bad);
  }
});

test("validateScalarTag validates explicit timestamps, integers, floats, bools, nulls, and boundaries", () => {
  // Non-built-in and string tags are ignored.
  validateScalarTag(undefined, "anything");
  validateScalarTag("!!str", "anything");
  validateScalarTag("!custom", "anything");

  // Explicit !!timestamp valid forms and boundary/anchor rejections.
  for (const ok of [
    "2024-01-01",
    "2024-1-2",
    "2024-01-01T10:20:30Z",
    "2024-01-01t1:2:3Z",
    "2024-01-01T10:20:30.123+05:30",
    "2024-01-01T10:20:30,45-12:00",
    "2024-01-01 10:20:30",
    "2024-01-01 1:2:3.456",
    "2024-01-01 10:20:30,5",
    "2024-01-01T23:59:59+24:60",
  ]) {
    validateScalarTag("!!timestamp", ok);
  }
  for (const bad of [
    "x2024-01-01",
    "2024-01-01x",
    "2024-01-01T24:00:00Z",
    "2024-01-01T23:60:00Z",
    "2024-01-01T23:59:60Z",
    "2024-01-01 24:00:00",
    "2024-01-01 00:60:00",
    "2024-01-01 00:00:60",
    "2024-01-01T10:00:00+25:00",
    "2024-01-01T10:00:00+05:61",
    "2024-01-01T10:00:00*05:00",
    "2024-01-01T10:00:00.abZ",
    "2024-01-01T10:00:00x1Z",
    "2024-01-01T10:00:00+aa:00",
    "2024-01-01T10:00:00+05:aa",
    "2024-01-01T10:00:00+5:00",
    "2024-01-01T10:00:00+05:0",
    "2024-01-01T10:00:00Z\n",
  ]) {
    assert.throws(
      () => validateScalarTag("!!timestamp", bad),
      /!!timestamp/,
      bad,
    );
  }

  // Explicit !!bool and !!null cover every accepted spelling and reject non-matches.
  for (const b of ["true", "True", "TRUE", "false", "False", "FALSE"]) {
    validateScalarTag("!!bool", b);
  }
  assert.throws(() => validateScalarTag("!!bool", "yes"), /!!str.*!!bool/);
  for (const n of ["", "~", "null", "Null", "NULL"]) {
    validateScalarTag("!!null", n);
  }
  assert.throws(() => validateScalarTag("!!null", "nil"), /!!str.*!!null/);

  // Explicit !!int covers all radices, signed/unsigned bounds, and rejects malformed digits.
  for (const ok of [
    "0",
    "-0",
    "+0",
    "42",
    "1_000",
    "0x1f",
    "0X1F",
    "0b101",
    "0B10",
    "0o17",
    "0O17",
    "0777",
    "-9223372036854775808",
    "18446744073709551615",
  ]) {
    validateScalarTag("!!int", ok);
  }
  for (const bad of [
    "-9223372036854775809",
    "18446744073709551616",
    "10x1",
    "10b1",
    "10o1",
    "1+1",
    "0x1g",
    "0xg1",
    "0o8",
    "08",
    "0b2",
    "0b12",
    "0b21",
    "0x",
    "0b",
    "0o",
  ]) {
    assert.throws(() => validateScalarTag("!!int", bad), /!!int/, bad);
  }
  // A timestamp string decoded as !!int must report actual !!str, not !!timestamp.
  assert.throws(
    () => validateScalarTag("!!int", "2024-01-01"),
    /cannot decode !!str `2024-01-01` as a !!int/,
  );

  // Explicit !!float: inf/nan anchors, int-to-float int64 boundary (< 2^63), decimal & leading-dot floats.
  for (const ok of [
    ".inf",
    "+.Inf",
    "-.INF",
    ".nan",
    ".NaN",
    ".NAN",
    "1.25",
    "1.25e+12",
    "-.25",
    "+.25",
    ".5",
    ".12",
    ".5e2",
    ".5E+2",
    ".5e-1_2",
    ".1_23e+1_23",
    "9223372036854775807",
    "-9223372036854775808",
    "0x7fffffffffffffff",
    "0o777777777777777777777",
    "0b111111111111111111111111111111111111111111111111111111111111111",
  ]) {
    validateScalarTag("!!float", ok);
  }
  for (const bad of [
    "9223372036854775808",
    "0x8000000000000000",
    "0o1000000000000000000000",
    "0b1000000000000000000000000000000000000000000000000000000000000000",
    "x.inf",
    ".infx",
    "*.inf",
    "x.nan",
    ".nanx",
    "1.5x",
    "x1.5",
    "+.a",
    "1.2e*3",
    "1e999",
    ".5e999",
    ".5x",
    ".5a2",
    ".5e*2",
    ".5e+a",
    ".5e1a",
    ".5_a",
    ".5e1_a",
    ".5e1__2",
    "true",
    "null",
  ]) {
    assert.throws(() => validateScalarTag("!!float", bad), /!!float/, bad);
  }
});

function utf16LE(...units: number[]): Buffer {
  const buf = Buffer.alloc(2 + units.length * 2);
  buf[0] = 0xff;
  buf[1] = 0xfe;
  for (let i = 0; i < units.length; i++)
    buf.writeUInt16LE(units[i]!, 2 + i * 2);
  return buf;
}

function utf16BE(...units: number[]): Buffer {
  const buf = Buffer.alloc(2 + units.length * 2);
  buf[0] = 0xfe;
  buf[1] = 0xff;
  for (let i = 0; i < units.length; i++)
    buf.writeUInt16BE(units[i]!, 2 + i * 2);
  return buf;
}

test("yamlText passes strings through and enforces UTF-8 byte sequence boundaries", () => {
  assert.equal(yamlText("plain string"), "plain string");

  const validUtf8 = Buffer.from([
    0x41, 0xc2, 0x80, 0xe0, 0xa0, 0x80, 0xf0, 0x90, 0x80, 0x80, 0xf4, 0x8f,
    0xbf, 0xbf,
  ]);
  assert.equal(yamlText(validUtf8), "A\u0080\u0800\u{10000}\u{10ffff}");

  for (const [bytes, pattern] of [
    [[0xff, 0x00], /invalid leading UTF-8 octet/],
    [[0xfe, 0x00], /invalid leading UTF-8 octet/],
    [[0x00, 0xfe], /invalid leading UTF-8 octet/],
    [[0x00, 0xff], /invalid leading UTF-8 octet/],
    [[0xc2], /incomplete UTF-8 octet sequence/],
    [[0xc2, 0x41], /invalid trailing UTF-8 octet/],
    [[0xc1, 0xbf], /invalid length of a UTF-8 sequence/],
    [[0xe0, 0x9f, 0xbf], /invalid length of a UTF-8 sequence/],
    [[0xf0, 0x8f, 0xbf, 0xbf], /invalid length of a UTF-8 sequence/],
    [[0xed, 0xa0, 0x80], /invalid Unicode character/],
    [[0xed, 0xbf, 0xbf], /invalid Unicode character/],
    [[0xf4, 0x90, 0x80, 0x80], /invalid Unicode character/],
  ] as [number[], RegExp][]) {
    assert.throws(() => yamlText(Buffer.from(bytes)), pattern, bytes.join(","));
  }
});

test("yamlText decodes UTF-16LE and UTF-16BE surrogates and enforces allowed character ranges", () => {
  for (const encode of [utf16LE, utf16BE]) {
    const decoded = yamlText(
      encode(
        0x0009,
        0x000a,
        0x000d,
        0x0020,
        0x007e,
        0x0085,
        0x00a0,
        0xd7ff,
        0xe000,
        0xfffd,
        0xd800,
        0xdc00,
        0xd83d,
        0xde00,
        0xdbff,
        0xdfff,
      ),
    );
    assert.equal(
      decoded,
      "\t\n\r ~\u0085\u00a0\ud7ff\ue000\ufffd\u{10000}\u{1f600}\u{10ffff}",
    );

    for (const low of [0xdc00, 0xdfff]) {
      assert.throws(
        () => yamlText(encode(low)),
        /unexpected low surrogate area/,
        low.toString(16),
      );
    }

    assert.throws(
      () => yamlText(encode(0xd800)),
      /incomplete UTF-16 surrogate pair/,
    );
    for (const badLow of [0xdbff, 0xe000, 0x0041]) {
      assert.throws(
        () => yamlText(encode(0xd800, badLow)),
        /expected low surrogate area/,
        badLow.toString(16),
      );
    }

    for (const ctrl of [
      0x0000, 0x0008, 0x000b, 0x000c, 0x001f, 0x007f, 0x0084, 0x0086, 0x009f,
      0xfffe, 0xffff,
    ]) {
      assert.throws(
        () => yamlText(encode(ctrl)),
        /control characters are not allowed/,
        ctrl.toString(16),
      );
    }
  }

  assert.throws(
    () => yamlText(Buffer.from([0xff, 0xfe, 0x41])),
    /incomplete UTF-16 character/,
  );
});
