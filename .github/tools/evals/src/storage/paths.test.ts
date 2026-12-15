import { strict as assert } from "node:assert";
import { test } from "node:test";
import { quoteDiagnostic } from "../encoding/text.ts";
import { portablePath } from "./paths.ts";

test("negative: trailing slash path", () => {
  assert.throws(() => portablePath("a/"), {
    message: 'unsafe portable path "a/"',
  });
});

test("negative: backslash path", () => {
  assert.throws(() => portablePath("a\\b"), {
    message: 'unsafe portable path "a\\\\b"',
  });
});

test("negative: unsafe portable spellings and lexical device names", () => {
  for (const path of [
    "",
    ".",
    "..",
    "a//b",
    "a/../b",
    "../a",
    "/a",
    "C:a",
    "\0",
    "a.",
    "a ",
    "a/b?",
    "a/<b",
    'a/"b',
    "a/b|",
    "a/*b",
    "con",
    "CON.txt",
    "a/nul.md",
    "PRN",
    "aux",
    "./a",
    ...Array.from({ length: 10 }, (_, n) => `com${n}.log`),
    ...Array.from({ length: 10 }, (_, n) => `LPT${n}`),
  ]) {
    assert.throws(() => portablePath(path), {
      message: `unsafe portable path ${quoteDiagnostic(path)}`,
    });
  }
});

test("accepts portable paths and Go's lexical device-name controls", () => {
  for (const path of [
    "a/b.txt",
    "_eval/bank.md",
    "com10",
    "lpt10",
    "console",
    "COM¹.txt",
    "CON .txt",
    "a/..b",
    "é.txt",
  ])
    assert.doesNotThrow(() => portablePath(path));
});
