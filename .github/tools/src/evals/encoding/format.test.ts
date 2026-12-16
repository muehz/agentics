import assert from "node:assert/strict";
import { test } from "node:test";
import { formatFixed, padLeft, padRight, runeCount } from "./format.ts";

test("negative: decimals round the exact binary value with ties to even, as Go does", () => {
  const cases: [number, string][] = [
    [0.125, "0.12"],
    [0.375, "0.38"],
    [0.625, "0.62"],
    [0.875, "0.88"],
    [4.125, "4.12"],
    [2.675, "2.67"],
    [1.005, "1.00"],
    [0.005, "0.01"],
    [0.015, "0.01"],
    [1e21, "1000000000000000000000.00"],
    [5e-324, "0.00"],
    [-0.125, "-0.12"],
    [-0.001, "-0.00"],
    [-0, "-0.00"],
  ];
  for (const [value, expected] of cases)
    assert.equal(formatFixed(value, 2), expected, String(value));
  // toFixed rounds the tie the other way, which is what this port must avoid.
  assert.equal((0.125).toFixed(2), "0.13");
});

test("the requested digit count is honored, including zero digits", () => {
  assert.equal(formatFixed(2.5, 0), "2");
  assert.equal(formatFixed(3.5, 0), "4");
  assert.equal(formatFixed(0.5, 0), "0");
  assert.equal(formatFixed(1.5, 1), "1.5");
  assert.equal(formatFixed(0.0625, 3), "0.062");
  assert.equal(formatFixed(12, 3), "12.000");
});

test("a sign flag adds a plus to non-negative values and keeps the minus", () => {
  assert.equal(formatFixed(0.125, 2, true), "+0.12");
  assert.equal(formatFixed(-0.125, 2, true), "-0.12");
  assert.equal(formatFixed(0, 2, true), "+0.00");
  assert.equal(formatFixed(-0, 2, true), "-0.00");
  assert.equal(formatFixed(0, 2), "0.00");
});

test("NaN and infinities print as Go does", () => {
  assert.equal(formatFixed(Number.NaN, 2), "NaN");
  assert.equal(formatFixed(Number.NaN, 2, true), "+NaN");
  assert.equal(formatFixed(Infinity, 2), "+Inf");
  assert.equal(formatFixed(Infinity, 2, true), "+Inf");
  assert.equal(formatFixed(-Infinity, 2), "-Inf");
});

test("negative: padding counts runes, not UTF-16 units or UTF-8 bytes", () => {
  // "é" is one rune, two UTF-8 bytes; the emoji is one rune, two UTF-16 units.
  assert.equal(runeCount("é"), 1);
  assert.equal(runeCount("😀"), 1);
  assert.equal(runeCount("ab"), 2);
  assert.equal(padRight("é", 3), "é  ");
  assert.equal(padRight("😀", 3), "😀  ");
  assert.equal(padLeft("é", 3), "  é");
  assert.equal(padLeft("😀", 3), "  😀");
});

test("text at or beyond the width is not truncated or padded", () => {
  assert.equal(padRight("abc", 3), "abc");
  assert.equal(padLeft("abcd", 3), "abcd");
  assert.equal(padRight("", 2), "  ");
  assert.equal(padLeft("x", 3), "  x");
});
