import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decodeByteString, encodeByteString } from "./byte-string.ts";
import { quoteDiagnostic } from "./text.ts";
import { marshal } from "./json-write.ts";

test("negative: Go byte strings roundtrip every byte and every two-byte sequence", () => {
  for (let byte = 0; byte < 256; byte++) {
    const input = Buffer.from([byte]);
    assert.equal(
      decodeByteString(input),
      String.fromCharCode(byte < 128 ? byte : 0xdc00 + byte),
    );
    assert.deepEqual(encodeByteString(decodeByteString(input)), input);
  }
  for (let pair = 0; pair < 65536; pair++) {
    const input = Buffer.from([pair >>> 8, pair & 255]);
    assert.deepEqual(
      encodeByteString(decodeByteString(input)),
      input,
      input.toString("hex"),
    );
  }
});

test("negative: valid surrogate pairs take precedence over reserved raw-byte markers", () => {
  assert.deepEqual(
    encodeByteString("\ud800\udc80"),
    Buffer.from("\ud800\udc80"),
  );
  const pairs: string[] = [];
  for (let high = 0xd800; high <= 0xdbff; high++)
    for (let low = 0xdc80; low <= 0xdcff; low++)
      pairs.push(String.fromCharCode(high, low));
  const text = pairs.join("");
  assert.deepEqual(encodeByteString(text), Buffer.from(text));
  assert.equal(decodeByteString(Buffer.from(text)), text);
  for (const text of [
    "",
    "\ufeff\0\ufffd",
    "éΣ𐀀😀\u{10ffff}",
    "\ud800",
    "\udc00",
    "\udc7f",
    "\udd00",
    "\udfff",
  ]) {
    assert.deepEqual(encodeByteString(text), Buffer.from(text));
    assert.equal(
      decodeByteString(encodeByteString(text)),
      Buffer.from(text).toString(),
    );
  }
  assert.equal(decodeByteString(Buffer.from([0xff])), "\udcff");
  assert.notEqual(decodeByteString(Buffer.from([0xff])), "\ufffd");
  const fragments =
    decodeByteString(Buffer.from([0xc2])) +
    decodeByteString(Buffer.from([0x80]));
  assert.notEqual(fragments, decodeByteString(Buffer.from([0xc2, 0x80])));
  assert.deepEqual(encodeByteString(fragments), Buffer.from([0xc2, 0x80]));
});

test(
  "byte-string decoding, quotation and JSON replacement match recorded results",
  { timeout: 120000 },
  (t) => {
    const inputs: Buffer[] = [
      Buffer.alloc(0),
      ...Array.from({ length: 256 }, (_, byte) => Buffer.from([byte])),
    ];
    for (const text of [
      "\ufeff\0\ufffd",
      "éΣ𐀀😀\u{10ffff}",
      "\ud800\udc80",
      "\udbff\udcff",
      '"\\\n\r\t',
    ])
      inputs.push(Buffer.from(text));
    for (const hex of [
      "c080",
      "c1bf",
      "c2",
      "e0",
      "e08080",
      "e282",
      "eda080",
      "edbfbf",
      "f0808080",
      "f4908080",
      "f5808080",
      "f888808080",
      "feffefbfbd",
      "e24182",
      "00efbbbf00e28241ff",
    ])
      inputs.push(Buffer.from(hex, "hex"));
    let state = 0x12345678;
    for (let row = 0; row < 128; row++) {
      const data = Buffer.alloc(64);
      for (let i = 0; i < data.length; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        data[i] = state >>> 24;
      }
      inputs.push(data);
    }
    const rows = JSON.parse(
      readFileSync(
        new URL(
          "./fixtures/byte-strings/decode-quote-marshal.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { Hex: string; Codepoints: number[]; Quote: string; JSON: string }[];
    assert.equal(rows.length, inputs.length);
    for (const [i, row] of rows.entries()) {
      const text = decodeByteString(inputs[i]!);
      assert.deepEqual(
        Array.from(text, (char) => char.codePointAt(0)),
        row.Codepoints,
        row.Hex,
      );
      assert.equal(
        Buffer.from(encodeByteString(text)).toString("hex"),
        row.Hex,
      );
      assert.equal(quoteDiagnostic(text), row.Quote, row.Hex);
      assert.equal(marshal(text), row.JSON, row.Hex);
    }
    t.diagnostic(`${rows.length} recorded byte-string cases`);
  },
);
