import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeByteString } from "./byte-string.ts";
import {
  fields,
  fieldsFunc,
  isWhitespaceCodePoint,
  trimSpace,
} from "./text-fields.ts";

const commaOrSpace = (codePoint: number) =>
  codePoint === 0x2c || isWhitespaceCodePoint(codePoint);

test("trimSpace removes U+0085 and U+00A0 around a word", () => {
  assert.equal(trimSpace("\u0085\u00a0word\u00a0\u0085"), "word");
});

test("negative: U+FEFF is kept by trimSpace and is not a fieldsFunc separator", () => {
  assert.equal(trimSpace("\ufeffword\ufeff"), "\ufeffword\ufeff");
  assert.equal(isWhitespaceCodePoint(0xfeff), false);
  assert.deepEqual(fieldsFunc("a\ufeffb,c", commaOrSpace), ["a\ufeffb", "c"]);
});

test("fields splits on runs of Go spaces and drops empty fields", () => {
  assert.deepEqual(fields("a b  c"), ["a", "b", "c"]);
  assert.deepEqual(fields(""), []);
  assert.deepEqual(fields(" \t\u0085\u00a0 "), []);
});

test("isWhitespaceCodePoint follows Go's White_Space set", () => {
  for (const space of [
    0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x200a,
    0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
  ])
    assert.equal(isWhitespaceCodePoint(space), true, space.toString(16));
  for (const other of [0x00, 0x1c, 0x41, 0x180e, 0x200b, 0xfeff, 0xfffd])
    assert.equal(isWhitespaceCodePoint(other), false, other.toString(16));
});

test("fieldsFunc splits on maximal predicate runs and drops empty fields", () => {
  assert.deepEqual(fieldsFunc("a,\u0085b c", commaOrSpace), ["a", "b", "c"]);
  assert.deepEqual(fieldsFunc(",, a ,,", commaOrSpace), ["a"]);
  assert.deepEqual(fieldsFunc("", commaOrSpace), []);
  assert.deepEqual(fieldsFunc(", ,", commaOrSpace), []);
  assert.deepEqual(fieldsFunc("abc", commaOrSpace), ["abc"]);
});

test("fieldsFunc passes whole code points, not UTF-16 units, to the predicate", () => {
  const seen: number[] = [];
  assert.deepEqual(
    fieldsFunc("\u{1f600}x\u{1f600}", (codePoint) => {
      seen.push(codePoint);
      return codePoint === 0x78;
    }),
    ["\u{1f600}", "\u{1f600}"],
  );
  assert.deepEqual(seen, [0x1f600, 0x78, 0x1f600]);
});

test("fieldsFunc passes an invalid byte to the predicate as RuneError and keeps its bytes", () => {
  const text = decodeByteString(Buffer.from([0x61, 0xff, 0x2c, 0x62]));
  const seen: number[] = [];
  const result = fieldsFunc(text, (codePoint) => {
    seen.push(codePoint);
    return codePoint === 0x2c;
  });
  assert.deepEqual(seen, [0x61, 0xfffd, 0x2c, 0x62]);
  assert.deepEqual(result, [text.slice(0, 2), "b"]);
});
