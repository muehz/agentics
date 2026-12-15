import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { decodeByteString, encodeByteString } from "./byte-string.ts";
import {
  compareBytes,
  sortBytes,
  trimSpace,
  trimLeftSpaces,
  fields,
  oneLine,
  quoteDiagnostic,
  terminalLiteral,
  simpleFoldKey,
  toLower,
  toUpper,
} from "./text.ts";

const vectors = JSON.parse(
  readFileSync(new URL("./vectors/text.json", import.meta.url), "utf8"),
) as Record<string, any>[];

test("folding consumes malformed bytes as RuneErrors without collapsing rune counts or valid pairs", () => {
  for (const byte of [0x80, 0xfe, 0xff])
    assert.equal(
      simpleFoldKey(decodeByteString(Buffer.from([byte]))),
      simpleFoldKey("\ufffd"),
    );
  assert.equal(
    simpleFoldKey(decodeByteString(Buffer.from([0xe2, 0x82]))),
    "\ufffd\ufffd",
  );
  assert.notEqual(simpleFoldKey("\ufffd"), simpleFoldKey("\ufffd\ufffd"));
  assert.equal(
    simpleFoldKey("\ud800\udc80\ud801\udcff"),
    "\ud800\udc80\ud801\udcff",
  );
});

test("negative: lowercase transforms malformed Go bytes as runes while retaining valid pairs", () => {
  for (const bytes of [
    Buffer.from([0xfe]),
    Buffer.from([0xff]),
    Buffer.from("\ufffd"),
  ])
    assert.equal(toLower(decodeByteString(bytes)), "\ufffd");
  assert.equal(
    toLower(decodeByteString(Buffer.from([0xe2, 0x82]))),
    "\ufffd\ufffd",
  );
  assert.equal(toLower("\ud800\udc80\ud801\udcff"), "\ud800\udc80\ud801\udcff");
  assert.equal(
    toLower("A" + decodeByteString(Buffer.from([0xff])) + "İΣςſ"),
    "a\ufffdiσςſ",
  );
});

test("negative: byte order and quotations distinguish raw malformed bytes from replacement runes", () => {
  const rawFF = decodeByteString(Buffer.from([0xff]));
  const rawFE = decodeByteString(Buffer.from([0xfe]));
  assert.equal(quoteDiagnostic(rawFF), '"\\xff"');
  assert.equal(quoteDiagnostic(rawFE), '"\\xfe"');
  assert.equal(quoteDiagnostic("\ufffd"), '"�"');
  assert.equal(quoteDiagnostic("\ud800\udc80"), '"𐂀"');
  assert.deepEqual(
    sortBytes([rawFF, rawFE, "\ufffd", "\ud800\udc80"]).map((text) =>
      Buffer.from(encodeByteString(text)).toString("hex"),
    ),
    ["efbfbd", "f0908280", "fe", "ff"],
  );
  assert.equal(compareBytes(rawFE, rawFF), -1);
  assert.equal(compareBytes(rawFF, "\ufffd"), 1);
});

test("Go text vectors for whitespace, ordering and quoting", () => {
  for (const v of vectors) {
    if (v.kind === "compare") assert.equal(compareBytes(v.a, v.b), v.expected);
    if (v.kind === "spaces") {
      assert.equal(trimSpace(v.input), v.trim);
      assert.deepEqual(fields(v.input), v.fields);
    }
    if (v.kind === "quote") assert.equal(quoteDiagnostic(v.input), v.expected);
    if (v.kind === "terminal")
      assert.equal(terminalLiteral(v.input), v.expected);
  }
});

test("quote printability matches the complete Go 1.27.3 rune table", () => {
  const printable = Buffer.alloc(0x110000 - 0x800);
  let offset = 0;
  for (let code = 0; code <= 0x10ffff; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const char = String.fromCodePoint(code);
    printable[offset++] =
      code === 34 || code === 92 || quoteDiagnostic(char) === `"${char}"`
        ? 1
        : 0;
  }
  assert.equal(
    createHash("sha256").update(printable).digest("hex"),
    "e7ffd6a8217a5c864cd75d7e6ff0a52f972812dc7691421114fa50394ed874d7",
  );
});

