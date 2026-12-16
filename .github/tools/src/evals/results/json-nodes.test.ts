import assert from "node:assert/strict";
import test from "node:test";
import { children, nodeAt, skipSpace, stringEnd } from "./json-nodes.ts";

const bytes = (text: string) => Buffer.from(text);
const text = (source: Buffer, node: { start: number; end: number }) =>
  source.subarray(node.start, node.end).toString();

test("nodeAt classifies every value kind and ends it at its last byte", () => {
  const cases: [string, string][] = [
    ['{"a": [1, {}]}', "object"],
    ["[1, 2]", "array"],
    ['"s"', "string"],
    ["-1.5e3", "number"],
    ["true", "bool"],
    ["false", "bool"],
    ["null", "null"],
  ];
  for (const [source, kind] of cases) {
    const data = bytes(`${source} tail`);
    const node = nodeAt(data, 0);
    assert.equal(node.kind, kind, source);
    assert.equal(text(data, node), source, source);
  }
});

test("negative: a quote or bracket inside a string does not end the value early", () => {
  const data = bytes('{"k": "a\\"}]b\\\\"} x');
  const node = nodeAt(data, 0);
  assert.equal(text(data, node), '{"k": "a\\"}]b\\\\"}');
  assert.equal(stringEnd(data, 6), data.indexOf("}", 14));
});

test("negative: a scalar ends at a separator or whitespace, not at the end of the input", () => {
  for (const [source, expected] of [
    ["12,3", "12"],
    ["12]", "12"],
    ["12}", "12"],
    ["12 3", "12"],
    ["12\n", "12"],
    ["12", "12"],
  ] as const) {
    const data = bytes(source);
    assert.equal(text(data, nodeAt(data, 0)), expected, source);
  }
});

test("nodeAt scans deeply nested values without recursing", () => {
  const depth = 200_000;
  const data = bytes("[".repeat(depth) + "]".repeat(depth));
  const node = nodeAt(data, 0);
  assert.equal(node.end, data.length);
});

test("children lists object members and array elements in source order", () => {
  const object = bytes(' { "b" : 1 , "a\\u0041" : [ 2 ] , "c":null } ');
  const members = children(object, nodeAt(object, skipSpace(object, 0)));
  assert.deepEqual(
    members.map(({ key, value }) => [key, text(object, value), value.kind]),
    [
      ["b", "1", "number"],
      ["aA", "[ 2 ]", "array"],
      ["c", "null", "null"],
    ],
  );
  const array = bytes('[ 1 , "x" , {} ]');
  assert.deepEqual(
    children(array, nodeAt(array, 0)).map(({ key, value }) => [
      key,
      text(array, value),
    ]),
    [
      ["", "1"],
      ["", '"x"'],
      ["", "{}"],
    ],
  );
});

test("negative: an empty object or array has no children", () => {
  for (const source of ["{}", "[]", "{ }", "[\n]"]) {
    const data = bytes(source);
    assert.deepEqual(children(data, nodeAt(data, 0)), [], source);
  }
});

test("skipSpace skips only the four JSON whitespace bytes", () => {
  const data = bytes(" \t\r\n\u000b x");
  assert.equal(skipSpace(data, 0), 4);
  assert.equal(skipSpace(data, data.length), data.length);
});
