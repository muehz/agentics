import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { UnpairedSurrogateError } from "./json-lex.ts";
import {
  entriesInSourceOrder,
  isJSONNumber,
  parseStrict,
  parseStrictSpanned,
  rejectDuplicateProperties,
  requireFields,
  type JSONValue,
  type StrictNode,
} from "./json-read.ts";

test("matches Go duplicate, syntax, number and decoded-value vectors", () => {
  const vectors = JSON.parse(
    readFileSync(new URL("./vectors/json-read.json", import.meta.url), "utf8"),
  ) as {
    name: string;
    base64: string;
    repeat?: { open: string; close: string; depth: number };
    expected: string | null;
    value?: unknown;
  }[];
  for (const vector of vectors) {
    const input = vector.repeat
      ? Buffer.from(
          vector.repeat.open.repeat(vector.repeat.depth) +
            "0" +
            vector.repeat.close.repeat(vector.repeat.depth),
        )
      : Buffer.from(vector.base64, "base64");
    assert.equal(
      rejectDuplicateProperties(input),
      vector.expected,
      vector.name,
    );
    if (Object.hasOwn(vector, "value"))
      assert.deepEqual(parseStrict(input), vector.value, vector.name);
  }
});

test("negative: duplicates fold only in Go struct contexts and before their values", () => {
  assert.throws(() => parseStrict('{"a":{"b":1,"b":2}}'), {
    message: 'duplicate JSON property "b"',
  });
  assert.throws(() => parseStrict('{"Asset":1,"asset":2}'), {
    message: 'duplicate JSON property "asset"',
  });
  assert.doesNotThrow(() =>
    parseStrict('{"Asset":1,"asset":2}', { foldCase: false }),
  );
  assert.throws(
    () => parseStrict('{"claims":[{"evidence":[{"K":1,"\u212a":2}]}]}'),
    {
      message: 'duplicate JSON property "\u212a"',
    },
  );
  for (const input of [
    '{"map":{"K":1,"\u212a":2}}',
    '{"map":{"claims":{"K":1,"\u212a":2}}}',
    '{"evidence":{"K":1,"\u212a":2}}',
  ])
    assert.doesNotThrow(() => parseStrict(input));
  for (const tail of ["INVALID}", "}", ""])
    assert.throws(() => parseStrict('{"x":0,"x":' + tail), {
      message: 'duplicate JSON property "x"',
    });
});

test("retains number spelling and opaque identity without confusing ordinary objects", () => {
  const value = parseStrict(
    '{"v":4.0,"big":9007199254740993,"exponent":1E+02,"record":{"text":"4"},"__proto__":1}',
  ) as Record<string, JSONValue>;
  assert.deepEqual(value.v, { text: "4.0" });
  assert.deepEqual(value.big, { text: "9007199254740993" });
  assert.deepEqual(value.exponent, { text: "1E+02" });
  assert.equal(isJSONNumber(value.v), true);
  for (const ordinary of [value.record, { text: "4" }, null, "4", 4, []])
    assert.equal(isJSONNumber(ordinary), false);
  assert.equal(Object.hasOwn(value, "__proto__"), true);
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
});

test("negative: checks one trailing token without decoding its container", () => {
  for (const tail of ["{}", "{", "[", "[INVALID", '{"a":', "true", "1", '"x"'])
    assert.throws(() => parseStrict("{} " + tail), {
      message: "expected exactly one JSON value",
    });
  assert.throws(() => parseStrict("{} x"), {
    message: "invalid character 'x' looking for beginning of value",
  });
  assert.throws(() => parseStrict('{} "unfinished'), {
    message: "unexpected EOF",
  });
  assert.throws(() => parseStrict(""), { message: "EOF" });
});

test("negative: unknown fields and entry iteration preserve encoded numeric key order", () => {
  const node = parseStrict(
    '{"2":0,"1":1,"known":{"9":true,"3":false}}',
  ) as Record<string, JSONValue>;
  assert.deepEqual(
    entriesInSourceOrder(node).map(([key]) => key),
    ["2", "1", "known"],
  );
  assert.throws(() => requireFields(node, ["known"], "record"), {
    message: 'json: unknown field "2"',
  });
  const nested = node.known as Record<string, JSONValue>;
  assert.deepEqual(entriesInSourceOrder(nested), [
    ["9", true],
    ["3", false],
  ]);
  assert.throws(() => requireFields(nested, [], "record"), {
    message: 'json: unknown field "9"',
  });
  assert.doesNotThrow(() =>
    requireFields(parseStrict('{"K":0}'), ["\u212a"], "record"),
  );
  for (const primitive of ["1", "null", "[]", "true", '"x"'])
    assert.throws(() => requireFields(parseStrict(primitive), [], "record"), {
      message: "record: expected JSON object",
    });
});

