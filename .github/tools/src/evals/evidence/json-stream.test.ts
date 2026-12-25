import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs/promises";
import {
  decodeValues,
  decodeStruct,
  formatJsonSyntaxError,
  rawField,
  structField,
  StreamError,
} from "./json-stream.ts";

function one(text: string) {
  return [...decodeValues(text)][0]!;
}

test("streams accept concatenated values and JSON whitespace", () => {
  for (const text of ['{"a":1}{"a":2}', '{"a":1}\n {"a":2}\n']) {
    assert.deepEqual(
      [...decodeValues(text)].map((v) => structField(v, "a")?.raw),
      ["1", "2"],
    );
  }
  assert.deepEqual([...decodeValues(" \t\r\n")], []);
  assert.deepEqual(
    [...decodeValues('nulltrue[1]"x"')].map((v) => v.raw),
    ["null", "true", "[1]", '"x"'],
  );
});

test("negative: formatJsonSyntaxError rewrites literal and number diagnostics to Go text", () => {
  const rewrite = (text: string): string => {
    try {
      Array.from(decodeValues(text));
    } catch (cause) {
      return formatJsonSyntaxError(text, (cause as Error).message);
    }
    return assert.fail("expected a syntax error");
  };
  assert.equal(
    rewrite("[true,fals]"),
    "invalid character ']' in literal false (expecting 'e')",
  );
  // A literal's first letter inside a key or string value is not the broken one.
  assert.equal(
    rewrite('{"n\\"t":"tn","x":nu1}'),
    "invalid character '1' in literal null (expecting 'l')",
  );
  assert.equal(rewrite("1.x"), "invalid character 'x' in numeric literal");
  assert.equal(rewrite("1e-x"), "invalid character 'x' in numeric literal");
  assert.equal(
    formatJsonSyntaxError("[1 2]", "invalid character '2' after array element"),
    "invalid character '2' after array element",
  );
});

test("negative: malformed stream reports first failing value ordinal", () => {
  for (const [text, ordinal, message] of [
    ['{"a":1} x', 2, "invalid character 'x' looking for beginning of value"],
    ['{"a":', 1, "unexpected EOF"],
    ["[] 1e", 2, "unexpected EOF"],
    ["\u00a0", 1, "invalid character '\\u00a0' looking for beginning of value"],
  ] as const) {
    assert.throws(
      () => [...decodeValues(text)],
      (e) =>
        e instanceof StreamError &&
        e.ordinal === ordinal &&
        e.message === message,
    );
  }
});

test("negative: invalid beginning characters use Go quoting", () => {
  for (const [text, quoted] of [
    ["'", "'\\''"],
    ["\0", "'\\x00'"],
    ["\\", "'\\\\'"],
    ["\ufeff", "'\\ufeff'"],
  ]) {
    assert.throws(() => one(text!), {
      message: `invalid character ${quoted} looking for beginning of value`,
    });
  }
});

test("negative: duplicate key last wins and case variants follow incoming order", () => {
  for (const text of [
    '{"type":"a","type":"b"}',
    '{"Type":"a","type":"b"}',
    '{"type":"a","TYPE":"b"}',
  ]) {
    assert.equal(structField(one(text), "type")?.value, "b");
    assert.equal(decodeStruct(one(text), { type: "string" }).type, "b");
  }
  assert.equal(
    decodeStruct(one('{"TYPE":"x","ignored":[]}'), { type: "string" }).type,
    "x",
  );
  assert.equal(
    structField(one('{"ſTATUſ":"completed"}'), "status")?.value,
    "completed",
  );
});

test("negative: typed assignment preserves string null and clears pointers", () => {
  assert.equal(
    decodeStruct(one('{"type":"a","TYPE":null}'), { type: "string" }).type,
    "a",
  );
  assert.equal(
    decodeStruct(one('{"type":null,"TYPE":"a"}'), { type: "string" }).type,
    "a",
  );
  assert.equal(
    decodeStruct(one('{"id":"a","ID":null}'), { id: "pointer" }).id,
    null,
  );
  assert.equal(
    decodeStruct(one('{"id":null,"ID":"a"}'), { id: "pointer" }).id,
    "a",
  );
  for (const text of [
    '{"type":1,"type":"a"}',
    '{"type":"a","type":1}',
    '{"type":false,"TYPE":null}',
  ]) {
    assert.throws(
      () => decodeStruct(one(text), { type: "string" }),
      /cannot unmarshal .* into Go struct field .*type of type string/,
    );
  }
});

