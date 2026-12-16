import assert from "node:assert/strict";
import test from "node:test";
import { FilesystemError } from "../platform/fs-error.ts";
import { treeFromFiles } from "../gittree/tree.ts";
import type { Tree } from "../repo/tree.ts";
import { computeDigest } from "./digest.ts";

const required = [
  { path: "skills/demo/SKILL.md", data: "Skill\n" },
  { path: ".github/evals/skills/demo.md", data: "Bank\n" },
];

function caught(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  return undefined;
}

function refuseTraversal(real: Tree, links: readonly string[]) {
  const forbidden: string[] = [];
  const inspect = (operation: string, path: string) => {
    if (links.some((link) => path === link || path.startsWith(link + "/"))) {
      forbidden.push(`${operation} ${path}`);
      throw new Error(`reference symlink reached ${operation}: ${path}`);
    }
  };
  const tree: Tree = {
    ...real,
    lstat(path) {
      inspect("lstat", path);
      return real.lstat(path);
    },
    readDir(path) {
      inspect("readDir", path);
      return real.readDir(path);
    },
    readFile(path) {
      inspect("readFile", path);
      return real.readFile(path);
    },
  };
  return { tree, forbidden };
}

// A directory entry already identifies a link; its target metadata is unnecessary.
for (const link of [
  "skills/demo/references",
  "skills/demo/references/link.txt",
  "skills/demo/references/sub",
]) {
  test(`reference link ${link} is rejected before forbidden operations`, () => {
    const real = treeFromFiles([
      ...required,
      { path: link, data: "elsewhere", mode: "120000" },
    ]);
    const { tree, forbidden } = refuseTraversal(real, [link]);
    if (!link.startsWith("skills/demo/references/")) {
      // Root components require classification before any directory entry exists.
      tree.lstat = (path) => {
        if (path === link) return real.lstat(path);
        if (path.startsWith(link + "/")) {
          forbidden.push(`lstat ${path}`);
          throw new Error(
            `reference symlink descendant reached lstat: ${path}`,
          );
        }
        return real.lstat(path);
      };
    }
    const error = caught(() => computeDigest(tree, "demo"));
    assert.deepEqual(
      { message: error instanceof Error ? error.message : error, forbidden },
      { message: `${link}: symlinks are not supported`, forbidden: [] },
    );
  });
}

test("reference traversal is depth first in the backend directory-entry order", () => {
  const root = "skills/demo/references";
  const first = `${root}/z-first`;
  const nested = `${first}/nested`;
  const later = `${root}/a-later`;
  const real = treeFromFiles([
    ...required,
    { path: nested, data: "elsewhere", mode: "120000" },
    { path: later, data: "elsewhere", mode: "120000" },
  ]);
  const { tree, forbidden } = refuseTraversal(real, [nested, later]);
  const directories: string[] = [];
  const readDir = tree.readDir;
  tree.readDir = (path) => {
    directories.push(path);
    const entries = readDir(path);
    return path === root ? entries.reverse() : entries;
  };
  const error = caught(() => computeDigest(tree, "demo"));
  assert.deepEqual(
    {
      message: error instanceof Error ? error.message : error,
      forbidden,
      directories,
    },
    {
      message: `${nested}: symlinks are not supported`,
      forbidden: [],
      directories: [root, first],
    },
  );
});

const optionalRoots = ["skills/demo/references"];

test("an optional traversal root is classified by lstat and can itself be a file", () => {
  const withoutOptional = computeDigest(treeFromFiles(required), "demo");
  for (const root of optionalRoots) {
    const real = treeFromFiles([
      ...required,
      { path: root, data: "root file\n" },
    ]);
    let classifications = 0;
    const tree: Tree = {
      ...real,
      lstat(path) {
        if (path === root) classifications++;
        return real.lstat(path);
      },
      readDir(path) {
        assert.notEqual(
          path,
          root,
          "a file traversal root was read as a directory",
        );
        return real.readDir(path);
      },
    };
    assert.notEqual(computeDigest(tree, "demo"), withoutOptional, root);
    assert.ok(
      classifications >= 2,
      "root classification must follow component checking",
    );
  }
});

