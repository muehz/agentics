import assert from "node:assert/strict";
import { test } from "node:test";
import { indentJson } from "./json-indent.ts";

test("nested objects and arrays indent by two spaces per level", () => {
  assert.equal(
    indentJson('{"a":[1,2],"b":{"c":true}}'),
    [
      "{",
      '  "a": [',
      "    1,",
      "    2",
      "  ],",
      '  "b": {',
      '    "c": true',
      "  }",
      "}",
    ].join("\n"),
  );
});

test("scalars pass through and no trailing newline is added", () => {
  assert.equal(indentJson("null"), "null");
  assert.equal(indentJson('"x"'), '"x"');
  assert.equal(indentJson('{"a":1}').endsWith("\n"), false);
});

test("negative: empty objects and arrays stay inline instead of expanding", () => {
  assert.equal(
    indentJson('{"a":{},"b":[],"c":[{}]}'),
    ["{", '  "a": {},', '  "b": [],', '  "c": [', "    {}", "  ]", "}"].join(
      "\n",
    ),
  );
  assert.equal(indentJson("{}"), "{}");
  assert.equal(indentJson("[]"), "[]");
});

test("negative: the separator after a colon is exactly one space", () => {
  assert.equal(indentJson('{"a":1}'), '{\n  "a": 1\n}');
  assert.notEqual(indentJson('{"a":1}'), '{\n  "a":1\n}');
  assert.notEqual(indentJson('{"a":1}'), '{\n  "a":  1\n}');
});

test("structural characters and escapes inside strings are left untouched", () => {
  const text = String.raw`{"k":"a,b:c{d}[e] \" \\","e":"\\"}`;
  assert.equal(
    indentJson(text),
    [
      "{",
      String.raw`  "k": "a,b:c{d}[e] \" \\",`,
      String.raw`  "e": "\\"`,
      "}",
    ].join("\n"),
  );
});

test("slice-based indent handles escaped quote runs and deep nesting past cached indents", () => {
  const escaped = String.raw`{"even":"\\\\","odd":"\\\"","mixed":"\\\\\\\"[1,2]"}`;
  assert.equal(
    indentJson(escaped),
    [
      "{",
      String.raw`  "even": "\\\\",`,
      String.raw`  "odd": "\\\"",`,
      String.raw`  "mixed": "\\\\\\\"[1,2]"`,
      "}",
    ].join("\n"),
  );

  // Depth 40 exercises indent levels beyond the precomputed cache.
  const depth = 40;
  const compact = "[".repeat(depth) + "1" + "]".repeat(depth);
  const lines = indentJson(compact).split("\n");
  assert.equal(lines.length, depth * 2 + 1);
  assert.equal(lines[depth], "  ".repeat(depth) + "1");
});
