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
