import assert from "node:assert/strict";
import test from "node:test";
import {
  copyFileSync,
  linkSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { load } from "./tree.ts";

const commit = "a".repeat(40);
const blob = "b".repeat(40);
const other = "c".repeat(40);

// Real Git never emits malformed ls-tree or cat-file output, so the parser's
// defensive checks are reached through a stand-in "git": a link to this Node
// binary whose preloaded script replays canned output for each subcommand.
// Node consumes "-C <root>" as its --conditions flag and treats the subcommand
// as the script name, which the preload reads before exiting.
function withFakeGit(
  outputs: { lsTree: string; catFile?: string },
  run: () => void,
): void {
  const dir = mkdtempSync(
    path.join(realpathSync(tmpdir()), "agentics-fake-git-"),
  );
  const saved = {
    PATH: process.env.PATH,
    NODE_OPTIONS: process.env.NODE_OPTIONS,
  };
  try {
    const exe = path.join(
      dir,
      process.platform === "win32" ? "git.exe" : "git",
    );
    // On POSIX, prefer a symlink so dynamically linked Node builds (such as
    // Homebrew) resolve shared libraries beside the real binary. On Windows,
    // symlinks may require elevated privileges, so try hard link first.
    const [first, second] =
      process.platform === "win32"
        ? [linkSync, symlinkSync]
        : [symlinkSync, linkSync];
    try {
      first(process.execPath, exe);
    } catch {
      try {
        second(process.execPath, exe);
      } catch {
        copyFileSync(process.execPath, exe);
      }
    }
    writeFileSync(path.join(dir, "ls-tree.out"), outputs.lsTree);
    if (outputs.catFile !== undefined)
      writeFileSync(path.join(dir, "cat-file.out"), outputs.catFile);
    const preload = path.join(dir, "preload.cjs");
    writeFileSync(
      preload,
      `const fs = require("node:fs");
const path = require("node:path");
const command = path.basename(process.argv[1] ?? "");
try { fs.readFileSync(0); } catch {}
const out = path.join(__dirname, command + ".out");
if (fs.existsSync(out)) {
  fs.writeSync(1, fs.readFileSync(out));
  process.exit(0);
}
fs.writeSync(2, "fake git: unexpected " + command + "\\n");
process.exit(2);
`,
    );
    process.env.PATH = `${dir}${path.delimiter}${saved.PATH ?? ""}`;
    process.env.NODE_OPTIONS = `--require ${JSON.stringify(preload)}`;
    run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}

const record = (fields: string, name: string) => `${fields}\t${name}\0`;

test("rejects ls-tree records without a tab or with other than three fields", () => {
  for (const [lsTree, quoted] of [
    [`100644 blob ${blob}\0`, `"100644 blob ${blob}"`],
    [
      record(`100644 blob ${blob} extra`, "p"),
      `"100644 blob ${blob} extra\\tp"`,
    ],
    [record(`blob ${blob}`, "p"), `"blob ${blob}\\tp"`],
  ] as const)
    withFakeGit({ lsTree }, () =>
      assert.throws(() => load("root", commit), {
        message: `ls-tree: unexpected record ${quoted}`,
      }),
    );
});

test("splits ls-tree fields on runs of whitespace and reads consecutive blobs", () => {
  withFakeGit(
    {
      lsTree:
        record(`100644  blob ${blob}`, "a") +
        record(`100755 blob ${other}`, "b") +
        record(`040000 tree ${other}`, "dir"),
      catFile: `${blob} blob 3\nabc\n${other} blob 0\n\n`,
    },
    () => {
      const tree = load("root", commit);
      assert.equal(tree.readFile("a").toString(), "abc");
      assert.equal(tree.readFile("b").length, 0);
      assert.deepEqual(tree.readDir("."), [
        { name: "a", kind: "file" },
        { name: "b", kind: "file" },
      ]);
    },
  );
});

test("skips cat-file when the listing has no blobs", () => {
  withFakeGit({ lsTree: record(`160000 commit ${other}`, "module") }, () =>
    assert.deepEqual(load("root", commit).readDir("."), []),
  );
});

test("rejects cat-file headers that do not describe the requested blob", () => {
  const lsTree = record(`100644 blob ${blob}`, "a");
  for (const [catFile, header] of [
    [`${blob} blob 3`, `${blob} blob `],
    [`${other} blob 3\nabc\n`, `${other} blob 3`],
    [`${blob} blob 3 x\nabc\n`, `${blob} blob 3 x`],
    [`${blob} tree 3\nabc\n`, `${blob} tree 3`],
    [`${blob} missing\n`, `${blob} missing`],
  ] as const)
    withFakeGit({ lsTree, catFile }, () =>
      assert.throws(() => load("root", commit), {
        message: `cat-file: unexpected header "${header}" for ${blob}`,
      }),
    );
});

test("rejects cat-file blobs whose size or terminator does not match", () => {
  const lsTree = record(`100644 blob ${blob}`, "a");
  for (const catFile of [
    `${blob} blob -1\n`,
    `${blob} blob 3\nab`,
    `${blob} blob 3\nabcX`,
    `${blob} blob 1.5\nab\n`,
    `${blob} blob x\nab\n`,
  ])
    withFakeGit({ lsTree, catFile }, () =>
      assert.throws(() => load("root", commit), {
        message: `cat-file: truncated blob ${blob}`,
      }),
    );
});
