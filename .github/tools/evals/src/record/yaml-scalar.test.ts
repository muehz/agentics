import { strict as assert } from "node:assert";
import { test } from "node:test";
import { isScalar, LineCounter, parseDocument } from "yaml";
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
  "!!bool": ["true", "True", "TRUE", "false"],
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
