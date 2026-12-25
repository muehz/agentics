import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { fixtureTempDir as tmpdir } from "../platform/testing/fs-fixtures.ts";
import { join } from "node:path";
import { dirTree, glob, walkDir } from "./tree.ts";
import { FilesystemError, isNotExist } from "../platform/fs-error.ts";
import { WindowsPathCapabilityError } from "./windows-path.ts";

test("glob preserves native classifier capability failures", () => {
  const tree = dirTree("unused");
  tree.stat = () => {
    throw new WindowsPathCapabilityError("test unavailable");
  };
  tree.lstat = tree.stat;
  tree.readDir = () => {
    throw new WindowsPathCapabilityError("test unavailable");
  };
  for (const pattern of ["CON.txt", "CON.txt/file", "*/file", "folder/*"]) {
    assert.throws(() => glob(tree, pattern), WindowsPathCapabilityError);
  }
});

test("reads sorted entries, glob and walks directories before children", () => {
  const root = mkdtempSync(join(tmpdir(), "agentics-tree-"));
  try {
    mkdirSync(join(root, "skills", "b"), { recursive: true });
    mkdirSync(join(root, "skills", "a"), { recursive: true });
    writeFileSync(join(root, "skills", "a", "SKILL.md"), "a");
    writeFileSync(join(root, "skills", "b", "SKILL.md"), "b");
    writeFileSync(join(root, "skills", "c"), "c");
    const tree = dirTree(root);
    assert.deepEqual(glob(tree, "skills/*/SKILL.md"), [
      "skills/a/SKILL.md",
      "skills/b/SKILL.md",
    ]);
    assert.deepEqual(
      tree.readDir("skills").map((entry) => entry.name),
      ["a", "b", "c"],
    );
    const visited: string[] = [];
    walkDir(tree, "skills", (path) => visited.push(path));
    assert.deepEqual(visited, [
      "skills",
      "skills/a",
      "skills/a/SKILL.md",
      "skills/b",
      "skills/b/SKILL.md",
      "skills/c",
    ]);
    assert.equal(tree.readFile("skills/a/SKILL.md").toString(), "a");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects invalid paths before disk access and translates missing errors", () => {
  const root = mkdtempSync(join(tmpdir(), "agentics-tree-"));
  try {
    const tree = dirTree(root);
    assert.throws(
      () => tree.readFile("missing"),
      (err: unknown) =>
        isNotExist(err) && (err as Error).message.startsWith("open missing: "),
    );
    for (const path of ["../x", "/x", "a//b", "a/./b", ""]) {
      assert.throws(
        () => tree.readFile(path),
        (err: unknown) =>
          err instanceof FilesystemError &&
          err.kind === "other" &&
          err.message === `open ${path}: invalid argument`,
        "escaped the tree root",
      );
    }
    if (process.platform === "win32") {
      for (const path of [
        "file:stream",
        "NUL",
        "NUL ",
        "NUL.",
        "folder/COM1",
        "folder/conin$",
      ]) {
        assert.throws(
          () => tree.readFile(path),
          (err: unknown) =>
            err instanceof FilesystemError &&
            err.kind === "other" &&
            err.message === `open ${path}: invalid argument`,
        );
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("lstat reports symlinks while stat and readFile follow them", (t) => {
  const root = mkdtempSync(join(tmpdir(), "agentics-tree-"));
  try {
    writeFileSync(join(root, "target"), "content");
    try {
      symlinkSync("target", join(root, "link"), "file");
    } catch (error) {
      if (
        ["EPERM", "EACCES", "ENOSYS"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      ) {
        t.skip("host cannot create symlinks");
        return;
      }
      throw error;
    }
    const tree = dirTree(root);
    assert.equal(tree.lstat("link").kind, "symlink");
    assert.equal(
      tree.stat("link").kind,
      "file",
      "dirTree must follow symlinks like os.DirFS",
    );
    assert.equal(
      tree.readFile("link").toString(),
      "content",
      "dirTree must follow symlinks like os.DirFS",
    );
    symlinkSync("absent", join(root, "broken"), "file");
    assert.deepEqual(glob(tree, "broken"), []);
    assert.ok(
      glob(tree, "*").includes("broken"),
      "wildcard must match a broken symlink",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Windows device-name classification matches recorded Go DirFS behavior", (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows device names only");
    return;
  }
  const temp = mkdtempSync(join(tmpdir(), "agentics-tree-oracle-"));
  try {
    const expected = {
      "COM1.txt": "not-exist",
      "CON.txt": "not-exist",
      NUL: "invalid",
      "NUL ": "invalid",
      "NUL.": "invalid",
      "NUL.txt": "not-exist",
    };
    const tree = dirTree(temp);
    for (const [path, classification] of Object.entries(expected)) {
      let actual = "exists";
      try {
        tree.stat(path);
      } catch (error) {
        actual =
          error instanceof FilesystemError &&
          error.message.endsWith(": invalid argument")
            ? "invalid"
            : isNotExist(error)
              ? "not-exist"
              : "other";
      }
      assert.equal(
        actual,
        classification,
        `host DirFS classification for ${path}`,
      );
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test(
  "Windows missing-parent diagnostics use the tree root, retaining relative paths",
  {
    skip: process.platform !== "win32",
  },
  () => {
    const temp = mkdtempSync(join(tmpdir(), "agentics-tree-parent-"));
    const root = join(temp, "tree");
    const cwd = join(temp, "cwd");
    const originalCwd = process.cwd();
    try {
      mkdirSync(root);
      mkdirSync(join(cwd, "evals"), { recursive: true });
      process.chdir(cwd);
      const present = "parent-only-in-tree";
      mkdirSync(join(root, present));
      const tree = dirTree(root);
      for (const [method, op] of [
        ["lstat", "GetFileAttributesEx"],
        ["stat", "CreateFile"],
        ["readFile", "open"],
        ["readDir", "readdir"],
      ] as const) {
        for (const [path, noun] of [
          ["evals/missing", "path"],
          [`${present}/missing`, "file"],
        ]) {
          assert.throws(
            () => tree[method](path!),
            (error: unknown) =>
              error instanceof FilesystemError &&
              error.path === path &&
              error.kind === "not-exist" &&
              error.message ===
                `${op} ${path}: The system cannot find the ${noun} specified.`,
          );
        }
      }
    } finally {
      process.chdir(originalCwd);
      rmSync(temp, { recursive: true, force: true });
    }
  },
);

test("dirTree readDir orders non-ASCII and astral filenames by UTF-8 bytes rather than UTF-16 code units", () => {
  const root = mkdtempSync(join(tmpdir(), "agentics-tree-order-"));
  try {
    const names = ["z.txt", "é.txt", "\ue000.txt", "\u{1f600}.txt"];
    for (const name of names) writeFileSync(join(root, name), "x");
    const tree = dirTree(root);
    assert.deepEqual(
      tree.readDir(".").map((entry) => entry.name),
      ["z.txt", "é.txt", "\ue000.txt", "\u{1f600}.txt"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