test("replaces invalid UTF-8 per byte and lone escaped surrogates", () => {
  assert.equal(
    parseStrict(Buffer.from([34, 0xe2, 0x82, 65, 34])),
    "\ufffd\ufffdA",
  );
  assert.equal(parseStrict('"\\ud800x\\udc00"'), "\ufffdx\ufffd");
  assert.equal(parseStrict('"\\ud83d\\ude00"'), "\ud83d\ude00");
});

test("negative: accepts depth 10000 iteratively and rejects depth 10001", () => {
  for (const [open, close] of [
    ["[", "]"],
    ['{"a":', "}"],
  ] as const) {
    assert.doesNotThrow(() =>
      parseStrict(open.repeat(10000) + "0" + close.repeat(10000)),
    );
    assert.throws(
      () => parseStrict(open.repeat(10001) + "0" + close.repeat(10001)),
      { message: "exceeded max depth" },
    );
  }
});

test("parseStrictSpanned matches parseStrict spans, ascii flags, and source order", () => {
  const raw =
    ' { "__proto__" : 1 , "2" : "plain" , "1" : "café" , "nested" : [ true , null , 4.5e2 ] } ';
  const { bytes, root } = parseStrictSpanned(raw, { foldCase: false });
  assert.equal(root.kind, "object");
  assert.equal(root.ascii, false);
  assert.equal(
    bytes.subarray(root.start, root.end).toString("utf8"),
    raw.trim(),
  );
  assert.deepEqual(
    root.entries.map(([k]) => k),
    ["__proto__", "2", "1", "nested"],
  );
  const plain = root.entries[1]![1];
  const utf8 = root.entries[2]![1];
  const nested = root.entries[3]![1];
  assert.equal(plain.kind, "string");
  assert.equal(plain.ascii, true);
  assert.equal(utf8.kind, "string");
  assert.equal(utf8.ascii, false);
  assert.equal(nested.kind, "array");
  assert.equal(nested.ascii, true);
  assert.equal(
    bytes.subarray(nested.start, nested.end).toString("utf8"),
    "[ true , null , 4.5e2 ]",
  );

  // Differential equivalence between parseStrictSpanned and parseStrict.
  const toValue = (node: StrictNode): unknown => {
    if (node.kind === "null") return null;
    if (node.kind === "bool" || node.kind === "string") return node.value;
    if (node.kind === "number") return { text: node.text };
    if (node.kind === "array") return node.items.map(toValue);
    const out: Record<string, unknown> = {};
    for (const [k, v] of node.entries) {
      if (k === "__proto__") {
        Object.defineProperty(out, k, {
          value: toValue(v),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        out[k] = toValue(v);
      }
    }
    return out;
  };
  assert.deepEqual(toValue(root), parseStrict(raw, { foldCase: false }));
});

test("negative: non-folded Object.hasOwn rejects duplicate prototype keys and rejects unpaired surrogates", () => {
  // Prototype property names must not false-positive when seen once, and must reject duplicates.
  const once = parseStrict('{"constructor":1,"toString":2,"__proto__":3}', {
    foldCase: false,
  }) as Record<string, JSONValue>;
  assert.equal(Object.hasOwn(once, "__proto__"), true);
  assert.deepEqual(once.constructor, { text: "1" });
  for (const key of ["constructor", "toString", "__proto__"]) {
    assert.throws(
      () => parseStrict(`{"${key}":1,"${key}":2}`, { foldCase: false }),
      { message: `duplicate JSON property "${key}"` },
    );
  }

  // Unpaired surrogate rejection applies to both object keys and values.
  for (const bad of ['{"\\ud800":1}', '{"a":"\\udc00"}', '["\\ud800x"]']) {
    assert.throws(
      () =>
        parseStrict(bad, { foldCase: false, rejectUnpairedSurrogates: true }),
      UnpairedSurrogateError,
      bad,
    );
    assert.throws(
      () =>
        parseStrictSpanned(bad, {
          foldCase: false,
          rejectUnpairedSurrogates: true,
        }),
      UnpairedSurrogateError,
      bad,
    );
  }
  assert.deepEqual(
    parseStrict('{"\\ud83d\\ude00":"\\ud83d\\ude00"}', {
      foldCase: false,
      rejectUnpairedSurrogates: true,
    }),
    { "😀": "😀" },
  );
});
