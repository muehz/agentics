import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { base, clean, dir, isInsideRepo, join } from "./slash-path.ts";

interface PathVectors {
  goVersion: string;
  unary: {
    input: string;
    clean: string;
    base: string;
    dir: string;
    insideRepo: boolean;
  }[];
  joins: { joinArgs: string[]; join: string }[];
}

const vectors = JSON.parse(
  readFileSync(new URL("./vectors/gopath.json", import.meta.url), "utf8"),
) as PathVectors;

test("Go path cleaning handles empty, rooted and repeated parent segments", () => {
  for (const [input, expected] of [
    ["a/", "a"],
    ["", "."],
    ["a/../..", ".."],
    ["//a", "/a"],
    ["/..", "/"],
    ["./a//b/../c", "a/c"],
  ] as const) {
    assert.equal(clean(input), expected, input);
  }
});

test("Go path joining accepts zero, one, two and many elements", () => {
  assert.equal(join(), "");
  assert.equal(join(""), "");
  assert.equal(join("", ""), "");
  assert.equal(join("a", ""), "a");
  assert.equal(join("skills/docs", "../git/SKILL.md"), "skills/git/SKILL.md");
  assert.equal(join("a", "/b"), "a/b");
  assert.equal(join("", "a", "", "/b", "..", "c", ""), "a/c");
  assert.equal(join("a", "..", "..", "..", "b"), "../../b");
});

test("base and dir inspect the raw final element before cleaning", () => {
  assert.equal(dir("a"), ".");
  assert.equal(dir("a/b/"), "a/b");
  assert.equal(base("a/b/"), "b");
  assert.equal(base(""), ".");
  assert.equal(base("a/b/.."), "..");
  assert.equal(dir("a/b/.."), "a/b");
  assert.equal(base("a/b/."), ".");
  assert.equal(dir("a/b/."), "a/b");
});

test("negative: clean drops a trailing slash retained by posix.normalize", () => {
  assert.equal(clean("a/"), "a");
});

test("negative: raw InsideRepo rejects dot-dot and slash-parent prefixes", () => {
  for (const input of ["..", "../", "../a", "../../a", clean("a/../..")]) {
    assert.equal(isInsideRepo(input), false, input);
  }
});

test("InsideRepo is a raw lexical predicate rather than filesystem confinement", () => {
  for (const input of [
    "",
    ".",
    "...",
    "..x",
    "/x",
    "C:/x",
    "C:\\x",
    "..\\x",
    "a/../../x",
    "./../x",
    "/../x",
  ]) {
    assert.equal(isInsideRepo(input), true, input);
  }
  assert.equal(isInsideRepo(clean("a/../../x")), false);
  assert.equal(clean("a\\b/../c"), "c");
  assert.equal(base("a\\b"), "a\\b");
  assert.equal(dir("a\\b"), ".");
});

test("Go 1.27.4 unary and variadic join vectors match every helper", () => {
  assert.equal(vectors.goVersion, "go1.27.4");
  assert.ok(vectors.unary.length >= 60);
  assert.ok(vectors.joins.length >= 25);
  for (const row of vectors.unary) {
    assert.equal(
      clean(row.input),
      row.clean,
      `clean(${JSON.stringify(row.input)})`,
    );
    assert.equal(
      base(row.input),
      row.base,
      `base(${JSON.stringify(row.input)})`,
    );
    assert.equal(dir(row.input), row.dir, `dir(${JSON.stringify(row.input)})`);
    assert.equal(isInsideRepo(row.input), row.insideRepo, row.input);
    assert.equal(
      clean(row.clean),
      row.clean,
      `clean is idempotent: ${row.input}`,
    );
  }
  for (const row of vectors.joins) {
    assert.equal(join(...row.joinArgs), row.join, JSON.stringify(row.joinArgs));
  }
});