test("raw fields retain lexemes, whitespace, escaped keys, and ordered duplicates", () => {
  const text =
    '{"item": { "exit_code":1e0,"exit_code":1.0,"\\u0069d":"a","ID":null }}';
  assert.equal(
    rawField(one(text), "item"),
    '{ "exit_code":1e0,"exit_code":1.0,"\\u0069d":"a","ID":null }',
  );
  const item = structField(one(text), "item")!;
  assert.equal(rawField(item, "exit_code"), "1.0");
  assert.equal(rawField(item, "missing"), undefined);
  assert.equal(rawField(item, "id"), "null");
  assert.equal(structField(one('{"x":"\\ud800"}'), "x")?.value, "\ufffd");
});

test("negative: a consumer can stop before decoding a later malformed value", () => {
  const values = decodeValues("{} x");
  assert.equal(values.next().value?.raw, "{}");
  assert.throws(() => values.next(), /invalid character 'x'/);
});

test("negative: deeply nested JSON reaches Go's nesting boundary without a JS stack overflow", () => {
  const accepted = "[".repeat(10000) + "0" + "]".repeat(10000);
  assert.equal(one(accepted).raw, accepted);
  assert.throws(() => one("[" + accepted + "]"), /exceeded max depth/);
});

test(
  "negative: stream syntax diagnostics match recorded decoder contexts and preserve the unmarshal EOF distinction",
  { timeout: 90000 },
  async () => {
    const inputs = [
      '{"skills":["docs"] "later":1}',
      "[1 2]",
      '{"x" 1}',
      '{"x":[1 2]}',
      '{"x":{"y":1 "z":2}}',
      '"\\x"',
      '{"\\x":0}',
      '"\\u00xz"',
      '"line\nbreak"',
      '"nul\0byte"',
      '{"x":[}',
      '{"x":1,}',
      "[1,]",
      '{"x":',
      "",
      "{} x",
      "{} {bad",
    ];
    const rows = JSON.parse(
      await fs.readFile(
        new URL(
          "./fixtures/recorded-cases/stream-syntax-diagnostics.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { input: string; decode?: string; unmarshal?: string }[];
    assert.deepEqual(
      rows.map((row) => row.input),
      inputs,
    );
    const mismatches: string[] = [];
    for (const row of rows) {
      if (row.decode === "EOF") {
        assert.deepEqual([...decodeValues(row.input)], []);
        assert.equal(row.unmarshal, "unexpected end of JSON input");
        continue;
      }
      try {
        if (row.decode)
          assert.throws(
            () => decodeValues(row.input).next(),
            (error) =>
              error instanceof StreamError &&
              error.ordinal === 1 &&
              error.message === row.decode,
            JSON.stringify(row),
          );
        else assert.equal(decodeValues(row.input).next().value?.raw, "{}");
      } catch (error) {
        mismatches.push(String(error));
      }
      if (row.decode === "unexpected EOF")
        assert.equal(row.unmarshal, "unexpected end of JSON input");
    }
    assert.deepEqual(mismatches, []);
  },
);

test("unescaped string fast path and escape decoder handle controls, surrogate pairs, and lone surrogates", () => {
  const sample = one(
    '{"plain":"ascii_value","escaped":"a\\b\\f\\n\\r\\t\\"\\\\\\/\\u0041\\ud83d\\ude00\\ud800x\\udc00z","Key":"folded"}',
  );
  assert.equal(structField(sample, "plain")?.value, "ascii_value");
  assert.equal(
    structField(sample, "escaped")?.value,
    'a\b\f\n\r\t"\\/A😀\ufffdx\ufffdz',
  );
  assert.equal(structField(sample, "key")?.value, "folded");
  assert.equal(
    decodeStruct(sample, { plain: "string", key: "string" }).key,
    "folded",
  );
});