test("root classification rejects a link discovered after component checking", () => {
  for (const root of optionalRoots) {
    const real = treeFromFiles([
      ...required,
      { path: `${root}/file`, data: "fixture\n" },
    ]);
    let inspections = 0;
    const { tree, forbidden } = refuseTraversal(real, [root]);
    tree.lstat = (path) => {
      if (path === root && ++inspections === 2)
        return { kind: "symlink", size: 0 };
      return real.lstat(path);
    };
    const error = caught(() => computeDigest(tree, "demo"));
    assert.deepEqual(
      { message: error instanceof Error ? error.message : error, forbidden },
      { message: `${root}: symlinks are not supported`, forbidden: [] },
    );
    assert.equal(inspections, 2);
  }
});

test("only a missing optional component is ignored during the component check", () => {
  const expected = computeDigest(treeFromFiles(required), "demo");
  for (const root of optionalRoots) {
    const real = treeFromFiles([
      ...required,
      { path: `${root}/file`, data: "fixture\n" },
    ]);
    const missing = new FilesystemError(
      "lstat",
      root,
      "not-exist",
      "component unavailable",
    );
    const tree: Tree = {
      ...real,
      lstat(path) {
        if (path === root) throw missing;
        return real.lstat(path);
      },
    };
    assert.equal(computeDigest(tree, "demo"), expected, root);
    const denied = new FilesystemError(
      "lstat",
      root,
      "permission",
      "component denied",
    );
    tree.lstat = (path) => {
      if (path === root) throw denied;
      return real.lstat(path);
    };
    assert.throws(
      () => computeDigest(tree, "demo"),
      (error) => error === denied,
    );
  }
});

test("later root-classification errors propagate as the original instance", () => {
  for (const root of optionalRoots) {
    for (const sentinel of [
      new Error("root inspection failed"),
      new FilesystemError("lstat", root, "not-exist", "root vanished"),
    ]) {
      const real = treeFromFiles([
        ...required,
        { path: `${root}/file`, data: "fixture\n" },
      ]);
      let inspections = 0;
      const tree: Tree = {
        ...real,
        lstat(path) {
          if (path === root && ++inspections === 2) throw sentinel;
          return real.lstat(path);
        },
      };
      assert.throws(
        () => computeDigest(tree, "demo"),
        (error) => error === sentinel,
      );
      assert.equal(inspections, 2);
    }
  }
});

test("root and nested directory-read errors propagate without missing-input suppression", () => {
  for (const root of optionalRoots) {
    for (const directory of [root, `${root}/sub`]) {
      for (const sentinel of [
        new Error("directory read failed"),
        new FilesystemError(
          "readdir",
          directory,
          "not-exist",
          "directory vanished",
        ),
      ]) {
        const real = treeFromFiles([
          ...required,
          { path: `${root}/sub/file`, data: "fixture\n" },
        ]);
        const tree: Tree = {
          ...real,
          readDir(path) {
            if (path === directory) throw sentinel;
            return real.readDir(path);
          },
        };
        assert.throws(
          () => computeDigest(tree, "demo"),
          (error) => error === sentinel,
        );
      }
    }
  }
});

test("regular input metadata and read errors retain their original instances", () => {
  for (const root of optionalRoots) {
    const file = `${root}/file`;
    for (const operation of ["lstat", "readFile"] as const) {
      for (const sentinel of [
        new Error("input unavailable"),
        new FilesystemError(operation, file, "not-exist", "input vanished"),
      ]) {
        const real = treeFromFiles([
          ...required,
          { path: file, data: "fixture\n" },
        ]);
        const tree: Tree = {
          ...real,
          [operation]: (path: string) => {
            if (path === file) throw sentinel;
            return real[operation](path);
          },
        };
        assert.throws(
          () => computeDigest(tree, "demo"),
          (error) => error === sentinel,
        );
      }
    }
  }
});
