import assert from "node:assert/strict";
import { test } from "node:test";
import { isLocal } from "./is-local.ts";

test("isLocal accepts relative paths that stay below their base", () => {
  for (const rel of ["a", "a/b", "a/../b", "./a", "a/..", ".", "..a"])
    assert.equal(isLocal(rel), true, rel);
});

test("negative: isLocal refuses empty, absolute and escaping paths", () => {
  for (const rel of ["", "/a", "..", "../a", "a/../../b"])
    assert.equal(isLocal(rel), false, rel);
});

test("negative: isLocal refuses Windows volumes and reserved names", (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows path rules apply only on Windows");
    return;
  }
  for (const rel of ["\\a", "a\\..\\..\\b", "C:a", "C:/a", "a/b:stream", "NUL"])
    assert.equal(isLocal(rel), false, rel);
  // A NUL byte is left for the filesystem to refuse.
  assert.equal(isLocal("a\0b"), true);
});
