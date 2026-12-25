import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeByteString } from "./byte-string.ts";
import { encodeLine, fields, marshal, sortedMap } from "./json-write.ts";

type Description = {
  kind: string;
  text?: string;
  bits?: string;
  entries?: [string, unknown][];
  fields?: [string, unknown][];
  items?: Description[];
  value?: boolean | number;
};
type Vector = {
  name: string;
  value: Description;
  marshal: string;
  encode: string;
};
const vectors = JSON.parse(
  readFileSync(new URL("./vectors/json-encode.json", import.meta.url), "utf8"),
) as Vector[];

test("negative: raw map keys sort before JSON replacement without deduplication", () => {
  const ff = decodeByteString(Buffer.from([0xff])),
    fe = decodeByteString(Buffer.from([0xfe]));
  const map = sortedMap({
    [ff]: "ff",
    [fe]: "fe",
    "\ufffd": "genuine",
    "\ud800\udc80": "pair",
  });
  assert.equal(marshal(map), '{"�":"genuine","𐂀":"pair","�":"fe","�":"ff"}');
  assert.equal(
    marshal(
      fields([
        [ff, fe],
        ["value", decodeByteString(Buffer.from([0xe2, 0x82]))],
      ]),
    ),
    '{"�":"�","value":"��"}',
  );
  assert.equal(encodeLine(map), marshal(map) + "\n");
});
function value(d: Description): unknown {
  switch (d.kind) {
    case "string":
      return d.text;
    case "map":
      return sortedMap(Object.fromEntries(d.entries!));
    case "fields":
      return fields(d.fields!);
    case "array":
      return d.items!.map(value);
    case "float64":
      return Buffer.from(d.bits!, "hex").readDoubleBE();
    case "null":
      return null;
    case "count":
    case "boolean":
      return d.value;
    default:
      throw Error(`unknown vector kind ${d.kind}`);
  }
}
test("matches Go encoding vectors byte for byte", () => {
  assert.ok(vectors.length >= 40);
  for (const v of vectors) {
    const input = value(v.value);
    assert.equal(marshal(input), v.marshal, `${v.name} marshal`);
    assert.equal(encodeLine(input), v.encode, `${v.name} encode`);
  }
});
test("HTML and lone JavaScript surrogates are escaped like Go", () => {
  assert.equal(marshal("<name>&"), '"\\u003cname\\u003e\\u0026"');
  assert.equal(marshal("\ud800"), '"�"');
});

test("check failure fields retain struct order and escaping", () => {
  assert.equal(
    encodeLine(
      fields([
        ["rule", "<rule>"],
        ["path", "a&b"],
        ["message", "line\n\u2028\u2029"],
      ]),
    ),
    '{"rule":"\\u003crule\\u003e","path":"a\\u0026b","message":"line\\n\\u2028\\u2029"}\n',
  );
  assert.equal(
    encodeLine(fields([["<&", "value"]])),
    '{"\\u003c\\u0026":"value"}\n',
  );
});

test("check closing and error maps sort keys and retain integer counts and newline", () => {
  assert.equal(
    encodeLine(sortedMap({ failures: 42, done: true })),
    '{"done":true,"failures":42}\n',
  );
  assert.equal(
    encodeLine(sortedMap({ failures: 0, done: true })),
    '{"done":true,"failures":0}\n',
  );
  assert.equal(
    encodeLine(sortedMap({ error: "<cause>" })),
    '{"error":"\\u003ccause\\u003e"}\n',
  );
  assert.equal(
    marshal({ tag: "nil", name: "value" }),
    '{"name":"value","tag":"nil"}',
  );
});

test("quote fast path and slow path match Go HTML escaping and lone surrogate replacement", () => {
  assert.equal(
    marshal("plain ASCII 123 !#$%'()*+,-./:;=?@[]^_`{|}~"),
    '"plain ASCII 123 !#$%\'()*+,-./:;=?@[]^_`{|}~"',
  );
  assert.equal(
    marshal('\x00\x08\x09\x0a\x0c\x0d\x1f"\\'),
    '"\\u0000\\b\\t\\n\\f\\r\\u001f\\"\\\\"',
  );
  assert.equal(
    marshal("a<b&c>d\u2028e\u2029f"),
    '"a\\u003cb\\u0026c\\u003ed\\u2028e\\u2029f"',
  );
  // Valid surrogate pairs stay verbatim; lone high/low/reversed surrogates become literal U+FFFD.
  assert.equal(marshal("😀"), '"😀"');
  assert.equal(marshal("\udc00"), '"\ufffd"');
  assert.equal(marshal("\udc00\ud800"), '"\ufffd\ufffd"');
  assert.equal(marshal("\ud800\ud83d\ude00"), '"\ufffd😀"');
  assert.equal(marshal("\ud83d\ude00\udc00"), '"😀\ufffd"');
  assert.equal(
    marshal("pre<\ud800>\ud83d\ude00&post"),
    '"pre\\u003c\ufffd\\u003e😀\\u0026post"',
  );
});
