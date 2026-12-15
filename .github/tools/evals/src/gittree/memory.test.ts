import assert from "node:assert/strict";
import test from "node:test";
import { treeFromFiles } from "./tree.ts";

const invalid = (op: string, name: string) => ({
  name: "GoFsError",
  message: `${op} ${name}: invalid argument`,
  kind: "other",
});

test("in-memory tree rejects entry paths that are not clean relative names", () => {
  for (const path of [
    ".",
    "",
    "../x",
    "a/..",
    "./a",
    "a/.",
    "a//b",
    "/a",
    "a/",
    "a\uD800",
  ])
    assert.throws(
      () => treeFromFiles([{ path, data: "x" }]),
      invalid("open", path),
    );
});

test("in-memory tree drops submodule entries before validating them", () => {
  const tree = treeFromFiles([
    { path: "module", data: "x", mode: "160000" },
    { path: ".", data: "x", mode: "160000" },
  ]);
  assert.throws(() => tree.lstat("module"), {
    message: "lstat module: file does not exist",
    kind: "not-exist",
  });
  assert.deepEqual(tree.readDir("."), []);
});

test("in-memory tree reports each operation and name in lookup errors", () => {
  const tree = treeFromFiles([
    { path: "dir/sub/file", data: "abc" },
    { path: "dir/a", data: "two", mode: "100755" },
    { path: "link", data: "dir/a", mode: "120000" },
  ]);
  for (const name of ["../x", "a/..", "./a", "a/.", "a//b", "/a", "a/", ""]) {
    assert.throws(() => tree.lstat(name), invalid("lstat", name));
    assert.throws(() => tree.stat(name), invalid("open", name));
    assert.throws(() => tree.readFile(name), invalid("open", name));
    assert.throws(() => tree.readDir(name), invalid("readdir", name));
  }
  assert.throws(() => tree.lstat("\uDC00"), invalid("lstat", "\uDC00"));
  assert.throws(() => tree.stat("missing"), {
    message: "open missing: file does not exist",
    kind: "not-exist",
  });
  assert.throws(() => tree.readDir("missing"), {
    message: "readdir missing: file does not exist",
    kind: "not-exist",
  });
  assert.throws(() => tree.readDir("dir/a"), {
    message: "readdir dir/a: not a directory",
    kind: "other",
  });
  assert.throws(() => tree.readDir("link"), {
    message: "readdir link: not a directory",
  });
  assert.throws(() => tree.stat("link"), {
    message: "open link: symlinks are not followed",
    kind: "other",
  });
  assert.throws(() => tree.readFile("link"), {
    message: "open link: symlinks are not followed",
  });
  // Go names only the base of a directory in this error.
  assert.throws(() => tree.readFile("dir/sub"), {
    message: "read sub: is a directory",
    kind: "other",
  });
  assert.throws(() => tree.readFile("."), {
    message: "read .: is a directory",
  });
  assert.deepEqual(tree.lstat("."), { kind: "dir", size: 0 });
  assert.deepEqual(tree.lstat("link"), { kind: "symlink", size: 5 });
  assert.deepEqual(tree.stat("dir/sub/file"), { kind: "file", size: 3 });
});

test("in-memory tree lists root and nested children with their kinds", () => {
  const tree = treeFromFiles([
    { path: "dir/sub/file", data: "abc" },
    { path: "dir/a", data: "two" },
    { path: "dir/b", data: "three" },
    { path: "link", data: "dir/a", mode: "120000" },
    { path: "top", data: "" },
  ]);
  assert.deepEqual(tree.readDir("."), [
    { name: "dir", kind: "dir" },
    { name: "link", kind: "symlink" },
    { name: "top", kind: "file" },
  ]);
  assert.deepEqual(tree.readDir("dir"), [
    { name: "a", kind: "file" },
    { name: "b", kind: "file" },
    { name: "sub", kind: "dir" },
  ]);
  assert.deepEqual(tree.readDir("dir/sub"), [{ name: "file", kind: "file" }]);
});