test("lowercase matches Go simple rune mappings without expansion or context", () => {
  for (const [input, expected] of [
    ["", ""],
    ["ASCII 123!", "ascii 123!"],
    ["İi", "ii"],
    ["Σσς", "σσς"],
    ["ſs", "ſs"],
    ["KKk", "kkk"],
    ["ΟΣ", "οσ"],
    ["\u1c89\u1c8a", "\u1c8a\u1c8a"],
    ["\ua7ce\ua7cf", "\ua7cf\ua7cf"],
    ["\u{10d50}\u{10d70}", "\u{10d70}\u{10d70}"],
  ]) {
    assert.equal(toLower(input!), expected, JSON.stringify(input));
  }
  assert.notEqual(toLower("ς"), toLower("σ"));
  assert.notEqual(toLower("ſ"), toLower("s"));
});

test("lowercase matches the complete Go 1.27.3 scalar table", () => {
  const mapped = Buffer.alloc((0x110000 - 0x800) * 4);
  let offset = 0;
  for (let code = 0; code <= 0x10ffff; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const lowered = toLower(String.fromCodePoint(code));
    assert.equal(Array.from(lowered).length, 1);
    mapped.writeUInt32BE(lowered.codePointAt(0)!, offset);
    offset += 4;
  }
  assert.equal(
    createHash("sha256").update(mapped).digest("hex"),
    "72947a7767c8b951200b2f05ce41129facb1f571057a90167666a75ae7162668",
  );
});

test("byte order, BOM, quote, and line helpers", () => {
  assert.deepEqual(
    sortBytes(["\u{10000}", "\uffff"]),
    ["\uffff", "\u{10000}"],
    "UTF-16 order leaked",
  );
  assert.equal(trimSpace("\ufeffx"), "\ufeffx");
  assert.equal(trimLeftSpaces("\u0085 \tx "), "x ");
  assert.equal(oneLine(" a\n\tb  "), "a b");
  assert.equal(quoteDiagnostic('"\n'), '"\\"\\n"');
  assert.equal(
    quoteDiagnostic("\uA7CF"),
    '"\uA7CF"',
    "printability must not depend on Node's Unicode version",
  );
});

test("negative: uppercase follows Go simple mappings without full expansion or folding", () => {
  assert.equal(
    toUpper("ßﬃıiſsİiΣσςKk\u1c8a\ua7cf\u{10d70}"),
    "ßﬃIISSİIΣΣΣKK\u1c89\ua7ce\u{10d50}",
  );
  assert.equal(toUpper(""), "");
  assert.equal(toUpper("ASCII 123!"), "ASCII 123!");
  assert.notEqual(toUpper("ß"), "ß".toUpperCase());
  assert.notEqual(toUpper("K"), toUpper("k"));
  assert.equal(
    toUpper(decodeByteString(Buffer.from([0xfe, 0xff, 0xe2, 0x82]))),
    "\ufffd\ufffd\ufffd\ufffd",
  );
  assert.equal(toUpper("\ud800\udc80\ud801\udcff"), "\ud800\udc80\ud801\udcff");
});

test("uppercase matches the complete Go 1.27.3 scalar table", () => {
  const mapped = Buffer.alloc((0x110000 - 0x800) * 4);
  let offset = 0;
  for (let code = 0; code <= 0x10ffff; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const upper = toUpper(String.fromCodePoint(code));
    assert.equal(Array.from(upper).length, 1);
    mapped.writeUInt32BE(upper.codePointAt(0)!, offset);
    offset += 4;
  }
  assert.equal(
    createHash("sha256").update(mapped).digest("hex"),
    "30b97edbd3e1baa67710c235731b91aa67bd0018cf49e32db26e3317071bea57",
  );
});
